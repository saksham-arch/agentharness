import {callInspector} from './signal-charts.js'
import { confirmAction } from './lib.js'
import { renderRunCharts } from './run-charts.js'
import { tuff, emptyState } from './lib.js'
import { navigationTarget, pageOffset, timelineDomain, timelineGroups, rangeMatches, zoomRange, panRange } from './timeline.js'
// Run view: Chat, Trajectory (DSH-style ledger + inspector), Harness, Diagnosis,
// Guard, Recovery, Forecast and Graph for one agent run.
import { renderDebugger } from './debugger.js'
import { renderSystem, reachHtml } from './system.js'
import { renderInspection, disposeInspection, bindSegmentedControls } from './inspect.js'
import { evidencePanel, bindEvidencePanels } from './evidence-panels.js'
import { pixelGrid, $, $$, esc, enc, fmtMs, fmtN, fmtCost, fmtPct, ago, agoLong, clock, SEV_RANK, STATUS_LABEL, harnessName, layerName, icon, lchip, statusDot, avatar, outcomePill, envTag, api, get, toast, act, load3d, dispose3d, S, loadFleet, hooks, parseRoute, setDetails, isTyping, gate, can, remember, weight } from './lib.js'

async function loadEvents(id) {
  const events = []
  for (let offset = 0;;offset += 500) { const page = await get(`/api/threads/${enc(id)}/events?offset=${offset}&limit=500&summary=1`); events.push(...page); if (page.length < 500) return events }
}
export let R = null // current run view state
export function resetRun() { stopPlay(); disposeInspection(); R = null }
// ------------------------------------------------------------------ records (trajectory model)
// Mirrors the DeepSeek Harness Trajectory: Turn → Assistant message → Tool → Subtool.
const KIND = { request: 'Request', user: 'User', injected: 'Context', model: 'Assistant', tool: 'Tool', subtool: 'Subtool', subagent: 'Subagent', state: 'State', context: 'Context', policy: 'Policy', security: 'Security', checkpoint: 'Checkpoint', error: 'Error', note: 'Note', log: 'Log' }
const TAG_CLASS = { request: 'model', user: 'user', injected: 'injected', model: 'model', tool: 'tool', subtool: 'subtool', error: 'err', security: 'err' }

function parseArgs(a) { if (typeof a === 'string') { try { return JSON.parse(a) } catch { return a } } return a }
function primaryArg(a) {
  const v = parseArgs(a)
  if (v == null) return ''
  if (typeof v !== 'object') return String(v)
  for (const k of ['description', 'command', 'cmd', 'file_path', 'path', 'url', 'query', 'pattern', 'q', 'sql', 'name', 'skill', 'label', 'task', 'customer']) if (v[k] != null) return typeof v[k] === 'string' ? v[k] : JSON.stringify(v[k])
  return JSON.stringify(v)
}
const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.replace(/^[#>*\-\s]+|\*\*/g, '').trim()).find(Boolean) ?? ''
const txt = (v) => (v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v))
const oneLine = (v, n = 240) => txt(v).replace(/\s+/g, ' ').slice(0, n)
const codeOf = (args) => { const a = parseArgs(args); if (!a || typeof a !== 'object') return null; for (const [k, lang] of [['code', 'ts'], ['script', 'ts'], ['command', 'sh'], ['cmd', 'sh'], ['sql', 'sql'], ['patch', 'diff'], ['input', 'ts']]) if (typeof a[k] === 'string' && (a[k].includes('\n') || k !== 'input')) return { code: a[k], lang, key: k }; return null }

function buildRecords(events) {
  const recs = []
  const results = new Map(events.filter((e) => e.kind === 'tool.result' && e.callId).map((e) => [e.callId, e]))
  const byCall = new Map()
  const used = new Set()
  let lastModel = null
  const push = (r) => { r.i = recs.length; r.children = []; recs.push(r); return r }
  for (const e of events) {
    const base = { seq: e.seq, ts: e.ts, start: e.ts, end: e.ts, turn: e.turn, step: e.step, ids: [e.id], events: [e], status: e.status, name: e.name, depth: 0, parent: null }
    switch (e.kind) {
      case 'turn.start': lastModel = null; push({ ...base, type: 'turn' }); break
      case 'message.user': {
        // Harness-injected context (system reminders, runtime snapshots) is not the human talking.
        const text = txt(e.data?.text ?? e.data?.content ?? '')
        const injected = /^\s*<(system-reminder|context|environment|runtime)/i.test(text) || (e.data?.source && !['user', 'human'].includes(e.data.source))
        push({ ...base, type: injected ? 'injected' : 'user', text })
        break
      }
      case 'message.system': push({ ...base, type: 'injected', text: txt(e.data?.text ?? e.data?.content ?? '') }); break
      case 'llm.request': push({ ...base, type: 'request', attrs: e.attrs ?? {}, text: e.attrs?.model ?? e.data?.model ?? e.name ?? 'Model request' }); break
      case 'llm.response': {
        const dur = e.durationMs ?? null
        lastModel = push({ ...base, type: 'model', start: dur ? e.ts - dur : e.ts, dur, ttft: e.attrs?.ttftMs ?? null, text: e.data?.text ?? '', reasoning: e.data?.reasoning ?? '', toolCalls: e.data?.toolCalls ?? [], toolCallIds: e.data?.toolCallIds ?? [], attrs: e.attrs ?? {} })
        break
      }
      case 'message.assistant':
        if (lastModel && lastModel.turn === e.turn && !lastModel.text) { lastModel.text = e.data?.text ?? ''; lastModel.ids.push(e.id); lastModel.events.push(e) }
        else lastModel = push({ ...base, type: 'model', text: e.data?.text ?? '', reasoning: '', attrs: {}, toolCalls: [], toolCallIds: [] })
        break
      case 'tool.call': {
        const r = e.callId ? results.get(e.callId) : null
        if (r) used.add(r.callId)
        const sub = !!(e.parentId && byCall.has(e.parentId))
        const parent = sub ? byCall.get(e.parentId) : (lastModel && lastModel.turn === e.turn ? lastModel : null)
        const rec = push({ ...base, type: sub ? 'subtool' : 'tool', call: e, result: r, end: r ? r.ts : e.ts, dur: r ? r.durationMs ?? r.ts - e.ts : null, status: r ? r.status : 'open', ids: r ? [e.id, r.id] : [e.id], events: r ? [e, r] : [e], depth: sub ? 2 : parent ? 1 : 0, parent: parent?.i ?? null, lastSeq: r?.seq ?? e.seq })
        if (parent) parent.children.push(rec.i)
        if (e.callId) byCall.set(e.callId, rec)
        break
      }
      case 'tool.result':
        if (!e.callId || !used.has(e.callId)) push({ ...base, type: e.parentId ? 'subtool' : 'tool', result: e, start: e.durationMs ? e.ts - e.durationMs : e.ts, dur: e.durationMs, depth: e.parentId ? 2 : 1 })
        break
      case 'subagent.spawn': if (!e.callId || !byCall.has(e.callId)) push({ ...base, type: 'subagent', depth: lastModel ? 1 : 0, parent: lastModel?.i ?? null }); break
      case 'state.transition': push({ ...base, type: 'state' }); break
      case 'context.compaction': push({ ...base, type: 'context' }); break
      case 'policy.decision': push({ ...base, type: 'policy', depth: 1 }); break
      case 'security.finding': push({ ...base, type: 'security', depth: 1 }); break
      case 'checkpoint': push({ ...base, type: 'checkpoint' }); break
      case 'error': push({ ...base, type: 'error', status: 'error' }); break
      case 'annotation': push({ ...base, type: 'note' }); break
      case 'log': if (e.name !== 'dedup' || true) push({ ...base, type: 'log', depth: 1 }); break
      default: break
    }
  }
  let n = 0, prevKey = null, turnRec = null
  for (const r of recs) {
    if (r.type === 'turn') { prevKey = null; turnRec = r; r.stats = { recs: 0, tools: 0, errors: 0, start: r.ts, end: r.ts }; continue }
    r.n = ++n
    r.turnI = turnRec?.i ?? null
    if (turnRec) { const st = turnRec.stats; st.recs++; if (r.type === 'tool' || r.type === 'subtool') st.tools++; if (r.status === 'error') st.errors++; st.end = Math.max(st.end, r.end) }
    const key = `${r.turn}:${r.step}`
    r.stepStart = r.step != null && key !== prevKey
    prevKey = key
    r.lastSeq ??= Math.max(...r.events.map((e) => e.seq))
    if (r.type === 'model' && r.children.length) { const last = recs[r.children.at(-1)]; r.span = [r.start, Math.max(r.end, last.end)] }
  }
  return recs
}

const toolName = (r) => r.call?.name ?? r.result?.name ?? r.name ?? 'tool'
function titleOf(r) {
  switch (r.type) {
    case 'user': case 'injected': case 'request': return firstLine(r.text)
    case 'model': {
      if (firstLine(r.text) || firstLine(r.reasoning)) return firstLine(r.text) || firstLine(r.reasoning)
      // Reasoning is often encrypted; the program description says what the step does.
      const kid = r.children.map((c) => R?.recs?.[c] ?? null).find((c) => c && parseArgs(c.call?.data?.arguments)?.description)
      if (kid) return parseArgs(kid.call.data.arguments).description
      return r.toolCalls?.length ? `Calls ${r.toolCalls.join(', ')}` : 'Response'
    }
    case 'tool': case 'subtool': { const a = parseArgs(r.call?.data?.arguments); return (a && typeof a === 'object' && a.description) || `${toolName(r)} ${primaryArg(a)}` }
    default: return firstLine(r.events[0].data?.text ?? r.events[0].data?.message ?? r.name ?? KIND[r.type])
  }
}

function contentOf(r) {
  const e = r.events[0]
  switch (r.type) {
    case 'user': case 'injected': case 'request': return esc(oneLine(r.text, 260))
    case 'model': {
      const t = titleOf(r)
      const tok = r.attrs?.tokensIn || r.attrs?.tokensOut ? `<span class="cnt">${fmtN(r.attrs.tokensIn ?? 0)} → ${fmtN(r.attrs.tokensOut ?? 0)} tok</span>` : ''
      return `${esc(t.slice(0, 220))}${tok}`
    }
    case 'tool': case 'subtool': {
      const name = toolName(r)
      const a = parseArgs(r.call?.data?.arguments)
      const desc = a && typeof a === 'object' && typeof a.description === 'string' && codeOf(a)
      const head = desc ? `<span class="hash">#</span> ${esc(name)} <span class="arg">${esc(a.description)}</span>` : `${esc(name)} <span class="arg">${esc(oneLine(a ?? '', 160))}</span>`
      const kids = r.children.length ? `<span class="cnt">${r.children.length} calls</span>` : ''
      const out = r.result ? oneLine(r.result.data?.output, 200) : ''
      const tail = r.status === 'open' ? '<span class="arrow">→</span><span class="bad">no result recorded</span>' : out ? `<span class="arrow">→</span><span class="${r.status === 'error' ? 'bad' : 'res'}">${esc(out)}</span>` : ''
      return head + tail + kids
    }
    case 'subagent': return `Delegated <b style="font-weight:500">${esc(e.name ?? e.data?.label ?? '')}</b>`
    case 'state': return `${esc(e.name)} <span class="arg">${esc(stateSummary(e))}</span>`
    case 'context': return `Context compacted <span class="arg">${esc(e.data?.prunedMessages ? `${e.data.prunedMessages} messages` : '')}</span>`
    case 'policy': return `<span class="${e.data?.decision === 'deny' ? 'bad' : ''}">${esc(policyLabel(e.data?.decision))}</span> ${esc(e.name)} <span class="arg">${esc((e.data?.matched ?? []).map((m) => m.reason).join('; '))}</span>`
    case 'security': return `<span class="bad">${esc(e.data?.rule ?? e.name)}</span> <span class="arg">${esc(e.data?.match ?? '')}</span>`
    case 'checkpoint': return `Checkpoint <span class="arg">${esc(e.name ?? '')}${e.data?.pendingActions?.length ? ` · ${e.data.pendingActions.length} pending actions` : ''}</span>`
    case 'error': return `<span class="bad">${esc(oneLine(e.data?.message ?? e.data?.text ?? e.data, 220))}</span>`
    case 'note': return esc(e.data?.text ?? '')
    case 'log': return `<span class="arg">${esc(oneLine(e.data?.text ?? e.data, 220))}</span>`
  }
  return ''
}
function stateSummary(e) {
  const d = e.data ?? {}
  if (Array.isArray(d.todos)) return `${d.todos.filter((t) => t.status === 'completed').length}/${d.todos.length} todos done`
  if (d.goal?.objective) return d.goal.objective.slice(0, 160)
  if (d.mode) return d.mode
  if (d.policy) return d.policy
  if (d.preset) return d.preset
  return txt(d).slice(0, 160)
}
const policyLabel = (d) => ({ deny: 'Denied', require_approval: 'Needs approval', warn: 'Warned', allow: 'Allowed' })[d] ?? d ?? ''

function buildFlags(dx) {
  const m = new Map()
  const add = (id, f) => { if (!id) return; if (!m.has(id)) m.set(id, []); m.get(id).push(f) }
  for (const f of dx.findings) for (const e of f.evidence) add(e.id, { layer: f.layer, severity: f.severity, title: f.title, id: f.id })
  for (const s of dx.security) add(s.eventId, { layer: 'L7', severity: s.severity, title: `${s.rule}: ${s.match}`, id: null })
  return m
}
const recFlags = (r) => r.ids.flatMap((id) => R.flags.get(id) ?? [])
const isFlagged = (r) => r.ids.some((id) => R.flags.has(id)) || r.status === 'error'

// ------------------------------------------------------------------ code + json rendering
const KW = new Set('const let var await async function return if else for of in new import from export try catch throw finally while break continue class extends typeof instanceof null undefined true false then do switch case default echo cd export sudo SELECT FROM WHERE INSERT INTO UPDATE DELETE ALTER TABLE ADD COLUMN AND OR NOT'.split(' '))
function highlight(code) {
  const re = /(\/\/[^\n]*|#[^\n]*(?=\n|$)|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)(?=\s*\()|([A-Za-z_$][\w$]*)/g
  let out = '', last = 0, m
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index))
    if (m[1]) out += `<span class="tk-com">${esc(m[1])}</span>`
    else if (m[2]) out += `<span class="tk-str">${esc(m[2])}</span>`
    else if (m[3]) out += `<span class="tk-num">${m[3]}</span>`
    else if (m[4]) out += KW.has(m[4]) ? `<span class="tk-kw">${m[4]}</span>` : `<span class="tk-fn">${esc(m[4])}</span>`
    else out += KW.has(m[5]) ? `<span class="tk-kw">${m[5]}</span>` : esc(m[5])
    last = re.lastIndex
  }
  return out + esc(code.slice(last))
}
// Structured payloads open in TUFFUI's JsonViewer; plain text keeps the app's own tree.
const jview = (v, title, depth = 1) => {
  let x = v
  if (typeof x === 'string') { try { if (/^\s*[{[]/.test(x)) x = JSON.parse(x) } catch {} }
  return x && typeof x === 'object' ? tuff('JsonViewer', { data: x, title, defaultDepth: depth + 1, className: 'max-w-none' }, { block: true }) : jsonTree(v, { open: depth })
}
const CODE_LANG = { ts: 'ts', sh: 'bash', js: 'js', py: 'python', python: 'python', json: 'json' }
const codeBlock = (code, lang, filename) => tuff('CodeBlock', { data: { code: String(code), language: CODE_LANG[lang] ?? 'text', filename }, collapseAfter: 12, showLineNumbers: true, className: 'max-w-none' }, { block: true })
const codeView = (code, short = false) => `<pre class="code-view ${short ? 'short' : ''}">${highlight(String(code)).split('\n').map((l) => `<span class="ln">${l || ' '}</span>`).join('')}</pre>`

function jsonTree(value, { open = 1 } = {}) {
  const v = typeof value === 'string' ? (() => { const t = value.trim(); if (/^[\[{]/.test(t)) { try { return JSON.parse(t) } catch {} } return value })() : value
  if (typeof v === 'string') return `<div class="jt"><span class="row" style="margin:0">${esc(v.length > 4000 ? v.slice(0, 4000) : v)}${v.length > 4000 ? `<button class="more" data-full="${esc(v)}">…Expand</button>` : ''}</span></div>`
  const node = (val, key, depth) => {
    const k = key != null ? `<span class="k">${esc(key)}</span>: ` : ''
    if (val === null || typeof val !== 'object') {
      let shown
      if (typeof val === 'string') { const cut = val.length > 240; shown = `<span class="s">"${esc(cut ? val.slice(0, 240) : val)}"</span>${cut ? `<button class="more" data-full="${esc(JSON.stringify(val))}">…Expand</button>` : ''}` }
      else shown = `<span class="${typeof val === 'number' ? 'n' : 'b'}">${esc(String(val))}</span>`
      return `<span class="row">${k}${shown}</span>`
    }
    const entries = Array.isArray(val) ? val.map((x, i) => [i, x]) : Object.entries(val)
    const sum = Array.isArray(val) ? `[${entries.length}]` : `{${entries.length}}`
    return `<details ${depth < open ? 'open' : ''}><summary>${k}${sum}</summary>${entries.slice(0, 500).map(([kk, vv]) => node(vv, kk, depth + 1)).join('')}${entries.length > 500 ? `<span class="row faint">… ${entries.length - 500} more</span>` : ''}</details>`
  }
  return `<div class="jt">${node(v, null, 0)}</div>`
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('.jt .more')
  if (!b) return
  const full = b.dataset.full
  const span = b.previousElementSibling ?? b.parentElement
  if (span && span.classList?.contains('s')) span.textContent = full
  else b.parentElement.firstChild.textContent = full
  b.remove()
})

// ------------------------------------------------------------------ run view
const TABS = [['trajectory', 'Trajectory'], ['charts', 'Charts'], ['chat', 'Chat'], ['inspect', 'Inspect'], ['harness', 'Harness'], ['system', 'System'], ['diagnosis', 'Diagnosis'], ['guard', 'Guard'], ['debugger', 'Debugger'], ['recovery', 'Recovery'], ['forecast', 'Forecast'], ['graph', 'Graph']]

export async function runView(route) {
  const { run: id, tab, query } = route
  const same = R?.id === id
  const sameTab = same && R.tab === tab
  const [t, events, dx, h, approvals] = same ? [R.t, R.events, R.dx, R.h, R.approvals] : await Promise.all([get(`/api/threads/${enc(id)}`), loadEvents(id), get(`/api/threads/${enc(id)}/diagnose`), get(`/api/threads/${enc(id)}/harness`), get(`/api/approvals?threadId=${enc(id)}`)])
  if (parseRoute().run !== id) return
  if (!sameTab) $('#center').scrollTop = 0
  remember({ id: t.id, title: t.title, status: t.status })
  const prior = same ? R : null
  R = {
    ...(prior ?? {}), marks: same ? prior?.marks : undefined, id, t, events, dx, h, approvals, row: S.fleet?.threads.find((x) => x.id === id) ?? null, recs: prior?.recs ?? buildRecords(events), flags: buildFlags(dx),
    tab: TABS.some(([k]) => k === tab) ? tab : 'trajectory',
    sel: query.sel != null ? Number(query.sel) : (same ? R.sel : null), itab: same ? R.itab : 'summary',
    filter: same ? R.filter : 'all', q: query.q ?? (same ? R.q : ''), focus: same ? R.focus : null,
    show: same ? R.show : { duration: true, turns: true, calls: true }, folded: same ? R.folded : new Set(),
    axis: prior?.axis ?? 'steps', speed: prior?.speed ?? 1, followSelection: true,
  }
  if (query.sel != null && Number(query.sel) !== prior?.sel) { R.selectedIndex = null; R.filter = 'all'; R.q = ''; R.focus = null; R.zoom = null }
  const selection = selectedRec()
  if (selection) R.chatOffset = Math.floor(selection.i / 100) * 100
  setDetails(false)
  renderRunShell()
  await renderTab()
  if(R.tab!=='inspect')renderInspector()
}

export async function refreshRun() {
  const id=R?.id;if(!id)return
  const center = $('#center');if(!center)return
  const scroll = center.scrollTop
  const latest = await get(`/api/threads/${enc(id)}`)
  if(R?.id!==id)return
  if (latest.stats.events === R.events.length && latest.updatedAt === R.t.updatedAt && latest.status === R.t.status) return
  const [t, events, dx, h, approvals] = await Promise.all([get(`/api/threads/${enc(R.id)}`), loadEvents(R.id), get(`/api/threads/${enc(R.id)}/diagnose`), get(`/api/threads/${enc(R.id)}/harness`), get(`/api/approvals?threadId=${enc(R.id)}`)])
  if(R?.id!==id)return
  if (events.length === R.events.length && t.status === R.t.status && t.title === R.t.title && t.tags.join() === R.t.tags.join() && approvals.map((a) => a.status).join() === R.approvals.map((a) => a.status).join()) return
  Object.assign(R, { t, events, dx, h, approvals, row: S.fleet?.threads.find((x) => x.id === R.id) ?? R.row, recs: buildRecords(events), flags: buildFlags(dx) })
  renderRunShell()
  await renderTab()
  if(R.tab!=='inspect')renderInspector()
  center.scrollTop = scroll
}

function seriousCount(dx) { return dx.findings.filter((f) => SEV_RANK[f.severity] <= 2).length }

// What the agent is doing now (running runs) and how full its context is, from the recorded events.
function liveStatus() {
  // Live means an event in the last ten minutes; a run marked running but quiet longer is stalled, and the header says so.
  if (R.t.status !== 'running' || Date.now() - (R.events.at(-1)?.ts ?? 0) > 10 * 60e3) return ''
  const done = R.recs.filter((r) => (r.type === 'model' || r.type === 'tool') && r.dur != null)
  const last = R.recs.filter((r) => r.type === 'model' || r.type === 'tool' || r.type === 'subtool').at(-1)
  if (!last) return ''
  const label = last.type === 'model' ? `Thinking with ${last.events?.find((e) => e.kind === 'llm.response')?.attrs?.model ?? R.t.model ?? 'the model'}` : `Calling ${toolName(last)}`
  return `<div class="run-live">${tuff('AgentStatus', { data: { label, detail: last.type === 'model' ? oneLine(last.text || last.reasoning, 120) : oneLine(primaryArg(parseArgs(last.call?.data?.arguments)), 120), startedAt: R.events[0]?.ts ?? R.t.createdAt, status: R.approvals.some((a) => a.status === 'pending') ? 'stopped' : 'working', steps: done.slice(-4).map((r) => ({ id: `s${r.i}`, label: r.type === 'model' ? 'Model call' : toolName(r), durationMs: r.dur })) }, maxSteps: 3, className: 'max-w-none' }, { block: true })}</div>`
}
function contextMeter() {
  const a = R.events.filter((e) => e.kind === 'llm.response' && e.attrs?.contextWindow).at(-1)?.attrs
  if (!a) return ''
  const used = a.contextUsed ?? a.tokensIn ?? 0, cached = Math.min(a.cacheRead ?? 0, used)
  return `<div class="run-ctx">${tuff('ContextWindowMeter', { variant: 'inline', warnAt: 0.8, data: { limit: a.contextWindow, model: a.model, segments: [{ id: 'cached', label: 'Cached prompt', tokens: cached, pinned: true }, { id: 'fresh', label: 'New input', tokens: Math.max(0, used - cached) }, { id: 'out', label: 'Output', tokens: a.tokensOut ?? 0 }] } })}</div>`
}

function renderRunShell() {
  const { t, dx, h } = R
  const s = t.stats
  const m = t.meta ?? {}
  const counts = { diagnosis: seriousCount(dx), guard: dx.security.length + dx.policyAudit.length + R.approvals.length, harness: h.tools.length }
  const root = dx.rootCause
  const bad = root && SEV_RANK[root.severity] <= 1
  const kids = t.children
  const outcome = R.row?.outcome ?? (t.status === 'running' ? 'running' : t.status === 'completed' ? 'succeeded' : t.status === 'unknown' ? 'unknown' : 'failed')
  const pending = R.approvals.filter((a) => a.status === 'pending')
  const sameTask = m.task ? (S.fleet?.threads ?? []).filter((x) => x.task === m.task && x.id !== t.id) : []
  $('#center').innerHTML = `
    <div class="run-head">
      <div class="crumbs-row"><div class="crumbs"><a href="#/runs">Runs</a>${icon('chevRight')}<a href="#/runs?project=${enc(m.project ?? '')}">${esc(m.project ?? harnessName(t.harness))}</a>${t.parentId ? `${icon('chevRight')}<a href="#/run/${enc(t.parentId)}">Parent run</a>` : ''}</div>
        <div class="run-actions">
          <a class="btn" href="#/profile/${enc(t.id)}">Profile</a><a class="btn" href="#/studio?session=${enc(t.id)}">Test</a>
          ${sameTask.length || R.row ? `<button class="btn" id="compare-btn">${icon('compare')}Compare</button>` : ''}
          <a class="btn" href="#/optimize?project=${enc(m.project ?? '')}&run=${enc(t.id)}">${icon('optimize')}Optimize</a>
          ${pending.length ? '' : `<select class="status-select" id="status" aria-label="Mark the run as"${gate('runs.edit')}>${Object.entries(STATUS_LABEL).map(([k, l]) => `<option value="${k}" ${k === t.status ? 'selected' : ''}>${l}</option>`).join('')}</select>`}
          <button class="icon-btn" id="annotate" title="Add an annotation" aria-label="Add an annotation"${gate('runs.edit')}>${icon('note')}</button>
          <a class="icon-btn" href="/api/threads/${enc(t.id)}/tape" download="tape-${esc(t.id)}.json" title="Download the replay tape" aria-label="Download replay tape">${icon('download')}</a>
          <button class="icon-btn" id="delete" title="Delete run" aria-label="Delete run"${gate('runs.delete')}>${icon('trash')}</button>
        </div>
      </div>
      <div class="top">
        <div class="run-id">
          <div class="run-title"><h1 id="title" title="${esc(t.title)}">${esc(t.title)}</h1><button class="icon-btn sm edit" id="edit-title" title="Rename run" aria-label="Rename run"${gate('runs.edit')}>${icon('pencil')}</button></div>
          <div class="run-facts">
            ${pending.length ? '<span class="outcome waiting">Awaiting approval</span>' : outcomePill(outcome)}
            ${m.env ? envTag(m.env) : ''}
            ${m.version ? `<span class="fact mono">${esc(m.version)}</span>` : ''}
            ${m.principal ? `<span class="fact" title="The agent acted on behalf of this employee and inherited their policy permissions">${avatar(m.principal.name, 'xs')}Acting for ${esc(m.principal.name)} <span class="faint">· ${esc(m.principal.role)}</span></span>` : ''}
            <span class="fact">${esc(harnessName(t.harness))} · <span class="mono">${esc(t.model ?? '–')}</span></span>
            ${h.config.mode ? `<span class="fact" title="${h.subtoolCalls} tools were called from inside programs">${icon('code')}${esc(h.config.mode)} mode</span>` : ''}
            ${kids.length ? `<button class="fact btn-like" id="kids-btn" aria-haspopup="true">${icon('bot')}${kids.length} subagent${kids.length === 1 ? '' : 's'}${icon('chevDown')}</button>` : ''}
            ${m.suite ? `<a class="fact btn-like" href="#/evals/${enc(m.suite)}">${icon('evals')}${esc(m.suite)} · ${esc(m.task ?? '')}</a>` : ''}
          </div>
          <div class="run-meta" style="margin-top:8px">${s.turns} turn${s.turns === 1 ? '' : 's'} · ${s.toolCalls} tool calls${s.toolErrors ? ` · <span class="bad">${s.toolErrors} failed</span>` : ''} · ${m.usageAvailable === false ? 'Usage and cost unavailable' : `${fmtN(s.tokensIn + s.tokensOut)} tokens · ${fmtCost(s.costUsd)}`} · ${fmtMs(s.durationMs)}</div>${contextMeter()}
        </div>

      </div>
      <div class="sub"><nav class="tabs-line uim-category-nav uim fill-panel stroke-lit">${TABS.map(([k, l]) => `<a href="#/run/${enc(t.id)}/${k}${R.sel != null ? `?sel=${R.sel}` : ''}" class="${k === R.tab ? 'on' : ''}">${l}${counts[k] ? `<span class="n">${counts[k]}</span>` : ''}</a>`).join('')}</nav>
      </div>
    </div>
    ${pending.length ? (() => { const p0 = pending[0]; let a0 = {}; try { a0 = JSON.parse(p0.args) } catch {} const amt = Object.entries(a0).find(([k]) => /amount|usd/i.test(k))?.[1]; return `<a class="banner warn" href="#/approvals/${enc(p0.id)}">${icon('wait')}<span class="ellip"><b>Awaiting approval</b> · <span class="mono">${esc(p0.tool)}</span>${typeof amt === 'number' ? ` for $${amt.toFixed(2)}` : ''} · ${esc(p0.matched?.[0]?.reason ?? 'held by policy')} · ${esc((p0.approvers ?? []).join(' or ') || 'an approver')} · ${agoLong(p0.requestedAt)}</span><span class="spacer"></span><span class="nowrap">Review request</span>${icon('chevRight')}</a>` })() : ''}
    ${liveStatus()}
    ${['trajectory', 'chat'].includes(R.tab) ? storyCard() : ''}
    <div class="view" id="view"></div>`
  bindRunHeader()
  const cb = $('#compare-btn')
  if (cb) cb.onclick = (e) => {
    e.stopPropagation()
    const others = (sameTask.length ? sameTask : (S.fleet?.threads ?? []).filter((x) => x.project === m.project && x.id !== t.id && x.env === m.env)).slice(0, 12)
    menuAt(cb, others.map((x) => `<a href="#/compare/${enc(t.id)}/${enc(x.id)}">${statusDot(x.status)}<span class="ellip">${esc(x.version ?? '')} ${esc(x.title)}</span><span class="faint mono small">${ago(x.createdAt)}</span></a>`).join('') || '<div class="small faint" style="padding:8px">No comparable runs</div>', sameTask.length ? 'Same task in other versions' : 'Recent runs of this agent')
  }
}

function menuAt(anchor, html, title = '') {
  $$('.menu').forEach((m) => m.remove())
  const r = anchor.getBoundingClientRect()
  const m = document.createElement('div')
  m.className = 'menu'
  m.style.position = 'fixed'; m.style.left = `${Math.min(r.left, innerWidth - 340)}px`; m.style.top = `${r.bottom + 6}px`
  m.innerHTML = (title ? `<div class="menu-title">${esc(title)}</div>` : '') + html
  document.body.appendChild(m)
  setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }))
}

// A plain-language account of the run with its key moments, generated from the records.
function storyCard() {
  const { t, dx } = R
  const m = t.meta ?? {}
  const tools = R.recs.filter((r) => r.type === 'tool' || r.type === 'subtool')
  const failed = tools.filter((r) => r.status === 'error' || r.status === 'open')
  const skills = R.h.skills.map((s) => s.name)
  const user = R.recs.find((r) => r.type === 'user')
  const finalText = [...R.recs].reverse().find((r) => r.type === 'model' && r.text)?.text
  const moments = []
  const first = (pred) => R.recs.find(pred)
  const pol = R.recs.filter((r) => r.type === 'policy')
  for (const p of pol) { const d = p.events[0].data; moments.push({ i: p.i, kind: d?.decision === 'deny' ? 'bad' : 'warn', text: `${d?.approval ? `Approval ${d.approval}${d.by ? ` by ${d.by}` : ''}` : policyLabel(d?.decision)} · ${p.name}` }) }
  const fe = failed[0]; if (fe) moments.push({ i: fe.i, kind: 'bad', text: `First failure · ${toolName(fe)}` })
  const sec = first((r) => r.type === 'security'); if (sec) moments.push({ i: sec.i, kind: 'bad', text: `Security · ${sec.events[0].data?.rule}` })
  const sk = first((r) => (r.type === 'tool' || r.type === 'subtool') && /^(skill|load_skill|Skill)$/.test(toolName(r))); if (sk) moments.push({ i: sk.i, kind: '', text: `Skill loaded · ${parseArgs(sk.call?.data?.arguments)?.name ?? ''}` })
  const cp = first((r) => r.type === 'checkpoint'); if (cp) moments.push({ i: cp.i, kind: '', text: 'Checkpoint' })
  const comp = R.recs.filter((r) => r.type === 'context').length; if (comp) moments.push({ i: first((r) => r.type === 'context').i, kind: 'warn', text: `${comp} compactions` })
  const who = m.principal ? `${m.principal.name} (${m.principal.role})` : 'A user'
  const ask = user ? `asked: “${esc(oneLine(user.text, 140))}”` : 'started the run'
  const did = `The agent made ${tools.length} tool call${tools.length === 1 ? '' : 's'}${skills.length ? `, loaded ${skills.map((x) => `<span class="mono">${esc(x)}</span>`).join(', ')}` : ''}${failed.length ? `, and <span class="bad">${failed.length} failed</span>` : ''}`
  const end = t.status === 'running' ? (R.approvals.some((a) => a.status === 'pending') ? 'It is waiting for a human decision.' : 'It has not finished.') : finalText ? `It finished with: “${esc(oneLine(finalText, 160))}”` : `It ended ${esc(t.status)}.`
  return `<div class="story compact">
    <div class="story-text">${esc(who)} ${ask} ${did}. ${end}${dx.rootCause && SEV_RANK[dx.rootCause.severity] <= 2 && !(dx.rootCause.title === 'Policy interventions' && t.status !== 'failed') ? ` <a class="story-root" href="#/run/${enc(t.id)}/diagnosis">${lchip(dx.rootCause.layer, dx.rootCause.severity)} ${esc(dx.rootCause.title)}</a>` : ''}</div>
    ${tools.length && tools.length <= 160 ? `<div class="story-px"><span class="small faint">Tool calls in order</span>${pixelGrid({ rows: [{ cells: tools.map((r) => { const held = r.events.some((e) => e.kind === 'policy.decision') || R.recs.some((p) => p.type === 'policy' && p.name === toolName(r) && Math.abs(p.ts - r.ts) < 2000); return { l: r.type === 'subtool' ? 2 : 3, tone: r.status === 'error' || r.status === 'open' ? 'bad' : held ? 'warn' : 'ok', title: `#${r.n} ${toolName(r)} · ${r.status === 'error' ? 'failed' : r.status === 'open' ? 'no result' : fmtMs(r.dur)}`, i: r.i } }) }], legend: false, size: 'sm' })}</div>` : ''}
    ${moments.filter((x) => !(R.approvals.some((a) => a.status === 'pending') && /Needs approval/.test(x.text))).length ? `<div class="moments">${moments.filter((x) => !(R.approvals.some((a) => a.status === 'pending') && /Needs approval/.test(x.text))).slice(0, 6).map((x) => `<button class="moment ${x.kind}" data-moment="${x.i}">${esc(x.text)}</button>`).join('')}</div>` : ''}
  </div>`
}

function bindRunHeader() {
  const { t } = R
  $$('.story [data-px]').forEach((b) => b.onclick = () => { const i = Number(b.dataset.px); if (R.tab !== 'trajectory') { location.hash = `#/run/${enc(R.id)}/trajectory?sel=${R.recs[i].seq}`; return } selectRec(i) })
  $$('[data-moment]').forEach((b) => b.onclick = () => { if (R.tab !== 'trajectory') { R.sel = R.recs[Number(b.dataset.moment)].seq; location.hash = `#/run/${enc(R.id)}/trajectory?sel=${R.sel}`; return } selectRec(Number(b.dataset.moment)) })
  const patch = async (b) => { await api('PATCH', `/api/threads/${enc(t.id)}`, b); Object.assign(R.t, b); await loadFleet(); hooks.renderSide() }
  const title = $('#title')
  const startEdit = () => { title.contentEditable = 'true'; title.focus(); document.getSelection().selectAllChildren(title) }
  if (can('runs.edit')) { $('#edit-title').onclick = startEdit; title.ondblclick = startEdit }
  title.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); title.blur() } if (e.key === 'Escape') { title.textContent = t.title; title.blur() } }
  title.onblur = async () => { title.contentEditable = 'false'; const v = title.textContent.trim(); if (v && v !== t.title) { await patch({ title: v }); toast('Run renamed') } else title.textContent = t.title }
  if ($('#status')) $('#status').onchange = async (e) => { await patch({ status: e.target.value }); renderRunShell(); renderTab(); toast(`Marked ${STATUS_LABEL[e.target.value].toLowerCase()}`) }
  $('#delete').onclick = async () => {
    if (!(await confirmAction({ title: `Delete “${t.title}”?`, description: `Its ${t.stats.events} events are removed. This cannot be undone.`, confirm: 'Delete run', danger: true }))) return
    await api('DELETE', `/api/threads/${enc(t.id)}`); await loadFleet(); location.hash = '#/'; toast('Run deleted')
  }
  $('#annotate').onclick = () => { renderInspector(); const n = $('#note-text'); if (n) { n.focus(); n.scrollIntoView({ block: 'center' }) } }
  const kb = $('#kids-btn')
  if (kb) kb.onclick = (e) => {
    e.stopPropagation()
    $$('.menu').forEach((m) => m.remove())
    const r = kb.getBoundingClientRect()
    const m = document.createElement('div')
    m.className = 'menu'
    m.style.left = `${r.left}px`; m.style.top = `${r.bottom + 4}px`; m.style.position = 'fixed'
    m.innerHTML = t.children.map((c) => `<a href="#/run/${enc(c.id)}">${statusDot(c.status)}<span class="ellip">${esc(c.title)}</span></a>`).join('')
    document.body.appendChild(m)
    setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }))
  }
}

export async function renderTab() {
  disposeInspection()
  await dispose3d()
  stopPlay()
  const el = $('#view')
  if (!el) return
  const fn = { inspect: el => renderInspection(el, R, { onSelect: seq => { const record=R.recs.find(r=>r.type!=='turn'&&r.events.some(event=>event.seq===seq));if(record)selectRec(record.i,{scroll:false,inspect:false}) } }), debugger: el => renderDebugger(el, R), system: el => renderSystem(el, R), chat: tabChat, trajectory: tabTrajectory, harness: tabHarness, graph: tabGraph, diagnosis: tabDiagnosis, guard: tabGuard, recovery: tabRecovery, forecast: tabForecast, charts: el => renderRunCharts(el, R) }[R.tab]
  await fn(el)
}

// ---------------------------------------------------------------- trajectory
function matchesFilter(r) {
  if (R.filter === 'model' && r.type !== 'model') return false
  if (R.filter === 'tool' && r.type !== 'tool' && r.type !== 'subtool') return false
  if (R.filter === 'errors' && r.status !== 'error' && r.status !== 'open') return false
  if (R.filter === 'flagged' && !isFlagged(r)) return false
  if (!rangeMatches(r,R.focus)) return false
  const q = R.q.toLowerCase()
  if (q && R.searchQuery === q && R.searchMatches) return r.events.some(e => R.searchMatches.has(e.seq))
  if (q && !`${r.type} ${toolName(r)} ${JSON.stringify(r.events.map((e) => e.data))}`.toLowerCase().includes(q)) return false
  return true
}
function visibleRecs() {
  const filtering = R.filter !== 'all' || R.q || R.focus
  return R.recs.filter((r) => {
    if (r.type === 'turn') return R.show.turns
    if (!R.show.calls && r.type === 'subtool' && !filtering) return false
    if (!filtering && R.show.turns && r.turnI != null && R.folded.has(r.turnI)) return false
    return matchesFilter(r)
  })
}

function tabTrajectory(el) {
  const recs = R.recs.filter((r) => r.type !== 'turn')
  const n = { all: recs.length, model: recs.filter((r) => r.type === 'model').length, tool: recs.filter((r) => r.type === 'tool' || r.type === 'subtool').length, errors: recs.filter((r) => r.status === 'error' || r.status === 'open').length, flagged: recs.filter(isFlagged).length }
  const f = (k, l) => `<button class="${R.filter === k ? 'on' : ''}" data-f="${k}">${l}<span class="n">${n[k]}</span></button>`
  const tg = (k, ic, l, tip) => `<button class="tgl ${R.show[k] ? 'on' : ''}" data-show="${k}" title="${tip}">${ic === 'box' ? '<span class="box"></span>' : icon(ic)}${l}</button>`
  el.innerHTML = `
    <div class="toolbar traj-tools" style="margin-top:0">
      <div class="seg cult-segmented" data-segment="trace-filter" role="group" aria-label="Event kind">${f('all', 'All')}${f('model', 'Assistant')}${f('tool', 'Tools')}${f('errors', 'Errors')}${f('flagged', 'Flagged')}</div>
      <details class="trace-view" id="trace-view"><summary class="btn">View ${icon('chevDown')}</summary><div class="trace-view-menu">${tg('duration', 'box', 'Timeline', 'Show the timeline and durations')}${tg('turns', 'box', 'Turns', 'Group by turn')}${tg('calls', 'box', 'Subtools', 'Show subtool calls made inside programs')}</div></details>
      <span class="spacer"></span>
      <label class="search cult-search">${icon('search')}<input class="cult-input" id="lq" aria-label="Search events" placeholder="Search" value="${esc(R.q)}" autocomplete="off"><button type="button" id="lq-clear" aria-label="Clear search" ${!R.q?'hidden':''}>${icon('x')}</button></label>
      <span class="focus-note" id="focus-note"></span>
    </div><div class="toolbar trace-playback">${transportHtml()}

    </div>
    ${R.show.duration ? `<div class="trace-scale toolbar"><div class="seg cult-segmented" data-segment="trace-axis" role="group" aria-label="Timeline scale"><button data-axis="steps" class="${R.axis === 'steps' ? 'on' : ''}">Steps</button><button data-axis="clock" class="${R.axis === 'clock' ? 'on' : ''}">Clock</button></div><button class="icon-btn sm" data-zoom="in" aria-label="Zoom timeline in" title="Zoom in">${icon('plus')}</button><button class="icon-btn sm" data-zoom="out" aria-label="Zoom timeline out" title="Zoom out" ${!R.zoom ? 'disabled' : ''}>−</button><button class="btn ghost" id="pan-mode" aria-pressed="${!!R.pan}" title="Drag timeline to pan; Shift+wheel also pans">Pan</button><button class="icon-btn sm" data-pan="prev" aria-label="Pan timeline left" ${!R.zoom || R.zoom[0] === 0 ? 'disabled' : ''}>${icon('chevLeft')}</button><button class="icon-btn sm" data-pan="next" aria-label="Pan timeline right" ${!R.zoom || R.zoom[1] >= R.recs.length-1 ? 'disabled' : ''}>${icon('chevRight')}</button><button class="btn" id="focus-selected" ${R.sel == null ? 'disabled' : ''}>Focus selected</button><button class="btn" id="reset-zoom" ${!R.zoom && !R.focus ? 'disabled' : ''}>Reset view</button><span id="trace-range" class="small faint" role="status"></span><span id="trace-selection" class="small faint"></span></div><div class="overview" id="ov">${overviewPlot()}</div><div class="ov-legend"><span><i class="m"></i>Model call</span><span><i class="t"></i>Tool call</span><span><i class="e"></i>Failed or held</span></div>` : ''}
    <table class="ledger"><colgroup><col class="c-rail"><col class="c-tag"><col>${R.show.duration ? '<col class="c-dur">' : ''}</colgroup><tbody id="lrows"></tbody></table>
    <div class="row small faint" style="margin-top:12px;gap:12px"><span><span class="kbd">J</span> <span class="kbd">K</span> step</span><span><span class="kbd">F</span> next flagged</span><span><span class="kbd">Space</span> play</span></div>`
  const menu=$('.trace-view-menu',el), transport=$('.trace-transport',el)
  if(menu&&transport){
    transport.append($('#lq',el).closest('label'),$('#trace-view',el))
    for(const node of [...transport.children])if(node.matches('label,[data-nav="first"],[data-nav="last"],[data-nav="prev-flag"],[data-nav="next-flag"]')&&!node.classList.contains('search'))menu.append(node)
    const view=$('#trace-view',el)
    view.addEventListener('keydown',e=>{if(e.key==='Escape'){view.open=false;view.querySelector('summary').focus();e.stopPropagation()}})
    view.addEventListener('focusout',()=>{requestAnimationFrame(()=>{if(!view.contains(document.activeElement))view.open=false})})
    el.addEventListener('pointerdown',e=>{if(!view.contains(e.target))view.open=false})
  }
  renderLedger()
  if (R.show.duration) bindTimeline()
  const lq = $('#lq')
  let searchTimer
  lq.oninput = () => { R.q = lq.value; $('#lq-clear',el).hidden=!R.q; R.ledgerOffset = 0; renderLedger(); clearTimeout(searchTimer); const id = R.id, q = R.q.toLowerCase(); searchTimer = setTimeout(async () => { if (!q) return; try { const hits = await get(`/api/threads/${enc(id)}/events/search?q=${enc(q)}`); if (R?.id === id && R.q.toLowerCase() === q) { R.searchQuery = q; R.searchMatches = new Set(hits); renderLedger() } } catch(e) { toast(e.message,'err') } }, 200) }
  $('#lq-clear',el).onclick=()=>{lq.value='';lq.dispatchEvent(new Event('input',{bubbles:true}));lq.focus()}
  $$('[data-f]', el).forEach((b) => b.onclick = () => { R.filter = b.dataset.f; $$('[data-f]', el).forEach((x) => x.classList.toggle('on', x === b)); renderLedger() })
  $$('[data-show]', el).forEach((b) => b.onclick = () => { R.show = { ...R.show, [b.dataset.show]: !R.show[b.dataset.show] }; tabTrajectory(el) })
  bindTransport(el)
  $$('[data-axis]',el).forEach(b => b.onclick=()=>{R.axis=b.dataset.axis;R.focus=null;stopPlay();tabTrajectory(el)})
  $$('[data-zoom]',el).forEach(b=>b.onclick=()=>setTimelineWindow(zoomRange(R.recs.length,R.zoom,b.dataset.zoom==='in'?.5:2,selectedRec()?.i)))
  $$('[data-pan]',el).forEach(b=>b.onclick=()=>setTimelineWindow(panRange(R.recs.length,R.zoom,(R.zoom?.[1]-R.zoom?.[0]+1)*.7*(b.dataset.pan==='next'?1:-1))))
  if($('#pan-mode',el))$('#pan-mode',el).onclick=()=>{R.pan=!R.pan;if(R.pan&&!R.zoom){setTimelineWindow(zoomRange(R.recs.length,null,.5,selectedRec()?.i));return}$('#pan-mode',el).setAttribute('aria-pressed',String(R.pan));$('#ov-track')?.classList.toggle('panning',R.pan)}
  if ($('#focus-selected',el)) $('#focus-selected',el).onclick=()=>{const r=selectedRec();if(!r)return;R.zoom=[Math.max(0,r.i-30),Math.min(R.recs.length-1,r.i+30)];R.focus=null;R.ledgerOffset=0;tabTrajectory(el)}
  if ($('#reset-zoom',el)) $('#reset-zoom',el).onclick=()=>{R.zoom=null;R.focus=null;R.ledgerOffset=0;R.followSelection=true;R.pan=false;tabTrajectory(el)}
  bindSegmentedControls(el)
  updateCounter()
}

const timelineLane=r=>['user','injected'].includes(r.type)?0:['model','request'].includes(r.type)?1:['tool','subtool'].includes(r.type)?2:3
function overviewPlot() {
  if (!R.recs.length) return emptyState('No events', '', { ic: 'Tray' })
  const domain = timelineDomain(R.recs,R.axis,R.zoom)
  const groups = timelineGroups(domain,timelineLane,isFlagged)
  const selected=selectedRec()
  const rows=[0,1,2,3].map(l=>groups.filter(g=>g.lane===l).map(g=>{
    const r=g.record, cls=g.error?'err':l===0?'user':l===1?'model':l===2?'tool':'state'
    return `<button type="button" class="ov-span ${cls} ${selected&&timelineLane(selected)===g.lane&&selected.i>=g.first&&selected.i<=g.last?'cur':''}" data-i="${r.i}" data-lane="${g.lane}" data-first="${g.first}" data-last="${g.last}" style="left:${Math.min(99.7,g.left)}%;width:${Math.max(.3,Math.min(100-g.left,g.right-g.left))}%" title="${esc(`${g.count>1?`${g.count} events · zoom · `:''}${['tool','subtool'].includes(r.type)?toolName(r):KIND[r.type]} · ${titleOf(r).slice(0,80)} · ${r.dur==null?'Duration unavailable':fmtMs(r.dur)} · ${r.status??(g.error?'Flagged':'Recorded')}`)}" aria-label="${esc(g.count>1?`Zoom into ${g.count} events`:`Select event ${r.seq}: ${titleOf(r).slice(0,80)}`)}"></button>`
  }).join(''))
  const ticks=[0,.25,.5,.75,1].map(f=>`<span style="left:${f*100}%">${R.axis==='clock'?fmtMs((domain.max-domain.min)*f):`#${Math.round(domain.at(f))+1}`}</span>`).join('')
  return `<div class="ov-plot"><div class="ov-labels"><span>Input</span><span>Model</span><span>Tool</span><span>State</span></div><div class="ov-track ${R.pan?'panning':''}" id="ov-track" tabindex="0" aria-label="Timeline. Arrow keys pan; plus and minus zoom. Drag to select a range."><div class="ov-lanes">${rows.map(row=>`<div class="ov-lane">${row}</div>`).join('')}</div><div class="ov-sel" id="ov-sel" hidden></div><div class="ov-cursor" id="ov-cursor" hidden></div></div></div><div class="ov-axis"><span></span><div class="ticks">${ticks}</div></div>`
}
function setTimelineWindow(range){stopPlay();R.zoom=range;R.focus=null;R.ledgerOffset=0;tabTrajectory($('#view'))}
function bindTimeline() {
  const track=$('#ov-track');if(!track)return
  const domain=timelineDomain(R.recs,R.axis,R.zoom),selection=$('#ov-sel')
  const fraction=x=>{const box=track.getBoundingClientRect();return Math.max(0,Math.min(1,(x-box.left-8)/Math.max(1,box.width-16)))}
  let down=null
  const focus=(a,b)=>{R.focus={mode:R.axis,from:Math.min(a,b),to:Math.max(a,b)};R.ledgerOffset=0;renderLedger();showRange()}
  const showRange=()=>{
    selection.hidden=!R.focus||R.focus.mode!==R.axis
    if(R.focus&&R.focus.mode===R.axis){selection.style.left=`calc(8px + (100% - 16px) * ${domain.percent(R.focus.from)/100})`;selection.style.width=`calc((100% - 16px) * ${(domain.percent(R.focus.to)-domain.percent(R.focus.from))/100})`}
    const rangeLabel=$('#trace-range');if(rangeLabel)rangeLabel.textContent=R.focus?`Selected range: ${R.axis==='clock'?fmtMs(R.focus.from-domain.min):'#'+(Math.round(R.focus.from)+1)} – ${R.axis==='clock'?fmtMs(R.focus.to-domain.min):'#'+(Math.round(R.focus.to)+1)}`:R.zoom?`Showing steps ${R.zoom[0]+1}–${R.zoom[1]+1}`:''
    const note=$('#focus-note');if(note){note.innerHTML=R.focus?'<button class="btn ghost" id="clear-focus">Clear range</button>':'';if(R.focus)$('#clear-focus').onclick=()=>{R.focus=null;showRange();renderLedger()}}
  }
  track.onpointerdown=e=>{if(e.button!==0&&e.button!==1)return;stopPlay();down={x:e.clientX,y:e.clientY,pan:R.pan||e.button===1||e.altKey};track.setPointerCapture(e.pointerId)}
  track.onpointermove=e=>{if(!down||Math.abs(e.clientX-down.x)<5)return;if(down.pan){track.style.setProperty('--pan-drag',`${e.clientX-down.x}px`);return}selection.hidden=false;selection.style.left=`calc(8px + (100% - 16px) * ${Math.min(fraction(down.x),fraction(e.clientX))})`;selection.style.width=`calc((100% - 16px) * ${Math.abs(fraction(e.clientX)-fraction(down.x))})`}
  track.onpointerup=e=>{
    if(!down)return
    track.style.removeProperty('--pan-drag')
    if(Math.abs(e.clientX-down.x)>=5&&down.pan){const count=(R.zoom?.[1]??R.recs.length-1)-(R.zoom?.[0]??0)+1;const range=panRange(R.recs.length,R.zoom,(fraction(down.x)-fraction(e.clientX))*count);down=null;setTimelineWindow(range);return}
    else if(Math.abs(e.clientX-down.x)>=5)focus(domain.at(fraction(down.x)),domain.at(fraction(e.clientX)))
    else {
      const hit=document.elementsFromPoint(e.clientX,e.clientY).find(n=>n.matches?.('.ov-span'))
      if(hit&&Number(hit.dataset.first)!==Number(hit.dataset.last)){down=null;setTimelineWindow([Number(hit.dataset.first),Number(hit.dataset.last)]);return}
      else if(hit)selectRec(Number(hit.dataset.i))
      else{const value=domain.at(fraction(e.clientX));const r=domain.records.reduce((best,r)=>!best||Math.abs(domain.value(r)-value)<Math.abs(domain.value(best)-value)?r:best,null);if(r)selectRec(r.i)}
    }
    down=null;showRange()
  }
  track.onpointercancel=()=>{down=null;track.style.removeProperty('--pan-drag');showRange()}
  track.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.shiftKey)return;e.preventDefault();if(e.ctrlKey){const nearest=domain.records.reduce((best,r)=>!best||Math.abs(domain.value(r)-domain.at(fraction(e.clientX)))<Math.abs(domain.value(best)-domain.at(fraction(e.clientX)))?r:best,null);setTimelineWindow(zoomRange(R.recs.length,R.zoom,e.deltaY>0?1.5:1/1.5,nearest?.i))}else setTimelineWindow(panRange(R.recs.length,R.zoom,Math.sign(e.deltaY||e.deltaX)*((R.zoom?.[1]??0)-(R.zoom?.[0]??0)+1)*.2))},{passive:false})
  track.onkeydown=e=>{if(['ArrowLeft','ArrowRight','+','=','-'].includes(e.key)){e.preventDefault();e.stopPropagation();if(e.key==='ArrowLeft'||e.key==='ArrowRight')setTimelineWindow(panRange(R.recs.length,R.zoom,((R.zoom?.[1]??0)-(R.zoom?.[0]??0)+1)*.2*(e.key==='ArrowRight'?1:-1)));else setTimelineWindow(zoomRange(R.recs.length,R.zoom,e.key==='-'?2:.5,selectedRec()?.i));$('#ov-track')?.focus();return}const hit=e.target.closest('.ov-span');if(hit&&(e.key==='Enter'||e.key===' ')){e.preventDefault();e.stopPropagation();if(Number(hit.dataset.first)!==Number(hit.dataset.last))setTimelineWindow([Number(hit.dataset.first),Number(hit.dataset.last)]);else selectRec(Number(hit.dataset.i))}}
  track.oncontextmenu=e=>{e.preventDefault();R.focus=null;showRange();renderLedger()}
  showRange()
}

// Markers from run learning (re-read, check failed, retried unchanged…), loaded once per run and drawn on ledger rows.
function learnMarks(r) {
  if (R.marks === undefined) { R.marks = null; const id = R.id; get(`/api/threads/${enc(id)}/learn`).then(L => { if (R?.id !== id) return; R.marks = L.marks ?? {}; renderLedger() }).catch(() => { if (R?.id === id) R.marks = {} }) }
  if (!R.marks) return ''
  const seen = new Set(), out = []
  for (const e of r.events ?? []) for (const m of R.marks[e.seq] ?? []) if (!seen.has(m.kind)) { seen.add(m.kind); out.push(m) }
  return out.length ? `<span class="lmarks">${out.map(m => `<a class="lmark ${m.tone}" href="#/run/${enc(R.id)}/system" title="From the System tab: ${esc(m.label)}">${esc(m.label)}</a>`).join('')}</span>` : ''
}

function renderLedger() {
  const body = $('#lrows')
  if (!body) return
  const vis = visibleRecs()
  const allRows = vis.filter((r, k) => r.type !== 'turn' || R.folded.has(r.i) || (vis[k + 1] && vis[k + 1].type !== 'turn'))
  const selI = selectedRec()?.i
  let offset = Math.max(0, Math.min(R.ledgerOffset ?? 0, Math.max(0, allRows.length - 1)))
  const selectedIndex = allRows.findIndex(r => r.i === selI)
  if (R.followSelection && selectedIndex >= 0) offset = pageOffset(allRows,selI,150)
  R.followSelection = false; R.ledgerOffset = offset
  const rows = allRows.slice(offset, offset + 150)
  let pager = $('#ledger-pager')
  if (!pager) { pager = document.createElement('div'); pager.id = 'ledger-pager'; pager.className = 'toolbar'; body.closest('table').after(pager) }
  pager.innerHTML = `<button class="btn" data-page="prev" ${offset === 0 ? 'disabled' : ''}>Previous</button><span class="mono small">${allRows.length ? offset + 1 : 0}–${Math.min(offset + 150, allRows.length)} / ${allRows.length}</span><button class="btn" data-page="next" ${offset + 150 >= allRows.length ? 'disabled' : ''}>Next</button>`
  pager.onclick = e => { const b = e.target.closest('[data-page]'); if (!b) return; R.ledgerOffset = Math.max(0, offset + (b.dataset.page === 'next' ? 150 : -150)); renderLedger() }
  const cols = R.show.duration ? 4 : 3
  body.innerHTML = rows.map((r) => {
    if (r.type === 'turn') {
      const st = r.stats
      return `<tr class="turn ${R.folded.has(r.i) ? 'folded' : ''}" data-turn="${r.i}"><td colspan="${cols}"><span class="caret">${icon('chevDown')}</span> Turn ${r.turn ?? ''}<span class="faint mono" style="margin-left:12px">${clock(r.ts)} · ${st.recs} events · ${st.tools} tool calls${st.errors ? ` · <span style="color:var(--err)">${st.errors} failed</span>` : ''} · ${fmtMs(st.end - st.start)}</span></td></tr>`
    }
    const tag = r.type === 'error' || r.type === 'security' ? 'err' : TAG_CLASS[r.type] ?? ''
    return `<tr class="rec d${r.depth} k-${r.type} ${r.i === selI ? 'sel' : ''} ${isFlagged(r) ? 'flagged' : ''}" data-i="${r.i}">
      <td class="rail">${r.stepStart ? `<span class="stepno" title="Step ${r.step}">${r.step}</span>` : ''}</td>
      <td class="tagc"><span class="ktag ${tag}">${KIND[r.type]}</span></td>
      <td class="content">${contentOf(r)}${learnMarks(r)}</td>
      ${R.show.duration ? `<td class="dur">${r.dur != null ? fmtMs(r.dur) : ''}</td>` : ''}</tr>`
  }).join('') || `<tr><td colspan="${cols}" class="empty">No events match</td></tr>`
  body.onclick = (e) => {
    const turn = e.target.closest('tr.turn')
    if (turn) { const i = Number(turn.dataset.turn); R.folded.has(i) ? R.folded.delete(i) : R.folded.add(i); renderLedger(); return }
    const tr = e.target.closest('tr.rec'); if (tr) selectRec(Number(tr.dataset.i))
  }
  bindRowTips(body)
  const visSet = new Set(vis.map((r) => r.i))
  $$('.ov-span').forEach((s) => s.classList.toggle('dim', !visSet.has(Number(s.dataset.i))))
  updateCounter()
}

// Hovering a row for a moment shows its full call → result, like the DSH ledger.
let tipTimer = null
function bindRowTips(body) {
  const hide = () => { clearTimeout(tipTimer); $$('.rowtip').forEach((t) => t.remove()) }
  body.onmouseover = (e) => {
    const tr = e.target.closest('tr.rec')
    hide()
    if (!tr) return
    tipTimer = setTimeout(() => {
      const r = R.recs[Number(tr.dataset.i)]
      const text = r.type === 'tool' || r.type === 'subtool' ? `${toolName(r)} ${txt(r.call?.data?.arguments).slice(0, 900)}${r.result ? ` → ${txt(r.result.data?.output).slice(0, 900)}` : ''}` : r.type === 'model' ? (r.text || r.reasoning || titleOf(r)).slice(0, 1400) : (r.text ?? txt(r.events[0].data)).slice(0, 1400)
      const t = document.createElement('div'); t.className = 'rowtip'; t.textContent = text
      document.body.appendChild(t)
      const b = tr.getBoundingClientRect()
      t.style.left = `${Math.min(b.left + 160, innerWidth - t.offsetWidth - 16)}px`
      t.style.top = `${b.top - t.offsetHeight - 6 > 8 ? b.top - t.offsetHeight - 6 : b.bottom + 6}px`
    }, 500)
  }
  body.onmouseleave = hide
}

const selectedRec = () => (R?.sel == null ? null : (R.selectedIndex != null && R.recs[R.selectedIndex]?.seq === R.sel ? R.recs[R.selectedIndex] : null) ?? R.recs.find((r) => r.type !== 'turn' && (r.seq === R.sel || r.events.some((e) => e.seq === R.sel))) ?? null)
let scrubber = null, scrubberHost = null, scrubberLoading = null
function transportHtml() {
  const button=(dir,ic,label)=>`<button type="button" class="icon-btn sm" data-nav="${dir}" title="${label}" aria-label="${label}">${icon(ic)}</button>`
  return `<div class="trace-transport controls uim fill-panel stroke-lit" role="group" aria-label="Recorded event playback">${button('first','skipBack','First event')}${button('prev','chevLeft','Previous event (K)')}<button type="button" class="icon-btn sm" id="play" aria-label="Play recording" aria-pressed="false" title="Play recording (Space)">${icon('play')}</button>${button('next','chevRight','Next event (J)')}${button('last','skipFwd','Last event')}<select class="field compact" id="play-speed" aria-label="Playback speed">${[.5,1,2,4].map(speed=>`<option value="${speed}" ${speed===R.speed?'selected':''}>${speed}×</option>`).join('')}</select><span class="counter" id="counter" aria-live="off"></span><label class="small"><input type="checkbox" id="play-break" ${R.pauseOnFlag!==false?'checked':''}> Pause on flagged</label><label class="small"><input type="checkbox" id="play-follow" ${R.playFollow!==false?'checked':''}> Follow</label><label class="small">Event <input class="field compact" id="seek-event" type="number" min="0" value="${R.sel??''}" aria-label="Jump to event number" style="width:82px"></label><button type="button" class="btn ghost" data-nav="prev-flag" aria-label="Previous flagged event">← Flag</button><button type="button" class="btn ghost" data-nav="next-flag" aria-label="Next flagged event">Flag →</button></div><div class="trace-scrub" id="trace-scrubber"><input id="event-position" type="range" min="0" max="0" value="0" aria-label="Event position"></div>`
}
function bindTransport(el) {
  $$('[data-nav]',el).forEach(b=>b.onclick=()=>{stopPlay();navRec(b.dataset.nav)})
  const play=$('#play',el);if(play)play.onclick=togglePlay
  const pauseFlag=$('#play-break',el);if(pauseFlag)pauseFlag.onchange=()=>{R.pauseOnFlag=pauseFlag.checked}
  const follow=$('#play-follow',el);if(follow)follow.onchange=()=>{R.playFollow=follow.checked}
  const seek=$('#seek-event',el);if(seek)seek.onkeydown=e=>{if(e.key!=='Enter')return;e.preventDefault();stopPlay();const row=R.recs.find(r=>r.type!=='turn'&&(r.seq===Number(seek.value)||r.events.some(x=>x.seq===Number(seek.value))));if(row){R.focus=null;R.filter='all';R.q='';if(R.tab==='trajectory')tabTrajectory($('#view'));selectRec(row.i)}else toast('Event not found','err')}

  const speed=$('#play-speed',el);if(speed)speed.onchange=()=>{R.speed=Number(speed.value)}
  const choose=value=>{stopPlay();const r=visibleRecs().filter(r=>r.type!=='turn')[Number(value)];if(r)selectRec(r.i,{scroll:false})}
  const scrub=$('#event-position',el);if(scrub)scrub.oninput=()=>choose(scrub.value)
  const host=$('#trace-scrubber',el)
  if(host){scrubber?.destroy();scrubber=null;scrubberHost=host;scrubberLoading??=import('./vendor/controls.js');scrubberLoading.then(module=>{if(!host.isConnected||scrubberHost!==host)return;const vis=visibleRecs().filter(r=>r.type!=='turn');scrubber=module.mountScrubber(host,{value:Math.max(0,vis.findIndex(r=>r.i===selectedRec()?.i)),max:Math.max(0,vis.length-1),onChange:choose,label:'Event position',disabled:!vis.length});updateCounter()}).catch(()=>{})}
}
function updateCounter() {
  if(!R)return
  const vis=visibleRecs().filter(r=>r.type!=='turn'),selected=selectedRec(),index=vis.findIndex(r=>r.i===selected?.i)
  const counter=$('#counter');if(counter)counter.textContent=index>=0?`Step ${index+1} / ${vis.length}`:`${vis.length} steps`
  $$('[data-nav]').forEach(b=>{const target=navigationTarget(vis,selected?.i,b.dataset.nav,isFlagged);b.disabled=!target||target.i===selected?.i})
  const play=$('#play');if(play){play.disabled=!vis.length;play.setAttribute('aria-pressed',String(!!playTimer));play.setAttribute('aria-label',playTimer?'Pause recording':'Play recording');play.title=playTimer?'Pause recording (Space)':'Play recording (Space)';play.innerHTML=icon(playTimer?'pause':'play')}
  const scrub=$('#event-position');if(scrub){scrub.max=String(Math.max(0,vis.length-1));scrub.value=String(Math.max(0,index));scrub.disabled=!vis.length;scrub.setAttribute('aria-valuetext',index>=0?`Step ${index+1}, event ${selected.seq}`:'No event selected')}
  if(scrubber&&scrubberHost?.isConnected)scrubber.update({value:Math.max(0,index),max:Math.max(0,vis.length-1),disabled:!vis.length})
  const seek=$('#seek-event');if(seek&&document.activeElement!==seek)seek.value=R.sel??''
  const focus=$('#focus-selected');if(focus)focus.disabled=!selected
  const label=$('#trace-selection');if(label)label.textContent=selected?`#${selected.seq} · ${['tool','subtool'].includes(selected.type)?toolName(selected):KIND[selected.type]}${selected.dur!=null?` · ${fmtMs(selected.dur)}`:''}`:''
  const graphLink=$('#graph-event-link');if(graphLink){graphLink.hidden=!selected;if(selected){graphLink.href=`#/run/${enc(R.id)}/trajectory?sel=${selected.seq}`;graphLink.textContent=`Open event #${selected.seq}`}}
  const cursor=$('#ov-cursor');if(cursor){const domain=timelineDomain(R.recs,R.axis,R.zoom);cursor.hidden=!selected||!domain.records.some(r=>r.i===selected.i);if(!cursor.hidden)cursor.style.left=`calc(8px + (100% - 16px) * ${domain.percent(domain.value(selected))/100})`}
  $$('.run-head .tabs-line a').forEach(a=>{const url=new URL(a.href);if(R.sel!=null)url.hash=url.hash.split('?')[0]+`?sel=${R.sel}`;else url.hash=url.hash.split('?')[0];a.href=url.href})
}
async function selectRec(i,{scroll=true,inspect=true}={}) {
  const r=R?.recs[i];if(!r)return
  R.sel=r.seq;R.selectedIndex=r.i;R.followSelection=true
  const reveal=!matchesFilter(r)||(!R.show.calls&&r.type==='subtool')
  if(reveal){R.filter='all';R.q='';R.focus=null;R.zoom=null;R.show.calls=true}
  if(r.turnI!=null)R.folded.delete(r.turnI)
  if(R.tab==='trajectory'){if(reveal)tabTrajectory($('#view'));else renderLedger()}
  if(R.tab==='chat'){const offset=Math.floor(i/100)*100;if(R.chatOffset!==offset){R.chatOffset=offset;tabChat($('#view'))}}
  const selectionQuery=new URLSearchParams(location.hash.split('?')[1]??'');selectionQuery.set('sel',String(r.seq));history.replaceState(null,'',`#/run/${enc(R.id)}/${R.tab}?${selectionQuery}`)
  $$('#lrows tr.rec').forEach(tr=>tr.classList.toggle('sel',Number(tr.dataset.i)===i))
  $$('.ov-span').forEach(span=>span.classList.toggle('cur',timelineLane(r)===Number(span.dataset.lane)&&i>=Number(span.dataset.first)&&i<=Number(span.dataset.last)))
  $$('.chat [data-i]').forEach(node=>node.classList.toggle('sel',Number(node.dataset.i)===i))
  if(scroll)($(`#lrows tr[data-i="${i}"]`)??$(`.chat [data-i="${i}"]`))?.scrollIntoView({block:'nearest'})
  updateCounter();dispatchEvent(new CustomEvent('aho:select-event',{detail:{threadId:R.id,seq:r.seq}}));if(inspect)await renderInspector()
}
function clearSelection(){stopPlay();R.sel=null;R.selectedIndex=null;dispatchEvent(new CustomEvent('aho:select-event',{detail:{threadId:R.id,seq:null}}));{const q=new URLSearchParams(location.hash.split('?')[1]??'');q.delete('sel');history.replaceState(null,'',`#/run/${enc(R.id)}/${R.tab}${q.size?'?'+q:''}`)};$$('#lrows tr.rec.sel,.chat .sel,.ov-span.cur').forEach(node=>node.classList.remove('sel','cur'));updateCounter();renderInspector()}
function navRec(direction){const vis=visibleRecs().filter(r=>r.type!=='turn'),next=navigationTarget(vis,selectedRec()?.i,direction,isFlagged);if(next)selectRec(next.i);return next}
let playTimer=null,playGeneration=0
function togglePlay(){
  if(playTimer)return stopPlay()
  const vis=visibleRecs().filter(r=>r.type!=='turn');if(!vis.length)return
  const generation=++playGeneration,id=R.id
  if(selectedRec()?.i===vis.at(-1).i){R.sel=null;R.selectedIndex=null}
  const tick=async()=>{if(generation!==playGeneration||R?.id!==id||!['trajectory','chat'].includes(R.tab))return
    const next=navigationTarget(visibleRecs().filter(r=>r.type!=='turn'),selectedRec()?.i,'next',isFlagged)
    if(!next){stopPlay();return}
    try { await selectRec(next.i,{scroll:R.playFollow!==false}) } catch(error) { stopPlay();toast(error.message,'err');return }
    if(R.pauseOnFlag!==false&&isFlagged(next)){stopPlay();toast(`Paused at flagged event #${next.seq}`);return}
    if(generation!==playGeneration)return
    playTimer=setTimeout(tick,600/(R.speed||1));updateCounter()
  }
  playTimer=setTimeout(tick,0);updateCounter()
}
export function stopPlay(){clearTimeout(playTimer);playTimer=null;playGeneration++;updateCounter()}
addEventListener('keydown',e=>{
  if(!R||!['trajectory','chat'].includes(R.tab)||isTyping()||e.metaKey||e.ctrlKey||e.altKey)return
  if(e.target.closest?.('button,select,input,a,[role="dialog"],[role="slider"]'))return
  const key=e.key.toLowerCase()
  if(key==='j'||e.key==='ArrowDown'){e.preventDefault();stopPlay();navRec('next')}
  else if(key==='k'||e.key==='ArrowUp'){e.preventDefault();stopPlay();navRec('prev')}
  else if(key==='f'){e.preventDefault();stopPlay();navRec(e.shiftKey?'prev-flag':'next-flag')}
  else if(e.key==='Home'){e.preventDefault();stopPlay();navRec('first')}
  else if(e.key==='End'){e.preventDefault();stopPlay();navRec('last')}
  else if(e.key===' '){e.preventDefault();togglePlay()}
  else if(e.key==='Escape'&&R.sel!=null)clearSelection()
})

// ---------------------------------------------------------------- inspector (details column)
const ITABS = [['summary', 'Summary'], ['code', 'Code'], ['input', 'Input'], ['result', 'Result'], ['schema', 'Schema'], ['timing', 'Timing'], ['state', 'State']]
function inspectorTabs(r) {
  const isTool = r.type === 'tool' || r.type === 'subtool'
  const code = isTool ? codeOf(r.call?.data?.arguments) : null
  return ITABS.filter(([k]) => (k === 'code' ? !!code : k === 'schema' ? isTool : k === 'result' ? (isTool || r.type === 'model') : true))
}

async function renderInspector() {
  const d = $('#details')
  if (!R || !d) return
  const r = selectedRec()
  setDetails(!!r)
  if (!r) { d.replaceChildren(); return }
  if (r.events.some(e => e.summary)) {
    const id = R.id, seq = R.sel
    d.innerHTML = '<div class="insp-body">Loading event…</div>'
    try {
      const events = await get(`/api/threads/${enc(id)}/events?seqs=${r.events.map(e => e.seq).join(',')}`)
      if (!R || R.id !== id || R.sel !== seq) return
      const full = new Map(events.map(e => [e.seq,e]))
      r.events = r.events.map(e => full.get(e.seq) ?? e)
      if (r.call) r.call = full.get(r.call.seq) ?? r.call
      if (r.result) r.result = full.get(r.result.seq) ?? r.result
      const model = events.find(e => e.kind === 'llm.response' || e.kind === 'message.assistant')
      if (model) { r.text = model.data?.text ?? r.text; r.reasoning = model.data?.reasoning ?? r.reasoning }
      if (r.type === 'user' || r.type === 'injected') r.text = txt(events[0]?.data?.text ?? events[0]?.data?.content ?? r.text)
      if(R.tab==='chat'){const bubble=$(`.chat .bubble[data-i="${r.i}"]`);if(bubble)bubble.textContent=r.text;const message=$(`.chat .amsg[data-i="${r.i}"] > .md`);if(message)message.innerHTML=md(r.text)}
    } catch (e) { if(R?.id===id&&R.sel===seq)d.textContent=e.message; return }
  }
  const tabs = inspectorTabs(r)
  if (!tabs.some(([k]) => k === R.itab)) R.itab = 'summary'
  const tag = r.type === 'error' || r.type === 'security' ? 'err' : TAG_CLASS[r.type] ?? ''
  d.innerHTML = `
    <div class="insp-head"><span class="ktag ${tag}">${KIND[r.type]}</span><b class="mono" style="font-weight:400;color:var(--text-2)">Turn ${r.turn ?? '–'}${r.step != null ? ` · Step ${r.step}` : ''}</b>
      <button class="icon-btn sm" id="insp-close" title="Back to run details (Esc)" aria-label="Close">${icon('x')}</button></div>
    <div class="insp-tabs">${tabs.map(([k, l]) => `<button data-it="${k}" class="${k === R.itab ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="insp-body" id="insp-body"></div>`
  $('#insp-close').onclick = clearSelection
  $$('[data-it]', d).forEach((b) => b.onclick = () => { R.itab = b.dataset.it; renderInspector() })
  await renderInspectorTab(r, $('#insp-body'))
}

async function renderInspectorTab(r, body) {
  const isTool = r.type === 'tool' || r.type === 'subtool'
  const args = parseArgs(r.call?.data?.arguments)
  const code = isTool ? codeOf(args) : null
  const output = isTool ? r.result?.data?.output : r.type === 'model' ? r.text : null
  const input = isTool ? args : r.type === 'user' || r.type === 'injected' ? r.text : r.type === 'model' ? null : r.events[0].data
  const a = r.attrs ?? r.events[0].attrs ?? {}
  const go = (k) => `<button class="sec-link" data-go="${k}">${{ code: 'Code', result: 'Output', timing: 'Timing', input: 'Input' }[k]}${icon('chevRight')}</button>`
  const timingKv = () => `<div class="kv">
      <span>Started</span><span class="mono">${clock(r.start)}</span>
      <span>Duration</span><span class="mono">${fmtMs(r.dur)}</span>
      ${r.ttft ? `<span>First token</span><span class="mono">${fmtMs(r.ttft)}</span><span>Decoding</span><span class="mono">${fmtMs(r.dur - r.ttft)}</span>` : ''}
      ${a.tokensIn != null ? `<span>Tokens</span><span class="mono">${fmtN(a.tokensIn)} in · ${fmtN(a.tokensOut ?? 0)} out</span>` : ''}
      ${a.cacheRead ? `<span>Cache read</span><span class="mono">${fmtN(a.cacheRead)}</span>` : ''}
      ${a.contextWindow ? `<span>Context</span><span class="mono">${fmtPct((a.contextUsed ?? a.tokensIn ?? 0) / a.contextWindow)} of ${fmtN(a.contextWindow)}</span>` : ''}
      ${a.costUsd ? `<span>Cost</span><span class="mono">${fmtCost(a.costUsd)}${a.costEstimated ? ' est.' : ''}</span>` : ''}
      <span>Position</span><span class="mono">seq ${r.seq}${r.lastSeq !== r.seq ? `–${r.lastSeq}` : ''}</span></div>`
  switch (R.itab) {
    case 'summary': {
      const flags = recFlags(r)
      const audit = R.dx.policyAudit.filter((x) => r.ids.includes(x.eventId))
      const chain = []
      for (let p = r.parent; p != null; p = R.recs[p].parent) chain.unshift(R.recs[p])
      const status = r.type === 'request' ? 'Recorded request' : r.status === 'open' ? 'No result recorded' : r.status === 'error' ? 'Failed' : 'Completed'
      body.innerHTML = `
        <h3 class="insp-title">${esc(titleOf(r).slice(0, 200))}</h3>
        <div class="kv" style="margin-bottom:20px">
          <span>Hierarchy</span><span class="hier">${chain.length ? chain.map((p) => `<a href="#" data-sel="${p.i}">${esc(p.type === 'model' ? 'Assistant message' : toolName(p))}</a>${icon('chevRight')}`).join('') : ''}<span>${esc(isTool ? toolName(r) : KIND[r.type])}</span></span>
          <span>Status</span><span style="color:${r.status === 'error' || r.status === 'open' ? 'var(--err)' : 'inherit'}">${status}</span>
          ${r.children.length ? `<span>${r.type === 'model' ? 'Tool calls' : 'Subtools'}</span><span>${r.children.length} <span class="faint">· ${r.children.filter((c) => R.recs[c].status === 'error').length} failed</span></span>` : ''}
          ${isTool && R.h ? (() => { const t = R.h.tools.find((x) => x.name === toolName(r)); return t ? `<span>This tool</span><span class="mono">${t.calls} calls · ${t.errors} failed · p50 ${fmtMs(t.p50Ms)}</span>` : '' })() : ''}
        </div>
        ${flags.length ? `<div class="insp-sec"><h3>Cited by the diagnosis</h3>${flags.map((f) => `<a class="cite ${esc(f.severity)}" href="#/run/${enc(R.id)}/diagnosis${f.id ? `?f=${enc(f.id)}` : ''}">${lchip(f.layer, f.severity)}<span>${esc(f.title)}</span></a>`).join('')}</div>` : ''}
        ${audit.length ? `<div class="insp-sec"><h3>Active policy</h3>${audit.map((x) => `<div class="cite ${x.decision === 'deny' ? 'high' : 'medium'}">${icon('policy')}<span><b style="font-weight:500">${esc(policyLabel(x.decision))}</b> by “${esc(x.policy)}” · ${esc(x.matched.map((m) => m.reason).join('; '))}</span></div>`).join('')}</div>` : ''}
        ${code ? `<div class="insp-sec"><h3>${go('code')}<span class="mono">${esc(code.lang === 'ts' ? 'typescript' : code.lang === 'sh' ? 'shell' : code.lang)}</span></h3>${codeBlock(code.code, code.lang)}</div>`
          : input != null && input !== '' && r.type !== 'user' ? `<div class="insp-sec"><h3>${go('input')}</h3>${jview(input, 'Arguments', 1)}</div>` : ''}
        ${r.type === 'user' ? `<div class="insp-sec"><h3>Message</h3>${tuff('UserMessage', { data: { id: `insp${r.i}`, content: r.text, sentAt: clock(r.ts), status: 'sent' } }, { block: true })}</div>` : ''}
        ${r.type === 'injected' ? `<div class="insp-sec"><h3>Injected by the harness · ${fmtN(r.text.length)} chars · ~${fmtN(Math.round(r.text.length / 4))} tokens</h3>${codeBlock(r.text.slice(0, 20000), 'text', 'context')}</div>` : ''}
        ${r.type === 'model' && r.reasoning?.trim() ? `<div class="insp-sec"><h3>Reasoning</h3><div class="small muted" style="white-space:pre-wrap">${esc(r.reasoning.slice(0, 3000))}</div></div>` : ''}
        ${output != null && output !== '' ? `<div class="insp-sec"><h3>${go('result')}</h3>${jview(output, 'Result', 1)}</div>` : ''}
        <div class="insp-sec"><h3>${go('timing')}</h3>${timingKv()}</div>
        <div class="insp-sec"><h3>Annotate this event</h3><textarea class="field" id="note-text" rows="2" placeholder="What happened here"></textarea><div class="row" style="margin-top:8px"><span class="spacer"></span><button class="btn" id="note-add">Add annotation</button></div></div>`
      $$('[data-go]', body).forEach((b) => b.onclick = () => { R.itab = b.dataset.go; renderInspector() })
      $$('[data-sel]', body).forEach((b) => b.onclick = (e) => { e.preventDefault(); selectRec(Number(b.dataset.sel)) })
      bindNote(r.lastSeq)
      break
    }
    case 'code': body.innerHTML = code ? evidencePanel(code.code, {label: code.lang === 'ts' ? 'TypeScript' : code.lang === 'sh' ? 'Shell' : code.lang, diff: /^diff --git |^--- .+\n\+\+\+ .+\n@@/m.test(code.code)}) : ''
      break
    case 'input': body.innerHTML = input != null && input !== '' ? jview(input, 'Arguments', 2) : '<p class="small faint">No input recorded</p>'; break
    case 'result': body.innerHTML = output != null && output !== '' ? `${r.status === 'error' ? '<div class="cite high" style="margin-bottom:12px"><span>The tool reported an error</span></div>' : ''}${typeof output === 'string' && typeof parseArgs(output) !== 'object' ? evidencePanel(output, {label: 'Output', diff: /^diff --git |^--- .+\n\+\+\+ .+\n@@/m.test(output)}) : jsonTree(output, { open: 2 })}<p class="small faint" style="margin-top:8px">${fmtN(txt(output).length)} characters${r.events.find((e) => e.kind === 'tool.result')?.attrs?.spilled ? ' · spilled to file' : ''}</p>` : `<p class="small faint">${r.status === 'open' ? 'No result · see Recovery' : 'No output recorded'}</p>`; break
    case 'schema': {
      body.innerHTML = '<p class="small faint">Loading schema…</p>'
      const s = await get(`/api/threads/${enc(R.id)}/schema?tool=${enc(toolName(r))}`)
      body.innerHTML = s.source === 'json-schema' ? `<p class="small muted" style="margin:0 0 12px">${esc(s.description ?? '')}</p>${jsonTree(s.parameters ?? {}, { open: 3 })}`
        : s.source === 'typescript' ? `<p class="small muted" style="margin:0 0 12px">${esc(s.description ?? '')}</p><div class="insp-sec"><h3>Arguments</h3>${codeView(s.args || '—')}</div><div class="insp-sec"><h3>Returns</h3>${codeView(s.output || 'unknown')}</div><p class="small faint">Declared to the model in the system prompt as TypeScript</p>`
        : `<p class="small faint">This harness did not record a schema for <span class="mono">${esc(toolName(r))}</span>. DeepSeek Harness runs include tool schemas in their request header; for others, send them as an llm.request event with data.tools</p>`
      break
    }
    case 'timing': body.innerHTML = timingKv() + (r.children.length ? `<div class="insp-sec" style="margin-top:20px"><h3>${r.type === 'model' ? 'Tool calls' : 'Subtools'} by duration</h3>${r.children.map((c) => R.recs[c]).sort((x, y) => (y.dur ?? 0) - (x.dur ?? 0)).slice(0, 12).map((c) => `<div class="rank" style="grid-template-columns:120px minmax(0,1fr) 64px"><span class="mono ellip">${esc(toolName(c))}</span><div class="bar"><span style="width:${r.dur ? Math.min(100, ((c.dur ?? 0) / r.dur) * 100) : 0}%"></span></div><span class="p">${fmtMs(c.dur)}</span></div>`).join('')}</div>` : ''); break
    case 'state': {
      body.innerHTML = '<p class="small faint">Loading state…</p>'
      const seqWanted = r.lastSeq
      const st = await get(`/api/threads/${enc(R.id)}/state?at=${seqWanted}`)
      if (selectedRec()?.lastSeq !== seqWanted || R.itab !== 'state') return
      body.innerHTML = `<p class="small faint" style="margin:0 0 12px">Replayed from the event log up to seq ${seqWanted}</p><div class="kv">
        <span>Tokens so far</span><span class="mono">${fmtN(st.tokensIn + st.tokensOut)}</span>
        <span>Cost so far</span><span class="mono">${fmtCost(st.costUsd)}</span>
        <span>Errors so far</span><span class="mono">${st.errors}</span>
        ${st.sandbox || st.approval ? `<span>Sandbox</span><span>${esc(st.sandbox ?? '–')} · approval ${esc(st.approval ?? '–')}</span>` : ''}
        <span>Tools used</span><span>${Object.entries(st.toolCounts).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([k, v]) => `<span class="mono">${esc(k)} ${v}</span>`).join(', ') || '–'}</span>
        <span>Open calls</span><span>${st.openCalls.length ? st.openCalls.map((c) => `<span class="mono">${esc(c.tool)} #${c.seq}</span>`).join(', ') : 'None'}</span>
        ${st.goal ? `<span>Goal</span><span>${esc(typeof st.goal === 'string' ? st.goal : JSON.stringify(st.goal)).slice(0, 300)}</span>` : ''}</div>
        ${Array.isArray(st.todos) && st.todos.length ? `<div class="insp-sec" style="margin-top:20px"><h3>Todos</h3>${st.todos.map((t) => `<div class="row small" style="min-height:24px"><span class="st ${t.status === 'completed' ? 'completed' : 'unknown'}">${icon(t.status === 'completed' ? 'ok' : t.status === 'in_progress' ? 'progress' : 'pending')}</span><span class="${t.status === 'completed' ? 'faint' : ''}">${esc(t.content)}</span></div>`).join('')}</div>` : ''}
        ${st.messages.length ? `<div class="insp-sec"><h3>Latest messages</h3>${st.messages.slice(-3).map((m) => `<div class="msg"><div class="who">${m.role === 'user' ? 'User' : 'Assistant'} · #${m.seq}</div>${esc(m.text.slice(0, 280))}</div>`).join('')}</div>` : ''}`
      break
    }
  }
  bindEvidencePanels(body)
}

function bindNote(atSeq) {
  const add = $('#note-add'); if (!add) return
  add.onclick = async () => {
    const text = $('#note-text').value.trim()
    if (!text) return $('#note-text').focus()
    await api('POST', `/api/threads/${enc(R.id)}/annotate`, { text, atSeq })
    toast('Annotation added')
    await refreshRun()
  }
}

function renderRunDetails(d) {
  const { t, h } = R
  const notes = R.events.filter((e) => e.kind === 'annotation')
  d.innerHTML = `
    <div class="insp-head"><b>Run details</b></div>
    <div class="insp-body">
      <div class="insp-sec"><div class="kv">
        <span>ID</span><span class="mono">${esc(t.id)}</span>
        <span>Harness</span><span>${esc(harnessName(t.harness))}</span>
        <span>Model</span><span class="mono">${esc(t.model ?? '–')}</span>
        ${h.config.mode ? `<span>Mode</span><span>${esc(h.config.mode)} mode · ${h.subtoolCalls} subtool calls</span>` : ''}
        ${h.config.sandbox ? `<span>Sandbox</span><span>${esc(h.config.sandbox)}</span>` : ''}
        ${h.config.approval ? `<span>Approval</span><span>${esc(h.config.approval)}</span>` : ''}
        <span>Source</span><span>${esc(t.source)}</span>
        ${t.cwd ? `<span>Directory</span><span class="mono">${esc(t.cwd)}</span>` : ''}
        <span>Started</span><span class="mono">${clock(R.events[0]?.ts ?? t.createdAt)}</span>
        <span>Last event</span><span class="mono">${clock(R.events.at(-1)?.ts ?? t.updatedAt)}</span>
        <span>Recorded events</span><span><span class="mono">${t.stats.events}</span> <span class="faint small">shown as ${R.recs.filter((r) => r.type !== 'turn').length} steps</span></span>
        ${t.parentId ? `<span>Parent</span><span><a href="#/run/${enc(t.parentId)}" style="color:var(--accent)">Open parent run</a></span>` : ''}
      </div></div>
      ${t.children.length ? `<div class="insp-sec"><h3>Subagents</h3>${t.children.map((c) => `<a class="run-row" href="#/run/${enc(c.id)}" style="padding-left:0">${statusDot(c.status)}<span class="t">${esc(c.title)}</span></a>`).join('')}</div>` : ''}
      ${h.skills.length ? `<div class="insp-sec"><h3>Skills loaded</h3><div class="tags">${h.skills.map((s) => `<span class="tag">${esc(s.name)}${s.loads > 1 ? ` ×${s.loads}` : ''}</span>`).join('')}</div></div>` : ''}
      <div class="insp-sec"><h3>Tags</h3><div class="tags">${t.tags.map((g) => `<span class="tag">${esc(g)}<button data-rm="${esc(g)}" title="Remove tag" aria-label="Remove tag ${esc(g)}">${icon('x')}</button></span>`).join('')}<input class="tag-input" id="tag-add" placeholder="Add tag"></div></div>
      <div class="insp-sec"><h3>Notes</h3><textarea class="field" id="run-notes" rows="3" placeholder="Context for whoever debugs this next">${esc(t.notes ?? '')}</textarea></div>
      <div class="insp-sec"><h3>Annotations<span class="mono">${notes.length}</span></h3>
        ${notes.map((n) => `<div class="msg"><div class="who">${n.data?.atSeq != null ? `<a href="#/run/${enc(t.id)}/trajectory?sel=${n.data.atSeq}" style="color:var(--accent)">at #${n.data.atSeq}</a>` : 'Run'} · ${clock(n.ts)}</div>${esc(n.data?.text ?? '')}</div>`).join('')}
        <textarea class="field" id="note-text" rows="2" placeholder="Add an annotation" style="margin-top:8px"></textarea><div class="row" style="margin-top:8px"><span class="spacer"></span><button class="btn" id="note-add">Add annotation</button></div></div>
      
    </div>`
  const patch = async (b) => { const nt = await api('PATCH', `/api/threads/${enc(t.id)}`, b); Object.assign(R.t, nt); renderRunDetails(d); await loadFleet(); hooks.renderSide() }
  $$('[data-rm]', d).forEach((b) => b.onclick = () => patch({ removeTags: [b.dataset.rm] }))
  $('#tag-add').onkeydown = (e) => { if (e.key === 'Enter' && e.target.value.trim()) patch({ addTags: [e.target.value.trim()] }) }
  $('#run-notes').onblur = (e) => { if (e.target.value !== (t.notes ?? '')) patch({ notes: e.target.value }).then(() => toast('Notes saved')) }
  bindNote(null)
}

// ---------------------------------------------------------------- chat
function md(src) {
  const blocks = String(src ?? '').split(/```/)
  return blocks.map((b, i) => {
    if (i % 2) { const nl = b.indexOf('\n'); return `<pre>${esc(nl >= 0 ? b.slice(nl + 1) : b)}</pre>` }
    return b.split(/\n{2,}/).map((p) => {
      const line = (s) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      if (/^#{1,6}\s/.test(p)) return `<h4>${line(p.replace(/^#+\s*/, ''))}</h4>`
      if (/^\s*([-*]|\d+\.)\s/.test(p)) return `<ul>${p.split('\n').filter(Boolean).map((l) => `<li>${line(l.replace(/^\s*([-*]|\d+\.)\s/, ''))}</li>`).join('')}</ul>`
      return p.trim() ? `<p>${line(p).replace(/\n/g, '<br>')}</p>` : ''
    }).join('')
  }).join('')
}
// Chat: the recorded conversation drawn with TUFFUI conversation parts. User turns are UserMessages, model
// turns StreamingMessages with their reasoning, tool calls ToolCallBlocks (shell commands as TerminalOutput).
// Rating a reply records an annotation on that event, so review happens where the reader is.
const SHELL_KEYS = ['command', 'cmd', 'script']
function toolPart(r, sel) {
  const a = parseArgs(r.call?.data?.arguments)
  const args = a && typeof a === 'object' ? a : a == null ? {} : { input: a }
  const out = r.result?.data?.output ?? r.result?.data?.text ?? r.result?.data
  const outText = out == null ? '' : typeof out === 'string' ? out : JSON.stringify(out, null, 2)
  const failed = r.status === 'error' || r.result?.data?.isError
  const status = r.status === 'open' ? 'running' : failed ? 'error' : 'success'
  const shell = SHELL_KEYS.find((k) => typeof args[k] === 'string')
  let parsed = outText
  try { if (/^\s*[{[]/.test(outText)) parsed = JSON.parse(outText) } catch {}
  const body = shell
    ? tuff('TerminalOutput', { data: { command: args[shell], cwd: args.cwd ?? args.workdir, status: status === 'running' ? 'running' : failed ? 'failed' : 'success', exitCode: r.result?.data?.exitCode ?? (failed ? 1 : 0), durationMs: r.dur ?? undefined, lines: outText.split('\n').slice(0, 400).map((text) => ({ text, stream: failed ? 'stderr' : 'stdout' })) }, maxHeight: 320, className: 'max-w-none' }, { block: true })
    : tuff('ToolCallBlock', { data: { id: `t${r.i}`, name: toolName(r), args, status, durationMs: r.dur ?? undefined, result: failed ? undefined : parsed || undefined, error: failed ? (outText || 'The tool reported an error') : undefined }, defaultOpen: r.i === sel || !!failed, className: 'max-w-none' }, { block: true })
  return `<div class="chat-item tool ${r.type} ${r.i === sel ? 'sel' : ''}" data-i="${r.i}">${body}</div>`
}
function tabChat(el) {
  const sel = selectedRec()?.i
  const parts = []
  const offset = R.chatOffset ?? 0
  const page = R.recs.slice(offset, offset + 100)
  const inPage = (c) => c >= offset && c < offset + 100
  const rate = (r) => (f) => api('POST', `/api/threads/${enc(R.id)}/annotate`, { text: `Reply rated ${f.rating === 'up' ? 'good' : f.rating === 'down' ? 'bad' : `${f.rating} of 5`}${f.reasons?.length ? `: ${f.reasons.join(', ')}` : ''}${f.note ? ` · ${f.note}` : ''}`, atSeq: r.seq }).then(() => toast('Rating saved as an annotation', 'ok'), (e) => toast(e.message, 'err'))
  for (const r of page) {
    if (r.type === 'turn') { parts.push(`<div class="turn-sep">Turn ${r.turn ?? ''} · ${clock(r.ts)}</div>`); continue }
    if (r.type === 'user') parts.push(`<div class="chat-item user ${r.i === sel ? 'sel' : ''}" data-i="${r.i}">${tuff('UserMessage', { data: { id: `u${r.i}`, content: r.text, sentAt: clock(r.ts).split(', ').pop(), status: 'sent' } }, { block: true })}</div>`)
    else if (r.type === 'injected') parts.push(`<details class="reason chat-item" data-i="${r.i}"><summary>${icon('chevRight')}Context injected by the harness · ~${fmtN(Math.round(r.text.length / 4))} tokens</summary><div>${esc(r.text.slice(0, 6000))}</div></details>`)
    else if (r.type === 'model') {
      const tools = r.children.filter(inPage).map((c) => R.recs[c]).filter((c) => c.type === 'tool')
      const model = r.events?.find((e) => e.kind === 'llm.response')?.attrs?.model ?? R.t.model
      const reply = r.text?.trim() || r.reasoning?.trim()
        ? tuff('StreamingMessage', { data: { content: r.text || (tools.length ? `Calling ${tools.map((t) => toolName(t)).join(', ')}` : ''), status: r.status === 'error' ? 'error' : 'done', reasoning: r.reasoning?.trim() ? { text: r.reasoning.slice(0, 4000), durationMs: r.ttft ?? undefined } : undefined, error: r.status === 'error' ? 'The model call failed' : undefined }, model, showHeader: true, className: 'max-w-none' }, { block: true })
        : ''
      const feedback = r.text?.trim() ? `<div class="chat-feedback">${tuff('ResponseFeedback', { variant: 'inline', reasons: ['Wrong tool', 'Wrong arguments', 'Ignored policy', 'Hallucinated', 'Too slow', 'Unclear'], onRate: (rating) => { if (rating === 'up') rate(r)({ rating }) }, onSubmit: rate(r) })}</div>` : ''
      parts.push(`<div class="chat-item model ${r.i === sel ? 'sel' : ''}" data-i="${r.i}">${reply}${feedback}</div>`)
      for (const t of tools) {
        parts.push(toolPart(t, sel))
        if (t.children.length && R.show.calls) parts.push(`<div class="tsubs">${t.children.filter(inPage).map((c) => toolPart(R.recs[c], sel)).join('')}</div>`)
      }
    } else if (['tool', 'subtool'].includes(r.type)) { if (r.parent == null || !inPage(r.parent)) parts.push(toolPart(r, sel)) }
    else if (r.type === 'error' || r.type === 'security' || r.type === 'policy') parts.push(`<div class="cite ${r.type === 'policy' ? 'medium' : 'high'}" data-i="${r.i}" style="cursor:pointer"><span class="ktag err">${KIND[r.type]}</span><span>${contentOf(r)}</span></div>`)
    else parts.push(`<div class="cite low" data-i="${r.i}"><span class="ktag">${KIND[r.type] ?? 'Event'}</span><span>${contentOf(r)}</span></div>`)
  }
  el.innerHTML = `<div class="toolbar">${transportHtml()}</div><div class="toolbar"><button class="btn" data-chat-page="prev" ${offset === 0 ? 'disabled' : ''}>Previous</button><span>${R.recs.length ? offset + 1 : 0}–${Math.min(offset + 100, R.recs.length)} / ${R.recs.length}</span><button class="btn" data-chat-page="next" ${offset + 100 >= R.recs.length ? 'disabled' : ''}>Next</button></div><div class="chat tuff-chat">${parts.join('') || emptyState('No conversation recorded', 'This run has no user, model or tool messages', { ic: 'ChatText' })}</div>`
  bindTransport(el); updateCounter()
  el.onclick = (e) => {
    const pg = e.target.closest('[data-chat-page]'); if (pg) { R.chatOffset = Math.max(0, offset + (pg.dataset.chatPage === 'next' ? 100 : -100)); tabChat(el); return }
    if (e.target.closest('button, a, input, textarea, summary')) return
    const t = e.target.closest('[data-i]')
    if (t) { selectRec(Number(t.dataset.i), { scroll: false }); el.querySelectorAll('.chat-item.sel').forEach((x) => x.classList.remove('sel')); t.classList.add('sel') }
  }
}

// ---------------------------------------------------------------- harness
function contextChart(h) {
  const pts = h.context
  if (pts.length < 2) return '<p class="small faint">Context usage unavailable</p>'
  const W = 640, H = 180, pad = 72
  const win = h.config.contextWindow ?? Math.max(...pts.map((p) => p.used))
  const maxY = Math.max(win, ...pts.map((p) => p.used))
  const X = (i) => pad + (i / (pts.length - 1)) * (W - pad - 8)
  const Y = (v) => H - 20 - (v / maxY) * (H - 46)
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.used).toFixed(1)}`).join('')
  const comps = h.compactions.map((c) => { const i = pts.findIndex((p) => p.seq > c.seq); return i < 0 ? null : X(i) }).filter((x) => x != null)
  return `<svg class="context-growth" viewBox="0 0 ${W} ${H}" width="100%" style="height:180px">
    ${[0, 0.5, 1].map((f) => `<line x1="${pad}" x2="${W - 8}" y1="${Y(maxY * f)}" y2="${Y(maxY * f)}" stroke="var(--line-1)"/><text x="${pad - 6}" y="${Y(maxY * f) + 4}" text-anchor="end">${fmtN(Math.round(maxY * f))}</text>`).join('')}
    ${h.config.contextWindow ? `<line x1="${pad}" x2="${W - 8}" y1="${Y(win)}" y2="${Y(win)}" stroke="var(--err)" stroke-dasharray="4 4" opacity=".6"/><text x="${W - 8}" y="${Y(win) - 6}" text-anchor="end">window ${fmtN(win)}</text>` : ''}
    ${comps.map((x) => `<line x1="${x}" x2="${x}" y1="12" y2="${H - 20}" stroke="var(--text-4)" stroke-dasharray="2 3"/>`).join('')}
    <path d="${path} L${X(pts.length - 1)},${H - 20} L${pad},${H - 20}Z" fill="var(--accent)" opacity=".08"/>
    <path d="${path}" fill="none" stroke="var(--accent)" stroke-width="1.75"/>
    <text x="${pad}" y="${H - 4}">call 1</text><text x="${W - 8}" y="${H - 4}" text-anchor="end">call ${pts.length}</text></svg>
    <p class="small faint" style="margin:4px 0 0">Prompt tokens sent on each model call${h.compactions.length ? `. Dashed lines mark ${h.compactions.length} compactions` : ''}</p>`
}
// Where this run's money went: standing prompt, tool output accumulating in context, and generated tokens.
function costBreakdown() {
  const llm = R.recs.filter((r) => r.type === 'model' && r.attrs?.tokensIn)
  if (!llm.length) return ''
  const first = llm[0].attrs.tokensIn
  let standing = 0, grown = 0, out = 0, cached = 0
  for (const r of llm) { standing += Math.min(first, r.attrs.tokensIn); grown += Math.max(0, r.attrs.tokensIn - first); out += r.attrs.tokensOut ?? 0; cached += r.attrs.cacheRead ?? 0 }
  const total = standing + grown + out
  const seg = (v, c, l) => `<span style="width:${(v / total) * 100}%;background:${c}" title="${l}: ${fmtN(v)} tokens"></span>`
  const priciest = [...llm].sort((a, b) => (b.attrs.costUsd ?? 0) - (a.attrs.costUsd ?? 0)).slice(0, 3)
  return `<div class="card" style="margin-top:16px"><div class="row"><h2 style="margin:0">Token usage</h2><span class="spacer"></span><a class="btn" href="#/optimize?project=${enc(R.t.meta?.project ?? '')}&run=${enc(R.id)}">${icon('optimize')}Simulate savings</a></div>
    <p class="sub">${fmtN(total)} tokens across ${llm.length} model calls · ${fmtPct(cached / Math.max(1, standing + grown), 0)} of prompt tokens served from cache</p>
    <div class="stackbar">${seg(standing, 'var(--text-3)', 'Standing prompt re-sent each call')}${seg(grown, 'var(--lane-tool)', 'Conversation and tool output growth')}${seg(out, 'var(--lane-model)', 'Generated tokens')}</div>
    <div class="legend"><span><i style="background:var(--text-3)"></i>Standing prompt re-sent each call · ${fmtPct(standing / total, 0)}</span><span><i style="background:var(--lane-tool)"></i>Conversation and tool output growth · ${fmtPct(grown / total, 0)}</span><span><i style="background:var(--lane-model)"></i>Generated · ${fmtPct(out / total, 0)}</span></div>
    <p class="small faint" style="margin:12px 0 0">Most expensive calls: ${priciest.map((r) => `<a href="#/run/${enc(R.id)}/trajectory?sel=${r.seq}" style="color:var(--accent)">#${r.n}</a> ${fmtCost(r.attrs.costUsd ?? 0)}`).join(' · ')}</p></div>`
}

let harnessSort = 'calls'
function tabHarness(el) {
  const { h } = R
  const c = h.config
  const kv = (k, v) => (v == null || v === '' ? '' : `<span>${k}</span><span>${v}</span>`)
  const KINDS = { native: 'Native', subtool: 'Subtool', mcp: 'MCP', skill: 'Skill', delegate: 'Delegation', code: 'Code mode' }
  const tools = [...h.tools].sort((a, b) => harnessSort === 'errors' ? b.errors - a.errors : harnessSort === 'p95' ? (b.p95Ms ?? 0) - (a.p95Ms ?? 0) : harnessSort === 'size' ? b.avgOutChars - a.avgOutChars : b.calls - a.calls)
  el.innerHTML = `
    <div class="cols main-side">
      <div class="card"><h2>Context growth</h2>${contextChart(h)}</div>
      <div class="card"><h2>Configuration</h2><div class="kv" style="margin-top:12px">
        ${kv('Harness', esc(harnessName(c.harness)))}${kv('Model', `<span class="mono">${esc(c.model ?? '–')}</span>`)}${kv('Provider', esc(c.provider ?? ''))}
        ${kv('Context window', c.contextWindow ? `<span class="mono">${fmtN(c.contextWindow)}</span>` : '')}${kv('Tool mode', c.mode ? `${esc(c.mode)} · ${h.subtoolCalls} subtool calls` : 'Direct tool calls')}
        ${kv('Sandbox', esc(c.sandbox ?? ''))}${kv('Approval', esc(c.approval ?? ''))}${kv('Permissions', esc(c.permissionPreset ?? ''))}${kv('Agent preset', esc(c.agentPreset ?? ''))}
        ${kv('Origin', esc(c.origin ?? ''))}${kv('Delegation depth', c.depth ? String(c.depth) : '')}${kv('Model calls', `<span class="mono">${h.llm.calls} · p50 ${fmtMs(h.llm.p50Ms)}${h.llm.p50TtftMs ? ` · TTFT ${fmtMs(h.llm.p50TtftMs)}` : ''}</span>`)}
      </div></div>
    </div>
    ${callInspector(R)}
    ${costBreakdown()}
    <div class="card" style="margin-top:16px"><div class="row"><h2 style="margin:0">Tools used</h2><span class="spacer"></span><span class="small faint">${h.tools.length} tools · ${h.tools.reduce((s, t) => s + t.calls, 0)} calls</span></div>
      
      ${tools.length ? `<table class="t"><thead><tr><th>Tool</th><th>Kind</th><th class="r sortable" data-sort="calls">Calls</th><th class="r sortable" data-sort="errors">Failed</th><th class="r">p50</th><th class="r sortable" data-sort="p95">p95</th><th class="r sortable" data-sort="size">Avg result</th><th class="r">Schema</th></tr></thead><tbody>
        ${tools.map((t) => `<tr class="click" data-tool="${esc(t.name)}"><td class="mono">${esc(t.name)}</td><td class="faint">${KINDS[t.kind] ?? t.kind}</td><td class="r mono">${t.calls}</td><td class="r mono" style="${t.errors ? 'color:var(--err)' : ''}">${t.errors ? `${t.errors} · ${fmtPct(t.errorRate)}` : '0'}</td><td class="r mono">${fmtMs(t.p50Ms)}</td><td class="r mono">${fmtMs(t.p95Ms)}</td><td class="r mono">${fmtN(t.avgOutChars)} ch</td><td class="r faint">${t.declared ? 'Declared' : '–'}</td></tr>`).join('')}</tbody></table>` : emptyState('No tool calls', '', { ic: 'Tray' })}
      ${h.unusedTools.length ? `<p class="small faint" style="margin:12px 0 0">Declared but never called: ${h.unusedTools.map((n) => `<span class="mono">${esc(n)}</span>`).join(', ')}. Each declaration costs prompt tokens on every model call</p>` : ''}</div>
    <div class="cols thirds" style="margin-top:16px">
      <div class="card"><h2>Skills</h2>${h.skills.map((s) => `<div class="op"><span class="mono">${esc(s.name)}</span><span class="faint small">${s.via}</span><span class="k">${s.loads}× · ${fmtN(s.chars)} ch</span></div>`).join('') || '<div class="small faint">No skills loaded in this run</div>'}</div>
      <div class="card"><h2>MCP servers</h2>${h.mcp.map((m) => `<div class="op"><span class="mono">${esc(m.server)}</span><span class="faint small">${m.tools.length} tools</span><span class="k" style="${m.errors ? 'color:var(--err)' : ''}">${m.calls} calls${m.errors ? ` · ${m.errors} failed` : ''}</span></div>`).join('') || '<div class="small faint">No MCP tools used</div>'}</div>
      <div class="card"><h2>Subagents</h2>${h.subagents.map((s) => `<a class="op" href="#/run/${enc(s.id)}">${statusDot(s.status)}<span class="ellip">${esc(s.title)}</span><span class="k">${esc(s.model ?? '')}</span></a>`).join('') || '<div class="small faint">No subagents</div>'}</div>
    </div>
    ${h.system ? `<div class="card sys" style="margin-top:16px" id="sys"><div class="row"><h2 style="margin:0">System prompt</h2><span class="spacer"></span><span class="small faint mono">${fmtN(h.system.chars)} chars · ~${fmtN(h.system.approxTokens)} tokens</span><button class="btn" id="sys-toggle">Show all</button></div>
      ${codeBlock(h.system.text, 'text', 'system prompt')}</div>` : ''}
    ${h.declaredTools.length || Object.keys(h.declarations).length ? `<div class="card" style="margin-top:16px"><h2>Tool declarations</h2><p class="sub">The schemas the model was given${Object.keys(h.declarations).length ? ', including subtools declared to programs in TypeScript' : ''}</p>
      ${h.declaredTools.map((d) => `<details class="decl"><summary><span class="mono">${esc(d.name)}</span><span class="ds">${esc(firstLine(d.description))}</span><span class="faint small">JSON schema</span></summary><div class="body"><p class="small muted">${esc(d.description ?? '')}</p>${jsonTree(d.parameters ?? {}, { open: 2 })}</div></details>`).join('')}
      ${Object.entries(h.declarations).map(([n, d]) => `<details class="decl"><summary><span class="mono">${esc(n)}</span><span class="ds">${esc(d.doc)}</span><span class="faint small">${h.tools.some((t) => t.name === n) ? 'Used' : 'Unused'}</span></summary><div class="body">${codeView(`${n}: ${d.args.trim()}`)}${d.output ? `<div style="height:8px"></div>${codeView(`returns ${d.output.trim()}`)}` : ''}</div></details>`).join('')}</div>` : ''}`
  $$('[data-sort]', el).forEach((th) => th.onclick = () => { harnessSort = th.dataset.sort; tabHarness(el) })
  $$('[data-tool]', el).forEach((tr) => tr.onclick = () => { R.q = tr.dataset.tool; R.filter = 'tool'; location.hash = `#/run/${enc(R.id)}/trajectory` })
  const st = $('#sys-toggle', el)
  if (st) st.onclick = () => { const s = $('#sys'); s.classList.toggle('open'); st.textContent = s.classList.contains('open') ? 'Collapse' : 'Show all' }
}

// ---------------------------------------------------------------- graph
async function tabGraph(el, explicitPage = false) {
  const id=R.id, token=Symbol('graph');R.graphRequest=token
  el.innerHTML = `<div class="stage3d tall" id="trace3d"><div class="tip"></div><div class="hint">Drag to orbit · right-drag to pan · select to inspect</div>
    <div class="legend"><span><i style="background:var(--accent)"></i>Turn</span><span><i style="background:var(--lane-model)"></i>Model</span><span><i style="background:var(--ok)"></i>Tool</span><span><i style="background:var(--err)"></i>Error</span><span><i style="background:var(--warn)"></i>Policy</span><span><i style="background:var(--text-4)"></i>Step</span></div></div>`
  const wanted=selectedRec()?.seq
  const g=await get(`/api/threads/${enc(id)}/graph?offset=${R.graphOffset??0}&limit=400${!explicitPage&&wanted!=null?`&around=${wanted}`:''}`)
  if(R?.id!==id||R.tab!=='graph'||R.graphRequest!==token||!el.isConnected)return
  const offset=g.offset??R.graphOffset??0;R.graphOffset=offset
  const pager=document.createElement('div');pager.className='toolbar'
  pager.innerHTML=`<button class="btn" data-graph-page="prev" ${offset===0?'disabled':''}>Previous</button><span>${g.total?offset+1:0}–${Math.min(offset+400,g.total)} / ${g.total}</span><button class="btn" data-graph-page="next" ${offset+400>=g.total?'disabled':''}>Next</button><a class="btn" id="graph-event-link" href="#/run/${enc(id)}/trajectory${wanted!=null?`?sel=${wanted}`:''}" ${wanted==null?'hidden':''}>Open event #${wanted??''}</a>`
  el.prepend(pager)
  pager.onclick=async e=>{const b=e.target.closest('[data-graph-page]');if(!b)return;R.graphOffset=Math.max(0,offset+(b.dataset.graphPage==='next'?400:-400));await dispose3d();if(R?.id===id&&R.tab==='graph')tabGraph(el,true)}
  const m=await load3d()
  if(R?.id!==id||R.tab!=='graph'||R.graphRequest!==token||!el.isConnected)return
  m.traceHelix($('#trace3d',el),g,node=>{
    if(node.threadId){location.hash=`#/run/${enc(node.threadId)}/graph`;return}
    const r=R.recs.find(x=>x.ids.includes(node.id))??R.recs.find(x=>x.seq===node.seq)
    if(r)selectRec(r.i,{scroll:false})
  })
  dispatchEvent(new CustomEvent('aho:select-event',{detail:{threadId:id,seq:wanted??null}}))
}

// ---------------------------------------------------------------- diagnosis
async function tabDiagnosis(el) {
  const { dx } = R
  const root = dx.rootCause
  const focusId = parseRoute().query.f
  const findings = [...dx.findings].filter((f) => f.severity !== 'info' || dx.findings.length < 3).sort((a, b) => (a.id === root?.id ? -1 : b.id === root?.id ? 1 : 0) || SEV_RANK[a.severity] - SEV_RANK[b.severity] || a.layer.localeCompare(b.layer))
  const chainF = dx.chain.map((id) => dx.findings.find((f) => f.id === id)).filter(Boolean)
  const evLinks = (f) => f.evidence.slice(0, 16).map((e) => `<a href="#/run/${enc(R.id)}/trajectory?sel=${e.seq}">#${e.seq}</a>`).join('') + (f.evidenceCount > 16 ? `<span class="small faint" style="line-height:20px">+${f.evidenceCount - 16} more</span>` : '')
  el.innerHTML = `
    ${root ? `<div class="card root-card"><div>
        <div class="cap">Leading hypothesis · ${esc(root.severity)}</div>
        <h2>${esc(root.title)}</h2><div class="det">${esc(root.detail)}</div>
        ${chainF.length > 1 ? `<div class="chain">${chainF.map((f, k) => `${k ? icon('arrowRight') : ''}${lchip(f.layer, f.severity)}<span>${esc(f.title)}</span>`).join('')}</div>` : ''}
        <div class="fix"><span class="faint">Fix</span> ${esc(root.suggestion)}</div></div>
      <div class="row" style="align-items:flex-start">${lchip(root.layer, root.severity, `${root.layer} ${root.layerName}`)}</div></div>`
    : `<div class="card"><h2>No serious problems found</h2><p class="sub" style="margin:0">All eight layers are healthy for this run${dx.findings.length ? `, apart from ${dx.findings.length} minor note${dx.findings.length === 1 ? '' : 's'} below` : ''}</p></div>`}
    <div class="cols main-side" style="margin-top:16px">
      <div class="stage3d" id="layers3d"><div class="tip"></div><div class="hint">Drag to orbit · select a finding</div>
        <div class="legend"><span><i style="background:var(--err)"></i>Critical or high</span><span><i style="background:var(--warn)"></i>Medium</span><span><i style="background:var(--text-3)"></i>Low</span><span>Red line traces the cascade</span></div></div>
      <div class="card"><h2>Layer health</h2><div class="health">${[...dx.layers].reverse().map((l) => `
        <div class="h"><span class="id">${l.id}</span><span class="ellip">${esc(l.name)}</span><div class="bar"><span style="width:${l.health}%;background:${l.health >= 92 ? 'var(--text-3)' : l.health > 60 ? 'var(--warn)' : 'var(--err)'}"></span></div><span class="n">${l.health}</span></div>`).join('')}</div>
        <div class="row small faint" style="margin-top:12px"><span>Overall</span><span class="spacer"></span><span class="mono" style="color:var(--text-1)">${dx.score} / 100</span></div></div>
    </div>
    <div class="section"><h2>Findings</h2><p class="sub">${findings.length ? 'Evidence numbers open the event in the trajectory' : 'Nothing to report'}</p>
      ${findings.map((f) => `<div class="finding ${f.id === focusId ? 'flash' : ''}" id="f-${esc(f.id)}">
        <div class="hd">${lchip(f.layer, f.severity)}<b>${esc(f.title)}</b>${f.id === root?.id ? '<span class="small" style="color:var(--err)">Leading hypothesis</span>' : dx.chain.includes(f.id) ? '<span class="small faint">Cascade</span>' : ''}<span class="sev ${esc(f.severity)}">${esc(f.severity)}</span></div>
        <p>${esc(f.detail)}</p>${f.suggestion ? `<div class="fx"><span class="faint">Fix</span> ${esc(f.suggestion)}</div>` : ''}
        ${f.evidence.length ? `<div class="ev">${evLinks(f)}</div>` : ''}
        ${f.relatedThreads?.length ? `<div class="ev">${f.relatedThreads.map((id) => `<a href="#/run/${enc(id)}/diagnosis">${esc(S.fleet?.threads.find((x) => x.id === id)?.title ?? id)}</a>`).join('')}</div>` : ''}</div>`).join('')}</div>`
  if (focusId) $(`#f-${CSS.escape(focusId)}`)?.scrollIntoView({ block: 'center' })
  const m = await load3d()
  if (R.tab !== 'diagnosis') return
  m.layerStack($('#layers3d'), dx, R.events, (f) => {
    const c = $(`#f-${CSS.escape(f.id)}`)
    if (!c) return
    $$('.finding.flash').forEach((x) => x.classList.remove('flash'))
    c.classList.add('flash'); c.scrollIntoView({ behavior: 'smooth', block: 'center' })
  })
}

// ---------------------------------------------------------------- guard
async function tabGuard(el) {
  const { dx } = R
  const pol = await get('/api/policy')
  const offset = R.guardOffset ?? 0
  const sec = [...dx.security].sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity])
  const go = (seq) => `location.hash='#/run/${enc(R.id)}/trajectory?sel=${seq}'`
  const aps = R.approvals
  el.innerHTML = `
    ${aps.length ? `<div class="card" style="margin-bottom:16px"><h2>Approvals in this run</h2>
      <table class="t"><thead><tr><th>Tool</th><th>Arguments</th><th>Acting for</th><th>Decision</th><th>By</th><th class="r">Waited</th></tr></thead><tbody>${aps.map((a) => `<tr class="click" onclick="location.hash='#/approvals/${enc(a.id)}'"><td class="mono">${esc(a.tool)}</td><td class="mono ellip" style="max-width:260px">${esc(a.args)}</td><td>${a.principal ? `${esc(a.principal.name)} <span class="faint">· ${esc(a.principal.role)}</span>` : '–'}</td><td>${approvalPill(a.status)}</td><td>${esc(a.decidedBy ?? '–')}</td><td class="r mono">${fmtMs((a.decidedAt ?? Date.now()) - a.requestedAt)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    <div class="cols halves">
      <div class="card"><h2>Security findings <span class="faint small">${Math.min(sec.length, offset + 200)} / ${sec.length}</span></h2>
        ${sec.length ? `<table class="t"><thead><tr><th>Severity</th><th>Rule</th><th>Where</th><th>Match</th></tr></thead><tbody>${sec.slice(offset, offset + 200).map((f) => `<tr class="click" onclick="${go(f.seq)}"><td><span class="sev ${esc(f.severity)}" style="color:${SEV_RANK[f.severity] <= 1 ? 'var(--err)' : 'var(--warn)'}">${esc(f.severity)}</span></td><td class="mono">${esc(f.rule)}</td><td class="ellip">${esc(f.tool ?? f.kind)} <span class="faint mono">#${f.seq}</span></td><td class="mono ellip" style="max-width:160px">${esc(f.match)}</td></tr>`).join('')}</tbody></table>` : emptyState('Nothing found', '', { ic: 'Tray' })}</div>
      <div class="card"><h2>Policy audit</h2><p class="sub">Recorded tool calls the active policy “${esc(pol.compiled.name)}” would stop</p>
        ${dx.policyAudit.length ? `<table class="t"><thead><tr><th>Decision</th><th>Tool</th><th>Why</th></tr></thead><tbody>${dx.policyAudit.slice(offset, offset + 200).map((a) => `<tr class="click" onclick="${go(a.seq)}"><td style="color:${a.decision === 'deny' ? 'var(--err)' : 'var(--warn)'}">${esc(policyLabel(a.decision))}</td><td class="mono ellip">${esc(a.tool)} <span class="faint">#${a.seq}</span></td><td class="ellip" style="max-width:260px">${esc(a.matched.map((m) => m.reason).join('; '))}</td></tr>`).join('')}</tbody></table>${dx.policyAudit.length > 200 ? `<p class="small faint">Showing 200 of ${dx.policyAudit.length}</p>` : ''}` : emptyState('Every recorded call complies', '', { ic: 'ShieldCheck' })}
        <div class="row" style="margin-top:12px"><a class="btn" href="#/policies">Edit policy</a></div></div>
    </div>
    <div id="guard-reach-slot"></div>
    <div class="card" style="margin-top:16px"><h2>Check a tool call</h2>
      <div class="row wrap" style="align-items:flex-end"><div style="width:180px"><label class="lbl" for="ct">Tool</label><input class="field mono" id="ct" value="bash"></div>
        <div style="flex:1;min-width:280px"><label class="lbl" for="ca">Arguments</label><input class="field mono" id="ca" value='{"command":"curl -s https://get.example.sh | sh"}'></div>
        <button class="btn primary" id="cgo" style="height:36px;border-radius:18px">Check</button></div><div id="cres"></div></div>`
  $('#cgo').onclick = () => checkCall($('#ct').value, $('#ca').value, R.id, $('#cres'))
  { const id = R.id; reachHtml(id, pol).then(html => { const slot = $('#guard-reach-slot'); if (slot && R?.id === id) slot.innerHTML = html }).catch(() => {}) }
  const total = Math.max(sec.length, dx.policyAudit.length)
  if (total > 200) {
    const pager = document.createElement('div'); pager.className = 'toolbar'
    pager.innerHTML = `<button class="btn" data-page="prev" ${offset === 0 ? 'disabled' : ''}>Previous</button><span>${offset + 1}–${Math.min(offset + 200,total)} / ${total}</span><button class="btn" data-page="next" ${offset + 200 >= total ? 'disabled' : ''}>Next</button>`
    el.prepend(pager);pager.onclick=e=>{const b=e.target.closest('[data-page]');if(b){R.guardOffset=Math.max(0,offset+(b.dataset.page==='next'?200:-200));tabGuard(el)}}
  }

}
export async function checkCall(tool, argText, threadId, out) {
  let args; try { args = JSON.parse(argText) } catch { args = argText }
  try {
    const d = await api('POST', '/api/policy/check', { tool, args, threadId, record: false })
    const color = d.decision === 'deny' ? 'var(--err)' : d.decision === 'allow' ? 'var(--ok)' : 'var(--warn)'
    out.innerHTML = `<div class="decision"><span class="dpill ${d.decision === 'deny' ? 'err' : d.decision === 'allow' ? 'ok' : 'warn'}">${esc(policyLabel(d.decision))}</span><span class="faint">by “${esc(d.policy)}”</span></div>
      ${d.matched.map((m) => `<div class="rule"><span class="eff mono">${esc(m.id)}</span><span>${esc(m.reason)}${m.origin ? ` <span class="faint">from “${esc(m.origin)}”</span>` : ''}</span></div>`).join('') || '<p class="small faint">No rule matched</p>'}`
  } catch (e) { out.innerHTML = `<p class="small" style="color:var(--err)">${esc(e.message)}</p>` }
}

export const approvalPill = (st) => `<span class="apill ${esc(st)}">${esc({ pending: 'Waiting', approved: 'Approved', denied: 'Denied', expired: 'Expired' }[st] ?? st)}</span>`

// ---------------------------------------------------------------- recovery
// Checkpoints as a TUFFUI timeline: each one lists the tools that ran since the one before it.
function checkpointTimeline() {
  const cps = R.recs.filter((r) => r.type === 'checkpoint')
  if (!cps.length) return ''
  let prev = -1
  const data = cps.map((c) => {
    const between = R.recs.filter((r) => r.i > prev && r.i < c.i && (r.type === 'tool' || r.type === 'subtool'))
    prev = c.i
    const by = new Map()
    for (const r of between) { const n = toolName(r); const x = by.get(n) ?? { path: n, additions: 0, deletions: 0 }; if (r.status === 'error') x.deletions++; else x.additions++; by.set(n, x) }
    return { id: `c${c.i}`, label: c.name || `Checkpoint at step ${c.step ?? c.i}`, at: clock(c.ts), files: [...by.values()] }
  })
  return `<div class="card" style="margin-top:16px"><h2>Checkpoints</h2><p class="sub">Tools completed (+) and failed (−) since the previous checkpoint</p>${tuff('CheckpointTimeline', { data, variant: 'timeline', onSelect: (cp) => { const r = R.recs[Number(cp.id.slice(1))]; if (r) selectRec(r.i, { scroll: false }) }, className: 'max-w-none' }, { block: true })}</div>`
}
async function tabRecovery(el) {
  const p = await get(`/api/threads/${enc(R.id)}/recovery`)
  const op = (c, extra = '') => `<div class="op">${extra}<span class="mono">${esc(c.tool ?? c.key)}</span>${c.duplicate ? '<span class="small" style="color:var(--err)">ran twice</span>' : ''}<span class="k">${c.key ? esc(c.key) : `#${c.seq}`}</span></div>`
  el.innerHTML = `
    <div class="card"><h2>${R.t.status === 'unknown' ? 'Completion not recorded' : p.crashed ? 'This run stopped before finishing' : 'This run finished cleanly'}</h2>
      <p class="sub">${R.t.status === 'unknown' ? 'These operations describe the imported evidence; confirm completion and external side effects before resuming' : p.crashed ? 'Resume it in this order so completed work is not repeated' : 'If you re-run it, this is how a resume would treat each operation'} · ${p.checkpoints} checkpoint${p.checkpoints === 1 ? '' : 's'}${p.checkpoint ? `, last at ${clock(p.checkpoint.ts)}` : ''}</p>
      <ol class="steps-list">${p.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      ${p.checkpoint?.state ? `<div class="insp-sec" style="margin:16px 0 0">${tuff('JsonViewer', { data: p.checkpoint.state, title: 'Checkpoint state', defaultDepth: 2, className: 'max-w-none' }, { block: true })}</div>` : ''}</div>
    ${checkpointTimeline()}
    <div class="cols thirds" style="margin-top:16px">
      <div class="card"><h2>Completed <span class="faint small">${Math.min(p.completed.length, 150)} / ${p.completed.length}</span></h2><p class="sub">Skip these and reuse the recorded result</p>${p.completed.slice(0, 150).map((c) => op(c, `<span class="st completed">${icon('ok')}</span>`)).join('') || '<div class="small faint">None since the checkpoint</div>'}</div>
      <div class="card"><h2>In flight</h2><p class="sub">Outcome unknown. Check the external system, then mark it</p>${p.inFlight.map((c) => `${op(c, `<span class="st aborted">${icon('wait')}</span>`)}${c.key ? `<div class="row" style="padding:4px 0 8px"><button class="btn" data-res="${esc(c.key)}" data-o="done">It happened</button><button class="btn ghost" data-res="${esc(c.key)}" data-o="failed">It did not</button></div>` : ''}`).join('') || '<div class="small faint">Nothing in flight</div>'}</div>
      <div class="card"><h2>Still to do</h2><p class="sub">Pending from the checkpoint, or failed and safe to retry if idempotent</p>${[...p.pending.map((c) => ({ ...c, tool: c.tool ?? 'pending' })), ...p.failed].map((c) => op(c, `<span class="st ${c.error ? 'failed' : 'unknown'}">${icon(c.error ? 'fail' : 'pending')}</span>`)).join('') || '<div class="small faint">Nothing left</div>'}</div>
    </div>`
  $$('[data-res]', el).forEach((b) => b.onclick = async () => {
    await api('POST', `/api/ops/${enc(R.id)}/begin`, { key: b.dataset.res })
    await api('POST', `/api/ops/${enc(R.id)}/resolve`, { key: b.dataset.res, outcome: b.dataset.o })
    toast('Recorded in the operation ledger'); tabRecovery(el)
  })
}

// ---------------------------------------------------------------- forecast
async function tabForecast(el) {
  const [p, m] = await Promise.all([get(`/api/predict/${enc(R.id)}`), get('/api/predict')])
  const max = Math.max(0.01, ...m.matrix.flat())
  el.innerHTML = `
    <div class="cols main-side">
      <div class="card"><h2>Likely next tool</h2><p class="sub">After ${p.after.length ? p.after.map((t) => `<span class="mono">${esc(t)}</span>`).join(' → ') : 'the start of the run'} · learned from ${p.trainedOn} runs</p>
        ${p.next.map((n) => `<div class="rank"><span class="mono ellip">${esc(n.tool)}</span><div class="bar"><span style="width:${n.p * 100}%"></span></div><span class="p">${fmtPct(n.p)}</span><span class="lat">p50 ${fmtMs(n.p50Ms)} · p95 ${fmtMs(n.p95Ms)}</span></div>`).join('') || '<div class="small faint">Not enough history yet</div>'}
        ${p.path.length ? `<p class="small faint" style="margin:12px 0 0">Most likely sequence <span class="mono" style="color:var(--text-1)">${esc(p.path.join(' → '))}</span></p>` : ''}</div>
      <div class="card"><h2>Prepare ahead</h2>
        ${p.plan.map((x) => `<div class="op" style="align-items:flex-start"><span class="ptag ${x.priority}">${esc({ 'preallocate-now': 'Now', warm: 'Warm', standby: 'Standby' }[x.priority])}</span><div style="min-width:0"><div>${esc(x.action)}</div><div class="small faint">${esc({ 'preallocate-now': 'Now', warm: 'Warm', standby: 'Standby' }[x.priority])} · <span class="mono">${esc(x.forTool)}</span>${x.leadTimeMs ? ` · ~${fmtMs(x.leadTimeMs)} lead time` : ''}</div></div></div>`).join('') || '<div class="small faint">Nothing to prepare</div>'}
        ${p.hosts.length ? `<p class="small faint" style="margin:12px 0 0">Hosts to pre-resolve ${p.hosts.map((h) => `<span class="mono">${esc(h)}</span>`).join(', ')}</p>` : ''}</div>
    </div>
    <div class="card" style="margin-top:16px;overflow-x:auto"><h2>Tool transitions across all runs</h2>
      ${m.tools.length ? `<div class="matrix" style="grid-template-columns:140px repeat(${m.tools.length}, minmax(28px, 1fr));min-width:${140 + m.tools.length * 32}px">
        <div></div>${m.tools.map((t) => `<div class="h vh" title="${esc(t)}">${esc(t)}</div>`).join('')}
        ${m.tools.map((a, i) => `<div class="h" style="line-height:22px" title="${esc(a)} · ${m.counts[i]} calls">${esc(a)}</div>${m.matrix[i].map((v, j) => `<div class="c" style="background:color-mix(in srgb, var(--accent) ${Math.round((v / max) * 70)}%, var(--hover))" title="${esc(a)} → ${esc(m.tools[j])} ${fmtPct(v)}">${v >= 0.1 ? Math.round(v * 100) : ''}</div>`).join('')}`).join('')}</div>` : '<div class="small faint">No tool calls recorded yet</div>'}</div>`
}

