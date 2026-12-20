// Tool and skill registry: versioned definitions, test cases, test runs, release channels and review.
// One pipeline for every change: draft → static checks → tests → eval channel → compare live → review → production.
// Agents receive definitions through /api/registry/bundle (SDK and MCP gateway) and stamp the version they used on
// each tool call (attrs.assetVersions), which is what makes per-version comparison possible.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { staticChecks, parseArgs, NAME_RE } from './checks.mjs'
import { runTests } from './testing.mjs'
import { chainDefinition, decisionPoints, failureKind, validArgs } from '../optimize/chain.mjs'
import { stateAt } from '../replay/replay.mjs'
import { outcomeOf } from '../ops/ops.mjs'

const err = (message, status = 400) => Object.assign(new Error(message), { status })
const stable = (v) => JSON.stringify(v, Object.keys(v ?? {}).sort())
const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 12)
const who = (actor) => ({ id: actor?.id ?? 'system', name: actor?.name ?? 'System' })
const CHANNELS = ['eval', 'production']
const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }

export class Registry {
  constructor(core) {
    this.core = core
    this.file = path.join(core.dir, 'registry.json')
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { this.data = { assets: [], tests: [], runs: [], settings: { requireReview: true } } }
    this.data.settings ??= { requireReview: true }
  }
  save() { fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data)); fs.renameSync(this.file + '.tmp', this.file) }
  audit(actor, action, asset, details) { this.core.ws.audit.append(actor, action, `${asset.kind}:${asset.project ?? '*'}/${asset.name}`, details) }

  // ---------------------------------------------------------------- reads
  asset(id) { return this.data.assets.find((a) => a.id === id) ?? null }
  need(id) { const a = this.asset(id); if (!a) throw err('Tool or skill not found', 404); return a }
  version(a, v) { const x = a.versions.find((x) => x.version === Number(v)); if (!x) throw err(`Version ${v} not found`, 404); return x }
  runsOf(a) { return this.core.store.listThreads({ limit: Infinity }).filter((t) => !a.project || t.meta?.project === a.project) }
  names(a) { return new Set([a.name, ...(a.observedAs ?? [])]) }

  /** Recorded calls of this asset: tool calls by name, or skill loads by skill name. */
  calls(a, { limit = 400 } = {}) {
    const names = this.names(a), out = []
    for (const t of this.runsOf(a)) {
      const ev = this.core.store.getEvents(t.id)
      const res = new Map(ev.filter((e) => e.kind === 'tool.result' && e.callId).map((e) => [e.callId, e]))
      for (const c of ev) {
        if (c.kind !== 'tool.call') continue
        const args = parseArgs(c.data?.arguments)
        const hit = a.kind === 'tool' ? names.has(c.name) : /^(skill|Skill|load_skill|skill_load|use_skill)$/.test(c.name ?? '') && names.has(args?.name ?? args?.skill ?? args?.command)
        if (!hit) continue
        const r = res.get(c.callId)
        out.push({ runId: t.id, seq: c.seq, ts: c.ts, args, ok: r ? r.status !== 'error' : null, kind: r?.status === 'error' ? failureKind(r.data?.output) : null, durationMs: r?.durationMs ?? null, resultChars: r ? String(r.data?.output ?? '').length : 0, version: c.attrs?.assetVersions?.[a.name] ?? null, thread: t })
        if (out.length >= limit) return out
      }
    }
    return out
  }

  summary(a) {
    const latest = a.versions.at(-1)
    const lastRun = this.data.runs.filter((r) => r.asset === a.id).at(-1)
    return { id: a.id, kind: a.kind, name: a.name, project: a.project, owner: a.owner, tags: a.tags ?? [], createdAt: a.createdAt, channels: a.channels, latest: latest && { version: latest.version, status: statusOf(a, latest), at: latest.at, by: latest.by }, versions: a.versions.length, tests: this.data.tests.filter((t) => t.asset === a.id).length, lastTest: lastRun && { version: lastRun.version, at: lastRun.at, mode: lastRun.mode, summary: lastRun.summary }, pendingReview: a.versions.some((v) => v.review?.status === 'pending') }
  }
  list({ project, kind } = {}) { return this.data.assets.filter((a) => (!project || a.project === project) && (!kind || a.kind === kind)).map((a) => this.summary(a)) }
  detail(id) {
    const a = this.need(id)
    return { ...this.summary(a), observedAs: a.observedAs ?? [], history: a.history ?? [], versions: a.versions.map((v) => ({ ...v, status: statusOf(a, v) })), tests: this.data.tests.filter((t) => t.asset === a.id), runs: this.data.runs.filter((r) => r.asset === a.id).slice(-20).reverse() }
  }
  siblings(a) { return this.data.assets.filter((x) => x.id !== a.id && x.project === a.project).map((x) => ({ name: x.name, kind: x.kind, def: (x.versions.find((v) => v.version === x.channels.production) ?? x.versions.at(-1))?.def })) }

  // ---------------------------------------------------------------- writes
  create(actor, b = {}) {
    const kind = b.kind === 'skill' ? 'skill' : b.kind === 'tool' ? 'tool' : null
    if (!kind) throw err('kind must be tool or skill')
    const name = String(b.name ?? '').trim()
    if (!NAME_RE.test(name)) throw err('Name must start with a letter and use letters, digits, _ or - (at most 64 characters)')
    const project = b.project ? String(b.project).slice(0, 200) : null
    if (this.data.assets.some((a) => a.kind === kind && a.name === name && a.project === project)) throw err(`A ${kind} called ${name} already exists in ${project ?? 'this workspace'}`, 409)
    const id = `${kind}_${createHash('sha1').update(`${project}:${kind}:${name}`).digest('hex').slice(0, 10)}`
    const a = { id, kind, name, project, owner: who(actor), createdAt: Date.now(), tags: Array.isArray(b.tags) ? b.tags.slice(0, 20).map(String) : [], observedAs: Array.isArray(b.observedAs) ? b.observedAs.map(String) : [], channels: { eval: null, production: null }, history: [], versions: [] }
    let def = b.def
    if (!def && b.adopt) def = this.observedDef(a)
    this.data.assets.push(a)
    this.addVersionRaw(a, actor, normalize(kind, def ?? {}), b.note ?? (b.adopt ? 'Adopted from recorded runs' : 'First draft'), b.source ?? (b.adopt ? { type: 'observed' } : { type: 'manual' }))
    if (b.adopt) { a.versions[0].observed = true; a.channels.production = 1; a.history.push({ at: Date.now(), by: who(actor), action: 'adopted', channel: 'production', version: 1 }) }
    this.save(); this.audit(actor, 'registry.created', a, { kind, version: 1, adopted: !!b.adopt })
    return this.detail(a.id)
  }
  /** The definition recorded runs declared for this tool, or a stub for a skill. */
  observedDef(a) {
    if (a.kind === 'skill') return { description: '', body: '' }
    const runs = this.runsOf(a).filter((t) => t.meta?.env === 'production' || !t.meta?.env)
    const def = chainDefinition(runs.length ? runs : this.runsOf(a), (id) => this.core.store.getEvents(id))
    const t = def.tools.find((x) => this.names(a).has(x.name))
    return t ? { description: t.description, parameters: t.parameters } : { description: '', parameters: { type: 'object', properties: {} } }
  }
  addVersionRaw(a, actor, def, note, source) {
    const parent = a.versions.at(-1)
    const v = { version: (parent?.version ?? 0) + 1, def, hash: digest(def), parent: parent?.version ?? null, by: who(actor), at: Date.now(), note: String(note ?? '').slice(0, 500), source: source ?? { type: 'manual' } }
    a.versions.push(v)
    return v
  }
  addVersion(actor, id, b = {}) {
    const a = this.need(id)
    const def = normalize(a.kind, b.def ?? {})
    const latest = a.versions.at(-1)
    if (latest && latest.hash === digest(def)) throw err('Nothing changed from the latest version', 409)
    const v = this.addVersionRaw(a, actor, def, b.note, b.source)
    this.save(); this.audit(actor, 'registry.version', a, { version: v.version, note: v.note })
    return { ...v, status: statusOf(a, v), checks: this.check(id, v.version) }
  }
  /** Checks a saved version, or an unsaved definition. Breaking changes are measured against what agents use now. */
  check(id, v, defOverride) {
    const a = this.need(id), x = defOverride ? null : this.version(a, v)
    const def = defOverride ? normalize(a.kind, defOverride) : x.def
    const live = a.versions.find((p) => p.version === a.channels.production)
    const against = live && live.version !== x?.version ? live : a.versions.find((p) => p.version === x?.parent) ?? (defOverride ? a.versions.at(-1) : null)
    const titles = new Map()
    const out = staticChecks(a, def, { parent: against?.def, parentVersion: against?.version, siblings: this.siblings(a), calls: a.kind === 'tool' ? this.calls(a) : [] })
    for (const c of out.checks) for (const r of c.refs ?? []) r.title = titles.get(r.runId) ?? titles.set(r.runId, this.core.store.getThread(r.runId)?.title ?? r.runId).get(r.runId)
    return out
  }
  addTest(actor, id, b = {}) {
    const a = this.need(id)
    const title = String(b.title ?? '').trim().slice(0, 200)
    if (!title) throw err('A test needs a title')
    const t = { id: `case_${randomUUID().slice(0, 8)}`, asset: a.id, title, prompt: String(b.prompt ?? '').slice(0, 8000), context: b.context ? String(b.context).slice(0, 8000) : undefined, expect: sanitizeExpect(b.expect), source: b.source?.runId ? { type: 'recorded', runId: String(b.source.runId), seq: Number(b.source.seq) } : { type: 'manual' }, by: who(actor), at: Date.now() }
    this.data.tests.push(t); this.save(); this.audit(actor, 'registry.test.added', a, { test: t.id })
    return t
  }
  /** A recorded decision point becomes a test case: the user's request, and the call the agent should make. */
  testFromRecording(actor, id, { runId, seq, title } = {}) {
    const a = this.need(id)
    const ev = this.core.store.getEvents(runId)
    const call = ev.find((e) => e.seq === Number(seq) && e.kind === 'tool.call') ?? ev.find((e) => e.kind === 'tool.call' && e.callId === ev.find((x) => x.seq === Number(seq))?.callId)
    if (!call) throw err('That event is not a recorded tool call', 404)
    const st = stateAt(ev, call.seq - 1)
    const prompt = st.messages.filter((m) => m.role === 'user').map((m) => m.text).join('\n\n') || 'Continue the task.'
    const args = parseArgs(call.data?.arguments)
    const res = ev.find((e) => e.kind === 'tool.result' && e.callId === call.callId)
    const failed = res?.status === 'error'
    const expect = a.kind === 'skill' ? { skillLoaded: a.name } : failed ? { tool: a.name } : { tool: a.name, args: args && typeof args === 'object' ? args : undefined }
    return this.addTest(actor, id, { title: title ?? `${failed ? 'Failed' : 'Recorded'} call in ${this.core.store.getThread(runId)?.title ?? runId} #${call.seq}`, prompt, expect, source: { runId, seq: call.seq } })
  }
  removeTest(actor, id, caseId) {
    const a = this.need(id), i = this.data.tests.findIndex((t) => t.asset === a.id && t.id === caseId)
    if (i < 0) throw err('Test not found', 404)
    this.data.tests.splice(i, 1); this.save(); this.audit(actor, 'registry.test.removed', a, { test: caseId })
    return { removed: caseId }
  }
  async test(actor, id, v, { recorded = true } = {}) {
    const a = this.need(id), x = this.version(a, v)
    const base = a.versions.find((p) => p.version === (a.channels.production && a.channels.production !== x.version ? a.channels.production : x.parent))
    const cases = this.data.tests.filter((t) => t.asset === a.id)
    let points = []
    if (recorded && a.kind === 'tool') {
      // Failures first: they are where a new definition can make a difference.
      const runs = this.runsOf(a), names = this.names(a)
      for (const n of names) { const p = decisionPoints(runs, (rid) => this.core.store.getEvents(rid), n, 40); points.push(...p.train, ...p.heldout) }
      points = [...points.filter((x) => x.ok === false).slice(0, 8), ...points.filter((x) => x.ok !== false).slice(0, 8)]
    } else if (recorded) {
      points = this.calls(a, { limit: 8 }).map((c) => ({ runId: c.runId, seq: c.seq, user: stateAt(this.core.store.getEvents(c.runId), c.seq - 1).messages.filter((m) => m.role === 'user').map((m) => m.text).join('\n\n'), args: c.args, ok: c.ok, kind: c.kind }))
    }
    const apiKey = process.env.ANTHROPIC_API_KEY ?? null
    const out = await runTests({ asset: a, candidate: x.def, baseline: base?.def ?? null, cases, recorded: points, siblings: this.siblings(a), apiKey, model: apiKey ? process.env.AHO_JUDGE_MODEL ?? 'claude-haiku-5-5' : null })
    const run = { id: `trun_${randomUUID().slice(0, 8)}`, asset: a.id, version: x.version, baselineVersion: base?.version ?? null, at: Date.now(), by: who(actor), ...out }
    this.data.runs.push(run)
    this.data.runs = this.data.runs.slice(-500)
    this.save(); this.audit(actor, 'registry.tested', a, { version: x.version, mode: run.mode, verdict: run.summary.verdict })
    return run
  }

  // ---------------------------------------------------------------- release
  requestReview(actor, id, v, note) {
    const a = this.need(id), x = this.version(a, v)
    if (x.review?.status === 'pending') throw err('A review is already pending for this version', 409)
    x.review = { status: 'pending', requestedBy: who(actor), requestedAt: Date.now(), note: String(note ?? '').slice(0, 500) }
    this.save(); this.audit(actor, 'registry.review.requested', a, { version: x.version })
    return x.review
  }
  decideReview(actor, id, v, decision, reason) {
    const a = this.need(id), x = this.version(a, v)
    if (x.review?.status !== 'pending') throw err('No pending review for this version', 409)
    if (x.by.id === actor.id || x.review.requestedBy.id === actor.id) throw err('Someone other than the author must review this version', 403)
    x.review = { ...x.review, status: decision === 'approve' ? 'approved' : 'rejected', decidedBy: who(actor), decidedAt: Date.now(), reason: String(reason ?? '').slice(0, 500) }
    this.save(); this.audit(actor, `registry.review.${x.review.status}`, a, { version: x.version, reason: x.review.reason })
    return x.review
  }
  setChannel(actor, id, { channel, version, rollback = false } = {}) {
    const a = this.need(id)
    if (!CHANNELS.includes(channel)) throw err('channel must be eval or production')
    let x
    if (rollback) {
      const prior = [...(a.history ?? [])].reverse().find((h) => h.channel === channel && h.version !== a.channels[channel] && h.action !== 'rollback')
      if (!prior) throw err(`Nothing earlier on ${channel} to roll back to`, 409)
      x = this.version(a, prior.version)
    } else x = this.version(a, version)
    const checks = this.check(a.id, x.version)
    if (checks.level === 'fail' && !rollback) throw err('This version fails its static checks. Fix them before releasing it', 409)
    if (channel === 'production' && !rollback && this.data.settings.requireReview && x.review?.status !== 'approved' && !x.observed) throw err('Production needs an approved review. Request one first', 409)
    const from = a.channels[channel]
    a.channels[channel] = x.version
    a.history.push({ at: Date.now(), by: who(actor), action: rollback ? 'rollback' : 'release', channel, version: x.version, from })
    this.save(); this.audit(actor, rollback ? 'registry.rolled_back' : 'registry.released', a, { channel, version: x.version, from })
    return this.detail(a.id)
  }
  setSettings(actor, b = {}) {
    if (b.requireReview != null) this.data.settings.requireReview = !!b.requireReview
    this.save(); this.core.ws.audit.append(actor, 'registry.settings', 'registry', this.data.settings)
    return this.data.settings
  }

  /** What an agent should load: each asset's definition on a channel. Production is the fallback for eval. */
  bundle({ project, channel = 'production' } = {}) {
    const tools = {}, skills = {}
    for (const a of this.data.assets) {
      if (project && a.project && a.project !== project) continue
      const v = a.channels[channel] ?? a.channels.production
      const x = v && a.versions.find((y) => y.version === v)
      if (!x) continue
      const entry = { assetId: a.id, version: x.version, hash: x.hash, ...x.def }
      if (a.kind === 'tool') tools[a.name] = entry; else skills[a.name] = entry
    }
    return { project: project ?? null, channel, generatedAt: Date.now(), tools, skills }
  }

  // ---------------------------------------------------------------- compare
  /** Live behaviour per version from calls stamped with attrs.assetVersions. Unstamped calls are "before registry". */
  compare(id) {
    const a = this.need(id)
    const calls = this.calls(a, { limit: Infinity })
    const groups = new Map()
    const outcomes = new Map()
    for (const c of calls) {
      const key = c.version ?? 'unversioned'
      const g = groups.get(key) ?? groups.set(key, { version: key, calls: 0, failed: 0, kinds: {}, invalid: 0, retries: 0, durations: [], resultChars: 0, runs: new Set(), firstAt: c.ts, lastAt: c.ts }).get(key)
      g.calls++; g.runs.add(c.runId); g.firstAt = Math.min(g.firstAt, c.ts ?? g.firstAt); g.lastAt = Math.max(g.lastAt, c.ts ?? g.lastAt)
      if (c.ok === false) { g.failed++; g.kinds[c.kind ?? 'other'] = (g.kinds[c.kind ?? 'other'] ?? 0) + 1 }
      const def = typeof key === 'number' ? a.versions.find((v) => v.version === key)?.def : null
      if (a.kind === 'tool' && def?.parameters && c.args && typeof c.args === 'object' && !validArgs(def.parameters, c.args)) g.invalid++
      if (c.durationMs != null) g.durations.push(c.durationMs)
      g.resultChars += c.resultChars
      if (!outcomes.has(c.runId)) outcomes.set(c.runId, outcomeOf(c.thread, null))
    }
    // Identical retry: the next call in the same run repeats the arguments after a failure.
    const byRun = new Map(); for (const c of calls) (byRun.get(c.runId) ?? byRun.set(c.runId, []).get(c.runId)).push(c)
    for (const list of byRun.values()) for (let i = 1; i < list.length; i++) if (list[i - 1].ok === false && JSON.stringify(list[i - 1].args) === JSON.stringify(list[i].args)) groups.get(list[i].version ?? 'unversioned').retries++
    const rows = [...groups.values()].map((g) => {
      const runs = [...g.runs], ok = runs.filter((r) => outcomes.get(r) === 'succeeded').length
      return { version: g.version, calls: g.calls, runs: runs.length, failRate: g.calls ? g.failed / g.calls : null, failed: g.failed, kinds: g.kinds, invalidRate: g.calls ? g.invalid / g.calls : null, retries: g.retries, p50: pct(g.durations, 0.5), p95: pct(g.durations, 0.95), avgResultChars: g.calls ? Math.round(g.resultChars / g.calls) : null, runSuccess: runs.length ? ok / runs.length : null, firstAt: g.firstAt, lastAt: g.lastAt, enough: g.calls >= 30 }
    }).sort((x, y) => (x.version === 'unversioned' ? -1 : y.version === 'unversioned' ? 1 : x.version - y.version))
    return { asset: a.id, name: a.name, rows, note: 'From recorded calls. Versions come from attrs.assetVersions, stamped by the SDK or MCP gateway when they load the bundle. Fewer than 30 calls is too few to read much into.' }
  }

  // ---------------------------------------------------------------- what-if
  /** Re-ask the model at a recorded tool call with a different definition. Without a key, only the static answer. */
  async whatIf(threadId, { seq, assetId, version, def } = {}) {
    const t = this.core.store.getThread(threadId); if (!t) throw err('Run not found', 404)
    const ev = this.core.store.getEvents(threadId)
    const at = ev.find((e) => e.seq === Number(seq))
    const call = at?.kind === 'tool.call' ? at : at?.callId ? ev.find((e) => e.kind === 'tool.call' && e.callId === at.callId) : null
    if (!call) throw err('Pick a tool call to test against', 400)
    const a = assetId ? this.need(assetId) : this.data.assets.find((x) => x.kind === 'tool' && this.names(x).has(call.name) && (!x.project || x.project === t.meta?.project))
    const candidate = def ? normalize('tool', def) : a ? (version ? this.version(a, version).def : a.versions.at(-1).def) : null
    if (!candidate) throw err(`No registered definition for ${call.name}. Create or adopt it in Tools and skills first`, 404)
    const res = ev.find((e) => e.kind === 'tool.result' && e.callId === call.callId)
    const args = parseArgs(call.data?.arguments)
    const recorded = { tool: call.name, args, ok: res ? res.status !== 'error' : null, kind: res?.status === 'error' ? failureKind(res.data?.output) : null, output: String(res?.data?.output ?? '').slice(0, 600), seq: call.seq }
    const st = stateAt(ev, call.seq - 1)
    const fits = validArgs(candidate.parameters, args)
    const base = { recorded, candidate: { assetId: a?.id ?? null, version: version ?? a?.versions.at(-1).version ?? null, description: candidate.description }, state: { messages: st.messages.slice(-6), tokensIn: st.tokensIn, costUsd: st.costUsd }, recordedArgsFit: fits }
    const apiKey = process.env.ANTHROPIC_API_KEY
    if (!apiKey) return { ...base, mode: 'static', whatif: null, note: fits ? 'The recorded arguments fit this definition. Set ANTHROPIC_API_KEY to ask the model what it would do with it.' : 'This definition would reject the recorded arguments. Set ANTHROPIC_API_KEY to ask the model what it would do instead.' }
    const decl = chainDefinition([t], (id) => this.core.store.getEvents(id))
    const tools = decl.tools.filter((x) => x.name !== call.name).slice(0, 30).map((x) => ({ name: x.name, description: x.description ?? '', input_schema: x.parameters?.type ? x.parameters : { type: 'object', properties: {} } }))
    tools.push({ name: call.name, description: candidate.description ?? '', input_schema: candidate.parameters?.type ? candidate.parameters : { type: 'object', properties: {} } })
    const transcript = st.messages.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`).join('\n\n') || 'Continue the task.'
    const model = process.env.AHO_JUDGE_MODEL ?? 'claude-haiku-5-5'
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model, max_tokens: 500, tools, ...(decl.system ? { system: decl.system.slice(0, 12000) } : {}), messages: [{ role: 'user', content: transcript }] }), signal: AbortSignal.timeout(30000) })
    if (!r.ok) throw err(`Model call failed: ${r.status}`, 502)
    const j = await r.json(), use = j.content?.find((c) => c.type === 'tool_use')
    return { ...base, mode: 'model', model, whatif: { called: use?.name ?? null, args: use?.input ?? null, argsFit: use?.name === call.name ? validArgs(candidate.parameters, use.input) : null, text: j.content?.filter((c) => c.type === 'text').map((c) => c.text).join('\n').slice(0, 600) ?? '' }, note: `Asked ${model} with the conversation up to #${call.seq} and this definition.` }
  }
}

export function statusOf(a, v) {
  if (a.channels.production === v.version) return 'production'
  if (a.channels.eval === v.version) return 'eval'
  if (v.review?.status === 'pending') return 'in review'
  if (v.review?.status === 'approved') return 'approved'
  if (a.history?.some((h) => h.version === v.version)) return 'retired'
  return 'draft'
}

function normalize(kind, def) {
  if (kind === 'tool') {
    let parameters = def.parameters ?? { type: 'object', properties: {} }
    if (typeof parameters === 'string') { try { parameters = JSON.parse(parameters) } catch { throw err('Parameters must be valid JSON') } }
    const out = { description: String(def.description ?? '').slice(0, 8000), parameters }
    if (def.handler?.type) out.handler = { type: String(def.handler.type), target: String(def.handler.target ?? '').slice(0, 500) }
    if (JSON.stringify(out).length > 64000) throw err('Definition is too large')
    return out
  }
  const out = { description: String(def.description ?? '').slice(0, 2000), body: String(def.body ?? '').slice(0, 200000) }
  if (Array.isArray(def.triggers)) out.triggers = def.triggers.slice(0, 20).map(String)
  return out
}

function sanitizeExpect(e = {}) {
  const out = {}
  if (e.tool) out.tool = String(e.tool)
  if (e.args && typeof e.args === 'object') out.args = e.args
  if (typeof e.args === 'string' && e.args.trim()) { try { out.args = JSON.parse(e.args) } catch { throw err('Expected arguments must be JSON') } }
  if (e.mustNotCall) out.mustNotCall = true
  if (e.mustNotLoad) out.mustNotLoad = true
  if (e.skillLoaded) out.skillLoaded = String(e.skillLoaded)
  return out
}

export { stable }
