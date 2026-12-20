// Universal event schema shared by every adapter, the server, the CLI and the SDKs.
// Every harness (DeepSeek Harness, Claude Code, Codex, LangGraph, custom loops...)
// is normalized into Threads that contain ordered Events.

import { randomUUID, createHash } from 'node:crypto'

export const EVENT_KINDS = [
  'thread.start', 'thread.end',
  'turn.start', 'turn.end',
  'step.start', 'step.end',
  'message.user', 'message.assistant', 'message.system',
  'llm.request', 'llm.response',
  'tool.call', 'tool.result',
  'subagent.spawn', 'subagent.result',
  'policy.decision', 'security.finding',
  'checkpoint', 'state.transition',
  'context.compaction', 'error', 'log', 'annotation', 'metric',
]

export const THREAD_STATUS = ['running', 'completed', 'failed', 'aborted', 'unknown']

const COST_PER_MTOK = {
  // Demo pricing (USD per million tokens) used when a harness does not report cost.
  default: { in: 1.0, out: 4.0 },
  'deepseek-chat': { in: 0.27, out: 1.1 },
  'deepseek-reasoner': { in: 0.55, out: 2.19 },
  'claude-opus-5-5': { in: 15, out: 75 },
  'claude-sonnet-5-5': { in: 3, out: 15 },
  'claude-haiku-5-5': { in: 0.8, out: 4 },
  'gpt-5.6-sol': { in: 1.25, out: 10 },
}

export function estimateCost(model, tokensIn = 0, tokensOut = 0) {
  const p = COST_PER_MTOK[model] ?? COST_PER_MTOK.default
  return +((tokensIn * p.in + tokensOut * p.out) / 1e6).toFixed(6)
}

export const newId = () => randomUUID()

export function hashOf(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : stableStringify(value)).digest('hex').slice(0, 16)
}

export function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`
}

/** Normalize a loosely-shaped thread record into the canonical form. */
export function normalizeThread(t = {}) {
  const now = Date.now()
  return {
    id: String(t.id ?? newId()),
    title: t.title ?? 'Untitled thread',
    source: t.source ?? 'sdk',
    harness: t.harness ?? t.source ?? 'custom',
    model: t.model ?? null,
    provider: t.provider ?? null,
    status: THREAD_STATUS.includes(t.status) ? t.status : 'running',
    parentId: t.parentId ?? null,
    depth: t.depth ?? 0,
    cwd: t.cwd ?? null,
    tags: Array.isArray(t.tags) ? t.tags : [],
    notes: t.notes ?? '',
    meta: t.meta ?? {},
    createdAt: t.createdAt ?? now,
    updatedAt: t.updatedAt ?? now,
  }
}

/** Normalize one event. Unknown kinds are kept as `log` with the original kind preserved. */
export function normalizeEvent(e = {}, threadId) {
  const kind = EVENT_KINDS.includes(e.kind) ? e.kind : 'log'
  const attrs = { ...(e.attrs ?? {}) }
  for (const key of ['tokensIn','tokensOut','costUsd']) {
    if (attrs[key] == null) continue
    const n=Number(attrs[key])
    if (!Number.isFinite(n) || n<0 || (key!=='costUsd' && !Number.isSafeInteger(n))) {
      delete attrs[key]
      attrs.invalidUsage=true
    } else attrs[key]=n
  }
  if (attrs.costUsd == null && (attrs.tokensIn || attrs.tokensOut)) {
    attrs.costUsd = estimateCost(attrs.model, attrs.tokensIn, attrs.tokensOut)
    attrs.costEstimated = true
  }
  return {
    id: String(e.id ?? newId()),
    threadId: String(e.threadId ?? threadId),
    seq: e.seq ?? null,
    ts: Number(e.ts ?? Date.now()),
    kind,
    rawKind: e.rawKind ?? (kind === e.kind ? undefined : e.kind),
    turn: e.turn ?? null,
    step: e.step ?? null,
    name: e.name ?? null,
    callId: e.callId ?? null,
    parentId: e.parentId ?? null,
    status: e.status ?? 'ok',
    durationMs: e.durationMs ?? null,
    attrs,
    data: e.data ?? null,
  }
}

/** Short text preview of an event payload for list views and scanners. */
export function textOf(value, max = 100000) {
  if (value == null) return ''
  if (typeof value === 'string') return value.slice(0, max)
  try { return JSON.stringify(value).slice(0, max) } catch { return String(value).slice(0, max) }
}
