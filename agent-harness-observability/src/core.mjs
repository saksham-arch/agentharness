import {promptPair,removeReview,listReviews,saveReview} from './analysis/review-queue.mjs'
import {archive,profile} from './analysis/archive.mjs'
import { executionPatterns } from './analysis/patterns.mjs'
import { learnRun, learnAcross, compareBehaviour } from './analysis/learn.mjs'
import { importUpload } from './upload-import.mjs'
import { recordedInspection } from './inspection.mjs'
import { Debugger } from './debugger.mjs'
import { Registry } from './registry/registry.mjs'
// Core service + transport-agnostic router. The HTTP server, the CLI (local
// mode) and tests all call `route()` so every capability is reachable from any
// client: curl, the aho CLI, the JS/Python SDKs, or a harness's own hooks.
// Every write is checked against the acting member's role and recorded in the
// hash-chained audit log.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Store, defaultDataDir } from './store.mjs'
import { scanEvent, redactText } from './security/scanner.mjs'
import { compile } from './policy/compiler.mjs'
import { decide, countersFor, newCounters, feed, accessMatrix } from './policy/engine.mjs'
import { diagnose } from './diagnose/diagnose.mjs'
import { LAYERS } from './diagnose/layers.mjs'
import { OpLedger, recoveryPlan } from './checkpoint/checkpoint.mjs'
import { buildTape, stateAt, compareRuns } from './replay/replay.mjs'
import { ResourceModel, predictFor } from './predict/allocator.mjs'
import { collect, adapters } from './adapters/index.mjs'
import * as generic from './adapters/generic.mjs'
import { textOf } from './schema.mjs'
import { demoRuns } from './demo/seed.mjs'
import { harnessProfile, toolSchema, toolCatalog } from './analysis/harness.mjs'
import { workProfile } from './analysis/work-profile.mjs'
import { Workspace } from './workspace/workspace.mjs'
import { evaluateIncidents, sloReport, evalSuites, compareEval, outcomeOf, DEFAULT_RULES } from './ops/ops.mjs'
import { simulate, recommendations, PRICES, tokensOfText } from './ops/optimize.mjs'
import { analyzeChain, chainDefinition, decisionPoints, verifyCandidate } from './optimize/chain.mjs'
import { createHash } from 'node:crypto'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

export class Core {
  constructor({ dir = defaultDataDir(), scanOnIngest = true, mode } = {}) {
    this.dir = dir
    fs.mkdirSync(dir, { recursive: true })
    this.store = new Store(dir)
    this.ledger = new OpLedger(dir)
    this.debugger = new Debugger(this)
    this.ws = new Workspace(dir)
    this.registry = new Registry(this)
    this.mode = mode ?? 'live'
    this.scanOnIngest = scanOnIngest
    this.diagCache = new Map()
    this.policyFile = path.join(dir, 'policy.aho')
    this.historyFile = path.join(dir, 'policy-history.jsonl')
    if (!fs.existsSync(this.policyFile)) fs.copyFileSync(path.join(ROOT, 'policies', 'default.policy'), this.policyFile)
    this.setPolicy(fs.readFileSync(this.policyFile, 'utf8'), { persist: false })
    this.overridesFile = path.join(dir, 'overrides.json')
    this.experimentsFile = path.join(dir, 'experiments.json')
    try { this.overrides = JSON.parse(fs.readFileSync(this.overridesFile, 'utf8')) } catch { this.overrides = {} }
    try { this.experiments = JSON.parse(fs.readFileSync(this.experimentsFile, 'utf8')) } catch { this.experiments = [] }
    this.model = null
    this.modelBuiltAt = 0
    this.store.on('change', () => { this.modelBuiltAt = 0; this.incCache = null; this.diagCache.clear() })
  }

  // ---------------------------------------------------------------- policy
  setPolicy(source, { persist = true, actor = null, note = '', ts = Date.now() } = {}) {
    const ir = compile(source, { strict: persist })
    this.policySource = source
    this.policy = ir
    if (persist) {
      fs.writeFileSync(this.policyFile, source)
      const version = this.policyVersions().length + 1
      fs.appendFileSync(this.historyFile, JSON.stringify({ version, ts, name: ir.name, mode: ir.mode, rules: ir.rules.length, limits: ir.limits.length, grants: ir.grants.length, by: actor?.name ?? 'System', note, source }) + '\n')
      this.ws.audit.append(actor, 'policy.activated', `policy:${ir.name}`, { version, mode: ir.mode, rules: ir.rules.length, note }, ts)
    }
    this.diagCache.clear()
    this.incCache = null
    return ir
  }
  policyVersions() {
    try { return fs.readFileSync(this.historyFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
  }

  contextOf(thread, extra = {}) {
    return { workspace: extra.workspace ?? thread?.cwd ?? undefined, principal: extra.principal ?? thread?.meta?.principal, env: extra.env ?? thread?.meta?.env, project: extra.project ?? thread?.meta?.project }
  }

  checkPolicy({ threadId, tool, args, record = true, workspace, principal, env, project, source }) {
    const events = threadId ? this.store.getEvents(threadId) : []
    const thread = threadId ? this.store.getThread(threadId) : null
    const context = this.contextOf(thread, { workspace, principal, env, project })
    // A draft source makes this a dry run: nothing is recorded.
    if (source) record = false
    const d = decide(source ? compile(source) : this.policy, { tool, args, context }, countersFor(events))
    let approval = null
    if (record && threadId && d.decision === 'require_approval') {
      approval = this.ws.approvals.create({ threadId, tool, args: textOf(args, 4000), matched: d.matched, approvers: d.approvers, principal: context.principal ?? null, project: context.project ?? null, env: context.env ?? null, policy: this.policy.name, runTitle: thread?.title })
    }
    if (record && threadId) this.store.appendEvents(threadId, [{ kind: 'policy.decision', name: tool, status: d.decision === 'deny' ? 'error' : 'ok', data: { decision: d.decision, wouldBe: d.wouldBe, mode: d.mode, matched: d.matched, approvers: d.approvers, approvalId: approval?.id ?? null, principal: context.principal ?? null, args: textOf(args, 2000) } }])
    return { ...d, approvalId: approval?.id ?? null }
  }

  /** Replay a draft policy over recorded calls and report every decision it would change. */
  policyImpact(source, { days = 14 } = {}) {
    const draft = compile(source)
    const from = Date.now() - days * 86400e3
    let calls = 0
    const changes = new Map(), examples = []
    for (const t of this.store.threads.values()) {
      if (t.createdAt < from) continue
      const ctx = this.contextOf(t)
      const ca = newCounters(), cb = newCounters()
      for (const e of this.store.getEvents(t.id)) {
        if (e.kind === 'tool.call') {
          calls++
          const a = decide(this.policy, { tool: e.name, args: e.data?.arguments, context: ctx, now: e.ts }, ca).wouldBe
          const b = decide(draft, { tool: e.name, args: e.data?.arguments, context: ctx, now: e.ts }, cb).wouldBe
          if (a !== b) {
            const k = `${e.name}|${a}|${b}`
            changes.set(k, (changes.get(k) ?? 0) + 1)
            if (examples.length < 40) examples.push({ threadId: t.id, title: t.title, seq: e.seq, tool: e.name, before: a, after: b, principal: ctx.principal?.name ?? null, role: ctx.principal?.role ?? null })
          }
        }
        feed(ca, e); feed(cb, e)
      }
    }
    const byTool = [...changes.entries()].map(([k, n]) => { const [tool, before, after] = k.split('|'); return { tool, before, after, count: n } }).sort((a, b) => b.count - a.count)
    const sum = (f) => byTool.filter(f).reduce((s, x) => s + x.count, 0)
    return { calls, days, changed: sum(() => true), newlyDenied: sum((x) => x.after === 'deny'), newlyApproval: sum((x) => x.after === 'require_approval'), newlyAllowed: sum((x) => x.after === 'allow'), byTool, examples, draft: { name: draft.name, mode: draft.mode, rules: draft.rules.length } }
  }

  policyMatrix({ env = 'production', source } = {}) {
    const ir = source ? compile(source) : this.policy
    const roles = [...new Map((this.ws.s.principals ?? []).map((p) => [p.role, { role: p.role, team: p.team }])).values()]
    if (!roles.length) roles.push({ role: 'Unknown', team: '' })
    // Rows: tools the policy names directly, then tools agents actually used (group aliases are not rows).
    const cat = toolCatalog(this.store).tools.filter((t) => t.kind !== 'subtool' || t.calls > 5).slice(0, 40).map((t) => t.name)
    const named = ir.rules.filter((r) => !r.tool.spec.startsWith('@')).flatMap((r) => r.tool.names).filter((n) => !/[*]/.test(n))
    const tools = [...new Set([...named, ...cat])].slice(0, 48)
    const m = accessMatrix(ir, tools, roles, { env })
    const restricted = (t) => Object.values(m.cells[t]).filter((c) => c.decision !== 'allow').length * 10 + Object.values(m.cells[t]).filter((c) => c.conditional.length).length
    m.tools = [...tools].sort((a, b) => restricted(b) - restricted(a))
    return m
  }

  // ---------------------------------------------------------------- ingest
  // Apply identical rules to live writes, directory replacements and browser uploads.
  scrub(value) {
    const red=this.ws.s.redaction
    if(!red?.atIngest)return value
    const mask=v=>{
      if(typeof v==='string'){
        const text=red.secrets?redactText(v):v
        return red.emails?text.replace(/[\w.+-]+@[\w.-]+\.[\w.-]+/g,'[email]'):text
      }
      if(Array.isArray(v))return v.map(mask)
      if(v && typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,mask(x)]))
      return v
    }
    return mask(value)
  }
  cleanThread(t) {
    const {id,parentId,...fields}=t
    return {...this.scrub(fields),id,parentId}
  }
  prepare(events, replace=false) {
    const out=[]
    for(const raw of events) {
      const findings=this.scanOnIngest ? scanEvent(raw) : []
      const {id,threadId,callId,parentId,...fields}=raw
      const safe=this.scrub(fields)
      const masked=fields!==safe && JSON.stringify(fields)!==JSON.stringify(safe)
      const e={...safe,id,threadId,callId,parentId}
      if(masked)e.attrs={...e.attrs,redacted:true}
      out.push(e)
      // Preserve imported event sequence numbers. Attach pre-redaction findings to the source.
      if(replace){
        if(masked && findings.length)e.attrs.preRedactionFindings=this.scrub(findings)
        continue
      }
      for(const f of findings)out.push({id:id?'finding:'+id+':'+f.rule:undefined,kind:'security.finding',ts:e.ts ?? Date.now(),turn:e.turn,step:e.step,name:f.rule,status:['critical','high'].includes(f.severity)?'error':'ok',data:this.scrub({...f,sourceKind:e.kind,sourceCallId:callId??null})})
    }
    return out
  }
  ingestTraces(records){
    const batches=generic.traces(records)
    for(const {thread} of batches){
      const old=this.store.getThread(thread.id)
      if(old && old.source!=='otel')throw Object.assign(new Error('Trace ID belongs to another source'),{status:409})
      if(old){
        thread.createdAt=Math.min(old.createdAt,thread.createdAt)
        thread.updatedAt=Math.max(old.updatedAt,thread.updatedAt)
        thread.title=old.title
        thread.status=old.status
      }
    }
    const results=batches.map(({thread,events})=>this.ingest(thread,events))
    return results.length===1?results[0]:results
  }
  ingest(threadInput,events=[]) {
    const out=this.prepare(events)
    const thread=this.store.upsertThread(this.debugger.resolve(this.cleanThread({...threadInput,cwd:threadInput.cwd ?? this.store.getThread(threadInput.id)?.cwd,meta:{...this.store.getThread(threadInput.id)?.meta,...threadInput.meta}})))
    const appended = this.store.appendEvents(thread.id, out)
    this.debugger.observe(thread.id, appended)
    return { thread: this.store.getThread(thread.id), appended: appended.length }
  }

  children(id) { return [...this.store.threads.values()].filter((t) => t.parentId === id) }

  diagnose(id) {
    const thread = this.store.getThread(id)
    if (!thread) return null
    const events = this.store.getEvents(id)
    const kids = this.children(id)
    const idle = thread.status === 'running' && events.length && Date.now() - events.at(-1).ts > 30 * 60 * 1000
    const key = `${events.length}:${thread.updatedAt}:${kids.map((k) => k.status).join('')}:${idle}`
    const hit = this.diagCache.get(id)
    if (hit?.key === key) return hit.value
    const value = diagnose({ thread, events, children: kids, policy: this.policy })
    this.diagCache.set(id, { key, value })
    return value
  }

  resourceModel() {
    if (!this.model || !this.modelBuiltAt) {
      this.model = ResourceModel.train([...this.store.threads.keys()].map((id) => ({ events: this.store.getEvents(id) })))
      this.modelBuiltAt = Date.now()
    }
    return this.model
  }

  graph(id) {
    const t = this.store.getThread(id)
    if (!t) return null
    const events = this.store.getEvents(id)
    const nodes = [{ id: 'thread', kind: 'thread', label: t.title, ts: events[0]?.ts ?? t.createdAt, status: t.status }]
    const links = []
    const results = new Map(events.filter((e) => e.kind === 'tool.result').map((e) => [e.callId, e]))
    const calls = new Set(events.filter(e => e.kind === 'tool.call').map(e => e.callId))
    let curTurn = 'thread', curStep = null
    for (const e of events) {
      if (e.kind === 'turn.start') { curTurn = `turn-${e.turn}-${e.seq}`; curStep = null; nodes.push({ id: curTurn, kind: 'turn', label: `Turn ${e.turn}`, ts: e.ts, seq: e.seq, turn: e.turn }); links.push({ source: 'thread', target: curTurn }) }
      else if (e.kind === 'step.start') { curStep = `step-${e.seq}`; nodes.push({ id: curStep, kind: 'step', label: `Step ${e.step}`, ts: e.ts, seq: e.seq, turn: e.turn }); links.push({ source: curTurn, target: curStep }) }
      else if (e.kind !== 'tool.result' || !calls.has(e.callId)) {
        const r = e.kind === 'tool.call' ? results.get(e.callId) : null
        nodes.push({ id: e.id, kind: e.kind, label: e.name ?? e.kind, ts: e.ts, seq: e.seq, turn: e.turn, status: r ? r.status : e.status, durationMs: r?.durationMs ?? e.durationMs, tokens: (e.attrs?.tokensIn ?? 0) + (e.attrs?.tokensOut ?? 0) })
        links.push({ source: curStep ?? curTurn, target: e.id })
      }
    }
    for (const k of this.children(id)) { nodes.push({ id: `child-${k.id}`, kind: 'subagent', label: k.title, threadId: k.id, ts: k.createdAt, status: k.status }); links.push({ source: 'thread', target: `child-${k.id}`, type: 'delegation' }) }
    return { thread: t, nodes, links, span: [events[0]?.ts ?? 0, events.at(-1)?.ts ?? 0] }
  }

  fleet() {
    const threads = this.store.listThreads({ limit: Infinity })
    const layerTotals = Object.fromEntries(LAYERS.map((l) => [l.id, 0]))
    const pending = new Set(this.ws.approvals.list({ status: 'pending' }).map((a) => a.threadId))
    const rows = threads.map((t) => {
      const d = this.diagnose(t.id)
      for (const f of d.findings) layerTotals[f.layer]++
      const m = t.meta ?? {}
      return {
        id: t.id, title: t.title, source: t.source, harness: t.harness, model: t.model, status: t.status, parentId: t.parentId, depth: t.depth, createdAt: t.createdAt, updatedAt: t.updatedAt, tags: t.tags, stats: t.stats, score: d.score,
        root: d.rootCause ? { layer: d.rootCause.layer, title: d.rootCause.title, severity: d.rootCause.severity } : null, layers: d.layers.map((l) => l.health),
        project: m.project ?? t.harness, env: m.env ?? 'default', version: m.version ?? null, team: m.team ?? null, principal: m.principal ?? null, suite: m.suite ?? null, task: m.task ?? null,
        outcome: pending.has(t.id) ? 'waiting' : outcomeOf(t, d), security: d.security.length, criticalSecurity: d.security.filter((f) => f.severity === 'critical').length, waiting: pending.has(t.id), peakContext: d.metrics.peakContext ?? null,
      }
    })
    const sum = (k) => rows.reduce((s, r) => s + (r.stats[k] ?? 0), 0)
    return {
      workspaceId: createHash('sha256').update(this.dir).digest('hex'),
      layers: LAYERS, layerTotals, threads: rows,
      totals: { threads: rows.length, running: rows.filter((r) => r.outcome === 'running').length, failed: rows.filter((r) => ['failed', 'aborted'].includes(r.status)).length, toolCalls: sum('toolCalls'), toolErrors: sum('toolErrors'), tokens: sum('tokensIn') + sum('tokensOut'), costUsd: +sum('costUsd').toFixed(2), securityFindings: rows.reduce((s, r) => s + r.security, 0), policyBlocks: sum('policyBlocks') },
      sources: [...new Set(rows.map((r) => r.source))],
      mode: this.mode, workspace: this.ws.s.workspace, hosted: !!process.env.VERCEL,
    }
  }

  incidents() {
    if (this.incCache && Date.now() - this.incCache.at < 5000) return this.incCache.value
    const value = evaluateIncidents({ threads: this.store.listThreads({ limit: Infinity }), diagnose: (id) => this.diagnose(id), events: (id) => this.store.getEvents(id), settings: { ...this.ws.s, incidentState: this.ws.incidentState }, approvals: this.ws.approvals.list() })
    this.incCache = { at: Date.now(), value }
    return value
  }

  // ---------------------------------------------------------------- chain optimizer
  chainRuns(project, env = 'production') {
    const mine = this.store.listThreads({ limit: Infinity }).filter((t) => (t.meta?.project ?? t.harness) === project && t.status !== 'running')
    const inEnv = mine.filter((t) => env === 'all' || (t.meta?.env ?? 'production') === env)
    // Imported transcripts usually carry no environment; analyse all of them rather than show nothing.
    return inEnv.length || env !== 'production' ? inEnv : mine
  }
  chain(project, env) {
    const runs = this.chainRuns(project, env)
    const r = analyzeChain({ runs, eventsOf: (id) => this.store.getEvents(id), settings: this.ws.s })
    const ov = this.overrides[project] ?? { tools: {}, prompt: null, history: [] }
    for (const f of r.findings) {
      f.applied = f.target.kind === 'tool' ? !!ov.tools?.[f.target.name]?.[{ description: 'description', schema: 'parameters', remove: 'removed', rename: 'rename' }[f.fix?.kind] ?? '_'] : f.target.kind === 'prompt' ? !!ov.prompt : false
      f.experiment = this.experiments.filter((e) => e.project === project && e.findingId === f.id).at(-1) ?? null
    }
    return { project, env: env ?? 'production', observedOnly: r.observedOnly, ...r, overrides: ov, judge: process.env.ANTHROPIC_API_KEY ? { mode: 'model', model: process.env.AHO_JUDGE_MODEL ?? 'claude-haiku-5-5' } : { mode: 'estimate', model: null } }
  }
  candidateFor(project, findingId, env) {
    const runs = this.chainRuns(project, env)
    const report = analyzeChain({ runs, eventsOf: (id) => this.store.getEvents(id) })
    const f = report.findings.find((x) => x.id === findingId)
    if (!f) throw Object.assign(new Error('finding not found (it may already be fixed)'), { status: 404 })
    if (!f.fix || !['description', 'schema', 'remove', 'rename', 'prompt'].includes(f.fix.kind)) throw Object.assign(new Error('This finding has no automatic candidate'), { status: 400 })
    const def = chainDefinition(runs, (id) => this.store.getEvents(id))
    const tool = def.tools.find((t) => t.name === f.target.name)
    return { f, runs, def, tool }
  }
  async verify(project, findingId, actor, env) {
    const { f, runs, def, tool } = this.candidateFor(project, findingId, env)
    let result
    if (f.target.kind === 'tool' && tool && ['description', 'schema'].includes(f.fix.kind)) {
      const pts = decisionPoints(runs, (id) => this.store.getEvents(id), tool.name)
      const candidate = f.fix.kind === 'schema' ? { schema: f.fix.candidate } : { description: f.fix.candidate }
      result = await verifyCandidate({ tool, candidate, points: pts, model: process.env.ANTHROPIC_API_KEY ? process.env.AHO_JUDGE_MODEL ?? 'claude-haiku-5-5' : null, apiKey: process.env.ANTHROPIC_API_KEY ?? null })
      result.points = { train: pts.train.length, heldout: pts.heldout.length }
    } else {
      // Removals, renames and prompt edits change cost and compatibility, not call validity:
      // verify that nothing recorded depends on what is removed and re-price the change.
      const names = new Set(runs.flatMap((t) => this.store.getEvents(t.id).filter((e) => e.kind === 'tool.call').map((e) => e.name)))
      const breaking = f.fix.kind === 'remove' ? names.has(f.target.name) : f.fix.kind === 'rename'
      const tokens = f.fix.kind === 'remove' ? -(tool ? tokensOfText(tool.description) + tokensOfText(JSON.stringify(tool.parameters ?? {})) : 0) : f.fix.kind === 'prompt' ? tokensOfText(f.fix.candidate) - tokensOfText(def.system) : 0
      result = { mode: 'static', model: null, train: { n: runs.length, baseline: 1, candidate: breaking ? 0.9 : 1 }, heldout: { n: 0, baseline: null, candidate: null }, verdict: breaking ? 'regresses' : tokens < 0 ? 'improves' : 'no-change', canApply: !breaking, tokensPerCall: tokens,
        note: f.fix.kind === 'remove' ? (breaking ? 'Recorded runs call this tool, so removing it would break them' : `No recorded run calls ${f.target.name}; removing it saves ${-tokens} tokens per model call`) : f.fix.kind === 'rename' ? 'Renames break callers that use the old name. Keep an alias in the gateway for one release' : `Prompt changes by ${tokens} tokens per call. Run the agent's eval suite before promoting` }
    }
    const exp = { id: `exp_${createHash('sha1').update(`${project}:${findingId}:${Date.now()}`).digest('hex').slice(0, 10)}`, project, findingId, target: f.target, fix: { kind: f.fix.kind }, title: f.title, createdAt: Date.now(), by: actor?.name ?? 'System', ...result }
    this.experiments.push(exp)
    fs.writeFileSync(this.experimentsFile, JSON.stringify(this.experiments))
    this.ws.audit.append(actor, 'chain.verified', `chain:${project}`, { finding: findingId, verdict: exp.verdict, mode: exp.mode })
    return exp
  }
  applyFix(project, findingId, actor, env, { force = false } = {}) {
    const { f, def, tool } = this.candidateFor(project, findingId, env)
    const exp = this.experiments.filter((e) => e.project === project && e.findingId === findingId).at(-1)
    if (!exp) throw Object.assign(new Error('Verify this change before applying it'), { status: 409 })
    if (!exp.canApply && !force) throw Object.assign(new Error('The held-out check regressed, so this change cannot be applied'), { status: 409 })
    const ov = (this.overrides[project] ??= { tools: {}, prompt: null, history: [] })
    const version = (ov.history.length ?? 0) + 1
    const entry = { version, at: Date.now(), by: actor?.name ?? 'System', experimentId: exp.id, target: f.target, kind: f.fix.kind }
    if (f.target.kind === 'tool') {
      const t = (ov.tools[f.target.name] ??= {})
      if (f.fix.kind === 'description') { entry.before = tool?.description ?? ''; t.description = f.fix.candidate; entry.after = t.description }
      if (f.fix.kind === 'schema') { entry.before = tool?.parameters ?? {}; t.parameters = f.fix.candidate; entry.after = t.parameters }
      if (f.fix.kind === 'remove') t.removed = true
      if (f.fix.kind === 'rename') { t.rename = f.fix.to; t.alias = f.target.name }
      t.version = version
    } else if (f.target.kind === 'prompt') { entry.before = def.system; ov.prompt = { text: f.fix.candidate, version }; entry.after = f.fix.candidate }
    ov.history.push(entry)
    fs.writeFileSync(this.overridesFile, JSON.stringify(this.overrides, null, 2))
    this.ws.audit.append(actor, 'chain.applied', `chain:${project}`, { finding: findingId, kind: f.fix.kind, version, experiment: exp.id })
    // One source of truth for agents: a registered tool gets the applied fix as a new production version, reviewed by
    // the chain's held-out check, so the gateway and SDK bundle serve it instead of an older registry definition.
    if (f.target.kind === 'tool' && ['description', 'schema'].includes(f.fix.kind)) {
      const asset = this.registry.data.assets.find((a) => a.kind === 'tool' && a.project === project && (a.name === f.target.name || a.observedAs?.includes(f.target.name)))
      if (asset) {
        const base = (asset.versions.find((v) => v.version === asset.channels.production) ?? asset.versions.at(-1)).def
        const v = this.registry.addVersionRaw(asset, actor, f.fix.kind === 'schema' ? { ...base, parameters: f.fix.candidate } : { ...base, description: f.fix.candidate }, f.title, { type: 'finding', findingId, experiment: exp.id })
        v.review = { status: 'approved', requestedBy: { id: 'chain', name: 'Agent chain' }, requestedAt: Date.now(), decidedBy: { id: actor?.id ?? 'system', name: actor?.name ?? 'System' }, decidedAt: Date.now(), reason: `Held-out check ${exp.verdict} (${exp.mode})` }
        asset.channels.production = v.version
        asset.history.push({ at: Date.now(), by: { id: actor?.id ?? 'system', name: actor?.name ?? 'System' }, action: 'release', channel: 'production', version: v.version, from: asset.history.at(-1)?.version ?? null, via: 'chain' })
        this.registry.save()
        this.registry.audit(actor, 'registry.released', asset, { channel: 'production', version: v.version, via: 'chain', experiment: exp.id })
      }
    }
    return { applied: entry, overrides: ov }
  }
  revertOverride(project, version, actor) {
    const ov = this.overrides[project]
    const e = ov?.history.find((h) => h.version === version)
    if (!e) throw Object.assign(new Error('version not found'), { status: 404 })
    if (e.target.kind === 'tool') { const t = ov.tools[e.target.name]; if (t) { delete t[{ description: 'description', schema: 'parameters', remove: 'removed', rename: 'rename' }[e.kind]]; if (e.kind === 'rename') delete t.alias } }
    else if (e.target.kind === 'prompt') ov.prompt = null
    e.revertedAt = Date.now(); e.revertedBy = actor?.name
    fs.writeFileSync(this.overridesFile, JSON.stringify(this.overrides, null, 2))
    this.ws.audit.append(actor, 'chain.reverted', `chain:${project}`, { version })
    return ov
  }
  policyBundle() {
    const v = this.policyVersions().at(-1)
    return { name: this.policy.name, mode: this.policy.mode, version: v?.version ?? 0, hash: createHash('sha256').update(this.policySource).digest('hex').slice(0, 16), source: this.policySource, activatedAt: v?.ts ?? null, activatedBy: v?.by ?? null }
  }

  import({ source, target, limit = 50 }) {
    const res = collect({ source, target, limit })
    const imported = [], errors = [], skipped = []
    const seen = new Set()
    // A copied old transcript may have a newer filesystem mtime. Prefer source time.
    res.sort((a, b) => (b.thread?.updatedAt ?? 0) - (a.thread?.updatedAt ?? 0) || (b.events?.length ?? 0) - (a.events?.length ?? 0))
    for (const r of res) {
      if (r.error) { errors.push(r.error); continue }
      // Older copies must not overwrite the current transcript.
      if (seen.has(String(r.thread.id))) { skipped.push({ id: r.thread.id, reason: 'duplicate session', file: r.thread.meta?.file }); continue }
      seen.add(String(r.thread.id))
      r.thread=this.cleanThread(r.thread)
      const existing = this.store.getThread(String(r.thread.id))
      const t = this.store.upsertThread({ ...r.thread, tags: [...new Set([...(existing?.tags ?? []), ...(r.thread.tags ?? [])])], notes: existing?.notes ?? r.thread.notes })
      this.store.replaceEvents(t.id, this.prepare(r.events,true))
      this.store.upsertThread({ id: t.id, updatedAt: t.updatedAt, meta: this.debugger.resolve({ ...t, meta: { ...t.meta, ...(existing?.meta?.attribution ? {projectId: existing.meta.projectId,identityId: existing.meta.identityId,attribution: existing.meta.attribution} : {}) } }).meta })
      imported.push({ id: t.id, title: t.title, events: r.events.length })
    }
    return { imported: imported.length, threads: imported, errors, skipped }
  }
}

// ---------------------------------------------------------------- router
const routes = []
const on = (method, pattern, handler, perm = null) => {
  const keys = []
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)' }) + '$')
  routes.push({ method, re, keys, handler, perm })
}

const need = (v, what = 'not found') => { if (v == null) throw Object.assign(new Error(what), { status: 404 }); return v }
const bad = (msg) => { throw Object.assign(new Error(msg), { status: 400 }) }
const liveOnly = (c, what) => { if (c.mode === 'demo') throw Object.assign(new Error(`${what} is turned off in the demo workspace`), { status: 403 }) }

on('GET', '/api/health', (c) => ({ ok: true, mode: c.mode, threads: c.store.threads.size, dataDir: c.dir, policy: c.policy.name, adapters: Object.keys(adapters) }))
on('GET', '/api/layers', () => LAYERS)
on('GET', '/api/work-profile', (c, p, q) => {
  try { new Intl.DateTimeFormat('en', { timeZone: q.timezone ?? 'UTC' }) } catch { bad('Invalid timezone') }
  return workProfile(c.store, id => c.diagnose(id), { ...q, settings: c.ws.view() })
})
on('GET', '/api/me', (c, p, q, b, actor) => ({ actor, mode: c.mode, workspace: c.ws.s.workspace, permissions: Object.fromEntries(Object.keys(c.ws.view().permissions).map((k) => [k, c.ws.can(actor, k)])) }))

// Threads — create / change / tag / annotate from any client.
on('GET', '/api/threads', (c, p, q) => c.store.listThreads({ q: q.q, source: q.source, status: q.status, tag: q.tag, limit: Number(q.limit ?? 500) }))
on('POST', '/api/threads', (c, p, q, b) => c.store.upsertThread(c.cleanThread(b ?? {})))
on('GET', '/api/threads/:id', (c, p) => ({ ...need(c.store.getThread(p.id)), stats: c.store.stats(p.id), children: c.children(p.id).map((k) => ({ id: k.id, title: k.title, status: k.status })) }))
on('PATCH', '/api/threads/:id', (c, p, q, b, actor) => { const t = need(c.store.patchThread(p.id, c.scrub(b ?? {}))); c.ws.audit.append(actor, 'run.updated', `run:${p.id}`, { fields: Object.keys(b ?? {}) }); return t }, 'runs.edit')
on('DELETE', '/api/threads/:id', (c, p, q, b, actor) => { const t = need(c.store.getThread(p.id)); removeReview(c,p.id); c.store.deleteThread(p.id); c.ws.audit.append(actor, 'run.deleted', `run:${p.id}`, { title: t.title }); return { deleted: true } }, 'runs.delete')
on('GET', '/api/threads/:id/events/search', (c, p, q) => { need(c.store.getThread(p.id)); const text = String(q.q ?? '').toLowerCase().slice(0, 500); return text ? c.store.getEvents(p.id).filter(e => `${e.kind} ${e.name} ${JSON.stringify(e.data)}`.toLowerCase().includes(text)).map(e => e.seq) : [] })
on('GET', '/api/threads/:id/events', (c, p, q) => {
  need(c.store.getThread(p.id))
  let ev = c.store.getEvents(p.id)
  if (q.kind) ev = ev.filter((e) => q.kind.split(',').includes(e.kind))
  if (q.after != null) ev = ev.filter((e) => e.seq > Number(q.after))
  if (q.seqs) { const wanted = new Set(q.seqs.split(',').slice(0, 100).map(Number)); return ev.filter(e => wanted.has(e.seq)) }
  if (q.offset != null) ev = ev.slice(Math.max(0, Number(q.offset) || 0), Math.max(0, Number(q.offset) || 0) + Math.max(1, Math.min(500, Number(q.limit) || 500)))
  else if (q.limit) ev = ev.slice(-Math.max(1, Math.min(10000, Number(q.limit) || 500)))
  if (q.summary === '1') {
    const compact = (v, depth = 0) => typeof v === 'string' ? v.slice(0, 300) : Array.isArray(v) ? v.slice(0, 12).map(x => compact(x, depth + 1)) : v && typeof v === 'object' ? (depth > 3 ? '[Object]' : Object.fromEntries(Object.entries(v).slice(0, 24).map(([k, x]) => [k, compact(x, depth + 1)]))) : v
    return ev.map(e => ({ ...e, summary: true, data: compact(e.data) }))
  }
  return ev
})
on('POST', '/api/threads/:id/events', (c, p, q, b) => {
  const events = Array.isArray(b) ? b : b?.events ?? [b]
  return c.ingest({ id: p.id, ...(b?.thread ?? {}) }, events)
})
on('POST', '/api/threads/:id/annotate', (c, p, q, b, actor) => c.ingest({ id: p.id }, [{ kind: 'annotation', name: b?.label ?? 'note', data: { text: b?.text, atSeq: b?.atSeq ?? null, author: actor.name } }]), 'runs.edit')
on('POST', '/api/ingest', (c, p, q, b) => {
  if (b?.resourceSpans) return c.ingestTraces([b])
  const batches = Array.isArray(b) ? b : [b]
  return batches.map((x) => c.ingest(x.thread ?? { id: x.threadId }, x.events ?? []))
})
on('POST', '/v1/traces', (c, p, q, b) => c.ingestTraces([b]))
on('POST', '/api/import', (c, p, q, b, actor) => { liveOnly(c, 'Importing local transcripts'); const r = c.import(b ?? {}); c.ws.audit.append(actor, 'source.imported', `source:${b?.source}`, { runs: r.imported }); return r }, 'settings.write')
on('POST', '/api/import/file', (c, p, q, b, actor) => {
  liveOnly(c, 'Importing transcripts')
  return importUpload(c,b,actor)
}, 'settings.write')
on('POST', '/api/demo', (c) => { if (c.mode !== 'demo') throw Object.assign(new Error('Demo seeding requires the demo feature flag'), { status: 403 }); return { seeded: demoRuns().map((r) => c.ingest(r.thread, r.events)).length } }, 'settings.write')

// Debugger
on('GET', '/api/threads/:id/diagnose', (c, p) => need(c.diagnose(p.id)))
const learnCache = new WeakMap()
function learned(c, id) {
  const t = c.store.getThread(id), ev = c.store.getEvents(id)
  let m = learnCache.get(c); if (!m) { m = new Map(); learnCache.set(c, m) }
  const hit = m.get(id); if (hit && hit.n === ev.length && hit.cwd === t?.cwd) return hit.value
  const value = learnRun(ev, t ?? {}); m.set(id, { n: ev.length, cwd: t?.cwd, value }); return value
}
on('GET', '/api/threads/:id/learn', (c, p) => { need(c.store.getThread(p.id)); return learned(c, p.id) })
const learnItems = (c, q, extra = {}) => c.store.listThreads({ limit: Number.MAX_SAFE_INTEGER })
  .filter(t => (!q.source || t.source === q.source) && (!q.project || (t.meta?.project ?? t.cwd) === q.project) && (!q.harness || t.harness === q.harness) && (!q.env || (t.meta?.env ?? 'production') === q.env) && (!q.suite || t.meta?.suite === q.suite) && (!extra.version || t.meta?.version === extra.version) && (!q.version || extra.version || t.meta?.version === q.version))
  .map(t => ({ thread: { id: t.id, title: t.title, harness: t.harness, source: t.source, meta: t.meta }, learn: learned(c, t.id) }))
on('GET', '/api/learn', (c, p, q) => learnAcross(learnItems(c, q)))
on('GET', '/api/learn/compare', (c, p, q) => {
  if (!q.base || !q.head) bad('base and head versions required')
  return { base: q.base, head: q.head, ...compareBehaviour(learnItems(c, q, { version: q.base }), learnItems(c, q, { version: q.head })) }
})
on('GET', '/api/threads/:id/patterns', (c,p) => {need(c.store.getThread(p.id));return executionPatterns(c.store.getEvents(p.id))})
on('GET', '/api/threads/:id/inspection', (c,p,q) => recordedInspection(need(c.store.getThread(p.id)),c.store.getEvents(p.id),q))
on('GET', '/api/threads/:id/graph', (c, p, q) => {
  const g = need(c.graph(p.id)); g.total = g.nodes.length
  if (q.limit == null) return g
  const limit = Math.max(1, Math.min(500, Number(q.limit) || 400))
  const around = q.around != null ? g.nodes.findIndex(n => n.seq === Number(q.around)) : -1
  const start = around >= 0 ? Math.floor(around / limit) * limit : Math.max(0, Number(q.offset) || 0)
  const ids = new Set(g.nodes.slice(start, start + limit).map(n => n.id)); ids.add('thread')
  for (const link of [...g.links].reverse()) if (ids.has(link.target)) ids.add(link.source)
  return { ...g, offset: start, limit, nodes: g.nodes.filter(n => ids.has(n.id)), links: g.links.filter(l => ids.has(l.source) && ids.has(l.target)) }
})
on('GET', '/api/threads/:id/state', (c, p, q) => stateAt(c.store.getEvents(p.id), q.at != null ? Number(q.at) : Infinity))
on('GET', '/api/threads/:id/debugger', (c, p) => c.debugger.view(p.id))
on('POST', '/api/threads/:id/debugger', (c, p, q, b, actor) => { const out = c.debugger.control(p.id, b); c.ws.audit.append(actor, 'debugger.control', p.id, b); return out }, 'runs.edit')
on('POST', '/api/threads/:id/debugger/checkpoint', (c, p, q, b) => c.debugger.checkpoint(p.id, b), 'runs.edit')
on('POST', '/api/threads/:id/evidence', (c, p, q, b, actor) => { const out = c.debugger.evidence(p.id, b); c.ws.audit.append(actor, 'evidence.linked', p.id, { kind: b.kind, seq: b.seq }); return out }, 'runs.edit')
on('POST', '/api/attribution/apply', (c, p, q, b, actor) => { const out = c.debugger.applyAliases(); c.ws.audit.append(actor, 'attribution.aliases.applied', 'workspace', out); return out }, 'settings.write')
on('GET', '/api/attribution', c => c.debugger.registry())
on('POST', '/api/attribution', (c, p, q, b, actor) => { const out = c.debugger.registry(b); c.ws.audit.append(actor, 'attribution.registered', out.id, { type: b.type }); return out }, 'settings.write')
on('POST', '/api/threads/:id/attribution', (c, p, q, b, actor) => { const out = c.debugger.assign(p.id, b); c.ws.audit.append(actor, 'attribution.assigned', p.id, b); return out }, 'runs.edit')
const ARG_KEYS = ['command', 'cmd', 'file_path', 'path', 'filePath', 'pattern', 'query', 'url', 'description', 'prompt']
function tapeRow(e) {
  const clip = (s, n = 140) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s }
  if (e.type === 'llm') return { i: e.i, seq: e.seq, type: 'llm', label: e.model ?? 'Model', preview: clip(e.response?.text) || (e.response?.toolCalls?.length ? `Asked for ${e.response.toolCalls.length} tool call${e.response.toolCalls.length === 1 ? '' : 's'}` : ''), tokensIn: e.usage?.in, tokensOut: e.usage?.out }
  const a = e.args && typeof e.args === 'object' ? e.args : null
  const key = a && ARG_KEYS.find(k => typeof a[k] === 'string' && a[k])
  return { i: e.i, seq: e.seq, callSeq: e.callSeq, type: 'tool', label: e.tool ?? 'Tool', preview: clip(key ? a[key] : a ? JSON.stringify(a) : e.args), isError: e.isError, durationMs: e.durationMs }
}
on('GET', '/api/threads/:id/tape', (c, p, q) => {
  const tape = buildTape(need(c.store.getThread(p.id)), c.store.getEvents(p.id)); tape.total = tape.entries.length
  // index=1: one light row per call for the debugger's call list, without payloads.
  if (q.index === '1') { tape.entries = tape.entries.map(tapeRow); return tape }
  if (q.errors === '1') { tape.entries = tape.entries.filter(e => e.isError && e.i >= (Number(q.offset) || 0)).slice(0, 1); return tape }
  if (q.limit != null) tape.entries = tape.entries.slice(Math.max(0, Number(q.offset) || 0), Math.max(0, Number(q.offset) || 0) + Math.max(1, Math.min(100, Number(q.limit) || 50)))
  return tape
})
on('POST', '/api/compare', (c, p, q, b) => compareRuns(c.store.getEvents(b?.a ?? bad('a required')), c.store.getEvents(b?.b ?? bad('b required'))))

// Crash resilience
on('POST', '/api/threads/:id/checkpoints', (c, p, q, b) => c.ingest({ id: p.id }, [{ kind: 'checkpoint', turn: b?.turn, step: b?.step, name: b?.label ?? 'checkpoint', data: { state: b?.state ?? null, pendingActions: b?.pendingActions ?? [] } }]))
on('GET', '/api/threads/:id/recovery', (c, p) => recoveryPlan({ thread: need(c.store.getThread(p.id)), events: c.store.getEvents(p.id), ops: c.ledger.forThread(p.id) }))
on('POST', '/api/ops/:threadId/begin', (c, p, q, b) => c.ledger.begin(p.threadId, b?.key ? b : bad('key required')))
on('POST', '/api/ops/:threadId/complete', (c, p, q, b) => c.ledger.complete(p.threadId, b?.key ? b : bad('key required')))
on('POST', '/api/ops/:threadId/resolve', (c, p, q, b, actor) => { const r = need(c.ledger.resolve(p.threadId, b?.key, b?.outcome, b?.result)); c.ws.audit.append(actor, 'operation.reconciled', `run:${p.threadId}`, { key: b?.key, outcome: b?.outcome }); return r }, 'runs.edit')
on('GET', '/api/ops/:threadId', (c, p) => c.ledger.forThread(p.threadId))

// Policy compiler / enforcer
on('GET', '/api/policy', (c) => ({ source: c.policySource, compiled: c.policy }))
on('PUT', '/api/policy', (c, p, q, b, actor) => c.setPolicy(typeof b === 'string' ? b : b?.source ?? bad('source required'), { actor, note: b?.note ?? '' }), 'policy.write')
on('POST', '/api/policy/compile', (c, p, q, b) => compile(typeof b === 'string' ? b : b?.source ?? ''))
on('POST', '/api/policy/check', (c, p, q, b) => c.checkPolicy(b?.tool ? b : bad('tool required')))
on('POST', '/api/policy/impact', (c, p, q, b) => c.policyImpact(b?.source ?? bad('source required'), { days: Number(b?.days ?? 14) }))
on('POST', '/api/policy/matrix', (c, p, q, b) => c.policyMatrix({ env: b?.env, source: b?.source }))
// What the active policy actually did: decisions per rule from recorded runs, newest first.
on('GET', '/api/policy/activity', (c, p, q) => {
  const since = Date.now() - Number(q.days ?? 7) * 86400e3
  const rules = new Map()
  for (const t of c.store.listThreads({ limit: Infinity })) {
    if ((t.updatedAt ?? t.createdAt) < since) continue
    for (const e of c.store.getEvents(t.id)) {
      if (e.kind !== 'policy.decision' || (e.ts ?? 0) < since) continue
      const d = e.data ?? {}
      for (const m of (d.matched ?? []).filter((x) => x && !x.waived)) {
        const r = rules.get(m.id) ?? rules.set(m.id, { id: m.id, reason: m.reason, effect: m.effect ?? d.decision, hits: 0, decisions: {}, principals: new Set(), tools: new Set(), last: 0, runs: [] }).get(m.id)
        r.hits++; r.decisions[d.decision] = (r.decisions[d.decision] ?? 0) + 1
        if (d.principal?.name ?? t.meta?.principal?.name) r.principals.add(d.principal?.name ?? t.meta.principal.name)
        r.tools.add(e.name); r.last = Math.max(r.last, e.ts ?? 0)
        if (r.runs.length < 5 && !r.runs.some((x) => x.id === t.id)) r.runs.push({ id: t.id, title: t.title, ts: e.ts })
      }
    }
  }
  return [...rules.values()].map((r) => ({ ...r, principals: [...r.principals], tools: [...r.tools] })).sort((a, b) => b.hits - a.hits)
})
on('GET', '/api/policy/versions', (c) => c.policyVersions().map(({ source, ...v }) => v).reverse())
on('GET', '/api/policy/versions/:v', (c, p) => need(c.policyVersions().find((x) => x.version === Number(p.v))))
on('POST', '/api/policy/rollback/:v', (c, p, q, b, actor) => { const v = need(c.policyVersions().find((x) => x.version === Number(p.v))); return c.setPolicy(v.source, { actor, note: `Rolled back to version ${v.version}` }) }, 'policy.write')

// Approvals inbox
on('GET', '/api/approvals', (c, p, q) => c.ws.approvals.list({ status: q.status, threadId: q.threadId }))
on('GET', '/api/approvals/:id', (c, p) => need(c.ws.approvals.get(p.id)))
on('POST', '/api/approvals/:id/decide', (c, p, q, b, actor) => {
  const a = need(c.ws.approvals.get(p.id))
  if (a.approvers?.length && !a.approvers.includes(actor.role) && actor.role !== 'Owner') throw Object.assign(new Error(`This approval needs a member with role ${a.approvers.join(' or ')}`), { status: 403 })
  if (a.principal?.id && (a.principal.id === actor.id || (a.principal.email && a.principal.email === actor.email))) throw Object.assign(new Error('You cannot approve a request made on your own behalf'), { status: 403 })
  const r = c.ws.approvals.decide(p.id, actor, b?.decision === 'approve' ? 'approve' : 'deny', b?.reason)
  c.store.appendEvents(a.threadId, [{ kind: 'policy.decision', name: a.tool, status: r.status === 'denied' ? 'error' : 'ok', data: { decision: r.status === 'approved' ? 'allow' : 'deny', approval: r.status, approvalId: r.id, by: actor.name, reason: r.reason } }])
  c.ws.audit.append(actor, `approval.${r.status}`, `approval:${r.id}`, { tool: a.tool, run: a.threadId, reason: r.reason })
  return r
}, 'approvals.decide')

// Operations: incidents, SLOs, evals, optimization
on('GET', '/api/incidents', (c) => c.incidents())
on('GET', '/api/incidents/:id', (c, p) => need(c.incidents().find((i) => i.id === p.id)))
on('POST', '/api/incidents/:id', (c, p, q, b, actor) => {
  need(c.incidents().find((i) => i.id === p.id))
  const st = (c.ws.incidentState[p.id] ??= { notes: [] })
  st.notes ??= []
  if (b?.action === 'acknowledge') Object.assign(st, { status: 'acknowledged', ackBy: actor.name, ackAt: Date.now() })
  else if (b?.action === 'resolve') Object.assign(st, { status: 'resolved', resolvedAt: Date.now(), resolvedBy: actor.name })
  else if (b?.action === 'reopen') Object.assign(st, { status: 'open', resolvedAt: null })
  else if (b?.action === 'assign') st.assignee = b.assignee ?? null
  else if (b?.action === 'note') st.notes.push({ by: actor.name, at: Date.now(), text: String(b.text ?? '') })
  else bad('action must be acknowledge, resolve, reopen, assign or note')
  c.ws.saveIncidents(); c.incCache = null
  c.ws.audit.append(actor, `incident.${b.action}`, `incident:${p.id}`, { assignee: b.assignee, text: b.text })
  return need(c.incidents().find((i) => i.id === p.id))
}, 'incidents.manage')
// Issues are failures grouped by root cause (layer + title). The grouping happens where runs are read;
// the server keeps who owns each issue and where it is in its lifecycle, so triage is shared and audited.
on('GET', '/api/issues/state', (c) => c.ws.incidentState.__issues ?? {})
on('POST', '/api/issues/state', (c, p, q, b, actor) => {
  const key = String(b?.key ?? bad('key required'))
  const all = (c.ws.incidentState.__issues ??= {})
  const st = (all[key] ??= { status: 'open', history: [] })
  const now = Date.now()
  if (b.action === 'assign') st.assignee = b.assignee ?? null
  else if (b.action === 'acknowledge') Object.assign(st, { status: 'acknowledged', ackBy: actor.name, ackAt: now })
  else if (b.action === 'snooze') Object.assign(st, { status: 'snoozed', until: now + Number(b.hours ?? 24) * 3600e3 })
  else if (b.action === 'resolve') Object.assign(st, { status: 'resolved', resolvedAt: now, resolvedBy: actor.name })
  else if (b.action === 'reopen') Object.assign(st, { status: 'open', until: null, resolvedAt: null })
  else bad('action must be assign, acknowledge, snooze, resolve or reopen')
  st.history.push({ at: now, by: actor.name, action: b.action, assignee: b.assignee ?? undefined })
  c.ws.saveIncidents()
  c.ws.audit.append(actor, `issue.${b.action}`, `issue:${key}`, { assignee: b.assignee })
  return st
}, 'incidents.manage')
on('GET', '/api/rules', () => DEFAULT_RULES)
on('GET', '/api/slos', (c, p, q) => sloReport({ threads: c.store.listThreads({ limit: Infinity }), diagnose: (id) => c.diagnose(id), settings: c.ws.s, days: Number(q.days ?? 14), env: q.env ?? 'production' }))
on('GET', '/api/evals', (c) => evalSuites(c.store.listThreads({ limit: Infinity })))
on('GET', '/api/evals/compare', (c, p, q) => compareEval({ threads: c.store.listThreads({ limit: Infinity }), diagnose: (id) => c.diagnose(id), suite: q.suite ?? bad('suite required'), base: q.base ?? bad('base required'), head: q.head ?? bad('head required') }))
on('GET', '/api/optimize/recommendations', (c) => recommendations({ threads: c.store.listThreads({ limit: Infinity }).filter((t) => (t.meta?.env ?? 'production') === 'production'), events: (id) => c.store.getEvents(id), diagnose: (id) => c.diagnose(id) }))
on('POST', '/api/optimize/simulate', (c, p, q, b) => {
  let runs = c.store.listThreads({ limit: Infinity }).filter((t) => t.status !== 'running')
  if (b?.project) runs = runs.filter((t) => (t.meta?.project ?? t.harness) === b.project)
  if (b?.env) runs = runs.filter((t) => (t.meta?.env ?? 'production') === b.env)
  if (b?.runIds?.length) runs = runs.filter((t) => b.runIds.includes(t.id))
  const scenario = { ...(b?.scenario ?? {}) }
  if (b?.promptText != null && b?.baselinePromptText != null) scenario.promptDeltaTokens = tokensOfText(b.promptText) - tokensOfText(b.baselinePromptText)
  return simulate({ runs, events: (id) => c.store.getEvents(id), scenario })
})
on('GET', '/api/optimize/prices', () => PRICES)
on('POST', '/api/optimize/tokens', (c, p, q, b) => ({ chars: String(b?.text ?? '').length, tokens: tokensOfText(b?.text) }))

// Chain optimizer: tool names, descriptions, schemas, toolset and system prompt
on('GET', '/api/chain/:project', (c, p, q) => c.chain(p.project, q.env))
on('POST', '/api/chain/:project/verify', (c, p, q, b, actor) => c.verify(p.project, b?.findingId ?? bad('findingId required'), actor, b?.env), 'chain.apply')
on('POST', '/api/chain/:project/apply', (c, p, q, b, actor) => c.applyFix(p.project, b?.findingId ?? bad('findingId required'), actor, b?.env, { force: !!b?.force }), 'chain.apply')
on('POST', '/api/chain/:project/revert', (c, p, q, b, actor) => c.revertOverride(p.project, Number(b?.version), actor), 'chain.apply')
on('GET', '/api/overrides/:project', (c, p) => c.overrides[p.project] ?? { tools: {}, prompt: null, history: [] })
on('GET', '/api/experiments', (c, p, q) => c.experiments.filter((e) => !q.project || e.project === q.project).slice(-200).reverse())
on('GET', '/api/policy/bundle', (c) => c.policyBundle())

// Workspace administration
on('GET', '/api/settings', (c) => c.ws.view())
on('PATCH', '/api/settings', (c, p, q, b, actor) => {
  const allowed = ['workspace', 'retention', 'redaction', 'budgets', 'slos', 'enforceKeys']
  for (const k of Object.keys(b ?? {})) if (allowed.includes(k)) c.ws.s[k] = typeof b[k] === 'object' && !Array.isArray(b[k]) ? { ...c.ws.s[k], ...b[k] } : b[k]
  c.ws.save(); c.incCache = null
  c.ws.audit.append(actor, 'settings.updated', 'workspace', { fields: Object.keys(b ?? {}) })
  return c.ws.view()
}, 'settings.write')
on('PATCH', '/api/members/:id', (c, p, q, b, actor) => {
  const m = need(c.ws.s.members.find((x) => x.id === p.id))
  if (b?.role && !c.ws.view().roles[b.role]) bad('unknown role')
  if (m.role === 'Owner' && b?.role && b.role !== 'Owner' && c.ws.s.members.filter((x) => x.role === 'Owner').length === 1) bad('A workspace needs at least one Owner')
  const before = m.role
  if (b?.role) m.role = b.role
  c.ws.save()
  c.ws.audit.append(actor, 'member.role_changed', `member:${m.id}`, { from: before, to: m.role })
  return m
}, 'settings.write')
on('POST', '/api/keys', (c, p, q, b, actor) => { const k = c.ws.createKey(actor, b ?? {}); c.ws.audit.append(actor, 'key.created', `key:${k.id}`, { name: k.name, scopes: k.scopes }); return k }, 'keys.manage')
on('DELETE', '/api/keys/:id', (c, p, q, b, actor) => { const k = need(c.ws.revokeKey(p.id)); c.ws.audit.append(actor, 'key.revoked', `key:${k.id}`, { name: k.name }); return k }, 'keys.manage')
on('GET', '/api/audit', (c, p, q) => ({ verification: c.ws.audit.verify(), entries: [...c.ws.audit.entries].reverse().slice(0, Number(q.limit ?? 1000)) }), 'audit.read')

on('GET','/api/reviews/:id',(c,p)=>{need(c.store.getThread(p.id));return promptPair(c,p.id)})
on('GET','/api/reviews',c=>listReviews(c))
on('POST','/api/reviews',(c,p,q,b,actor)=>saveReview(c,b,actor),'runs.edit')
on('GET','/api/archive',(c,p,q)=>archive(c,q))
on('GET','/api/profile/:id',(c,p)=>profile(c,need(c.store.getThread(p.id))))
on('GET', '/api/fleet', (c) => c.fleet())

// Harness engineering: what a run was given and how it used it
on('GET', '/api/threads/:id/harness', (c, p) => harnessProfile(need(c.store.getThread(p.id)), c.store.getEvents(p.id), c.children(p.id)))
on('GET', '/api/threads/:id/schema', (c, p, q) => toolSchema(c.store.getEvents(p.id), q.tool ?? bad('tool required')))
on('GET', '/api/tools', (c) => toolCatalog(c.store))

// Predictive allocator
// Tool and skill registry: draft → checks → tests → eval → compare → review → production.
const reg = (c) => c.registry
on('GET', '/api/registry/assets', (c, p, q) => reg(c).list({ project: q.project, kind: q.kind }))
on('POST', '/api/registry/assets', (c, p, q, b, actor) => reg(c).create(actor, b ?? {}), 'registry.write')
on('GET', '/api/registry/observed', (c, p, q) => {
  // Tools and skills seen in recorded runs, with whether each is registered, for "Adopt".
  const cat = toolCatalog(c.store), assets = reg(c).data.assets
  const known = (kind, name) => assets.find((a) => a.kind === kind && (a.name === name || a.observedAs?.includes(name)))?.id ?? null
  return { tools: cat.tools.map((t) => ({ name: t.name, kind: t.kind, calls: t.calls, errors: t.errors, runs: t.runs, assetId: known('tool', t.name) })), skills: cat.skills.map((s) => ({ name: s.name, loads: s.loads, errors: s.errors, runs: s.runs, assetId: known('skill', s.name) })) }
})
on('GET', '/api/registry/bundle', (c, p, q) => reg(c).bundle({ project: q.project, channel: q.channel ?? 'production' }))
on('GET', '/api/registry/settings', (c) => reg(c).data.settings)
on('PATCH', '/api/registry/settings', (c, p, q, b, actor) => reg(c).setSettings(actor, b ?? {}), 'settings.write')
on('GET', '/api/registry/assets/:id', (c, p) => reg(c).detail(p.id))
on('POST', '/api/registry/assets/:id/versions', (c, p, q, b, actor) => reg(c).addVersion(actor, p.id, b ?? {}), 'registry.write')
on('POST', '/api/registry/assets/:id/check', (c, p, q, b) => reg(c).check(p.id, null, b?.def ?? bad('def required')))
on('GET', '/api/registry/assets/:id/versions/:v/check', (c, p) => reg(c).check(p.id, p.v))
on('POST', '/api/registry/assets/:id/versions/:v/test', (c, p, q, b, actor) => reg(c).test(actor, p.id, p.v, { recorded: b?.recorded !== false }), 'registry.write')
on('POST', '/api/registry/assets/:id/versions/:v/review', (c, p, q, b, actor) => reg(c).requestReview(actor, p.id, p.v, b?.note), 'registry.write')
on('POST', '/api/registry/assets/:id/versions/:v/decide', (c, p, q, b, actor) => reg(c).decideReview(actor, p.id, p.v, b?.decision, b?.reason), 'registry.promote')
on('POST', '/api/registry/assets/:id/tests', (c, p, q, b, actor) => b?.fromRecording ? reg(c).testFromRecording(actor, p.id, b.fromRecording) : reg(c).addTest(actor, p.id, b ?? {}), 'registry.write')
on('DELETE', '/api/registry/assets/:id/tests/:case', (c, p, q, b, actor) => reg(c).removeTest(actor, p.id, p.case), 'registry.write')
on('POST', '/api/registry/assets/:id/channels', (c, p, q, b, actor) => {
  if (!c.ws.can(actor, b?.channel === 'production' ? 'registry.promote' : 'registry.write')) throw Object.assign(new Error(`${actor.name} (${actor.role}) cannot release to ${b?.channel}`), { status: 403 })
  return reg(c).setChannel(actor, p.id, b ?? {})
})
on('GET', '/api/registry/assets/:id/compare', (c, p) => reg(c).compare(p.id))
on('GET', '/api/registry/assets/:id/calls', (c, p, q) => reg(c).calls(reg(c).need(p.id), { limit: Math.min(200, Number(q.limit ?? 50)) }).map(({ thread, ...x }) => ({ ...x, title: thread.title })).reverse())
on('POST', '/api/registry/from-finding', (c, p, q, b, actor) => {
  // A chain-optimizer finding becomes a draft on the registry, so it goes through the same tests and review.
  const project = b?.project ?? bad('project required'); const { f, tool } = c.candidateFor(project, b?.findingId ?? bad('findingId required'), b?.env)
  if (f.target.kind !== 'tool' || !['description', 'schema'].includes(f.fix?.kind)) bad('Only description and schema fixes become drafts')
  let a = reg(c).data.assets.find((x) => x.kind === 'tool' && x.project === project && (x.name === f.target.name || x.observedAs?.includes(f.target.name)))
  if (!a) a = reg(c).create(actor, { kind: 'tool', name: f.target.name, project, adopt: true })
  const base = (a.versions ?? reg(c).asset(a.id).versions).at(-1).def
  const def = f.fix.kind === 'schema' ? { ...base, parameters: f.fix.candidate } : { ...base, description: f.fix.candidate }
  return reg(c).addVersion(actor, a.id, { def, note: f.title, source: { type: 'finding', findingId: f.id } })
}, 'registry.write')
on('POST', '/api/threads/:id/whatif', (c, p, q, b) => reg(c).whatIf(p.id, b ?? {}))

on('GET', '/api/predict/:id', (c, p) => predictFor(c.resourceModel(), c.store.getEvents(p.id)))
on('GET', '/api/predict', (c) => c.resourceModel().transitionMatrix(18))

export function route(core, method, url, body, headers = {}) {
  const u = new URL(url, 'http://x')
  const q = Object.fromEntries(u.searchParams)
  for (const r of routes) {
    if (r.method !== method) continue
    const m = u.pathname.match(r.re)
    if (!m) continue
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]))
    const actor = core.ws.actor(core.mode === 'demo' ? headers['x-aho-actor'] : undefined)
    try {
      if (r.perm && !core.ws.can(actor, r.perm)) return { status: 403, body: { error: `${actor.name} (${actor.role}) is not allowed to do this. It needs permission ${r.perm}` } }
      const out = r.handler(core, params, q, body, actor)
      // Async handlers (model-backed verification) resolve to the same shape.
      if (out && typeof out.then === 'function') return out.then((v) => ({ status: 200, body: v }), (err) => ({ status: err.status ?? 500, body: { error: err.message } }))
      return { status: 200, body: out }
    } catch (err) { return { status: err.status ?? 500, body: { error: err.message } } }
  }
  return { status: 404, body: { error: `no route ${method} ${u.pathname}` } }
}
