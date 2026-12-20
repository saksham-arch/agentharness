// Crash-Resilient Agents (feature 27).
// An operation ledger + checkpoints. Harnesses wrap every external side effect in
// begin(key) / complete(key, result). After a crash, the recovery plan tells the
// harness exactly which operations are done (reuse the recorded result), which
// were in flight (outcome unknown → reconcile), and which are still pending.

import fs from 'node:fs'
import path from 'node:path'

export class OpLedger {
  constructor(dir) {
    this.file = path.join(dir, 'ops.jsonl')
    this.ops = new Map() // `${threadId}\u0000${key}` → op
    try {
      for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
        if (!line) continue
        try { const op = JSON.parse(line); this.ops.set(`${op.threadId}\u0000${op.key}`, op) } catch {}
      }
    } catch {}
  }

  #write(op) { this.ops.set(`${op.threadId}\u0000${op.key}`, op); fs.appendFileSync(this.file, JSON.stringify(op) + '\n') }

  /** Returns {status:'new'} (go ahead) | {status:'completed', result} (skip, reuse) | {status:'in-flight'} (unknown outcome). */
  begin(threadId, { key, tool, args, seq }) {
    const prev = this.ops.get(`${threadId}\u0000${key}`)
    if (prev?.status === 'completed') return { status: 'completed', result: prev.result, completedAt: prev.completedAt, deduplicated: true }
    if (prev?.status === 'in-flight') return { status: 'in-flight', startedAt: prev.startedAt, attempts: prev.attempts }
    this.#write({ threadId, key, tool, args, seq, status: 'in-flight', startedAt: Date.now(), attempts: (prev?.attempts ?? 0) + 1 })
    return { status: 'new' }
  }

  complete(threadId, { key, result, error }) {
    const prev = this.ops.get(`${threadId}\u0000${key}`) ?? { threadId, key, startedAt: Date.now(), attempts: 1 }
    const op = { ...prev, status: error ? 'failed' : 'completed', result: result ?? null, error: error ?? null, completedAt: Date.now() }
    this.#write(op)
    return op
  }

  /** Mark an in-flight op's outcome after manual reconciliation. */
  resolve(threadId, key, outcome, result) {
    const prev = this.ops.get(`${threadId}\u0000${key}`)
    if (!prev) return null
    const op = { ...prev, status: outcome === 'done' ? 'completed' : 'failed', result: result ?? prev.result, reconciled: true, completedAt: Date.now() }
    this.#write(op)
    return op
  }

  forThread(threadId) { return [...this.ops.values()].filter((o) => o.threadId === threadId) }
}

/**
 * Build a recovery plan from the event log + op ledger.
 * Works even for harnesses that never used the ledger: tool.call events without
 * a matching tool.result after the last checkpoint are reported as in-flight.
 */
export function recoveryPlan({ thread, events, ops }) {
  const cps = events.filter((e) => e.kind === 'checkpoint')
  const last = cps.at(-1) ?? null
  const after = last ? events.filter((e) => e.seq > last.seq) : events
  const results = new Map(events.filter((e) => e.kind === 'tool.result').map((e) => [e.callId, e]))
  const calls = after.filter((e) => e.kind === 'tool.call')
  const completed = [], inFlight = [], failed = []
  for (const c of calls) {
    const r = results.get(c.callId)
    const item = { seq: c.seq, tool: c.name, callId: c.callId, key: c.attrs?.idempotencyKey ?? null, args: c.data?.arguments }
    if (!r) inFlight.push(item)
    else if (r.status === 'error') failed.push({ ...item, error: textPreview(r.data?.output) })
    else completed.push({ ...item, resultPreview: textPreview(r.data?.output) })
  }
  const ledger = { completed: ops.filter((o) => o.status === 'completed'), inFlight: ops.filter((o) => o.status === 'in-flight'), failed: ops.filter((o) => o.status === 'failed') }
  const pending = last?.data?.pendingActions ?? []
  const doneKeys = new Set([...ledger.completed.map((o) => o.key), ...completed.map((c) => c.key), ...inFlight.map((c) => c.key)].filter(Boolean))
  const pendingLeft = pending.filter((p) => !doneKeys.has(p.key))
  // The same idempotency key completing twice means a side effect was duplicated.
  const seenKeys = new Set()
  for (const c of completed) { if (c.key && seenKeys.has(c.key)) c.duplicate = true; if (c.key) seenKeys.add(c.key) }
  const duplicates = completed.filter((c) => c.duplicate)
  const crashed = thread.status === 'running' || events.at(-1)?.kind !== 'thread.end'
  const steps = []
  if (last) steps.push(`Restore state from checkpoint #${last.seq} (${new Date(last.ts).toISOString()}, turn ${last.turn ?? '?'}).`)
  else steps.push('No checkpoint recorded — restore from the start of the thread (replay recorded results from the tape).')
  if (completed.length + ledger.completed.length) steps.push(`Skip ${completed.length + ledger.completed.length} completed operation(s); inject their recorded results instead of re-executing.`)
  if (inFlight.length + ledger.inFlight.length) steps.push(`Reconcile ${inFlight.length + ledger.inFlight.length} in-flight operation(s) whose outcome is unknown before retrying (check the external system, then resolve via POST /api/ops/:thread/resolve).`)
  if (pendingLeft.length) steps.push(`Execute ${pendingLeft.length} pending action(s) recorded in the checkpoint.`)
  if (duplicates.length) steps.push(`WARNING: ${duplicates.length} operation(s) already executed twice (${duplicates.map((d) => d.key).join(', ')}) — compensate (refund/rollback) before resuming.`)
  if (failed.length) steps.push(`${failed.length} operation(s) failed after the checkpoint — safe to retry if idempotent.`)
  steps.push(`Resume the agent loop at turn ${last?.turn ?? events.findLast((e) => e.turn != null)?.turn ?? 1}.`)
  return { threadId: thread.id, crashed, checkpoint: last ? { seq: last.seq, ts: last.ts, turn: last.turn, state: last.data?.state ?? null } : null, checkpoints: cps.length, completed, inFlight, failed, duplicates, pending: pendingLeft, ledger, steps }
}

function textPreview(v) { const s = typeof v === 'string' ? v : JSON.stringify(v ?? ''); return s.length > 240 ? s.slice(0, 240) + '…' : s }
