import { downloadJson, copyLink } from './workflow-utils.js'
// Monitor: Overview, Runs explorer, Incidents.
import { chart, palette, sevTag, pixelGrid, level, $, $$, esc, enc, fmtMs, fmtN, fmtCost, fmtUsd0, fmtPct, ago, agoLong, clock, dateShort, SEV_RANK, LAYERS, layerName, icon, lchip, statusDot, avatar, outcomePill, envTag, api, get, act, S, loadFleet, hooks, gate, can, inScope, scopeBar, bindScope, scopeLabel, aggregate, delta, weight, load3d, harnessName } from './lib.js'
import { durationDots, costHex, agentHeatmap, runsByAgent, shareDonut, chartGrid, outcomeBars, hourDots, principalField, chartCard, versionTimeline, lenses, row, layerRadar, agentStrips, successGauge } from './tuff-charts.js'
import { tuff } from './lib.js'

const DAY = 86400e3
const sevDot = (s) => sevTag(s)

// ------------------------------------------------------------------ runs explorer
const VIEWS = [
  ['all', 'All runs', () => true], ['failed', 'Failed', (t) => t.outcome === 'failed'], ['waiting', 'Awaiting approval', (t) => t.waiting],
  ['security', 'Security findings', (t) => t.security > 0], ['running', 'Running', (t) => t.outcome === 'running'], ['stalled','Stalled', t=>t.outcome==='stalled'], ['subagents', 'Subagent runs', (t) => !!t.parentId],
]
export function renderRuns() {
  const q = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] ?? ''))
  const st = (S.runsView ??= { view: 'all', q: '', layer: '', version: '', limit: 60 })
  if(st.link!==location.hash){
    if(q.env)S.scope.env=q.env;if(q.project!=null)S.scope.project=q.project
    if(q.imported==='1')Object.assign(S.scope,{env:'all',range:'all',project:''})
    if(q.imported==='1'){Object.assign(st,{view:'all',q:'',layer:'',version:'',limit:60})}
    else {for(const key of ['view','q','layer','version'])if(q[key]!=null)st[key]=q[key];if(q.range)S.scope.range=q.range==='all'?'all':Math.max(1,Number(q.range)||7)}
  }
  if(!VIEWS.some(v=>v[0]===st.view))st.view='all'
  const params=new URLSearchParams({env:S.scope.env,range:String(S.scope.range),project:S.scope.project,view:st.view,q:st.q,layer:st.layer,version:st.version})
  st.link='#/runs?'+params;history.replaceState(null,'',st.link)
  const savedKey='aho-queues:'+String(S.fleet.workspaceId??'local')
  let saved=[];try{saved=JSON.parse(localStorage.getItem(savedKey)||'[]');if(!Array.isArray(saved))saved=[]}catch{}

  const center = $('#center')
  const base = S.fleet.threads.filter((t) => inScope(t))
  const versions = [...new Set(base.map((t) => t.version).filter(Boolean))].sort()
  const view = VIEWS.find((v) => v[0] === st.view) ?? VIEWS[0]
  const ql = st.q.toLowerCase()
  const list = base.filter(view[2]).filter((t) => (!st.layer || t.root?.layer === st.layer) && (!st.version || t.version === st.version) && (!ql || `${t.title} ${t.id} ${t.model} ${t.principal?.name ?? ''} ${t.task ?? ''}`.toLowerCase().includes(ql))).sort((a, b) => b.createdAt - a.createdAt)
  center.innerHTML = `<div class="page wide runs-page">
    <header class="page-toolbar uim fill-panel stroke-lit"><div class="bar-l"><h1>Runs</h1><span class="crumb">${esc(scopeLabel())} · ${list.length} stored runs match</span></div>${scopeBar()}</header>
    <div class="toolbar runs-tools" style="margin-top:0">
      <label class="search wide">${icon('search')}<input id="rv-q" placeholder="Search by title, run id, order or ticket, model, employee" value="${esc(st.q)}"></label>
      <select class="field compact" id="rv-layer" aria-label="Root cause layer"><option value="">Any root cause</option>${LAYERS.map((l) => `<option value="${l.id}" ${st.layer === l.id ? 'selected' : ''}>${l.id} ${esc(l.name)}</option>`).join('')}</select>
      <select class="field compact" id="rv-version" aria-label="Version"><option value="">Any version</option>${versions.map((v) => `<option ${st.version === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
    </div>
    <div class="seg views">${VIEWS.map(([k, l, f]) => `<button data-view="${k}" class="${st.view === k ? 'on' : ''}">${l}<span class="n">${base.filter(f).length}</span></button>`).join('')}</div>
    <details class="workflow-dock"><summary>Queue controls <span class="faint">${saved.length} saved</span></summary><div class="workflow-dock-body"><div class="toolbar"><input class="field" id="queue-name" aria-label="Saved queue name" placeholder="Queue name" maxlength="60"><button class="btn" id="queue-save">Save queue</button><button class="btn" id="queue-link">Copy link</button><button class="btn" id="queue-export">Export ${list.length} matches</button><button class="btn" id="queue-reset">Clear all filters</button></div><div class="saved-queues">${saved.map((v,i)=>`<span><a class="btn" href="${esc(v.url)}">${esc(v.name)}</a><button class="btn ghost" data-remove-queue="${i}" aria-label="Delete ${esc(v.name)}">×</button></span>`).join('')}</div><span class="small faint">Saved in this browser for this workspace</span></div></details>
    <div class="runs-mode">${tuff('Segmented', { label: 'Show runs as', size: 'sm', value: st.mode ?? 'list', options: [{ value: 'list', label: 'List' }, { value: 'charts', label: `Charts of ${list.length}` }], onValueChange: (v) => { st.mode = v; renderRuns() } })}<span class="faint small">${st.mode === 'charts' ? 'Every chart follows the filters above' : 'Newest first'}</span></div>
    ${st.mode === 'charts' ? lenses('runs', `${list.length} runs`, [
      { id: 'failures', label: 'Failures', question: 'Which agents fail, on which days, and where in the stack?', build: () => row(agentHeatmap(list)) + row([outcomeBars(list), 2], [layerRadar(list), 1]) },
      { id: 'speed', label: 'Speed and cost', question: 'Which runs are slow or expensive?', build: () => row(durationDots(list), costHex(list)) },
      { id: 'people', label: 'People and time', question: 'Who are the agents working for, and when?', build: () => row([principalField(list), 3], [hourDots(list), 2]) },
      { id: 'versions', label: 'Versions and models', question: 'Did a new version or model change the outcome?', build: () => row(versionTimeline(list, { title: 'Versions these runs used' })) + row([runsByAgent(list), 2], [shareDonut(list, { key: 'model', title: 'Runs by model' }), 1]) },
    ]) : `<table class="t runs-table"><colgroup><col><col style="width:156px"><col style="width:264px"><col style="width:96px"><col style="width:76px"><col style="width:88px"><col style="width:64px"></colgroup>
      <thead><tr><th>Run</th><th>Outcome</th><th>Findings</th><th class="r">Tool calls</th><th class="r">Cost</th><th class="r">Duration</th><th class="r">Started</th></tr></thead><tbody>
      ${list.slice(0, st.limit).map((t) => `<tr class="click" data-href="#/run/${enc(t.id)}"><td class="rt"><div class="rt-t ellip">${t.parentId ? '<span class="faint">↳ </span>' : ''}${esc(t.title)}</div><div class="rt-m">${esc(t.project)} <span class="mono">${esc(t.version ?? '')}</span>${t.env !== 'production' ? ` · ${esc(t.env)}` : ''}${t.principal ? ` · for ${esc(t.principal.name)}` : ''}</div></td>
        <td>${t.waiting ? '<span class="outcome waiting">Awaiting approval</span>' : outcomePill(t.outcome)}</td>
        <td>${t.root && SEV_RANK[t.root.severity] <= 2 ? (() => { const policy = /^Policy interventions$/.test(t.root.title), ok = t.outcome !== 'failed'; const tag = policy && ok ? 'Policy check' : ok && t.outcome === 'succeeded' ? 'Recovered' : t.outcome === 'failed' ? 'Root cause' : 'In progress'; return `<div class="rc">${lchip(t.root.layer, policy && ok ? '' : t.root.severity)}<span class="rc-k ${t.outcome === 'failed' ? 'bad' : ''}">${tag}</span></div><div class="rc-t ellip">${esc(policy && ok ? (t.waiting ? 'A call is held for approval' : 'A call was checked by policy') : t.root.title)}</div>` })() : '<span class="faint">–</span>'}</td>
        <td class="r mono">${t.stats.toolCalls}${t.stats.toolErrors ? `<div class="bad small">${t.stats.toolErrors} failed</div>` : ''}</td><td class="r mono">${fmtCost(t.stats.costUsd)}</td><td class="r mono">${fmtMs(t.stats.durationMs)}</td><td class="r faint" title="${esc(clock(t.createdAt))}">${ago(t.createdAt)}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No runs match. Widen the time range or clear a filter</td></tr>'}
    </tbody></table>${list.length > st.limit ? `<div class="row" style="padding:12px 4px"><span class="faint small">Showing ${st.limit} of ${list.length}</span><span class="spacer"></span><button class="btn" id="rv-more">Show 60 more</button></div>` : ''}`}
</div>`
  $('#queue-link').onclick=copyLink
  $('#queue-export').onclick=()=>downloadJson('run-queue.json',{scope:{...S.scope},filters:{view:st.view,q:st.q,layer:st.layer,version:st.version},total:list.length,runs:list})
  $('#queue-reset').onclick=()=>{Object.assign(S.scope,{env:'all',range:'all',project:''});Object.assign(st,{view:'all',q:'',layer:'',version:'',limit:60});renderRuns()}
  $('#queue-save').onclick=()=>{const name=$('#queue-name').value.trim();if(!name){$('#queue-name').focus();return}const entry={name,url:st.link};saved=saved.filter(v=>v.name!==name);saved.push(entry);try{localStorage.setItem(savedKey,JSON.stringify(saved.slice(-20)));renderRuns()}catch{$('#queue-name').setCustomValidity('Browser storage unavailable');$('#queue-name').reportValidity()}}
  $$('[data-remove-queue]').forEach(b=>b.onclick=()=>{saved.splice(Number(b.dataset.removeQueue),1);try{localStorage.setItem(savedKey,JSON.stringify(saved));renderRuns()}catch{}})
  bindScope(center, renderRuns)
  $$('[data-view]', center).forEach((b) => b.onclick = () => { st.view = b.dataset.view; st.limit = 60; renderRuns() })
  $('#rv-layer').onchange = (e) => { st.layer = e.target.value; renderRuns() }
  $('#rv-version').onchange = (e) => { st.version = e.target.value; renderRuns() }
  const qi = $('#rv-q'); qi.oninput = () => { st.q = qi.value; renderRuns(); const n = $('#rv-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length) }
  const more = $('#rv-more'); if (more) more.onclick = () => { st.limit += 60; renderRuns() }
  $$('tr[data-href]', center).forEach((tr) => tr.onclick = () => (location.hash = tr.dataset.href))
}

// ------------------------------------------------------------------ incidents
export async function renderIncidents(id) {
  if (id) return renderIncident(id)
  const center = $('#center')
  const all = await get('/api/incidents')
  const st = (S.incView ??= 'active')
  const list = all.filter((i) => (st === 'active' ? i.status !== 'resolved' : st === 'resolved' ? i.status === 'resolved' : true))
  const rules = await get('/api/rules')
  center.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Incidents</h1></div></div>
    <div class="toolbar" style="margin-top:0"><div class="seg">${[['active', 'Active'], ['resolved', 'Resolved'], ['all', 'All']].map(([k, l]) => `<button data-iv="${k}" class="${st === k ? 'on' : ''}">${l}<span class="n">${all.filter((i) => (k === 'active' ? i.status !== 'resolved' : k === 'resolved' ? i.status === 'resolved' : true)).length}</span></button>`).join('')}</div></div>
    <div class="card flush"><table class="t"><thead><tr><th></th><th>Incident</th><th>Environment</th><th>Likely cause</th><th class="r">Runs</th><th>Owner</th><th>Status</th><th class="r">Opened</th></tr></thead><tbody>
      ${list.map((i) => `<tr class="click" data-href="#/incidents/${enc(i.id)}"><td style="width:24px">${sevDot(i.severity)}</td><td><div class="w5">${esc(i.title)}</div><div class="faint small">Peak ${esc(i.peakText)} · threshold ${esc(i.thresholdText)}</div></td><td>${envTag(i.env)}</td>
        <td>${i.suspected ? `<span class="row" style="gap:6px">${lchip(i.suspected.layer)}<span class="small ellip" style="max-width:220px">${esc(i.suspected.title)}</span></span>` : '<span class="faint small">–</span>'}</td><td class="r mono">${i.affected}</td>
        <td>${i.assignee ? `<span class="row" style="gap:6px">${avatar(i.assignee, 'xs')}<span class="small">${esc(i.assignee)}</span></span>` : '<span class="faint small">Unassigned</span>'}</td><td><span class="ipill ${i.status}">${esc(i.status[0].toUpperCase() + i.status.slice(1))}</span></td><td class="r faint small">${agoLong(i.openedAt)}</td></tr>`).join('') || '<tr><td colspan="8"><div class="cult-notice"><div><h2>No active incidents</h2><p>Alert rules evaluate recorded runs. Review a failed run or configure thresholds.</p><div class="toolbar"><a class="btn" href="#/runs">Open runs</a><a class="btn" href="#/settings/targets">Set thresholds</a></div></div></div></td></tr>'}
    </tbody></table></div>
    ${all.length ? chartGrid(
      chartCard({ title: 'Incidents opened per day', subtitle: 'By severity', type: 'bar', labels: [...new Set(all.map((i) => dateShort(i.openedAt)))].reverse(), format: (v) => String(v),
        series: ['critical', 'high', 'medium', 'low'].map((sv, k) => ({ id: sv, label: sv[0].toUpperCase() + sv.slice(1), color: ['var(--negative)', '#ff6961', 'var(--warning)', 'color-mix(in oklab, var(--foreground) 40%, transparent)'][k], values: [...new Set(all.map((i) => dateShort(i.openedAt)))].reverse().map((d) => all.filter((i) => i.severity === sv && dateShort(i.openedAt) === d).length) })) }),
      chartCard({ title: 'Affected runs by agent', subtitle: 'Across these incidents', type: 'donut', labels: ['Runs'], total: String(all.reduce((n, i) => n + i.affected, 0)), series: [...new Set(all.map((i) => i.project))].map((p) => ({ id: p, label: p, values: [all.filter((i) => i.project === p).reduce((n, i) => n + i.affected, 0)] })) })) : ''}
    <div class="section"><h2>Alert rules</h2><p class="sub">Notifications disconnected</p>
      <div class="card flush"><table class="t"><thead><tr><th>Rule</th><th>Threshold</th><th>Severity</th><th>Notifies</th></tr></thead><tbody>${rules.map((r) => `<tr><td><div class="w5">${esc(r.name)}</div><div class="faint small">${esc(r.desc)}</div></td><td class="mono small">${r.threshold === 'budget' ? 'monthly budget ÷ 30' : r.threshold === 'slo' ? "agent's latency SLO" : r.unit === 'pct' ? `> ${fmtPct(r.threshold, 0)}` : r.unit === 'count' ? '> 0' : r.threshold} · min ${r.minRuns} runs</td><td>${sevDot(r.severity)}</td><td class="small faint"><span class="faint">Not connected</span></td></tr>`).join('')}</tbody></table></div></div></div>`
  $$('[data-iv]', center).forEach((b) => b.onclick = () => { S.incView = b.dataset.iv; renderIncidents() })
  $$('tr[data-href]', center).forEach((tr) => tr.onclick = () => (location.hash = tr.dataset.href))
}

async function renderIncident(id) {
  const center = $('#center')
  const [i, settings] = await Promise.all([get(`/api/incidents/${enc(id)}`), get('/api/settings')])
  const runs = i.runs.map((rid) => S.fleet.threads.find((t) => t.id === rid)).filter(Boolean)
  const rep = runs.find((r) => r.root?.layer === i.suspected?.layer) ?? runs[0]
  const timeline = [
    { at: i.openedAt, who: 'System', text: `Opened: ${i.rule} reached ${i.peakText} (threshold ${i.thresholdText}) for ${i.project} in ${i.env}` },
    ...i.notifications.map((n) => ({ at: n.at, who: 'System', text: `Would notify ${n.channel}. ${n.note}`, muted: true })),
    ...(i.ackAt ? [{ at: i.ackAt, who: i.ackBy, text: 'Acknowledged' }] : []),
    ...i.notes.map((n) => ({ at: n.at, who: n.by, text: n.text, note: true })),
    ...(i.status === 'resolved' ? [{ at: i.resolvedAt ?? Date.now(), who: i.autoResolved ? 'System' : 'Resolved', text: i.autoResolved ? 'Resolved automatically: the latest day is back under the threshold' : 'Resolved' }] : []),
  ].sort((a, b) => a.at - b.at)
  center.innerHTML = `<div class="page">
    <div class="crumbs"><a href="#/incidents">Incidents</a>${icon('chevRight')}<span>${esc(i.project)}</span></div>
    <div class="page-head"><div><div class="row" style="gap:8px">${sevDot(i.severity)}<h1>${esc(i.title)}</h1></div><p>${envTag(i.env)} <span class="ipill ${i.status}">${esc(i.status[0].toUpperCase() + i.status.slice(1))}</span> · opened ${agoLong(i.openedAt)} · ${i.affected} affected runs</p></div>
      <div class="row">
        <select class="field compact" id="assign" aria-label="Assignee"${gate('incidents.manage')}><option value="">Unassigned</option>${settings.members.map((m) => `<option ${i.assignee === m.name ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select>
        ${i.status === 'open' ? `<button class="btn" data-act="acknowledge"${gate('incidents.manage')}>Acknowledge</button>` : ''}
        ${i.status !== 'resolved' ? `<button class="btn primary" data-act="resolve"${gate('incidents.manage')}>Resolve</button>` : `<button class="btn" data-act="reopen"${gate('incidents.manage')}>Reopen</button>`}
      </div></div>
    <div class="cols main-side">
      <div>${tuffMetric(i)}
        </div>
      <div class="card"><h2>Likely cause</h2>${i.suspected ? `<p class="sub">Root cause of ${fmtPct(i.suspected.share, 0)} of affected runs</p>
        <div class="cause">${lchip(i.suspected.layer, 'high', `${i.suspected.layer} ${layerName(i.suspected.layer)}`)}<div class="w5" style="margin-top:8px">${esc(i.suspected.title)}</div></div>
        ${rep ? `<a class="btn" style="margin-top:16px" href="#/run/${enc(rep.id)}/diagnosis">Open a representative run${icon('chevRight')}</a>` : ''}` : '<p class="sub">No common root cause across affected runs</p>'}</div>
    </div>
    ${runs.length ? chartGrid(layerRadar(runs, S.fleet.threads.filter((t) => t.project === i.project && !i.runs.includes(t.id)), { title: 'Where the affected runs degrade', subtitle: `Share of affected runs with a finding in each layer · dashed is the rest of ${i.project}`, baselineLabel: `Other ${i.project} runs` }), outcomeBars(runs, { title: 'Affected runs by day' })) : ''}
    ${runs.length ? chartGrid(durationDots(runs, { title: 'Affected runs: duration' })) : ''}
    <div class="cols main-side" style="margin-top:16px">
      <div class="card flush"><div class="card-head"><h2>Affected runs</h2></div><table class="t"><thead><tr><th>Run</th><th>Outcome</th><th>Root cause</th><th class="r">Started</th></tr></thead><tbody>${runs.slice(0, 30).map((t) => `<tr class="click" data-href="#/run/${enc(t.id)}"><td class="ellip" style="max-width:320px">${esc(t.title)}</td><td>${outcomePill(t.outcome)}</td><td>${t.root ? `<span class="row" style="gap:6px">${lchip(t.root.layer, t.root.severity)}<span class="small ellip" style="max-width:200px">${esc(t.root.title)}</span></span>` : ''}</td><td class="r small faint">${clock(t.createdAt)}</td></tr>`).join('')}</tbody></table></div>
      <div class="card"><h2>Timeline</h2><div class="timeline">${timeline.map((e) => `<div class="tl ${e.muted ? 'muted' : ''} ${e.note ? 'note' : ''}">${e.who === 'System' || e.who === 'Resolved' ? `<span class="tl-ic">${icon(e.muted ? 'bell' : 'activity')}</span>` : avatar(e.who, 'xs')}<div><div class="small faint">${clock(e.at)} · ${esc(e.who)}</div><div>${esc(e.text)}</div></div></div>`).join('')}</div>
        <textarea class="field" id="inc-note" rows="2" placeholder="Add a note for the next person on call" style="margin-top:12px"${gate('incidents.manage')}></textarea><div class="row" style="margin-top:8px"><span class="spacer"></span><button class="btn" id="inc-add"${gate('incidents.manage')}>Add note</button></div></div>
    </div></div>`
  const post = (body, ok) => act(() => api('POST', `/api/incidents/${enc(id)}`, body), ok).then((r) => r && renderIncident(id))
  $$('[data-act]', center).forEach((b) => b.onclick = () => post({ action: b.dataset.act }, { acknowledge: 'Incident acknowledged', resolve: 'Incident resolved', reopen: 'Incident reopened' }[b.dataset.act]))
  $('#assign').onchange = (e) => post({ action: 'assign', assignee: e.target.value || null }, 'Owner updated')
  $('#inc-add').onclick = () => { const t = $('#inc-note').value.trim(); if (t) post({ action: 'note', text: t }, 'Note added') }
  $$('tr[data-href]', center).forEach((tr) => tr.onclick = () => (location.hash = tr.dataset.href))
}

function tuffMetric(i) {
  const fmt = (v) => (i.unit === 'pct' ? fmtPct(v, 0) : i.unit === 'ms' ? fmtMs(v) : i.unit === 'usd' ? fmtUsd0(v) : String(Math.round(v)))
  const scale = i.unit === 'pct' ? 100 : 1
  return chartCard({ title: `${i.rule} by day`, subtitle: `${i.project} in ${i.env} · the flat line is the threshold`, type: 'line', total: i.peakText,
    labels: i.series.map((d) => dateShort(d.day)), format: (v) => fmt(v / scale),
    series: [{ id: 'v', label: i.rule, values: i.series.map((d) => d.value * scale), color: 'var(--brand)' }, { id: 't', label: `Threshold ${i.thresholdText}`, values: i.series.map(() => i.threshold * scale), color: 'var(--negative)' }] })
}
function metricChart(i) {
  const s = i.series
  if (!s.length) return ''
  const W = 640, H = 180, padL = 48, padB = 24
  const max = Math.max(i.threshold * 1.4, ...s.map((d) => d.value)) || 1
  const X = (k) => padL + (k / Math.max(1, s.length - 1)) * (W - padL - 12)
  const Y = (v) => H - padB - (v / max) * (H - padB - 12)
  const fmt = (v) => (i.unit === 'pct' ? fmtPct(v, 0) : i.unit === 'ms' ? fmtMs(v) : i.unit === 'usd' ? fmtUsd0(v) : String(Math.round(v)))
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" width="100%" style="height:200px">
    ${[0, 0.5, 1].map((f) => `<line x1="${padL}" x2="${W - 12}" y1="${Y(max * f)}" y2="${Y(max * f)}" class="grid"/><text x="${padL - 8}" y="${Y(max * f) + 4}" text-anchor="end">${fmt(max * f)}</text>`).join('')}
    <line x1="${padL}" x2="${W - 12}" y1="${Y(i.threshold)}" y2="${Y(i.threshold)}" stroke="var(--err)" stroke-dasharray="4 4"/>
    ${s.map((d, k) => (i.days.includes(d.day) ? `<rect x="${X(k) - 8}" y="12" width="16" height="${H - padB - 12}" fill="var(--err-soft)"/>` : '')).join('')}
    <polyline points="${s.map((d, k) => `${X(k)},${Y(d.value)}`).join(' ')}" fill="none" stroke="var(--accent)" stroke-width="2"/>
    ${s.map((d, k) => `<circle cx="${X(k)}" cy="${Y(d.value)}" r="3" fill="${d.value > i.threshold ? 'var(--err)' : 'var(--accent)'}"><title>${dateShort(d.day)} · ${fmt(d.value)} · ${d.n} runs</title></circle>${k % Math.ceil(s.length / 7) === 0 ? `<text x="${X(k)}" y="${H - 6}" text-anchor="middle">${dateShort(d.day)}</text>` : ''}`).join('')}
  </svg>`
}
