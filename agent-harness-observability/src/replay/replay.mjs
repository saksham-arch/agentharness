import { hashOf, textOf } from '../schema.mjs'

export function buildTape(thread, events) {
  const entries = []
  const calls = new Map()
  for (const e of events) {
    if (e.kind === 'tool.call') calls.set(e.callId, e)
    if (e.kind === 'llm.response') entries.push({ i: entries.length, seq: e.seq, type: 'llm', key: hashOf({ model: e.attrs?.model, turn: e.turn, step: e.step }), model: e.attrs?.model, turn: e.turn, step: e.step, response: { text: e.data?.text ?? '', toolCalls: e.data?.toolCalls ?? [] }, usage: { in: e.attrs?.tokensIn, out: e.attrs?.tokensOut } })
    if (e.kind === 'tool.result') {
      const c = calls.get(e.callId)
      entries.push({ i: entries.length, seq: e.seq, callSeq: c?.seq, type: 'tool', key: hashOf({ tool: c?.name ?? e.name, args: c?.data?.arguments ?? null }), tool: c?.name ?? e.name, args: c?.data?.arguments ?? null, result: e.data?.output ?? null, isError: e.status === 'error', durationMs: e.durationMs })
    }
  }
  return { format: 'aho-tape/1', threadId: thread.id, harness: thread.harness, model: thread.model, recordedAt: Date.now(), entries }
}

/**
 * Replayer used by harness code under test. Feed it the tape and call
 * `tool(name, args)` / `llm(request)` instead of the real implementations.
 * mode 'strict' throws on divergence; 'lenient' looks up by key anywhere in the tape.
 */
export class Replayer {
  constructor(tape, { mode = 'strict' } = {}) { this.tape = tape; this.mode = mode; this.cursor = 0; this.divergences = [] }
  #next(type, key, describe) {
    const e = this.tape.entries[this.cursor]
    if (e && e.type === type && e.key === key) { this.cursor++; return e }
    const found = this.tape.entries.findIndex((x, i) => i >= this.cursor && x.type === type && x.key === key)
    const div = { at: this.cursor, expected: e ? `${e.type}:${e.tool ?? e.model}` : 'end-of-tape', got: describe }
    this.divergences.push(div)
    if (this.mode === 'strict') throw Object.assign(new Error(`Replay divergence at entry ${div.at}: expected ${div.expected}, got ${div.got}`), { divergence: div })
    if (found < 0) return null
    this.cursor = found + 1
    return this.tape.entries[found]
  }
  tool(name, args) { const e = this.#next('tool', hashOf({ tool: name, args: args ?? null }), `tool:${name}`); return e && { result: e.result, isError: e.isError } }
  llm(request = {}) { const e = this.#next('llm', hashOf({ model: request.model, turn: request.turn, step: request.step }), `llm:${request.model ?? '?'}`); return e && e.response }
  get done() { return this.cursor >= this.tape.entries.length }
}

/** Reconstruct the agent's observable state as of event `atSeq` (the debugger's scrubber). */
export function stateAt(events, atSeq = Infinity) {
  const s = { seq: null, ts: null, turn: null, step: null, messages: [], openCalls: [], todos: null, goal: null, toolCounts: {}, errors: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, contextWindow: null, lastLlm: null, sandbox: null, approval: null, lastEvent: null }
  const open = new Map()
  for (const e of events) {
    if (e.seq > atSeq) break
    s.seq = e.seq; s.ts = e.ts; s.lastEvent = e
    if (e.turn != null) s.turn = e.turn
    if (e.step != null) s.step = e.step
    if (e.kind === 'message.user' || e.kind === 'message.assistant') s.messages.push({ role: e.kind.split('.')[1], text: textOf(e.data?.text, 600), seq: e.seq })
    if (e.kind === 'tool.call') { open.set(e.callId, { tool: e.name, seq: e.seq, args: textOf(e.data?.arguments, 300) }); s.toolCounts[e.name] = (s.toolCounts[e.name] ?? 0) + 1 }
    if (e.kind === 'tool.result') open.delete(e.callId)
    if (e.status === 'error') s.errors++
    if (e.kind === 'llm.response') { s.lastLlm = { model: e.attrs?.model, ttftMs: e.attrs?.ttftMs, seq: e.seq }; s.contextWindow = e.attrs?.contextWindow ?? s.contextWindow }
    if (e.kind === 'state.transition') {
      if (e.name === 'todo/write' || e.name === 'todo') s.todos = e.data?.todos ?? e.data
      if (e.name === 'goal/change' || e.name === 'goal') s.goal = e.data?.goal?.objective ?? e.data
      if (e.name === 'sandbox/mode') s.sandbox = e.data?.mode
      if (e.name === 'approval/policy') s.approval = e.data?.policy
    }
    s.tokensIn += e.attrs?.tokensIn ?? 0; s.tokensOut += e.attrs?.tokensOut ?? 0; s.costUsd += e.attrs?.costUsd ?? 0
  }
  s.openCalls = [...open.values()]
  s.messages = s.messages.slice(-12)
  s.costUsd = +s.costUsd.toFixed(4)
  return s
}

/** Compare two runs (e.g. original vs re-run under replay) and find the first divergence. */
export function compareRuns(a, b) {
  const sig = (e) => `${e.kind}|${e.name ?? ''}|${e.kind === 'tool.call' ? hashOf(e.data?.arguments ?? null) : ''}|${e.status}|${e.kind === 'tool.result' || e.kind === 'llm.response' ? hashOf(e.data) : ''}`
  const fa = a.filter((e) => ['tool.call', 'tool.result', 'llm.response', 'turn.end', 'error'].includes(e.kind))
  const fb = b.filter((e) => ['tool.call', 'tool.result', 'llm.response', 'turn.end', 'error'].includes(e.kind))
  const n = Math.min(fa.length, fb.length)
  for (let i = 0; i < n; i++) {
    if (sig(fa[i]) !== sig(fb[i])) return { identical: false, index: i, a: brief(fa[i]), b: brief(fb[i]), commonPrefix: i, lengths: [fa.length, fb.length] }
  }
  if (fa.length !== fb.length) return { identical: false, index: n, a: brief(fa[n]), b: brief(fb[n]), commonPrefix: n, lengths: [fa.length, fb.length] }
  return { identical: true, commonPrefix: n, lengths: [fa.length, fb.length] }
}

const brief = (e) => e && { seq: e.seq, kind: e.kind, name: e.name, status: e.status, preview: textOf(e.data?.arguments ?? e.data?.output ?? e.data?.text, 200) }
