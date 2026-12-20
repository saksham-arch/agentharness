// Durable store: one JSONL file per thread + a threads index. Everything is also
// held in memory so queries, diagnosis and 3D graph builds are instant.
// Writes are append-only, so a crash never corrupts previously recorded events.

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { EventEmitter } from 'node:events'
import { normalizeEvent, normalizeThread } from './schema.mjs'

export function defaultDataDir() {
  return process.env.AHO_DATA_DIR ?? path.join(os.homedir(), '.aho')
}

export class Store extends EventEmitter {
  constructor(dir = defaultDataDir()) {
    super()
    this.setMaxListeners(0)
    this.dir = dir
    this.threads = new Map()
    this.events = new Map()
    this.statsCache = new Map()
    this.on('change', e => this.statsCache.delete(e.threadId ?? e.thread?.id ?? e.id))
    fs.mkdirSync(path.join(dir, 'events'), { recursive: true })
    this.#load()
  }

  #indexPath() { return path.join(this.dir, 'threads.json') }
  #eventsPath(id) { return path.join(this.dir, 'events', `${encodeURIComponent(id)}.jsonl`) }

  #load() {
    try {
      for (const t of JSON.parse(fs.readFileSync(this.#indexPath(), 'utf8'))) this.threads.set(t.id, t)
    } catch {}
    for (const id of this.threads.keys()) {
      const list = []
      try {
        for (const line of fs.readFileSync(this.#eventsPath(id), 'utf8').split('\n')) {
          if (!line) continue
          try { list.push(JSON.parse(line)) } catch { /* torn tail write after a crash: skip */ }
        }
      } catch {}
      this.events.set(id, list)
    }
  }

  #saveIndex() {
    const tmp = this.#indexPath() + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify([...this.threads.values()]))
    fs.renameSync(tmp, this.#indexPath())
  }

  upsertThread(input) {
    const existing = input.id ? this.threads.get(String(input.id)) : null
    const t = existing ? { ...existing, ...stripUndefined(input), id: existing.id, updatedAt: input.updatedAt ?? Date.now() } : normalizeThread(input)
    this.threads.set(t.id, t)
    if (!this.events.has(t.id)) this.events.set(t.id, [])
    this.#saveIndex()
    this.emit('change', { type: existing ? 'thread.updated' : 'thread.created', thread: t })
    return t
  }

  patchThread(id, patch) {
    const t = this.threads.get(id)
    if (!t) return null
    const next = { ...t, ...stripUndefined(patch), id, updatedAt: Date.now() }
    if (patch.addTags) next.tags = [...new Set([...(t.tags ?? []), ...patch.addTags])]
    if (patch.removeTags) next.tags = (next.tags ?? []).filter((x) => !patch.removeTags.includes(x))
    if (patch.meta) next.meta = { ...t.meta, ...patch.meta }
    delete next.addTags; delete next.removeTags
    this.threads.set(id, next)
    this.#saveIndex()
    this.emit('change', { type: 'thread.updated', thread: next })
    return next
  }

  deleteThread(id) {
    if (!this.threads.delete(id)) return false
    this.events.delete(id)
    try { fs.rmSync(this.#eventsPath(id)) } catch {}
    this.#saveIndex()
    this.emit('change', { type: 'thread.deleted', id })
    return true
  }

  /** Append events. Assigns seq numbers when absent and keeps thread status/updatedAt current. */
  appendEvents(threadId, rawEvents, { threadDefaults } = {}) {
    if (!this.threads.has(threadId)) this.upsertThread({ id: threadId, ...(threadDefaults ?? {}) })
    const list = this.events.get(threadId)
    let nextSeq = list.length ? (list.at(-1).seq ?? list.length - 1) + 1 : 0
    const out = []
    const seenIds = new Set(list.map(e => e.id))
    for (const raw of rawEvents) {
      if (raw.id && seenIds.has(String(raw.id))) continue
      const e = normalizeEvent(raw, threadId)
      seenIds.add(e.id)
      if (e.seq == null) e.seq = nextSeq
      nextSeq = Math.max(nextSeq, e.seq + 1)
      list.push(e)
      out.push(e)
    }
    if (!out.length) return out
    fs.appendFileSync(this.#eventsPath(threadId), out.map((e) => JSON.stringify(e)).join('\n') + '\n')
    const t = this.threads.get(threadId)
    const last = out.at(-1)
    const patch = { updatedAt: Math.max(t.updatedAt ?? 0, last.ts) }
    if (last.kind === 'thread.end') patch.status = last.status === 'error' ? 'failed' : (last.data?.status ?? 'completed')
    this.threads.set(threadId, { ...t, ...patch })
    this.#saveIndex()
    this.emit('change', { type: 'events.appended', threadId, events: out })
    return out
  }

  /** Replace a thread's events entirely (used by re-imports so imports are idempotent). */
  replaceEvents(threadId, rawEvents) {
    const list = rawEvents.map((r, i) => { const e = normalizeEvent(r, threadId); if (e.seq == null) e.seq = i; return e })
    this.events.set(threadId, list)
    fs.writeFileSync(this.#eventsPath(threadId), list.map((e) => JSON.stringify(e)).join('\n') + (list.length ? '\n' : ''))
    this.emit('change', { type: 'events.replaced', threadId, count: list.length })
    return list
  }

  getThread(id) { return this.threads.get(id) ?? null }
  getEvents(id) { return this.events.get(id) ?? [] }

  listThreads({ q, source, status, tag, limit = 500 } = {}) {
    let list = [...this.threads.values()]
    if (source) list = list.filter((t) => t.source === source)
    if (status) list = list.filter((t) => t.status === status)
    if (tag) list = list.filter((t) => t.tags?.includes(tag))
    if (q) {
      const s = q.toLowerCase()
      list = list.filter((t) => `${t.title} ${t.id} ${t.harness} ${t.model} ${(t.tags ?? []).join(' ')}`.toLowerCase().includes(s))
    }
    return list.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit).map((t) => ({ ...t, stats: this.stats(t.id) }))
  }

  stats(id) {
    if (this.statsCache.has(id)) return this.statsCache.get(id)
    const ev = this.getEvents(id)
    const s = { events: ev.length, turns: 0, steps: 0, toolCalls: 0, toolErrors: 0, llmCalls: 0, errors: 0, tokensIn: 0, tokensOut: 0, costUsd: 0, policyBlocks: 0, securityFindings: 0, checkpoints: 0, durationMs: 0 }
    let first=Infinity,last=-Infinity
    for (const e of ev) {
      if(Number.isFinite(e.ts)){first=Math.min(first,e.ts);last=Math.max(last,e.ts)}
      if (e.kind === 'turn.start') s.turns++
      else if (e.kind === 'step.start') s.steps++
      else if (e.kind === 'tool.call') s.toolCalls++
      else if (e.kind === 'tool.result' && e.status === 'error') s.toolErrors++
      else if (e.kind === 'llm.response') s.llmCalls++
      else if (e.kind === 'error') s.errors++
      else if (e.kind === 'policy.decision' && e.data?.decision === 'deny') s.policyBlocks++
      else if (e.kind === 'security.finding') s.securityFindings++
      else if (e.kind === 'checkpoint') s.checkpoints++
      s.tokensIn += Number(e.attrs?.tokensIn) || 0
      s.tokensOut += Number(e.attrs?.tokensOut) || 0
      s.costUsd += Number(e.attrs?.costUsd) || 0
    }
    if (last >= first) s.durationMs = last - first
    s.costUsd = +s.costUsd.toFixed(4)
    this.statsCache.set(id, s)
    return s
  }
}

function stripUndefined(o) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))
}
