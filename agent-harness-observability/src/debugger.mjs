import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { stableStringify } from './schema.mjs'

const digest = value => createHash('sha256').update(stableStringify(value)).digest('hex')
const reject = message => { throw Object.assign(new Error(message), { status: 400 }) }
export class Debugger {
  constructor(core) {
    this.core = core; this.file = path.join(core.dir, 'debugger.json')
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { this.data = { runs: {}, projects: [], identities: [] } }
  }
  save() { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data)); fs.renameSync(this.file + '.tmp', this.file) }
  run(id) {
    if (!this.core.store.getThread(id)) throw Object.assign(new Error('Run not found'), { status: 404 })
    if (!Object.hasOwn(this.data.runs, id)) Object.defineProperty(this.data.runs, id, { value: undefined, enumerable: true, writable: true, configurable: true })
    return this.data.runs[id] ??= { breakOnError: false, tools: [], paused: false, stopped: false, permits: {}, evidence: [] }
  }
  observe(id, events) {
    const r = this.data.runs[id]; if (!r?.breakOnError) return
    const error = events.find(e => e.status === 'error' || e.kind === 'error')
    if (error) { r.paused = true; r.hit = { seq: error.seq, tool: error.name, reason: 'error', at: Date.now() }; r.permits = {}; this.save() }
  }
  view(id) {
    const r = this.run(id), events = this.core.store.getEvents(id), bySeq = new Map(events.map(e => [e.seq, e]))
    return { ...r, permits: undefined, cooperative: true, evidence: r.evidence.map(e => ({ ...e, status: digest(bySeq.get(e.seq) ?? null) === e.eventHash ? 'recorded' : 'stale' })) }
  }
  control(id, b = {}) {
    const r = this.run(id)
    if (b.breakOnError != null) r.breakOnError = !!b.breakOnError
    if (b.tools != null) { if (!Array.isArray(b.tools) || b.tools.length > 50 || b.tools.some(t => typeof t !== 'string' || t.length > 200)) reject('Invalid tool breakpoints'); r.tools = b.tools }
    if (b.action && !['pause','resume','step','stop'].includes(b.action)) reject('Invalid debugger action')
    if (b.action) {
      r.paused = b.action !== 'resume'; r.stopped = b.action === 'stop'; r.step = b.action === 'step'; r.permits = {}
      if (r.hit?.callId && ['resume','step'].includes(b.action)) r.skipCall = r.hit.callId
    }
    this.save(); return this.view(id)
  }
  checkpoint(id, { tool, callId } = {}) {
    if (typeof callId !== 'string' || !callId || callId.length > 200 || typeof tool !== 'string') reject('tool and callId required')
    const r = this.run(id)
    r.connectedAt = Date.now()
    if (r.stopped) { this.save(); return { action: 'stop' } }
    if (Object.hasOwn(r.permits,callId)) { this.save(); return { action: 'continue' } }
    if (r.tools.includes(tool) && r.skipCall !== callId && !r.step) {
      r.paused = true; r.hit = { tool, callId, reason: 'tool', at: Date.now() }
    }
    if (r.paused && !r.step) { this.save(); return { action: 'pause', hit: r.hit } }
    Object.defineProperty(r.permits,callId,{value:Date.now(),enumerable:true,writable:true,configurable:true}); r.skipCall = null
    const entries = Object.entries(r.permits).slice(-200); r.permits = Object.fromEntries(entries)
    if (r.step) { r.step = false; r.paused = true; r.hit = { tool, callId, reason: 'step', at: Date.now() } }
    this.save(); return { action: 'continue' }
  }
  evidence(id, b = {}) {
    const r = this.run(id), events = this.core.store.getEvents(id), e = events.find(e => e.seq === Number(b.seq))
    if (!e || !['commit','artifact','test'].includes(b.kind)) reject('Evidence kind and recorded event required')
    const value = String(b.value ?? '').trim(), text = JSON.stringify(e.data ?? {})
    if (value.length < 3 || value.length > 1000 || !text.includes(value)) reject('Evidence must occur in the selected event')
    if (b.kind === 'commit' && !/^[a-f\d]{7,64}$/i.test(value)) reject('Commit hash required')
    if (b.kind === 'test' && (e.kind !== 'tool.result' || e.status === 'error')) reject('A successful test result event is required')
    const item = { id: randomUUID(), kind: b.kind, value, seq: e.seq, eventHash: digest(e), at: Date.now(), provenance: 'transcript', claim: String(b.claim ?? '').slice(0, 500) }
    r.evidence.push(item); this.save(); return this.view(id)
  }
  registry(b) {
    if (!b) return { projects: this.data.projects, identities: this.data.identities }
    if (!['projects','identities'].includes(b.type)) reject('Invalid registry type')
    const name = String(b.name ?? '').trim(), aliases = b.aliases ?? []
    if (!name || name.length > 200 || !Array.isArray(aliases) || aliases.some(a => typeof a !== 'string' || a.length > 500)) reject('Invalid name or aliases')
    const list = this.data[b.type], id = b.id ?? randomUUID()
    if (list.some(x => x.id !== id && (x.name === name || x.aliases.some(a => aliases.includes(a))))) reject('Name or alias already assigned')
    const item = { id, name, aliases: [...new Set(aliases)] }
    const index = list.findIndex(x => x.id === id); if (index < 0) list.push(item); else list[index] = item
    this.save();
    for (const t of this.core.store.threads.values()) { if (b.type === 'projects' && t.meta?.projectId === id) this.core.store.patchThread(t.id, {meta:{project:name}}); if (b.type === 'identities' && t.meta?.identityId === id) this.core.store.patchThread(t.id, {meta:{principal:{...t.meta.principal,name}}}) }
    return item
  }
  resolve(thread) {
    const meta = {...thread.meta}, original = {project:meta.project,principal:meta.principal,cwd:thread.cwd}
    const project = this.data.projects.find(p => p.id === meta.projectId || p.aliases.includes(meta.project) || p.aliases.includes(thread.cwd))
    const identity = this.data.identities.find(p => p.id === meta.identityId || p.aliases.includes(meta.principal?.id) || p.aliases.includes(meta.principal?.name))
    if (project) { meta.projectId = project.id; meta.project = project.name }
    if (identity) { meta.identityId = identity.id; meta.principal = {...meta.principal,id:identity.id,name:identity.name} }
    if ((project || identity) && !meta.attribution) meta.attribution = {source:'registered-alias',at:Date.now(),original}
    return {...thread,meta}
  }
  applyAliases() {
    let assigned = 0
    for (const t of this.core.store.threads.values()) { const resolved = this.resolve(t); if (JSON.stringify(resolved.meta) !== JSON.stringify(t.meta)) { this.core.store.patchThread(t.id,{meta:resolved.meta}); assigned++ } }
    return {assigned}
  }
  assign(id, b) {
    this.run(id)
    const project = this.data.projects.find(p => p.id === b.projectId), identity = this.data.identities.find(p => p.id === b.identityId)
    if ((b.projectId && !project) || (b.identityId && !identity)) reject('Unknown canonical identity or project')
    const t = this.core.store.getThread(id), meta = { ...t.meta }
    if (b.projectId !== undefined) { meta.projectId = project?.id ?? null; meta.project = project?.name ?? null }
    if (b.identityId !== undefined) { meta.identityId = identity?.id ?? null; meta.principal = identity ? { id: identity.id, name: identity.name } : null }
    meta.attribution = { source: 'manual', at: Date.now(), original: meta.attribution?.original ?? { project: t.meta?.project, principal: t.meta?.principal, cwd: t.cwd } }
    return this.core.store.patchThread(id, { meta })
  }
}
