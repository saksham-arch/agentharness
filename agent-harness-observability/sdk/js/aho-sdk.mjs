// Agent Harness Observability — JavaScript SDK (zero dependencies, Node 18+ / browsers / Deno / Bun).
//
//   const aho = new Aho({ url: 'http://127.0.0.1:7070' })
//   const run = await aho.thread({ title: 'my run', harness: 'my-loop', model: 'deepseek-chat' })
//   await run.turn('user prompt')
//   const r = await run.tool('bash', { command: 'ls' }, () => exec('ls'), { idempotencyKey: 'ls-1' })
//   await run.end()
//
// run.tool() = policy check (pre-execution) → idempotency ledger (crash-safe) → execute → trace.

export class PolicyDenied extends Error {
  constructor(decision) { super(`Policy denied ${decision.tool}: ${decision.matched.map((m) => m.reason).join('; ')}`); this.decision = decision }
}

export class Aho {
  constructor({ url = globalThis.process?.env?.AHO_URL ?? 'http://127.0.0.1:7070', token = globalThis.process?.env?.AHO_TOKEN, enforce = true, onApproval, batchMs = 250, failOpen = true, debuggerEnabled = false, debugTimeoutMs = 600000, debugPollMs = 1000 } = {}) {
    Object.assign(this, { url: url.replace(/\/$/, ''), token, enforce, onApproval, batchMs, failOpen, debuggerEnabled, debugTimeoutMs, debugPollMs })
  }

  async req(method, path, body) {
    const res = await fetch(this.url + path, { method, signal: AbortSignal.timeout(15000), headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) })
    const json = await res.json()
    if (!res.ok) throw new Error(json.error ?? res.statusText)
    return json
  }

  async thread(meta = {}) {
    const t = await this.req('POST', '/api/threads', { status: 'running', source: 'sdk', ...meta, id: meta.id ?? globalThis.process?.env?.AHO_THREAD_ID ?? undefined })
    const run = new Run(this, t.id)
    await run.emit({ kind: 'thread.start', data: { sdk: 'js' } })
    return run
  }

  /**
   * Load tool and skill definitions from the registry for a project and channel ('production' or 'eval').
   * Use the returned descriptions and schemas when you declare tools to the model. Every run.tool() call after this
   * is stamped with the registry version of that tool, which is how versions are compared on live traffic.
   */
  async tools({ project, channel = 'production' } = {}) {
    const q = new URLSearchParams({ channel, ...(project ? { project } : {}) })
    this.bundle = await this.req('GET', `/api/registry/bundle?${q}`)
    return this.bundle
  }

  /** Attach to an existing thread (e.g. after a crash) without emitting thread.start. */
  attach(id) { return new Run(this, id) }

  tape(id) { return this.req('GET', `/api/threads/${encodeURIComponent(id)}/tape`) }
  recovery(id) { return this.req('GET', `/api/threads/${encodeURIComponent(id)}/recovery`) }
  diagnose(id) { return this.req('GET', `/api/threads/${encodeURIComponent(id)}/diagnose`) }
  predict(id) { return this.req('GET', `/api/predict/${encodeURIComponent(id)}`) }
  check(tool, args, threadId) { return this.req('POST', '/api/policy/check', { tool, args, threadId }) }

  /** Deterministic replayer: swap your real llm/tool calls for these to reproduce a recorded run. */
  replayer(tape, { mode = 'strict' } = {}) { return new Replayer(tape, mode) }
}

class Run {
  constructor(aho, id) { this.aho = aho; this.id = id; this.turnNo = 0; this.stepNo = 0; this.buf = []; this.timer = null; this.waiters = [] }

  emit(e) {
    this.buf.push({ ts: Date.now(), turn: this.turnNo || undefined, step: this.stepNo || undefined, ...e })
    clearTimeout(this.timer)
    return new Promise((resolve, reject) => { this.waiters.push({ resolve, reject }); this.timer = setTimeout(() => this.flush().catch(() => {}), this.aho.batchMs) })
  }

  async flush() {
    if (!this.buf.length) return
    clearTimeout(this.timer)
    const b = this.buf, waiters = this.waiters; this.buf = []; this.waiters = []
    try { await this.aho.req('POST', `/api/threads/${encodeURIComponent(this.id)}/events`, b); waiters.forEach(w => w.resolve()) } catch (err) { waiters.forEach(w => this.aho.failOpen && !this.aho.debuggerEnabled ? w.resolve() : w.reject(err)); if (!this.aho.failOpen || this.aho.debuggerEnabled) throw err }
  }

  turn(userText) { this.turnNo++; this.stepNo = 0; this.emit({ kind: 'turn.start' }); return userText ? this.emit({ kind: 'message.user', data: { text: userText } }) : undefined }
  endTurn(reason = 'completed') { return this.emit({ kind: 'turn.end', status: reason === 'error' ? 'error' : 'ok', data: { reason: { kind: reason } } }) }
  step() { this.stepNo++; return this.emit({ kind: 'step.start' }) }
  llm({ model, provider, tokensIn, tokensOut, durationMs, ttftMs, contextWindow, text, stopReason, costUsd, status = 'ok' } = {}) {
    return this.emit({ kind: 'llm.response', name: model, status, durationMs, attrs: { model, provider, tokensIn, tokensOut, ttftMs, contextWindow, costUsd }, data: { text, stopReason } })
  }
  log(text, data) { return this.emit({ kind: 'log', data: { text, ...data } }) }
  error(err) { return this.emit({ kind: 'error', status: 'error', name: err?.name ?? 'Error', data: { message: String(err?.message ?? err), stack: err?.stack } }) }
  state(name, data) { return this.emit({ kind: 'state.transition', name, data }) }
  checkpoint({ state, pendingActions = [], label } = {}) { return this.aho.req('POST', `/api/threads/${encodeURIComponent(this.id)}/checkpoints`, { state, pendingActions, label, turn: this.turnNo }) }
  recovery() { return this.aho.recovery(this.id) }

  /**
   * Execute a tool with enforcement + crash safety + tracing.
   * @param fn async () => result   the real side effect
   * @param opts.idempotencyKey     if this key already completed (e.g. before a crash), the recorded result is returned and fn is NOT called
   */
  async tool(name, args, fn, { idempotencyKey, callId = `call_${Math.random().toString(36).slice(2, 12)}` } = {}) {
    await this.flush()
    if (this.aho.debuggerEnabled) {
      const deadline = Date.now() + this.aho.debugTimeoutMs
      for (;;) {
        const d = await this.aho.req('POST', `/api/threads/${encodeURIComponent(this.id)}/debugger/checkpoint`, { tool: name, callId })
        if (d.action === 'continue') break
        if (d.action === 'stop' || Date.now() >= deadline) throw new Error('Debugger stopped execution')
        await new Promise(resolve => setTimeout(resolve, this.aho.debugPollMs))
      }
    }
    if (this.aho.enforce) {
      let d
      try { d = await this.aho.req('POST', '/api/policy/check', { threadId: this.id, tool: name, args }) } catch (err) { if (!this.aho.failOpen) throw err }
      if (d?.decision === 'deny') throw new PolicyDenied(d)
      if (d?.decision === 'require_approval') {
        // Wait for a human decision in the approvals inbox (or a local callback when there is no inbox).
        let ok = false
        if (d.approvalId) {
          const deadline = Date.now() + (this.aho.approvalTimeoutMs ?? 10 * 60e3)
          for (;;) {
            const a = await this.aho.req('GET', `/api/approvals/${encodeURIComponent(d.approvalId)}`)
            if (a.status === 'approved') { ok = true; break }
            if (a.status !== 'pending' || Date.now() > deadline) break
            await new Promise((r) => setTimeout(r, this.aho.approvalPollMs ?? 2000))
          }
        } else if (this.aho.onApproval) ok = await this.aho.onApproval(d, { name, args })
        if (!ok) throw new PolicyDenied({ ...d, matched: [...d.matched, { reason: 'approval not granted' }] })
      }
    }
    if (idempotencyKey) {
      const b = await this.aho.req('POST', `/api/ops/${encodeURIComponent(this.id)}/begin`, { key: idempotencyKey, tool: name, args })
      if (b.status === 'completed') { this.emit({ kind: 'log', name: 'dedup', data: { text: `skipped ${name}: ${idempotencyKey} already completed`, idempotencyKey } }); return b.result }
      if (b.status === 'in-flight') throw new Error(`Operation ${idempotencyKey} is in flight from a previous attempt; reconcile it first (see recovery plan)`)
    }
    const version = this.aho.bundle?.tools?.[name]?.version
    this.emit({ kind: 'tool.call', name, callId, data: { arguments: args }, attrs: { ...(idempotencyKey ? { idempotencyKey } : {}), ...(version ? { assetVersions: { [name]: version }, channel: this.aho.bundle.channel } : {}) } })
    const t0 = Date.now()
    try {
      const result = await fn()
      this.emit({ kind: 'tool.result', name, callId, durationMs: Date.now() - t0, data: { output: typeof result === 'string' ? result.slice(0, 20000) : result } })
      if (idempotencyKey) await this.aho.req('POST', `/api/ops/${encodeURIComponent(this.id)}/complete`, { key: idempotencyKey, result })
      return result
    } catch (err) {
      this.emit({ kind: 'tool.result', name, callId, status: 'error', durationMs: Date.now() - t0, data: { output: String(err?.message ?? err), isError: true } })
      if (idempotencyKey) await this.aho.req('POST', `/api/ops/${encodeURIComponent(this.id)}/complete`, { key: idempotencyKey, error: String(err?.message ?? err) })
      throw err
    }
  }

  async end(status = 'completed') {
    await this.emit({ kind: 'thread.end', status: status === 'failed' ? 'error' : 'ok', data: { status } })
    await this.flush()
    return this.aho.req('PATCH', `/api/threads/${encodeURIComponent(this.id)}`, { status })
  }
}

class Replayer {
  constructor(tape, mode) { this.tape = tape; this.mode = mode; this.cursor = 0; this.divergences = [] }
  #take(type, match, label) {
    const e = this.tape.entries[this.cursor]
    if (e && e.type === type && match(e)) { this.cursor++; return e }
    const div = { at: this.cursor, expected: e ? `${e.type}:${e.tool ?? e.model}` : 'end-of-tape', got: label }
    this.divergences.push(div)
    if (this.mode === 'strict') throw Object.assign(new Error(`Replay divergence at ${div.at}: expected ${div.expected}, got ${div.got}`), { divergence: div })
    const i = this.tape.entries.findIndex((x, k) => k >= this.cursor && x.type === type && match(x))
    if (i < 0) return null
    this.cursor = i + 1
    return this.tape.entries[i]
  }
  tool(name, args) { const e = this.#take('tool', (x) => x.tool === name && JSON.stringify(x.args) === JSON.stringify(args ?? null), `tool:${name}`); return e && { result: e.result, isError: e.isError } }
  llm(request = {}) { const e = this.#take('llm', x => x.model === request.model && x.turn === request.turn && x.step === request.step, 'llm'); return e?.response ?? null }
  get done() { return this.cursor >= this.tape.entries.length }
}
