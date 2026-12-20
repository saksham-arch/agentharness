// Policy engine: evaluates the compiled IR against a proposed tool call
// (pre-execution enforcement) or retroactively against a recorded thread.

import path from 'node:path'
import { FIELD_ALIASES } from './compiler.mjs'
import { textOf } from '../schema.mjs'

const SEVERITY = { allow: 0, warn: 1, require_approval: 2, deny: 3 }

function globMatch(glob, name) {
  if (glob === '*') return true
  const re = new RegExp('^' + glob.replace(/[.+^${}()[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
  return re.test(name)
}

export function toolMatches(matcher, name) {
  if (!matcher) return true
  return matcher.names.some((g) => globMatch(g, name ?? ''))
}

function parseArgs(args) {
  if (typeof args === 'string') { try { return JSON.parse(args) } catch { return { _raw: args } } }
  return args ?? {}
}

function getField(call, field) {
  const args = parseArgs(call.args)
  if (field === 'args') return textOf(args)
  if (field === 'tool') return call.tool
  if (FIELD_ALIASES[field]) {
    for (const k of FIELD_ALIASES[field]) if (args[k] != null) return textOf(args[k])
    if (args._raw != null) return args._raw
    return undefined
  }
  if (field.startsWith('args.')) return field.slice(5).split('.').reduce((o, k) => (o == null ? o : o[k]), args)
  if (field.startsWith('principal.')) { const v = call.context?.principal?.[field.slice(10)]; return Array.isArray(v) ? v.join(',') : v }
  return call.context?.[field]
}

function hostOf(v) { try { return new URL(String(v)).hostname } catch { return String(v ?? '') } }

function evalCond(cond, call, ir) {
  if (!cond) return true
  const v = cond.field ? getField(call, cond.field) : undefined
  switch (cond.op) {
    case 'and': return cond.of.every((c) => evalCond(c, call, ir))
    case 'or': return cond.of.some((c) => evalCond(c, call, ir))
    case 'not': return !evalCond(cond.of[0], call, ir)
    case 'matches': return v != null && new RegExp(cond.pattern, cond.flags).test(String(v))
    case 'contains': return v != null && String(v).includes(cond.value)
    case 'in': return v != null && cond.values.some((x) => String(v).split(',').includes(x))
    // An unknown principal fails closed for "only for" restrictions.
    case 'not_in': return v == null ? !!cond.missingMatches : !cond.values.some((x) => String(v).split(',').includes(x))
    case 'in_allowlist': case 'not_in_allowlist': {
      if (v == null) return false
      const list = ir.allowlists[cond.list] ?? []
      const h = hostOf(v)
      const ok = list.some((d) => h === d || h.endsWith('.' + d))
      return cond.op === 'in_allowlist' ? ok : !ok
    }
    case 'outside_workspace': {
      if (v == null) return false
      const ws = path.resolve(call.context?.workspace ?? ir.workspace)
      const p = path.resolve(ws, String(v).replace(/^~(?=\/)/, process.env.HOME ?? '~'))
      return p !== ws && !p.startsWith(ws + path.sep)
    }
    case 'cmp': {
      const a = typeof cond.value === 'number' ? Number(v) : String(v)
      switch (cond.cmp) { case '>': return a > cond.value; case '>=': return a >= cond.value; case '<': return a < cond.value; case '<=': return a <= cond.value; case '==': return a == cond.value; case '!=': return a != cond.value }
    }
  }
  return false
}

/**
 * Decide on a proposed tool call.
 * @param ir compiled policy
 * @param call { tool, args, threadId?, turn?, context?: { workspace } }
 * @param counters { thread: {tool_calls, tokens, cost, llm_calls, errors, duration_ms}, turn: {...}, byTool: {name: {thread, turn}} }
 */
export function decide(ir, call, counters = {}) {
  const matched = []
  for (const r of ir.rules) {
    if (!toolMatches(r.tool, call.tool)) continue
    if (!evalCond(r.when, call, ir)) continue
    matched.push({ id: r.id, effect: r.effect, reason: r.reason, line: r.line, origin: r.origin })
  }
  for (const l of ir.limits) {
    if (l.tool && !toolMatches(l.tool, call.tool)) continue
    const bucket = l.tool ? counters.byTool?.[call.tool]?.[l.scope] ?? 0 : counters[l.scope]?.[l.metric] ?? 0
    const projected = l.metric === 'tool_calls' ? bucket + 1 : bucket
    if (projected > l.max) matched.push({ id: l.id, effect: 'deny', reason: `Limit exceeded: ${l.metric} per ${l.scope} ${projected} > ${l.max}`, line: l.line, origin: l.origin })
  }
  // Temporary grants waive role/team restrictions for one principal until they expire.
  const now = call.now ?? Date.now()
  const pid = call.context?.principal?.id
  const grant = pid ? (ir.grants ?? []).find((g) => g.principal === pid && g.until >= now && toolMatches(g.tool, call.tool)) : null
  if (grant) for (const m of matched) if (ir.rules.find((r) => r.id === m.id)?.restriction) { m.waived = true; m.waivedBy = grant.id }
  // An explicit allow only wins over warnings; deny / approval always dominate.
  let decision = 'allow'
  for (const m of matched) if (!m.waived && m.effect !== 'allow' && SEVERITY[m.effect] > SEVERITY[decision]) decision = m.effect
  const approvers = [...new Set(matched.filter((m) => m.effect === 'require_approval' && !m.waived).flatMap((m) => ir.rules.find((r) => r.id === m.id)?.approvers ?? []))]
  const enforced = (ir.mode ?? 'enforce') === 'enforce'
  return { decision: enforced ? decision : 'allow', wouldBe: decision, mode: ir.mode ?? 'enforce', matched, approvers, grant: grant ? { id: grant.id, until: grant.untilText, reason: grant.reason } : null, tool: call.tool, policy: ir.name }
}

/** Running counters, fed one event at a time. */
export function newCounters() { return { thread: zero(), turn: zero(), byTool: {}, currentTurn: null, firstTs: null } }

export function feed(c, e) {
  if (c.firstTs == null) c.firstTs = e.ts
  if (e.kind === 'turn.start') { c.currentTurn = e.turn; c.turn = zero(); for (const t of Object.values(c.byTool)) t.turn = 0 }
  if (e.kind === 'tool.call') {
    c.thread.tool_calls++; c.turn.tool_calls++
    const t = (c.byTool[e.name] ??= { thread: 0, turn: 0 }); t.thread++; t.turn++
  }
  if (e.kind === 'llm.response') { c.thread.llm_calls++; c.turn.llm_calls++ }
  if (e.status === 'error') { c.thread.errors++; c.turn.errors++ }
  const tok = (e.attrs?.tokensIn ?? 0) + (e.attrs?.tokensOut ?? 0)
  c.thread.tokens += tok; c.turn.tokens += tok
  c.thread.cost += e.attrs?.costUsd ?? 0; c.turn.cost += e.attrs?.costUsd ?? 0
  c.thread.duration_ms = e.ts - c.firstTs
  return c
}

/** Build counters for a thread from its recorded events (optionally up to a seq). */
export function countersFor(events, uptoSeq = Infinity) {
  const c = newCounters()
  for (const e of events) { if (e.seq > uptoSeq) break; feed(c, e) }
  return c
}

function zero() { return { tool_calls: 0, tokens: 0, cost: 0, llm_calls: 0, errors: 0, duration_ms: 0 } }

/** Retroactively audit a recorded thread: which tool calls WOULD have been blocked. */
export function auditThread(ir, events, workspace, context = {}) {
  const out = []
  const c = newCounters()
  for (const e of events) {
    if (e.kind === 'tool.call') {
      const d = decide(ir, { tool: e.name, args: e.data?.arguments, context: { workspace, ...context }, now: e.ts }, c)
      if (d.wouldBe !== 'allow') out.push({ seq: e.seq, eventId: e.id, ts: e.ts, tool: e.name, ...d, decision: d.wouldBe })
    }
    feed(c, e)
  }
  return out
}

/** Does a condition only depend on who/where (not on tool arguments)? */
function identityOnly(c) {
  if (!c) return true
  if (c.op === 'and' || c.op === 'or' || c.op === 'not') return c.of.every(identityOnly)
  return /^(principal\.|env$|project$)/.test(c.field ?? '')
}

/**
 * Access matrix: for each tool × principal role, the decision that applies before
 * looking at arguments, plus the argument-dependent rules that could still apply.
 */
export function accessMatrix(ir, tools, roles, { env = 'production', project } = {}) {
  const cells = {}
  for (const tool of tools) {
    cells[tool] = {}
    for (const role of roles) {
      const ctx = { principal: { role: role.role, team: role.team }, env, project }
      let decision = 'allow'
      const reasons = [], conditional = []
      for (const r of ir.rules) {
        if (!toolMatches(r.tool, tool)) continue
        if (identityOnly(r.when)) {
          if (!evalCond(r.when, { tool, args: {}, context: ctx }, ir)) continue
          if (r.effect !== 'allow' && SEVERITY[r.effect] > SEVERITY[decision]) decision = r.effect
          if (r.effect !== 'allow') reasons.push(`${r.id}: ${r.reason}`)
        } else if (r.effect !== 'allow' && !r.tool.names.includes('*')) {
          // Evaluate the identity part; if it matches, the rule depends on arguments.
          const idParts = r.when.op === 'and' ? r.when.of.filter(identityOnly) : []
          if (idParts.every((p) => evalCond(p, { tool, args: {}, context: ctx }, ir))) conditional.push({ id: r.id, effect: r.effect, reason: r.reason })
        }
      }
      cells[tool][role.role] = { decision, reasons, conditional }
    }
  }
  const global = ir.rules.filter((r) => r.tool.names.includes('*') && r.effect !== 'allow').map((r) => ({ id: r.id, effect: r.effect, reason: r.reason }))
  return { tools, roles, cells, env, global }
}
