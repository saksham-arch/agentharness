import { learnAcrossHtml } from './system.js'
import { $, $$, esc, enc, fmtN, fmtPct, chart, palette, get, harnessName, setDetails } from './lib.js'

export async function renderWorkProfile() {
  const query = new URLSearchParams(location.hash.split('?')[1] ?? '')
  const filters = new URLSearchParams({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
  for (const key of ['source', 'project', 'principal']) if (query.get(key)) filters.set(key, query.get(key))
  const data = await get(`/api/work-profile?${filters}`)
  const t = data.totals
  const options = (items, current, label) => `<option value="">${label}</option>${items.map(x => `<option value="${esc(x.key ?? x)}" ${(x.key ?? x) === current ? 'selected' : ''}>${esc(x.label ?? x)}</option>`).join('')}`
  const stat = (label, value, note, key) => `<button class="stat" style="text-align:left" data-evidence="${esc(key)}"><div class="l">${label}</div><div class="v">${value}</div><div class="c">${note}</div></button>`
  $('#center').innerHTML = `<div class="page" id="work-profile">
    <div class="page-head"><div><h1>Tools and skills</h1><p>${esc(data.timezone)}</p></div><a class="btn" href="/api/work-profile?${esc(filters)}" download="work-profile.json">${'Export JSON'}</a></div>
    <div class="toolbar" style="margin-top:0"><div class="seg"><button data-catalog="tools">Tools</button><button data-catalog="skills">Skills</button><button data-catalog="mcp">MCP servers</button><button class="on" aria-current="page">Work profile</button></div></div>
    <div class="toolbar"><label>Source <select class="field compact" id="wp-source">${options(data.options.sources.map(key => ({ key, label: harnessName(key) })), data.filters.source, 'All sources')}</select></label><label>Project <select class="field compact" id="wp-project" style="max-width:320px">${options(data.options.projects, data.filters.project, 'All recorded projects')}</select></label><label>Identity <select class="field compact" id="wp-principal">${options(data.options.principals.map(x => ({ key: x.id, label: x.name })), data.filters.principal, 'All sessions')}</select></label></div>
    <p class="faint small">Identity coverage: ${t.identifiedPrincipals} / ${t.sessions}</p>
    <div class="stats" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,180px),1fr))">
      ${stat('Imported sessions', fmtN(t.sessions), `${t.rootSessions} root / unlinked · ${t.childSessions} linked children`, 'scope')}
      ${stat('Tool results with errors', fmtPct(t.toolErrorRate), `${fmtN(t.toolErrors)} errors / ${fmtN(t.toolResults)} results`, 'workflow:failures')}
      ${stat('Validation-related calls', fmtN(t.validationCalls), `${t.validationRuns} sessions · ${t.validationPasses} results marked OK`, 'workflow:validation')}
      ${stat('Exact-call recoveries', fmtN(t.recoveredExactCalls), 'Same tool and arguments later succeeded', 'workflow:recovery')}
    </div>
    <div class="cols halves" style="margin-top:24px;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr))"><section class="card" style="min-width:0;overflow-x:auto"><h2>Requested work</h2><p class="faint small">Sessions · overlapping topics</p><div id="wp-topics" style="min-height:280px"></div><table class="t"><tbody>${data.categories.map(c => `<tr><td><button class="btn ghost" data-evidence="category:${c.key}">${esc(c.label)}</button></td><td class="r mono">${c.runs}</td></tr>`).join('')}</tbody></table></section>
      <section class="card" style="min-width:0;overflow-x:auto"><h2>Recorded activity</h2><p class="faint small">Events / day</p><div id="wp-activity" style="height:240px"></div><div class="kv"><span>Request messages</span><span>${fmtN(t.userMessages)} in ${t.requestSessions} sessions</span><span>Linked delegated messages</span><span>${fmtN(t.delegatedMessages)}</span><span>Automation / context messages</span><span>${t.automatedMessages} / ${t.contextMessages}</span><span>Tool calls</span><span>${fmtN(t.toolCalls)}</span><span>Missing results</span><button class="btn ghost" data-evidence="coverage:missing">${t.missingResults}</button><span>Results without a call</span><button class="btn ghost" data-evidence="coverage:orphan">${t.orphanResults}</button><span>Delegation calls</span><button class="btn ghost" data-evidence="workflow:delegation">${t.delegationCalls}</button><span>Delivery patterns</span><button class="btn ghost" data-evidence="workflow:delivery">${t.deploymentCalls}</button><span>Usage coverage</span><span>${t.usageRuns} / ${t.sessions} sessions</span><span>Context window coverage</span><span>${t.contextWindowRuns} / ${t.sessions} sessions</span><span>Project coverage</span><span>${t.knownProjects} / ${t.sessions} sessions</span></div></section></div>
    <section class="card" style="margin-top:24px;overflow-x:auto"><h2>Project evidence</h2><table class="t"><thead><tr><th>Project / directory</th><th class="r">Sessions</th><th class="r">Tool calls</th><th class="r">Errors</th></tr></thead><tbody>${data.projects.map(p => `<tr><td><button class="btn ghost" data-evidence="${esc(`project:${p.key}`)}" title="${esc(p.key)}">${esc(p.label)}</button></td><td class="r mono">${p.runs}</td><td class="r mono">${fmtN(p.toolCalls)}</td><td class="r mono">${p.errors}</td></tr>`).join('')}</tbody></table></section>
    <section class="card" style="margin-top:24px;overflow-x:auto"><h2>Recurring diagnostic findings</h2><table class="t"><thead><tr><th>Finding</th><th>Layer</th><th class="r">Sessions</th></tr></thead><tbody>${data.findings.map(f => `<tr><td><button class="btn ghost" data-evidence="${esc(`finding:${f.key}`)}">${esc(f.key)}</button></td><td class="mono faint">${f.layer}</td><td class="r mono">${f.runs}</td></tr>`).join('')}</tbody></table></section>
    <section class="card" style="margin-top:24px;overflow-x:auto"><h2>Scope, environments and recorded outcomes</h2><p class="small faint">${esc(data.scope.note)}</p><div class="kv"><span>Environment tags</span><span>${data.scope.environmentTagged} / ${t.sessions} sessions</span><span>Environments</span><span>${esc(data.scope.environments.map(x => `${x.name}: ${x.sessions}`).join(' · '))}</span><span>Recorded completion</span><span>${data.scope.completedSessions} sessions</span><span>Explicit pass / fail labels</span><span>${data.scope.recordedPasses} / ${data.scope.recordedFailures}</span><span>Provider usage limit</span><span>Not recorded</span><span>Configured project budgets</span><span>${data.scope.configuredBudgets.length ? esc(data.scope.configuredBudgets.map(x => `${x.project}: $${x.monthlyUsd ?? 'unknown'} / month`).join(' · ')) : 'None for this selection'}</span></div><details style="margin-top:16px"><summary>Recorded models and data types</summary><p class="small faint">${esc(data.scope.models.map(x => `${x.name}: ${x.sessions} sessions`).join(' · '))}</p><table class="t"><thead><tr><th>Event type</th><th class="r">Records</th></tr></thead><tbody>${data.scope.eventTypes.map(x => `<tr><td>${esc(x.kind)}</td><td class="r mono">${fmtN(x.count)}</td></tr>`).join('')}</tbody></table></details></section>
    <div id="wp-learn"></div>
    <details class="card" style="margin-top:24px"><summary>Methodology</summary>${data.methodology.map(m => `<p class="small faint">${esc(m)}</p>`).join('')}</details>
    ${!t.sessions ? '<div class="empty">No sessions match these filters</div>' : ''}
  </div>`
  learnAcrossHtml(filters.toString()).then(html => { const box = document.getElementById('wp-learn'); if (box) box.innerHTML = html }).catch(() => {})
  const inspect = key => {
    setDetails(true)
    const examples = key === 'scope' ? data.sources.flatMap(s => data.evidence[`source:${s.key}`] ?? []) : data.evidence[key] ?? []
    $('#details').innerHTML = `<div class="insp-head"><b>Evidence inspector</b><button class="btn" id="wp-close">Close</button></div><div class="insp-body"><div class="insp-sec"><h3>${esc(key)}</h3><p class="small faint">${examples.length} events</p></div>${examples.map(e => `<section class="insp-sec"><a href="#/run/${enc(e.runId)}/trajectory${e.seq != null ? `?sel=${e.seq}` : ''}"><b>${esc(e.title)}</b></a><p class="small faint">${esc(harnessName(e.source))}${e.seq != null ? ` · event #${e.seq}` : ''}${e.name ? ` · ${esc(e.name)}` : ''}</p><p class="small">${esc(e.explanation)}</p>${e.excerpt ? `<pre style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(e.excerpt)}</pre>` : ''}</section>`).join('') || '<p class="faint">No supporting events in this selection.</p>'}</div>`
    $('#wp-close').onclick = () => setDetails(false)
  }
  $$('[data-evidence]').forEach(b => b.onclick = () => inspect(b.dataset.evidence))
  $$('[data-catalog]').forEach(b => b.onclick = async () => { const { S } = await import('./lib.js'); S.toolsView = b.dataset.catalog; location.hash = '#/tools' })
  for (const key of ['source', 'project', 'principal']) $(`#wp-${key}`).onchange = e => {
    const next = new URLSearchParams(query); next.set('view', 'work')
    if (e.target.value) next.set(key, e.target.value); else next.delete(key)
    location.hash = `#/tools?${next}`
  }
  const colors = [palette().accent]
  chart($('#wp-topics'), { type: 'barList', data: data.categories.filter(c => c.runs).map(c => ({ key: c.label, data: c.runs })), colors, onClick: value => { const key = value?.key ?? value?.data?.key; const category = data.categories.find(c => c.label === key); if (category) inspect(`category:${category.key}`) } })
  if (data.activity.length) chart($('#wp-activity'), { type: 'line', data: data.activity.map(d => ({ key: new Date(`${d.date}T12:00:00`), data: d.events })), colors, height: 240, interpolation: 'linear' })
  inspect('scope')
}
