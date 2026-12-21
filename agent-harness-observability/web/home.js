import {fleetSignals} from './signal-charts.js'
// Home: one inbox for everything that needs a person, ranked by what blocks work right now.
//
// Who opens this page and what they need first:
//   · the engineer on call: the worst problem someone can act on, where it sits in the stack, what to change
//   · the security or platform lead: tool calls waiting on their approval, what the policy flagged
//   · the manager: which agent is getting worse
//
// Principles the layout follows:
//   · One place to act (Jakob, Hick): approvals, incidents and issues are one ranked queue with four views,
//     not separate lists the reader has to merge in their head.
//   · Act where you look (Fitts): the pinned panel acts on the selection — approve, acknowledge, take, resolve —
//     with single-key shortcuts, so triage rarely leaves the page.
//   · The form fits the data job: where faults start is a share, so it is one proportional bar.
//   · Progress is visible (Zeigarnik): the queue says how much of it has an owner.
//   · Every panel has the same anatomy: type, title, one-line summary, the action, ownership, evidence.
//   · Counts say whether they are stored runs (observed) or extrapolated from the sample.
import { $, $$, esc, enc, fmtMs, fmtN, fmtCost, fmtPct, agoLong, clock, SEV_RANK, LAYERS, layerName, icon, lchip, sevTag, api, get, act, toast, S, inScope, scopeBar, bindScope, scopeLabel, aggregate, weight, gate, can, loadFleet, hooks, approvalEvidence, evidenceHtml, chart, palette, tuff, th, meter, agentAvatar, avatar, pill, mountTuff } from './lib.js'
import { outcomeBars, layerRadar, agentStrips, hourDots, durationDots, successGauge, agentHeatmap, spendIso, usageByModel, costHex, runsByAgent, shareDonut, lenses, row as lrow } from './tuff-charts.js'

const DAY = 86400e3
const pairs = (xs) => xs.reduce((a, x, i) => (i % 2 ? a[a.length - 1].push(x) : a.push([x]), a), [])
const SHORT = { L1: 'Infra', L2: 'Model', L3: 'Context', L4: 'Loop', L5: 'Tools', L6: 'Orchestration', L7: 'Policy', L8: 'State' }

// Policy blocking a call is the policy working: it is reported as enforcement, not a fault, unless the run failed.
const isFault = (t) => t.root && SEV_RANK[t.root.severity] <= 2 && !(t.root.title === 'Policy interventions' && t.outcome !== 'failed')

function groupIssues(rows) {
  const map = new Map()
  for (const t of rows) {
    if (!isFault(t)) continue
    const r = t.root, key = `${r.layer}|${r.title}`
    let g = map.get(key)
    if (!g) map.set(key, (g = { key, layer: r.layer, title: r.title, severity: r.severity, runs: [], agents: new Set(), first: Infinity, last: 0, weighted: 0 }))
    g.runs.push(t); g.agents.add(t.project); g.weighted += weight(t)
    g.first = Math.min(g.first, t.createdAt); g.last = Math.max(g.last, t.createdAt)
    if (SEV_RANK[r.severity] < SEV_RANK[g.severity]) g.severity = r.severity
  }
  return [...map.values()]
}

function trendOf(g, prevIssues) {
  const p = prevIssues.find((x) => x.key === g.key)
  if (!p) return { id: 'new', label: 'New', text: 'Not seen in the previous period' }
  const r = g.runs.length / p.runs.length
  if (r >= 1.25) return { id: 'rising', label: 'Rising', text: `${g.runs.length} stored runs, up from ${p.runs.length}` }
  if (r <= 0.75) return { id: 'falling', label: 'Falling', text: `${g.runs.length} stored runs, down from ${p.runs.length}` }
  return { id: 'steady', label: 'Steady', text: `${g.runs.length} stored runs, ${p.runs.length} before` }
}

/** The one thing to do about an issue, in the product's own terms. */
function nextStep(g) {
  const agent = [...g.agents][0]
  const rep = g.runs.slice().sort((a, b) => b.createdAt - a.createdAt)[0]
  const tool = g.title.match(/^(?:Tool failures|Malformed tool arguments|Tool timeouts): (.+)$/)?.[1]
  if (tool && g.runs.every((t) => ['claude-code', 'codex'].includes(t.source))) return { short: `Inspect ${tool}`, text: 'Open the failing calls and their results. These transcripts do not include editable tool declarations; check the recorded error before choosing a fix', href: `#/run/${enc(rep.id)}/diagnosis`, icon: 'search' }
  if (tool) return { short: `Tune ${tool}`, text: 'Agent chain shows the failing calls and any description or schema candidates. Check the recorded errors and validate a candidate before applying it', href: `#/chain?project=${enc(agent)}&tool=${enc(tool)}`, icon: 'branch' }
  if (/Duplicated external/.test(g.title)) return { short: 'Inspect the side effect', text: 'The same external operation ran more than once. The run shows both attempts, the idempotency key each one sent and what the external system recorded', href: `#/run/${enc(rep.id)}/diagnosis`, icon: 'copy' }
  if (/Unenforced policy/.test(g.title)) return { short: 'Review the rule', text: 'A rule matched in monitor mode, so the call went through. Decide whether it should enforce. The impact preview replays recorded calls against a draft', href: '#/policies/impact', icon: 'policy' }
  if (/Policy interventions/.test(g.title)) return { short: 'Review the policy', text: 'Runs failed after a policy block. Check whether the agent should have asked for approval instead of retrying', href: '#/policies/activity', icon: 'policy' }
  if (g.layer === 'L7') return { short: 'Open the finding', text: 'A security finding. The run\'s Guard tab has the exact tool output, who the agent acted for and what the policy decided', href: `#/run/${enc(rep.id)}/guard`, icon: 'lock' }
  if (g.layer === 'L1' || g.layer === 'L2') return { short: 'Compare with a healthy run', text: 'The provider or network failed under the agent. Retries and backoff live in the harness, not the prompt. Compare a failing run with a healthy one from the same agent', href: `#/run/${enc(rep.id)}/diagnosis`, icon: 'compare' }
  if (/loop/i.test(g.title)) return { short: 'Open the loop', text: 'The agent repeated the same call without progress. The trajectory opens at the first repeat', href: `#/run/${enc(rep.id)}/trajectory`, icon: 'runs' }
  if (/Slow tool/.test(g.title)) return { short: 'See slow tools', text: 'Tool duration exceeded its baseline.', href: '#/tools', icon: 'clock' }
  return { short: 'Open the latest run', text: 'Open the most recent run to see where the fault started and what it cascaded into', href: `#/run/${enc(rep.id)}/diagnosis`, icon: 'activity' }
}

const buckets = (runs, start, days) => { const b = Array(days).fill(0); for (const t of runs) { const k = Math.floor((t.createdAt - start) / DAY); if (k >= 0 && k < days) b[k]++ } return b }
// Daily counts as small columns. Zero days keep a baseline tick so the timeline stays readable.
function spark(counts, { w = 5, gap = 2, h = 20, cls = 'f' } = {}) {
  const max = Math.max(1, ...counts)
  return `<svg class="dspark" width="${counts.length * (w + gap)}" height="${h}" aria-hidden="true">${counts.map((n, k) => n ? `<rect x="${k * (w + gap)}" y="${h - Math.max(3, (n / max) * h)}" width="${w}" height="${Math.max(3, (n / max) * h)}" rx="1.5" class="${cls}"/>` : `<rect x="${k * (w + gap)}" y="${h - 1}" width="${w}" height="1" class="z"/>`).join('')}</svg>`
}
const money = (v) => (typeof v === 'number' ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : String(v))

// ------------------------------------------------------------------ the inbox model
function approvalItem(a, me) {
  let args = {}; try { args = typeof a.args === 'string' ? JSON.parse(a.args) : a.args ?? {} } catch {}
  const amount = Object.entries(args).find(([k]) => /amount|usd|price|total/i.test(k))?.[1]
  const target = Object.entries(args).find(([k]) => /(^|_)id$|order|ticket|path|repo|branch|email/i.test(k))?.[1]
  const needs = a.approvers?.length ? a.approvers : ['Security', 'Admin', 'Owner']
  const self = a.principal?.id && me?.id === a.principal.id
  const mine = can('approvals.decide') && (needs.includes(me?.role) || me?.role === 'Owner') && !self
  const left = 24 * 3600e3 - (Date.now() - a.requestedAt)
  return { key: `apr:${a.id}`, type: 'approval', a, args, mine, self, needs, left,
    sev: null, rank: 0, owner: null, done: false,
    title: `${a.principal?.name ?? 'An agent'} wants to call ${a.tool}${amount != null ? ` for ${money(amount)}` : ''}${target ? ` on ${target}` : ''}`,
    sub: `${a.matched?.[0]?.reason ?? 'Held by policy'} · ${a.project ?? ''}`, when: a.requestedAt }
}
function incidentItem(i) {
  return { key: `inc:${i.id}`, type: 'incident', i, sev: i.severity, rank: 1 + SEV_RANK[i.severity], owner: i.assignee ?? null, done: i.status === 'resolved', acked: i.status === 'acknowledged',
    title: i.title, sub: `${i.rule} · peak ${i.peakText}, threshold ${i.thresholdText} · ${i.affected} affected run${i.affected === 1 ? '' : 's'}`, when: i.openedAt }
}
function issueItem(g, st, prevIssues, start, days) {
  const status = st.status === 'snoozed' && st.until < Date.now() ? 'open' : (st.status ?? 'open')
  const tr = trendOf(g, prevIssues)
  return { key: `iss:${g.key}`, type: 'issue', g, st: { ...st, status }, tr, step: nextStep(g), daily: buckets(g.runs, start, days), sev: g.severity,
    rank: 1.5 + SEV_RANK[g.severity] - (['new', 'rising'].includes(tr.id) ? 0.4 : 0) - Math.min(0.3, g.runs.length / 60),
    owner: st.assignee ?? null, done: ['resolved', 'snoozed'].includes(status), acked: status === 'acknowledged',
    title: g.title, sub: [...g.agents].join(', '), when: g.last }
}

// ------------------------------------------------------------------ in flight
// Runs not finished yet, as TUFFUI BackgroundAgents: live ones, ones paused on an approval, and stalled
// ones (marked running, quiet for over ten minutes). Progress is steps so far against that agent's
// median for finished runs, so it is an estimate and never reads as done.
let dockData = null
function inFlight(rows) {
  dockData = null
  const open = rows.filter((t) => t.status === 'running' || t.waiting).sort((a, b) => b.updatedAt - a.updatedAt)
  if (!open.length) return ''
  const median = {}
  for (const p of new Set(open.map((t) => t.project))) { const xs = rows.filter((t) => t.project === p && t.status === 'completed').map((t) => t.stats.steps).sort((a, b) => a - b); median[p] = xs[Math.floor(xs.length / 2)] || 10 }
  const status = (t) => (t.waiting ? 'waiting' : t.outcome === 'stalled' ? 'paused' : 'running')
  const data = open.slice(0,16).map((t) => ({ id: t.id, name: t.project, task: t.title, status: status(t), progress: Math.max(0.05, Math.min(0.95, t.stats.steps / median[t.project])),
    action: t.waiting ? 'Paused until someone approves a held call' : status(t) === 'paused' ? `Stalled: no events for ${agoLong(t.updatedAt).replace(' ago', '')}` : t.root?.title ?? `${t.stats.toolCalls} tool calls so far`, elapsedMs: Math.max(0, t.updatedAt - t.createdAt) }))
  dockData = data
  const n = (s) => open.filter(t => status(t) === s).length
  return `<section class="inflight"><div class="inflight-head"><b>In flight</b><span class="faint small">${n('running')} running · ${n('waiting')} waiting on approval · ${n('paused')} stalled${open.length>16?' · showing 16 of '+open.length:''}</span></div>
    <div id="inflight-dock"></div></section>`
}

// ------------------------------------------------------------------ page
export async function renderOverview() {
  const center = $('#center')
  const all = S.fleet.threads
  const rows = all.filter((t) => inScope(t))
  const prev = all.filter((t) => inScope(t, { offset: 1 }))
  const A = aggregate(rows), P = aggregate(prev)
  const [incidents, approvals, slos, istate, settings] = await Promise.all([get('/api/incidents'), get('/api/approvals?status=pending'), get(`/api/slos?days=14&env=${S.scope.env === 'all' ? 'production' : S.scope.env}`), get('/api/issues/state'), get('/api/settings')])
  // The fetches above take time; if the reader has moved on, do not paint over their new page.
  if (!/^(#\/?|#\/overview.*|)$/.test(location.hash)) return
  const me = S.me?.actor
  const days = Math.max(S.scope.range === 'all' ? Math.ceil((Date.now()-Math.min(Date.now(),...(S.fleet?.threads??[]).map(t=>t.createdAt)))/86400000)+1 : S.scope.range, 7)
  const d0 = new Date(); d0.setHours(0, 0, 0, 0)
  const start = d0.getTime() - (days - 1) * DAY
  const prevIssues = groupIssues(prev)
  const inProject = (p) => !S.scope.project || p === S.scope.project
  const items = [
    ...approvals.filter((a) => inProject(a.project)).map((a) => approvalItem(a, me)),
    ...incidents.filter((i) => inProject(i.project)).map(incidentItem),
    ...groupIssues(rows).map((g) => issueItem(g, istate[g.key] ?? {}, prevIssues, start, days)),
  ].sort((x, y) => x.rank - y.rank || y.when - x.when)
  const st = (S.home ??= { sel: null, layer: null, view: 'open' })
  const VIEWS = [
    ['mine', 'Needs me', (x) => !x.done && (x.type === 'approval' ? x.mine : x.owner === me?.name)],
    ['open', 'Open', (x) => !x.done],
    ['unowned', 'Unowned', (x) => !x.done && x.type !== 'approval' && !x.owner],
    ['done', 'Done', (x) => x.done],
  ]
  const view = VIEWS.find((v) => v[0] === st.view) ?? VIEWS[1]
  const queue = items.filter(view[2]).filter((x) => !st.layer || (x.type === 'issue' && x.g.layer === st.layer) || (x.type === 'incident' && x.i.suspected?.layer === st.layer))
  if (!queue.some((x) => x.key === st.sel)) st.sel = queue[0]?.key ?? null
  const open = items.filter((x) => !x.done)
  const owned = open.filter((x) => x.type === 'approval' || x.owner).length
  const enforced = rows.filter((t) => t.root?.title === 'Policy interventions' && t.outcome !== 'failed').length

  // The state of the fleet as five labelled values, each a way in. No boxes: one line with hairline dividers.
  const waitingMe = items.filter((x) => x.type === 'approval' && x.mine).length
  const hot = open.filter((x) => x.type === 'issue' && ['new', 'rising'].includes(x.tr.id))
  const unowned = open.filter((x) => x.type !== 'approval' && !x.owner).length
  const breaches = slos.filter((s) => !s.success.met || !s.latency.met || !s.cost.met)
  const dPts = A.success != null && P.success != null ? (A.success - P.success) * 100 : null
  const critical = open.filter((x) => x.type !== 'approval' && SEV_RANK[x.sev] <= 1)
  const dailySuccess = Array.from({ length: days }, (_, k) => aggregate(rows.filter((t) => t.createdAt >= start + k * DAY && t.createdAt < start + (k + 1) * DAY)).success).filter((v) => v != null).map((v) => Math.round(v * 1000) / 10)
  const goView = (v) => () => { st.view = v; renderOverview() }
  const goSel = (key) => () => { if (!key) return; st.view = 'open'; st.layer = null; st.sel = key; renderOverview() }
  const summary = [
    { label: 'Needs your decision', value: waitingMe, sub: waitingMe === 1 ? 'agent paused on approval' : 'agents paused on approval', attr: 'data-view="mine"', tone: waitingMe ? 'warn' : '', go: goView('mine') },
    { label: 'Critical and high', value: critical.length, sub: `open, ${critical.filter((x) => !x.owner).length} without an owner`, attr: critical[0] ? `data-sel="${esc(critical[0].key)}"` : '', tone: critical.length ? 'bad strong' : '', go: goSel(critical[0]?.key) },
    { label: 'New or rising', value: hot.length, sub: hot.length === 1 ? 'issue vs the previous period' : 'issues vs the previous period', attr: hot[0] ? `data-sel="${esc(hot[0].key)}"` : '', go: goSel(hot[0]?.key) },
    { label: 'Without an owner', value: unowned, sub: `of ${open.length} open items`, attr: 'data-view="unowned"', go: goView('unowned') },
    { label: 'Task success', value: fmtPct(A.success), sub: S.scope.range === 'all' ? 'All stored runs' : dPts == null ? 'No earlier period' : `${dPts >= 0 ? '+' : '−'}${Math.abs(dPts).toFixed(1)} pts vs previous ${S.scope.range === 1 ? 'day' : `${S.scope.range} days`} · ${breaches.length} of ${slos.length} agents outside SLO`, attr: 'data-scroll="home-agents"', tone: dPts != null && dPts <= -0.5 ? 'bad' : dPts >= 0.5 ? 'good' : '', trend: dailySuccess.length > 1 ? dailySuccess : undefined, delta: dPts != null && P.success ? (dPts / (P.success * 100)) * 100 : undefined, higherIsBetter: true, go: () => $('#home-agents')?.scrollIntoView({ behavior: 'smooth' }) },
  ]

  // Where faults start: a share across the eight layers, as one bar.
  const faults = rows.filter(isFault)
  const share = [...LAYERS].map((l) => ({ ...l, n: faults.filter((t) => t.root.layer === l.id).length, hot: faults.some((t) => t.root.layer === l.id && SEV_RANK[t.root.severity] <= 1) })).filter((l) => l.n)

  center.innerHTML = `<div class="page wide home">
    <header class="page-toolbar uim fill-panel stroke-lit"><div class="bar-l"><h1>Overview</h1><span class="crumb">${esc(scopeLabel())} · ${fmtN(A.stored)} runs${S.fleet.mode === 'demo' ? ` (<span title="The demo stores 1 in 40 production runs in full, like head sampling in production observability. Counts marked stored are observed; totals are extrapolated">${fmtN(A.runs)} estimated</span>)` : ''}</span></div>${scopeBar()}</header>
    ${inFlight(rows)}
    <div class="sumline">${summary.map((x) => `<a href="#" class="si ${x.tone}" ${x.attr ?? ''}><span class="si-l">${x.label}</span><span class="si-v">${x.value}</span><span class="si-s">${esc(x.sub)}</span></a>`).join('')}</div>

    ${fleetSignals(rows)}
    <section class="inbox">
      <div class="ib-col">
        <div class="ib-head">
          ${tuff('Segmented', { label: 'Inbox view', size: 'sm', value: view[0], options: VIEWS.map(([k, l, f]) => ({ value: k, label: th(`<span class="seg-l" data-view="${k}">${esc(l)}<span class="n" data-view-count="${k}">${items.filter(f).length}</span></span>`) })), onValueChange: (v) => { st.view = v; renderOverview() } })}
        </div>
        ${share.length ? `<div class="share" aria-label="Where faults start, by layer">${share.map((l) => `<button class="sh ${st.layer === l.id ? 'on' : ''} ${l.hot ? 'hot' : ''} ${st.layer && st.layer !== l.id ? 'dim' : ''}" style="--weight:${l.n}" data-layer="${l.id}" title="${l.id} ${esc(l.name)} · ${l.n} stored runs start here"><span class="sh-l">${l.id} ${esc(SHORT[l.id])}</span><span class="sh-n mono">${l.n}</span></button>`).join('')}</div>
          <div class="share-cap small faint"><span>${st.layer ? `Filtered to ${esc(st.layer)} ${esc(layerName(st.layer))} · <a href="#" id="layer-clear">show all layers</a>` : `${faults.length} runs · ${share.length} layers`}</span><span class="spacer"></span><span class="ib-progress" title="Open items with someone on them. Approvals always have an approver">${owned} / ${open.length} assigned${meter(owned, Math.max(1, open.length), { tone: owned === open.length ? 'positive' : 'brand', label: 'Items with an owner', valueText: `${owned} of ${open.length} assigned`, size: 'sm' })}</span></div>` : ''}
        <div class="ib-list" role="listbox" aria-label="Inbox">${queue.map(row).join('') || `<div class="empty small">${view[0] === 'mine' ? 'Nothing needs you right now' : view[0] === 'done' ? 'Nothing resolved or snoozed yet' : 'Nothing open in this scope'}</div>`}</div>
        <div class="keys small faint"><kbd>j</kbd> <kbd>k</kbd> move <kbd>↵</kbd> open next step <kbd>t</kbd> take it <kbd>e</kbd> acknowledge <kbd>s</kbd> snooze <kbd>r</kbd> resolve${enforced ? `<span class="spacer"></span><a href="#/policies/activity">${enforced} stored runs had calls held or blocked by policy as intended</a>` : ''}</div>
      </div>
      <aside class="ipanel" id="panel" aria-live="polite"></aside>
    </section>

    <section id="home-agents"><div class="sb-head"><div><b>Agents</b></div></div>
      ${agentTable(rows, prev, slos, items, start, days)}</section>

    ${lenses('home', 'The fleet', [
      { id: 'reliability', label: 'Reliability', question: 'Is each agent inside its success SLO, and on which days did it fail?', build: () => reliabilityRows(rows, prev, settings.slos ?? {}) + lrow(agentStrips(rows)) + lrow(outcomeBars(rows)) },
      { id: 'layers', label: 'Where it breaks', question: 'Which layer of the stack do runs degrade in, and for which agent?', build: () => lrow([layerRadar(rows, prev), 1], [agentHeatmap(rows), 2]) },
      { id: 'speed', label: 'Speed', question: 'How long do runs take, and when does the load arrive?', build: () => lrow([durationDots(rows), 2], [hourDots(rows), 1]) },
      { id: 'spend', label: 'Spend', question: 'Where does the money go, and how much of it is spent on runs that fail?', build: () => lrow(usageByModel(rows, { prev }), spendIso(rows)) + lrow(costHex(rows)) },
      { id: 'volume', label: 'Volume', question: 'How much work is each agent doing, on which models?', build: () => lrow([runsByAgent(rows), 2], [shareDonut(rows, { key: 'model', title: 'Runs by model' }), 1]) },
    ], { sub: `${esc(scopeLabel())} · stored runs` })}
  </div>`

  bindScope(center, renderOverview)
  // The dock starts folded so the queue stays the first thing on the page; picking an agent unfolds it.
  const dock = $('#inflight-dock')
  if (dock && dockData) {
    const props = { data: dockData, layout: 'dock', selectedId: null, className: 'max-w-none', onOpen: (a) => { location.hash = `#/run/${encodeURIComponent(a.id)}/trajectory` }, onReview: () => { location.hash = '#/approvals' } }
    const handle = mountTuff(dock, 'BackgroundAgents', { ...props, onSelect: (a) => handle.then((h) => h.update({ selectedId: a?.id ?? null })) })
  }
  const select = (key, focus = false) => {
    st.sel = key
    $$('.ib', center).forEach((b) => { const on = b.dataset.sel === key; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); if (on && focus) b.focus() })
    drawPanel(items.find((x) => x.key === key), settings.members, me)
  }
  $$('[data-sel]', center).forEach((b) => b.onclick = (e) => { e.preventDefault(); if (!queue.some((x) => x.key === b.dataset.sel)) { st.view = 'open'; st.layer = null; st.sel = b.dataset.sel; renderOverview(); return } select(b.dataset.sel) })
  $$('[data-view]', center).forEach((b) => b.onclick = (e) => { e.preventDefault(); st.view = b.dataset.view; renderOverview() })
  $$('[data-layer]', center).forEach((b) => b.onclick = () => { st.layer = st.layer === b.dataset.layer ? null : b.dataset.layer; renderOverview() })
  const lc = $('#layer-clear'); if (lc) lc.onclick = (e) => { e.preventDefault(); st.layer = null; renderOverview() }
  $$('[data-scroll]', center).forEach((a) => a.onclick = (e) => { e.preventDefault(); $(`#${a.dataset.scroll}`).scrollIntoView({ behavior: 'smooth' }) })
  $$('.si:not([data-view]):not([data-sel]):not([data-scroll])', center).forEach((a) => a.onclick = (e) => e.preventDefault())
  $$('tr[data-href]', center).forEach((tr) => tr.onclick = () => (location.hash = tr.dataset.href))
  $$('[data-trend]', center).forEach((b) => b.onclick = () => { S.homeTrend = b.dataset.trend; $$('[data-trend]', center).forEach((x) => x.classList.toggle('on', x === b)); paintTrend(all) })
  // Keyboard triage: j/k move, Enter opens the next step, t e s r act on the selection.
  onKey = (e) => {
    if (!$('.home') || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName) || e.metaKey || e.ctrlKey || e.altKey || $('.pal-back')) return
    const i = queue.findIndex((x) => x.key === st.sel)
    if (e.key === 'j' || e.key === 'k') { const n = queue[Math.max(0, Math.min(queue.length - 1, i + (e.key === 'j' ? 1 : -1)))]; if (n) select(n.key, true); e.preventDefault() }
    // Enter follows the next-step link. It never approves, denies or resolves: those need a deliberate click or letter.
    else if (e.key === 'Enter') { const a = $('#panel a.btn.primary'); if (a) { a.click(); e.preventDefault() } }
    else { const btn = { t: '[data-do="take"]', e: '[data-do="acknowledge"]', s: '[data-do="snooze"]', r: '[data-do="resolve"]' }[e.key]; if (btn) { $(`#panel ${btn}`)?.click(); e.preventDefault() } }
  }
  drawPanel(items.find((x) => x.key === st.sel), settings.members, me)

  function row(x) {
    const right = x.type === 'approval' ? `<span class="ib-r ${x.left < 3 * 3600e3 ? 'warn-text' : ''}">${fmtMs(Math.max(0, x.left)).replace(/\s\d+s$/, '')} left</span>`
      : x.type === 'issue' ? `<span class="ib-r"><span class="ib-spark" title="Stored runs per day, last ${days} days">${spark(x.daily, { cls: SEV_RANK[x.sev] <= 1 ? 'f' : 'm' })}</span><b class="mono">${x.g.runs.length}</b></span>`
      : `<span class="ib-r small faint">${agoLong(x.when).replace(' ago', '')}</span>`
    const tag = x.type === 'approval' ? `${sevTag("wait")}` : sevTag(x.sev)
    const kind = x.type === 'approval' ? (x.self ? 'Your own request · someone else decides' : x.mine ? 'You can decide' : `Needs ${x.needs.join(' or ')}`) : x.type === 'incident' ? `Alert${x.acked ? ' · acknowledged' : ''}` : `${x.tr.label}${x.acked ? ' · acknowledged' : ''}`
    return `<button class="ib ${x.key === st.sel ? 'on' : ''}" data-sel="${esc(x.key)}" role="option" aria-selected="${x.key === st.sel}">
      <span class="ib-tag">${tag}</span>
      <span class="ib-main"><span class="ib-title ellip">${esc(x.title)}</span>
        <span class="ib-meta">${x.type === 'issue' ? lchip(x.g.layer, x.sev) : x.type === 'incident' && x.i.suspected ? lchip(x.i.suspected.layer, x.sev) : ''}<span class="ib-kind ${x.type === 'issue' ? `trend ${x.tr.id}` : x.type === 'approval' && x.mine ? 'go' : ''}">${esc(kind)}</span><span class="ellip">${esc(x.sub)}</span></span></span>
      <span class="ib-own ${x.type==='approval'?'empty-owner':''} ${x.owner || x.type === 'approval' ? '' : 'none'}">${x.type === 'approval' ? '' : x.owner ? `${avatar(x.owner, 'xs')}<span class="ellip">${esc(x.owner)}</span>` : 'No owner'}</span>
      ${right}
    </button>`
  }
}

// ------------------------------------------------------------------ the panel: same anatomy for every item type
function drawPanel(x, members, me) {
  const el = $('#panel')
  if (!el) return
  if (!x) { el.innerHTML = '<div class="issue-empty">Nothing selected. When this view is empty, nothing in the scope needs a person</div>'; return }
  const refresh = async (r) => { if (r) { await loadFleet(); hooks.renderSide(); renderOverview() } }
  const ownerSel = (val, perm) => `<select class="field compact" id="p-owner" aria-label="Owner"${gate(perm)}><option value="">No owner</option>${members.map((m) => `<option ${val === m.name ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>`
  const takeBtn = (val, perm) => (me && val !== me.name ? `<button class="btn" data-do="take"${gate(perm)}>${icon('user')}Take it</button>` : '')

  if (x.type === 'approval') {
    const a = x.a
    const fields = Object.entries(x.args)
    el.innerHTML = `
      <div class="p-top">${sevTag("wait")}<span class="small faint">Paused · ${fmtMs(Math.max(0, x.left))} left</span></div>
      <h2>${esc(x.title)}</h2>
      <p class="p-sum">${esc(a.matched?.filter((m) => m.effect === 'require_approval').map((m) => m.reason).join('; ') || 'Held by a policy rule')} · decided by ${esc(x.needs.join(' or '))}</p>
      <div class="p-act">
        ${fields.length ? `<dl class="ap-args request-fields">${fields.map(([key,value])=>`<dt>${esc(key.replaceAll('_',' ').replace(/\b(id|usd)\b/gi,word=>word.toUpperCase()))}</dt><dd>${esc(key.endsWith('_usd')&&Number.isFinite(value)?value.toLocaleString('en-US',{style:'currency',currency:'USD'}):typeof value==='string'?value:JSON.stringify(value))}</dd>`).join('')}</dl>
        <details class="request-json"><summary>Request JSON</summary><pre>${esc(JSON.stringify(x.args,null,2))}</pre></details>` : ''}
        <div class="p-sub" style="margin:4px 0 0">What the agent saw</div><div class="ev-slot" id="p-ev"><span class="small faint">Loading the run's evidence…</span></div>
        <label class="p-sub" for="p-reason" style="margin:4px 0 0">Decision reason · optional, recorded in the audit log</label>
        <input class="field" id="p-reason" placeholder="e.g. Checked the carrier record"${x.mine ? '' : ' disabled'}>
        <div class="p-btns"><button class="btn danger-solid" data-do="deny"${x.mine ? '' : ' disabled'}>Deny</button><button class="btn primary" data-do="approve"${x.mine ? '' : ` disabled title="${esc(x.self ? 'You cannot decide a request made on your own behalf' : `Needs ${x.needs.join(' or ')}. You are acting as ${me?.name} (${me?.role})`)}"`}>Approve</button></div>
        ${x.self ? '<div class="small warn-text">Separation of duties: this request was made on your behalf, so someone else has to decide it</div>' : !x.mine ? `<div class="small faint">Only ${esc(x.needs.join(' or '))} can decide this. Switch who you act as from the sidebar to try it</div>` : ''}
      </div>
      <dl class="p-facts"><div><dt>Acting for</dt><dd>${esc(a.principal?.name ?? 'Unknown')}<span class="faint"> · ${esc(a.principal?.role ?? '')}</span></dd></div><div><dt>Agent</dt><dd>${esc(a.project ?? '')}</dd></div>
        <div><dt>Requested</dt><dd>${agoLong(a.requestedAt)}</dd></div><div><dt>Rule</dt><dd class="mono">${esc(a.matched?.[0]?.id ?? '')}</dd></div></dl>
      <div class="p-ev"><div class="p-sub">Run</div><a class="is-run" href="#/run/${enc(a.threadId)}/trajectory"><span class="o running"></span><span class="ellip">${esc(a.runTitle ?? a.threadId)}</span><span class="faint small">trajectory</span></a></div>`
    const slot = $('#p-ev',el)
    approvalEvidence(a).then(ev=>{if(slot?.isConnected)slot.innerHTML=evidenceHtml(ev)})
    $$('[data-do="approve"], [data-do="deny"]', el).forEach((b) => b.onclick = () => act(() => api('POST', `/api/approvals/${enc(a.id)}/decide`, { decision: b.dataset.do, reason: $('#p-reason').value }), b.dataset.do === 'approve' ? 'Approved. The agent continues' : 'Denied. The agent is told why').then(refresh))
    return
  }

  if (x.type === 'incident') {
    const i = x.i
    const post = (body, ok) => act(() => api('POST', `/api/incidents/${enc(i.id)}`, body), ok).then(refresh)
    el.innerHTML = `
      <div class="p-top">${sevTag(i.severity)}<span class="small faint">Alert · ${esc(i.env)} · opened ${agoLong(i.openedAt)}</span></div>
      <h2>${esc(i.title)}</h2>
      <p class="p-sum">${esc(i.rule)} peaked at <b>${esc(i.peakText)}</b> against a threshold of ${esc(i.thresholdText)} · ${i.affected} affected run${i.affected === 1 ? '' : 's'} · notifies ${esc((i.channels ?? []).join(', ') || 'nobody')}</p>
      <div class="p-act">${i.suspected ? `<p>Likely cause: ${lchip(i.suspected.layer, i.severity, `${i.suspected.layer} ${layerName(i.suspected.layer)}`)} <b>${esc(i.suspected.title)}</b>, the root cause of ${fmtPct(i.suspected.share, 0)} of affected runs</p>` : '<p>No common root cause across the affected runs yet</p>'}
        <a class="btn primary" href="#/incidents/${enc(i.id)}">${icon('incidents')}Open the incident</a></div>
      <div class="p-own">${ownerSel(i.assignee, 'incidents.manage')}${takeBtn(i.assignee, 'incidents.manage')}${i.status === 'open' ? `<button class="btn ghost" data-do="acknowledge"${gate('incidents.manage')}>Acknowledge</button>` : ''}${i.status !== 'resolved' ? `<button class="btn ghost" data-do="resolve"${gate('incidents.manage')}>Resolve</button>` : `<button class="btn ghost" data-do="reopen"${gate('incidents.manage')}>Reopen</button>`}</div>
      <div class="small faint p-life">${i.status === 'acknowledged' ? `Acknowledged by ${esc(i.ackBy ?? '')}` : i.status === 'resolved' ? 'Resolved' : 'Open'}</div>
      <div class="p-ev"><div class="p-sub">Affected runs</div>${(i.runs ?? []).slice(0, 5).map((id) => { const t = S.fleet.threads.find((r) => r.id === id); return `<a class="is-run" href="#/run/${enc(id)}/diagnosis"><span class="o ${t?.outcome ?? ''}"></span><span class="ellip">${esc(t?.title ?? id)}</span><span class="faint small mono">${t ? agoLong(t.createdAt).replace(' ago', '') : ''}</span></a>` }).join('')}</div>`
    const o = $('#p-owner'); o.onchange = (e) => post({ action: 'assign', assignee: e.target.value || null }, 'Owner updated')
    $$('[data-do]', el).forEach((b) => b.onclick = () => b.dataset.do === 'take' ? post({ action: 'assign', assignee: me.name }, 'You own this incident') : post({ action: b.dataset.do }, { acknowledge: 'Acknowledged', resolve: 'Resolved', reopen: 'Reopened' }[b.dataset.do]))
    return
  }

  const g = x.g, s = x.st
  const latest = g.runs.slice().sort((a, b) => b.createdAt - a.createdAt)
  const failed = g.runs.filter((t) => t.outcome === 'failed').length
  const agents = [...g.agents]
  const post = (body, ok) => act(() => api('POST', '/api/issues/state', { key: g.key, ...body }), ok).then(refresh)
  el.innerHTML = `
    <div class="p-top">${sevTag(g.severity)}${lchip(g.layer, g.severity, `${g.layer} ${layerName(g.layer)}`)}<span class="trend ${x.tr.id}">${x.tr.label}</span></div>
    <h2>${esc(g.title)}</h2>
    <p class="p-sum">${failed ? `<span class="bad">${failed} of ${g.runs.length}</span> stored runs ended in failure` : `${g.runs.length} stored run${g.runs.length === 1 ? '' : 's'} degraded, none failed`}${g.weighted !== g.runs.length ? `, about ${fmtN(g.weighted)} runs in total` : ''} · ${esc(agents.join(', '))} · last seen ${agoLong(g.last)}</p>
    <div class="p-act"><p>${esc(x.step.text)}</p><a class="btn primary" href="${x.step.href}">${icon(x.step.icon)}${esc(x.step.short)}</a></div>
    <div class="p-own">${ownerSel(s.assignee, 'incidents.manage')}${takeBtn(s.assignee, 'incidents.manage')}${s.status !== 'acknowledged' && !x.done ? `<button class="btn ghost" data-do="acknowledge"${gate('incidents.manage')}>Acknowledge</button>` : ''}${!x.done ? `<button class="btn ghost" data-do="snooze"${gate('incidents.manage')} title="Hide for 24 hours. It returns if it is still happening">Snooze</button><button class="btn ghost" data-do="resolve"${gate('incidents.manage')}>Resolve</button>` : `<button class="btn ghost" data-do="reopen"${gate('incidents.manage')}>Reopen</button>`}</div>
    <div class="small faint p-life">${s.status === 'resolved' ? `Resolved by ${esc(s.resolvedBy)} ${agoLong(s.resolvedAt)}. It reopens if new runs hit it` : s.status === 'snoozed' ? `Snoozed until ${clock(s.until)}` : s.status === 'acknowledged' ? `Acknowledged by ${esc(s.ackBy)} ${agoLong(s.ackAt)}` : `Open · ${esc(x.tr.text)}`}</div>
    <div class="p-ev"><div class="p-sub">Latest runs</div>${latest.slice(0, 6).map((t) => `<a href="#/run/${enc(t.id)}/diagnosis" class="is-run"><span class="o ${t.outcome}"></span><span class="ellip">${esc(t.title)}</span><span class="faint small mono">${agoLong(t.createdAt).replace(' ago', '')}</span></a>`).join('')}
      ${g.runs.length > 6 ? `<a class="faint small" href="#/runs?layer=${g.layer}${agents.length === 1 ? `&project=${enc(agents[0])}` : ''}">All ${g.runs.length} stored runs</a>` : ''}</div>
    <div class="p-chart">${outcomeBars(g.runs, { title: 'This issue, day by day' })}</div>`
  $('#p-owner').onchange = (e) => post({ action: 'assign', assignee: e.target.value || null }, e.target.value ? `${e.target.value} owns this issue` : 'Owner removed')
  $$('[data-do]', el).forEach((b) => b.onclick = () => b.dataset.do === 'take' ? post({ action: 'assign', assignee: me.name }, 'You own this issue') : post({ action: b.dataset.do, hours: 24 }, { acknowledge: 'Acknowledged', snooze: 'Snoozed for 24 hours. It returns if it keeps happening', resolve: 'Resolved. It reopens if new runs hit it', reopen: 'Reopened' }[b.dataset.do]))
}

// ------------------------------------------------------------------ agents
function agentTable(rows, prev, slos, items, start, days) {
  const slo = Object.fromEntries(slos.map((s) => [s.project, s]))
  const agents = [...new Set(rows.map((t) => t.project))]
  const list = agents.map((p) => {
    const r = rows.filter((t) => t.project === p)
    return { p, r, a: aggregate(r), pa: aggregate(prev.filter((t) => t.project === p)), slo: slo[p], open: items.filter((x) => !x.done && ((x.type === 'issue' && x.g.agents.has(p)) || (x.type !== 'issue' && (x.i?.project ?? x.a?.project) === p))).length }
  }).sort((x, y) => (x.a.success ?? 1) - (y.a.success ?? 1))
  // One column per day: grey stored runs, red the failed part. Hover a column for its counts.
  const cols = (r) => {
    const n = buckets(r, start, days), f = buckets(r.filter((t) => t.outcome === 'failed'), start, days), max = Math.max(1, ...n), w = 8, gap = 3, h = 26
    return `<svg class="dcols" width="${days * (w + gap)}" height="${h}">${n.map((c, k) => { const hh = c ? Math.max(3, (c / max) * h) : 1, fh = c ? (f[k] / c) * hh : 0; return `<g><title>${new Date(start + k * DAY).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}: ${c} stored runs, ${f[k]} failed</title><rect x="${k * (w + gap)}" y="${h - hh}" width="${w}" height="${hh}" rx="1.5" class="${c ? 's' : 'z'}"/>${f[k] ? `<rect x="${k * (w + gap)}" y="${h - hh}" width="${w}" height="${Math.max(2, fh)}" rx="1.5" class="f"/>` : ''}</g>` }).join('')}</svg>`
  }
  const budget = (s) => { if (!s) return pill('No SLO'); const v = s.success.budgetRemaining; return `<span class="bud">${meter(Math.max(0, Math.min(1, v)), 1, { tone: v > 0.25 ? 'positive' : v > 0 ? 'warning' : 'negative', label: 'Error budget left', size: 'sm' })}<span class="mono ${v <= 0 ? 'bad' : ''}">${v <= 0 ? 'Spent' : `${fmtPct(v, 0)} left`}</span></span>` }
  return `<table class="t dense agents"><thead><tr><th>Agent</th><th>Stored runs per day</th><th class="r">Success</th><th class="r">Change</th><th class="r">p95</th><th class="r">Cost / success</th><th>Error budget</th><th class="r">Open items</th></tr></thead><tbody>
    ${list.map((x) => `<tr class="click" data-href="#/runs?project=${enc(x.p)}"><td><div class="agent-cell">${agentAvatar(x.p, 'sm')}<div><b class="w5">${esc(x.p)}</b><div class="faint small">${fmtN(x.a.runs)} runs · ${x.r.length} stored</div></div></div></td><td>${cols(x.r)}</td>
      <td class="r mono ${x.slo && !x.slo.success.met ? 'bad' : ''}">${fmtPct(x.a.success)}</td>
      <td class="r small">${x.a.success != null && x.pa.success != null ? `<span class="delta ${x.a.success < x.pa.success - 0.005 ? 'bad' : x.a.success > x.pa.success + 0.005 ? 'good' : ''}">${x.a.success >= x.pa.success ? '+' : '−'}${Math.abs((x.a.success - x.pa.success) * 100).toFixed(1)} pts</span>` : '<span class="faint">–</span>'}</td>
      <td class="r mono ${x.slo && !x.slo.latency.met ? 'bad' : ''}">${fmtMs(x.a.p95)}</td><td class="r mono ${x.slo && !x.slo.cost.met ? 'bad' : ''}">${x.a.costPerSuccess != null ? fmtCost(x.a.costPerSuccess) : '–'}</td>
      <td>${budget(x.slo)}</td><td class="r mono ${x.open ? '' : 'faint'}">${x.open || '–'}</td></tr>`).join('')}</tbody></table>`
}

// ------------------------------------------------------------------ trends: one column per day, values printed
const TRENDS = [
  { id: 'runs', label: 'Runs', get: (a) => a.runs, fmt: fmtN, stack: true },
  { id: 'success', label: 'Success', get: (a) => a.success, fmt: (v) => `${Math.round(v * 100)}%`, max: 1 },
  { id: 'p95', label: 'p95 duration', get: (a) => a.p95, fmt: fmtMs },
  { id: 'cost', label: 'Spend', get: (a) => a.cost, fmt: (v) => `$${Math.round(v).toLocaleString('en-US')}` },
]
// Trends use reaviz (github.com/reaviz/reaviz): stacked bars for run outcomes, areas for rates and spend.
function paintTrend(all) {
  const m = TRENDS.find((x) => x.id === (S.homeTrend ?? 'runs'))
  const el = $('#home-trend')
  if (!el) return
  const days = Math.max(S.scope.range === 'all' ? Math.ceil((Date.now()-Math.min(Date.now(),...(S.fleet?.threads??[]).map(t=>t.createdAt)))/86400000)+1 : S.scope.range, 7)
  const d0 = new Date(); d0.setHours(0, 0, 0, 0)
  const start = d0.getTime() - (days - 1) * DAY
  const scoped = all.filter((t) => inScope(t, { range: days + 1 }))
  const cur = Array.from({ length: days }, (_, k) => ({ day: start + k * DAY, a: aggregate(scoped.filter((t) => t.createdAt >= start + k * DAY && t.createdAt < start + (k + 1) * DAY)) }))
  const label = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const labels = cur.map((d) => label(d.day))
  const series = m.stack
    ? [{ id: 'ok', label: 'Succeeded', values: cur.map((d) => Math.round(d.a.runs - d.a.failed)), color: 'color-mix(in oklab, var(--foreground) 34%, transparent)' }, { id: 'failed', label: 'Failed', values: cur.map((d) => Math.round(d.a.failed)), color: 'var(--negative)' }]
    : [{ id: m.id, label: m.label, values: cur.map((d) => { const v = m.get(d.a); return v == null ? 0 : m.id === 'success' ? Math.round(v * 1000) / 10 : +v }), color: 'var(--brand)' }]
  const fmt = m.id === 'success' ? (v) => `${v}%` : m.fmt
  const totalV = m.stack ? fmtN(cur.reduce((n, d) => n + d.a.runs, 0)) : null
  const props = { type: m.stack ? 'bar' : 'area', title: m.label, subtitle: `Last ${days} days · ${m.stack ? 'stored and extrapolated runs per day' : 'per day'}`, total: totalV, data: { labels, series }, format: fmt, partialLast: true, className: 'max-w-none' }
  if (el._tuff && el.isConnected) el._tuff.then((h) => h.update(props))
  else el._tuff = mountTuff(el, 'ChartCard', props)
}

// One document-level listener; renderOverview swaps the handler so it always sees the current queue.
let onKey = null
let lastG = 0
addEventListener('keydown', (e) => { if (e.key === 'g') { lastG = Date.now(); return } if (Date.now() - lastG < 800) return; onKey?.(e) })

let resizeTimer = null
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if ($('#home-trend')) paintTrend(S.fleet.threads) }, 150) })

function reliabilityRows(rows, prev, slos) {
 const agents=[...new Set(rows.map(r=>r.project))].filter(p=>slos[p]?.success!=null)
 return `<div class="cult-table-scroll"><table class="t reliability-table"><thead><tr><th>Agent</th><th>Success rate</th><th>SLO</th><th>Failed runs</th><th>Trend</th><th>Status</th></tr></thead><tbody>${agents.map(p=>{
 const a=aggregate(rows.filter(r=>r.project===p)),b=aggregate(prev.filter(r=>r.project===p)),target=slos[p].success,delta=a.success!=null&&b.success!=null?(a.success-b.success)*100:null
 return `<tr><td>${esc(p)}</td><td>${miniReliabilityGauge(a.success,target,p)}</td><td class="mono">${fmtPct(target)}</td><td class="mono">${fmtN(a.failed)} / ~${fmtN(a.runs)}</td><td class="mono ${delta==null?'faint':delta<0?'bad':'good'}">${delta==null?'No prior data':(delta>0?'+':'')+delta.toFixed(1)+' pts'}</td><td>${a.success==null?'No data':a.success>=target?'Inside SLO':'Outside SLO'}</td></tr>`
 }).join('')}</tbody></table></div>`
}

function miniReliabilityGauge(value,target,agent) {
 const v=Math.max(0,Math.min(1,value??0)), ticks=Array.from({length:32},(_,i)=>{
  const angle=(-210+i/31*240)*Math.PI/180,x=r=>60+Math.cos(angle)*r,y=r=>53+Math.sin(angle)*r
  const color=i/31<=v?'var(--brand)':i/31<=target?'var(--negative)':'var(--line-2)'
  return `<line x1="${x(39)}" y1="${y(39)}" x2="${x(46)}" y2="${y(46)}" stroke="${color}" stroke-width="2" stroke-linecap="round"/>`
 }).join('')
 return `<svg class="reliability-gauge" viewBox="0 0 120 82" role="meter" aria-label="${esc(agent)} success rate" aria-valuemin="0" aria-valuemax="1" aria-valuenow="${v}" aria-valuetext="${fmtPct(value)}, SLO ${fmtPct(target)}"><title>${esc(agent)} · ${fmtPct(value)} success · SLO ${fmtPct(target)}</title>${ticks}<text x="60" y="53" text-anchor="middle" fill="var(--text-1)" font-size="14" font-weight="500">${fmtPct(value)}</text></svg>`
}
