// Harness engineering view of a run: what the agent was given (system prompt,
// tool schemas, skills, MCP servers, sandbox/approval config) and how it used it
// (per-tool calls, failures, latency, output size, subtools, skill loads, context growth).

const SKILL_TOOLS = /^(skill|Skill|load_skill|skill_load|use_skill)$/
const DELEGATE_TOOLS = /^(Agent|Task|subagent|spawn_agent|delegate|agent_team|send_message)$/
const CODE_TOOLS = /^(run_code|exec|code|python|code_interpreter|workflow)$/

export function toolKind(name, call) {
  if (call?.parentId || call?.attrs?.subtool) return 'subtool'
  if (/^mcp__/.test(name)) return 'mcp'
  if (SKILL_TOOLS.test(name)) return 'skill'
  if (DELEGATE_TOOLS.test(name) || call?.attrs?.subagent) return 'delegate'
  if (CODE_TOOLS.test(name)) return 'code'
  return 'native'
}

const parse = (a) => { if (typeof a === 'string') { try { return JSON.parse(a) } catch { return a } } return a }
const size = (v) => (v == null ? 0 : typeof v === 'string' ? v.length : JSON.stringify(v).length)
export function pct(xs, p) { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))] }

export function skillNameOf(args) {
  const a = parse(args)
  if (typeof a === 'string') return a.split(/\s/)[0]
  return a?.name ?? a?.skill ?? a?.command ?? a?.skill_name ?? null
}

/**
 * Parse the TypeScript tool declarations a code-mode harness puts in its system
 * prompt (`interface ToolArgsMap { name: {...} }` / `ToolOutputMap`).
 * Returns { [tool]: { doc, args, output } } — the schema of each subtool.
 */
export function parseDeclarations(system) {
  const out = {}
  if (!system) return out
  for (const [iface, field] of [['ToolArgsMap', 'args'], ['ToolOutputMap', 'output']]) {
    const start = system.indexOf(`interface ${iface} {`)
    if (start < 0) continue
    const lines = system.slice(start).split('\n').slice(1)
    let doc = [], cur = null, inDoc = false
    for (const line of lines) {
      if (/^}/.test(line)) break
      if (/^ {2}\/\*\*/.test(line)) { inDoc = !line.includes('*/'); doc = [line.trim()]; if (cur) cur = null; continue }
      if (inDoc) { doc.push(line.trim()); if (line.includes('*/')) inDoc = false; continue }
      const key = line.match(/^ {2}"?([\w.-]+)"?\??:\s?(.*)$/)
      if (key) {
        cur = key[1]
        const entry = (out[cur] ??= { doc: '', args: '', output: '' })
        if (field === 'args') entry.doc = doc.join(' ').replace(/^\/\*\*\s*|\s*\*\/$/g, '').replace(/\s*\*\s*/g, ' ').trim()
        entry[field] = key[2]
        doc = []
        continue
      }
      if (cur) out[cur][field] += '\n' + line.replace(/^ {2}/, '')
    }
  }
  return out
}

export function harnessProfile(thread, events, children = []) {
  const header = events.find((e) => e.kind === 'llm.request' && (e.data?.system || e.data?.tools?.length))
  const system = header?.data?.system ?? null
  const declared = header?.data?.tools ?? []
  const decls = parseDeclarations(system)
  const results = new Map(events.filter((e) => e.kind === 'tool.result' && e.callId).map((e) => [e.callId, e]))
  const tools = new Map()
  const skills = new Map()
  const mcp = new Map()
  let subtoolCalls = 0
  let mode = null
  for (const c of events.filter((e) => e.kind === 'tool.call')) {
    const r = results.get(c.callId)
    const kind = toolKind(c.name ?? '?', c)
    if (kind === 'subtool') { subtoolCalls++; mode ??= c.attrs?.mode === 'ptc' ? 'PTC' : 'Code' }
    const t = (tools.get(c.name) ?? tools.set(c.name, { name: c.name, kind, calls: 0, errors: 0, open: 0, durations: [], outChars: [], firstSeq: c.seq, lastSeq: c.seq, parents: new Set() }).get(c.name))
    t.calls++
    t.lastSeq = c.seq
    if (c.parentId) t.parents.add(c.parentId)
    if (!r) t.open++
    else { if (r.status === 'error') t.errors++; if (r.durationMs != null) t.durations.push(r.durationMs); t.outChars.push(size(r.data?.output)) }
    if (kind === 'skill' || SKILL_TOOLS.test(c.name ?? '')) {
      const nm = skillNameOf(c.data?.arguments) ?? '?'
      const s = (skills.get(nm) ?? skills.set(nm, { name: nm, loads: 0, errors: 0, firstSeq: c.seq, chars: 0, via: c.parentId ? 'subtool' : 'tool' }).get(nm))
      s.loads++
      if (r?.status === 'error') s.errors++
      s.chars = Math.max(s.chars, size(r?.data?.output))
    }
    const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(c.name ?? '')
    if (m) {
      const sv = (mcp.get(m[1]) ?? mcp.set(m[1], { server: m[1], tools: new Set(), calls: 0, errors: 0 }).get(m[1]))
      sv.tools.add(m[2]); sv.calls++; if (r?.status === 'error') sv.errors++
    }
  }
  // Claude Code style slash-command skills appear in user messages.
  for (const e of events.filter((x) => x.kind === 'message.user')) {
    const m = String(e.data?.text ?? '').match(/<command-name>\/?([\w:-]+)<\/command-name>/)
    if (m) { const s = (skills.get(m[1]) ?? skills.set(m[1], { name: m[1], loads: 0, errors: 0, firstSeq: e.seq, chars: 0, via: 'command' }).get(m[1])); s.loads++ }
  }
  const toolList = [...tools.values()].map((t) => ({
    name: t.name, kind: t.kind, calls: t.calls, errors: t.errors, open: t.open, errorRate: t.calls ? t.errors / t.calls : 0,
    p50Ms: pct(t.durations, 0.5), p95Ms: pct(t.durations, 0.95), totalMs: t.durations.reduce((a, b) => a + b, 0),
    avgOutChars: t.outChars.length ? Math.round(t.outChars.reduce((a, b) => a + b, 0) / t.outChars.length) : 0, maxOutChars: Math.max(0, ...t.outChars),
    firstSeq: t.firstSeq, lastSeq: t.lastSeq, declared: declared.some((d) => d.name === t.name) || !!decls[t.name],
  })).sort((a, b) => b.calls - a.calls)
  // Declared tools that were never called are dead weight in the prompt.
  const unused = [...declared.map((d) => d.name), ...Object.keys(decls)].filter((n, i, a) => a.indexOf(n) === i && !tools.has(n))

  const state = (name) => events.findLast((e) => e.kind === 'state.transition' && e.name === name)?.data
  const llm = events.filter((e) => e.kind === 'llm.response')
  const contextWindow = llm.findLast((e) => e.attrs?.contextWindow)?.attrs.contextWindow ?? null
  const context = llm.filter((e) => e.attrs?.tokensIn || e.attrs?.contextUsed).map((e) => ({ seq: e.seq, ts: e.ts, used: e.attrs.contextUsed ?? e.attrs.tokensIn, out: e.attrs.tokensOut ?? 0, ttftMs: e.attrs.ttftMs ?? null, durationMs: e.durationMs ?? null }))
  const compactions = events.filter((e) => e.kind === 'context.compaction').map((e) => ({ seq: e.seq, ts: e.ts }))
  return {
    threadId: thread.id,
    config: {
      harness: thread.harness, model: thread.model, provider: thread.provider, contextWindow, mode,
      sandbox: state('sandbox/mode')?.mode ?? null, approval: state('approval/policy')?.policy ?? null,
      permissionPreset: state('permission/preset')?.preset ?? null, agentPreset: state('agent-preset/selected')?.preset ?? thread.meta?.agentPreset ?? null,
      cwd: thread.cwd, origin: thread.meta?.origin ?? null, depth: thread.depth ?? 0,
    },
    system: system ? { chars: system.length, approxTokens: Math.round(system.length / 4), text: system } : null,
    declaredTools: declared.map((d) => ({ name: d.name, description: d.description, parameters: d.parameters })),
    declarations: decls,
    tools: toolList, unusedTools: unused, subtoolCalls,
    skills: [...skills.values()].sort((a, b) => b.loads - a.loads),
    mcp: [...mcp.values()].map((m) => ({ ...m, tools: [...m.tools] })),
    subagents: children.map((c) => ({ id: c.id, title: c.title, status: c.status, model: c.model })),
    context, compactions,
    llm: { calls: llm.length, p50Ms: pct(llm.map((e) => e.durationMs).filter((x) => x != null), 0.5), p50TtftMs: pct(llm.map((e) => e.attrs?.ttftMs).filter((x) => x != null), 0.5) },
  }
}

/** Schema for one tool in a run: JSON schema from the request header, or the TypeScript declaration for a subtool. */
export function toolSchema(events, name) {
  const header = events.find((e) => e.kind === 'llm.request' && (e.data?.system || e.data?.tools?.length))
  const d = header?.data?.tools?.find((t) => t.name === name)
  if (d) return { name, source: 'json-schema', description: d.description, parameters: d.parameters }
  const decl = parseDeclarations(header?.data?.system)[name]
  if (decl) return { name, source: 'typescript', description: decl.doc, args: decl.args.trim(), output: decl.output.trim() }
  return { name, source: null }
}

/** Cross-run catalog: every tool, skill and MCP server the fleet has used, with health. */
export function toolCatalog(store) {
  const tools = new Map(), skills = new Map(), servers = new Map()
  for (const t of store.threads.values()) {
    const events = store.getEvents(t.id)
    const results = new Map(events.filter((e) => e.kind === 'tool.result' && e.callId).map((e) => [e.callId, e]))
    for (const c of events) {
      if (c.kind !== 'tool.call') continue
      const r = results.get(c.callId)
      const name = c.name ?? '?'
      const x = (tools.get(name) ?? tools.set(name, { name, kind: toolKind(name, c), calls: 0, errors: 0, open: 0, runs: new Set(), harnesses: new Set(), durations: [], worst: new Map(), days: Array.from({ length: 14 }, () => [0, 0]) }).get(name))
      x.calls++; x.runs.add(t.id); x.harnesses.add(t.harness)
      const di = 13 - Math.floor((Math.floor(Date.now() / 86400e3) * 86400e3 - Math.floor(c.ts / 86400e3) * 86400e3) / 86400e3)
      if (di >= 0 && di < 14) { x.days[di][0]++; if (r?.status === 'error') x.days[di][1]++ }
      if (!r) x.open++
      else { if (r.status === 'error') { x.errors++; x.worst.set(t.id, (x.worst.get(t.id) ?? 0) + 1) } if (r.durationMs != null && x.durations.length < 5000) x.durations.push(r.durationMs) }
      if (SKILL_TOOLS.test(name)) {
        const nm = skillNameOf(c.data?.arguments) ?? '?'
        const s = (skills.get(nm) ?? skills.set(nm, { name: nm, loads: 0, errors: 0, runs: new Set(), harnesses: new Set() }).get(nm))
        s.loads++; s.runs.add(t.id); s.harnesses.add(t.harness); if (r?.status === 'error') s.errors++
      }
      const m = /^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/.exec(name)
      if (m) { const sv = (servers.get(m[1]) ?? servers.set(m[1], { server: m[1], tools: new Set(), calls: 0, errors: 0, runs: new Set() }).get(m[1])); sv.tools.add(m[2]); sv.calls++; sv.runs.add(t.id); if (r?.status === 'error') sv.errors++ }
    }
  }
  const title = (id) => store.getThread(id)?.title ?? id
  return {
    tools: [...tools.values()].map((x) => ({ name: x.name, kind: x.kind, calls: x.calls, errors: x.errors, open: x.open, errorRate: x.calls ? x.errors / x.calls : 0, runs: x.runs.size, harnesses: [...x.harnesses], p50Ms: pct(x.durations, 0.5), p95Ms: pct(x.durations, 0.95), days: x.days, worstRuns: [...x.worst.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, n]) => ({ id, title: title(id), errors: n })) })).sort((a, b) => b.calls - a.calls),
    skills: [...skills.values()].map((s) => ({ name: s.name, loads: s.loads, errors: s.errors, runs: s.runs.size, harnesses: [...s.harnesses] })).sort((a, b) => b.loads - a.loads),
    mcp: [...servers.values()].map((s) => ({ server: s.server, tools: [...s.tools], calls: s.calls, errors: s.errors, runs: s.runs.size })).sort((a, b) => b.calls - a.calls),
  }
}
