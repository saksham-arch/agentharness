// Tools and skills workshop: the registry of tool and skill definitions, and the page where an engineer drafts a
// version, checks it against recorded calls, tests it next to the version in production, ships it to eval, compares
// live behaviour, gets it reviewed and promotes or rolls it back.
import { $, $$, esc, enc, api, get, toast, fmtN, fmtPct, fmtMs, ago, icon, S, can, gate, harnessName, parseRoute } from './lib.js'

const KIND_LABEL = { tool: 'Tool', skill: 'Skill' }
const STATUS_TONE = { production: 'ok', eval: 'info', 'in review': 'warn', approved: 'info', draft: 'muted', retired: 'muted' }
const LEVEL_WORD = { pass: 'Pass', warn: 'Check', fail: 'Fix' }
const RESULT_WORD = { pass: 'Pass', fail: 'Fail', likely: 'Likely pass', unknown: 'Not run' }
const OBS_KINDS = { native: 'Native', subtool: 'Subtool', mcp: 'MCP', skill: 'Skill', delegate: 'Delegation', code: 'Code mode' }
const pill = (status) => `<span class="ws-pill ${STATUS_TONE[status] ?? 'muted'}">${esc(status)}</span>`
const projects = () => [...new Set((S.fleet?.threads ?? []).map((t) => t.project).filter(Boolean))].sort()
const who = (by) => esc(by?.name ?? 'System')

// ---------------------------------------------------------------- catalog
export async function renderWorkshop() {
  const route = parseRoute()
  if (route.id) return renderAsset(route.id, route.sub ?? 'overview')
  const view = route.query.view ?? 'registered'
  const [assets, observed, catalog] = await Promise.all([get('/api/registry/assets'), get('/api/registry/observed'), get('/api/tools')])
  const byName = new Map(catalog.tools.map((t) => [t.name, t]))
  const pending = assets.filter((a) => a.pendingReview).length, drafts = assets.filter((a) => a.latest?.status === 'draft').length
  const unregistered = observed.tools.filter((t) => !t.assetId && t.calls >= 3).length + observed.skills.filter((s) => !s.assetId).length
  const tab = (k, l, n) => `<a href="#/tools?view=${k}" class="${view === k ? 'on' : ''}" role="tab" aria-selected="${view === k}">${l}${n != null ? `<span class="n">${n}</span>` : ''}</a>`
  $('#center').innerHTML = `<div class="page ws-page">
    <div class="page-head"><div><h1>Tools and skills</h1><p>${assets.length} registered · ${drafts} with an unreleased draft · ${pending} waiting for review · ${unregistered} seen in runs but not registered</p></div>
      <div class="row wrap"><button class="btn" id="ws-new-skill" ${gate('registry.write')}>${icon('plus')}<span>New skill</span></button><button class="btn primary" id="ws-new-tool" ${gate('registry.write')}>${icon('plus')}<span>New tool</span></button></div></div>
    <div id="ws-new"></div>
    <div class="toolbar ws-tabs-row"><nav class="seg" role="tablist">${tab('registered', 'Registered', assets.length)}${tab('observed', 'Seen in runs', observed.tools.length + observed.skills.length)}${tab('mcp', 'MCP servers', catalog.mcp.length)}<a href="#/tools?view=work" id="work-profile-open">Work profile</a></nav></div>
    <div id="ws-body"></div></div>`
  const body = $('#ws-body')
  if (view === 'registered') {
    body.innerHTML = assets.length ? `<section class="card flush"><table class="t ws-table"><thead><tr><th>Name</th><th>Project</th><th>Production</th><th>Eval</th><th>Latest</th><th>Last test</th><th class="r">Live failures</th><th>Owner</th></tr></thead><tbody>
      ${assets.map((a) => { const live = a.kind === 'tool' ? byName.get(a.name) : catalog.skills.find((s) => s.name === a.name); const rate = live ? (a.kind === 'tool' ? live.errorRate : live.loads ? live.errors / live.loads : 0) : null
        return `<tr class="click" data-href="#/tools/${enc(a.id)}"><td><a href="#/tools/${enc(a.id)}" class="ws-name"><span class="ws-kind ${a.kind}">${KIND_LABEL[a.kind]}</span><span class="mono">${esc(a.name)}</span></a></td><td class="small faint">${esc(a.project ?? 'All projects')}</td>
        <td class="mono">${a.channels.production ? `v${a.channels.production}` : '<span class="faint">–</span>'}</td><td class="mono">${a.channels.eval ? `v${a.channels.eval}` : '<span class="faint">–</span>'}</td>
        <td><span class="mono">v${a.latest.version}</span> ${pill(a.latest.status)}</td>
        <td class="small">${a.lastTest ? `v${a.lastTest.version} · ${verdictText(a.lastTest.summary)} <span class="faint">${ago(a.lastTest.at)}</span>` : `<span class="faint">${a.tests ? `${a.tests} cases, not run` : 'No tests'}</span>`}</td>
        <td class="r mono ${rate >= 0.1 ? 'bad' : ''}">${rate == null ? '<span class="faint">–</span>' : fmtPct(rate)}</td><td class="small faint">${who(a.owner)}</td></tr>` }).join('')}</tbody></table></section>`
      : emptyState()
    $$('tr[data-href]', body).forEach((r) => r.onclick = (e) => { if (!e.target.closest('a')) location.hash = r.dataset.href })
  } else if (view === 'observed') {
    const row = (kind, x) => `<tr><td><span class="ws-kind ${kind}">${KIND_LABEL[kind]}</span> <span class="mono">${esc(x.name)}</span>${kind === 'tool' ? ` <span class="small faint">${OBS_KINDS[x.kind] ?? x.kind}</span>` : ''}</td><td class="r mono">${fmtN(x.calls ?? x.loads)}</td><td class="r mono">${x.runs}</td><td class="r mono ${x.errors && (x.errors / (x.calls ?? x.loads)) >= 0.1 ? 'bad' : ''}">${x.errors ? `${x.errors} · ${fmtPct(x.errors / (x.calls ?? x.loads))}` : '0'}</td>
      <td class="r">${x.assetId ? `<a class="btn sm" href="#/tools/${enc(x.assetId)}">Open</a>` : `<button class="btn sm" data-adopt="${esc(x.name)}" data-kind="${kind}" ${gate('registry.write')}>Register</button>`}</td></tr>`
    body.innerHTML = `<section class="card flush"><div class="card-head"><div><h2>Seen in recorded runs</h2><p class="sub">Register a tool or skill to version it, test changes and see how each version does. Registering copies the definition the runs declared.</p></div></div>
      <table class="t ws-table"><thead><tr><th>Name</th><th class="r">Calls</th><th class="r">Runs</th><th class="r">Failed</th><th></th></tr></thead><tbody>${observed.tools.map((t) => row('tool', t)).join('')}${observed.skills.map((s) => row('skill', s)).join('')}</tbody></table></section>`
    $$('[data-adopt]', body).forEach((b) => b.onclick = () => adopt(b.dataset.kind, b.dataset.adopt))
  } else {
    body.innerHTML = catalog.mcp.length ? `<section class="card flush"><table class="t"><thead><tr><th>Server</th><th>Tools</th><th class="r">Calls</th><th class="r">Failed</th><th class="r">Runs</th></tr></thead><tbody>${catalog.mcp.map((m) => `<tr><td class="mono">${esc(m.server)}</td><td class="small faint">${esc(m.tools.join(', '))}</td><td class="r mono">${m.calls}</td><td class="r mono ${m.errors ? 'bad' : ''}">${m.errors}</td><td class="r mono">${m.runs}</td></tr>`).join('')}</tbody></table></section>` : '<section class="card"><p class="faint" style="margin:0">No MCP traffic recorded. Put <span class="mono">aho mcp-gateway</span> in front of an MCP server to record it.</p></section>'
  }
  $('#ws-new-tool').onclick = () => newForm('tool')
  $('#ws-new-skill').onclick = () => newForm('skill')
  if (route.query.new) newForm(route.query.new === 'skill' ? 'skill' : 'tool', route.query)
}

function emptyState() {
  return `<section class="card ws-empty"><h2>Nothing registered yet</h2><p class="sub">Register a tool your agents already use from <a href="#/tools?view=observed">Seen in runs</a>, or start a new tool or skill. Each one gets versions, test cases, an eval channel and a reviewed path to production.</p></section>`
}

async function adopt(kind, name) {
  const run = S.fleet?.threads.find((t) => t.project) // most demo projects; let the person pick when there are several
  const choices = projects()
  const project = choices.length === 1 ? choices[0] : await pickProject(name, choices, run?.project)
  if (project === undefined) return
  try { const a = await api('POST', '/api/registry/assets', { kind, name, project: project || null, adopt: true }); toast(`Registered ${name}`); location.hash = `#/tools/${enc(a.id)}` } catch (e) { toast(e.message, 'err') }
}
function pickProject(name, choices, guess) {
  return new Promise((resolve) => {
    const holder = $('#ws-new')
    holder.innerHTML = `<section class="card ws-form"><h2>Register <span class="mono">${esc(name)}</span></h2><p class="sub">Which agent's runs should this definition come from? Its tests and comparisons use that agent's recorded calls.</p>
      <div class="ws-form-row"><label>Agent<select class="field" id="ws-pick">${choices.map((p) => `<option ${p === guess ? 'selected' : ''}>${esc(p)}</option>`).join('')}<option value="">All agents</option></select></label></div>
      <div class="row"><button class="btn primary" id="ws-pick-ok">Register</button><button class="btn" id="ws-pick-cancel">Cancel</button></div></section>`
    holder.scrollIntoView({ block: 'nearest' })
    $('#ws-pick-ok').onclick = () => { const v = $('#ws-pick').value; holder.innerHTML = ''; resolve(v) }
    $('#ws-pick-cancel').onclick = () => { holder.innerHTML = ''; resolve(undefined) }
  })
}

function newForm(kind, prefill = {}) {
  const holder = $('#ws-new')
  holder.innerHTML = `<section class="card ws-form" aria-label="New ${kind}"><h2>New ${kind}</h2>
    <p class="sub">${kind === 'tool' ? 'Start with a name, the agent it belongs to and what it is for. You will write the parameter schema and tests next.' : 'Start with a name and a description of when the agent should load it. You will write the instructions next.'}</p>
    <form id="ws-new-form" class="ws-form-grid">
      <label>Name<input class="field mono" name="name" required placeholder="${kind === 'tool' ? 'lookup_shipment' : 'escalation-policy'}" value="${esc(prefill.name ?? '')}" pattern="[A-Za-z][A-Za-z0-9_\\-]{0,63}" autocomplete="off"></label>
      <label>Agent<select class="field" name="project">${projects().map((p) => `<option ${p === prefill.project ? 'selected' : ''}>${esc(p)}</option>`).join('')}<option value="">All agents</option></select></label>
      <label class="span">Description<textarea class="field" name="description" rows="3" required placeholder="${kind === 'tool' ? 'What it does, when to use it, where its inputs come from, what it returns' : 'When the agent should load this skill and what it covers'}"></textarea></label>
      <div class="span row"><button class="btn primary">Create draft</button><button class="btn" type="button" id="ws-new-cancel">Cancel</button><span class="small faint">Drafts are not served to any agent until you release them.</span></div>
    </form></section>`
  $('#ws-new-cancel').onclick = () => { holder.innerHTML = '' }
  $('[name=name]', holder).focus()
  $('#ws-new-form').onsubmit = async (e) => {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.target))
    const def = kind === 'tool' ? { description: f.description, parameters: { type: 'object', properties: {}, required: [] } } : { description: f.description, body: `# ${f.name}\n\n` }
    try { const a = await api('POST', '/api/registry/assets', { kind, name: f.name.trim(), project: f.project || null, def }); location.hash = `#/tools/${enc(a.id)}/definition` } catch (err) { toast(err.message, 'err') }
  }
}

const verdictText = (s) => !s ? '' : s.verdict === 'improves' ? '<span class="ok-text">better</span>' : s.verdict === 'regresses' ? '<span class="bad">worse</span>' : s.verdict === 'has-failures' ? '<span class="bad">failures</span>' : s.verdict === 'ok' ? 'ok' : 'no change'

// ---------------------------------------------------------------- asset page
const TABS = [['overview', 'Overview'], ['definition', 'Definition'], ['tests', 'Tests'], ['versions', 'Versions'], ['usage', 'Usage']]
export async function renderAsset(id, tab) {
  const a = await get(`/api/registry/assets/${enc(id)}`)
  const latest = a.versions.at(-1)
  $('#center').innerHTML = `<div class="page ws-page ws-asset">
    <div class="page-head"><div>
      <div class="crumb small faint"><a href="#/tools">Tools and skills</a> › ${esc(a.project ?? 'All agents')}</div>
      <h1 class="ws-title"><span class="ws-kind ${a.kind}">${KIND_LABEL[a.kind]}</span><span class="mono">${esc(a.name)}</span></h1>
      <p class="ws-channels">${channelLine(a)}</p></div></div>
    <nav class="seg ws-asset-tabs" role="tablist">${TABS.map(([k, l]) => `<a href="#/tools/${enc(a.id)}/${k}" class="${tab === k ? 'on' : ''}" role="tab" aria-selected="${tab === k}">${l}${k === 'tests' ? `<span class="n">${a.tests.length}</span>` : k === 'versions' ? `<span class="n">${a.versions.length}</span>` : ''}</a>`).join('')}</nav>
    <div id="ws-tab"></div></div>`
  const el = $('#ws-tab')
  const fn = { overview: tabOverview, definition: tabDefinition, tests: tabTests, versions: tabVersions, usage: tabUsage }[tab] ?? tabOverview
  await fn(el, a, latest)
}

function channelLine(a) {
  const latest = a.versions.at(-1)
  const parts = [`Production ${a.channels.production ? `<b class="mono">v${a.channels.production}</b>` : '<span class="faint">none</span>'}`, `Eval ${a.channels.eval ? `<b class="mono">v${a.channels.eval}</b>` : '<span class="faint">none</span>'}`]
  if (latest.version !== a.channels.production && latest.version !== a.channels.eval) parts.push(`Latest <b class="mono">v${latest.version}</b> ${pill(latest.status)}`)
  return `${parts.join('<span class="faint"> · </span>')}<span class="faint"> · owner ${who(a.owner)}</span>`
}

// The path every version takes, with the next action for the latest one.
function pipeline(a, v, lastRun) {
  const onEval = a.channels.eval === v.version || a.channels.production === v.version
  const steps = [
    ['Draft', true, `by ${who(v.by)} ${ago(v.at)}`],
    ['Tested', !!lastRun, lastRun ? `${verdictText(lastRun.summary)} · ${lastRun.mode}` : 'not run'],
    ['On eval', onEval, onEval ? 'agents on eval use it' : 'not released'],
    ['Reviewed', v.review?.status === 'approved' || v.observed, v.review ? `${v.review.status}${v.review.decidedBy ? ` by ${who(v.review.decidedBy)}` : ''}` : v.observed ? 'adopted from runs' : 'not requested'],
    ['Production', a.channels.production === v.version, a.channels.production === v.version ? 'live' : a.channels.production ? `v${a.channels.production} is live` : 'nothing live'],
  ]
  const next = a.channels.production === v.version ? null : !lastRun ? ['test', 'Run tests'] : !onEval ? ['eval', 'Release to eval'] : v.review?.status === 'pending' ? (can('registry.promote') && v.by.id !== S.me?.actor?.id && v.review.requestedBy.id !== S.me?.actor?.id ? ['approve', 'Approve review'] : null) : v.review?.status !== 'approved' && !v.observed ? ['review', 'Request review'] : ['production', 'Release to production']
  return `<ol class="ws-pipe">${steps.map(([l, done, d], i) => `<li class="${done ? 'done' : ''} ${!done && steps.slice(0, i).every((s) => s[1]) ? 'now' : ''}"><b>${l}</b><span class="small">${d}</span></li>`).join('')}</ol>
    ${next ? `<div class="ws-next"><button class="btn primary" data-next="${next[0]}" data-v="${v.version}">${next[1]} · v${v.version}</button>${v.review?.status === 'pending' && next[0] !== 'approve' ? '<span class="small faint">Waiting for an Admin or Owner who did not write it</span>' : ''}</div>` : ''}`
}

async function act(a, action, version, extra = {}) {
  try {
    if (action === 'test') { toast('Running tests…'); const r = await api('POST', `/api/registry/assets/${enc(a.id)}/versions/${version}/test`, {}); toast(`Tests: ${r.summary.candidate.pass} pass, ${r.summary.candidate.fail} fail, ${r.summary.candidate.unknown} not run`); const h = `#/tools/${enc(a.id)}/tests?v=${version}`; if (location.hash !== h) { location.hash = h; return } return renderAsset(a.id, 'tests') }
    if (action === 'eval' || action === 'production') await api('POST', `/api/registry/assets/${enc(a.id)}/channels`, { channel: action, version })
    if (action === 'rollback') await api('POST', `/api/registry/assets/${enc(a.id)}/channels`, { channel: extra.channel ?? 'production', rollback: true })
    if (action === 'review') await api('POST', `/api/registry/assets/${enc(a.id)}/versions/${version}/review`, { note: extra.note ?? '' })
    if (action === 'approve' || action === 'reject') await api('POST', `/api/registry/assets/${enc(a.id)}/versions/${version}/decide`, { decision: action, reason: extra.reason ?? '' })
    toast({ eval: `v${version} is on eval`, production: `v${version} is in production`, rollback: 'Rolled back', review: 'Review requested', approve: 'Approved', reject: 'Rejected' }[action])
    renderAsset(a.id, parseRoute().sub ?? 'overview')
  } catch (e) { toast(e.message, 'err') }
}
function bindActions(el, a) { $$('[data-next],[data-act]', el).forEach((b) => b.onclick = () => act(a, b.dataset.next ?? b.dataset.act, Number(b.dataset.v), { channel: b.dataset.channel })) }

async function tabOverview(el, a, latest) {
  const cmp = await get(`/api/registry/assets/${enc(a.id)}/compare`)
  const lastRun = a.runs.find((r) => r.version === latest.version)
  const rows = cmp.rows
  // Track spans 0 to the next 10% above the worst version, labelled, so a full bar never reads as 100%.
  const max = Math.min(1, Math.max(0.1, Math.ceil(Math.max(...rows.map((r) => r.failRate ?? 0), 0) * 10 + 0.0001) / 10))
  const kinds = [...new Set(rows.flatMap((r) => Object.keys(r.kinds)))]
  const KC = ['var(--err)', 'var(--warn)', 'color-mix(in srgb, var(--err) 55%, transparent)', 'var(--text-3)', 'var(--lane-tool)', 'var(--line-3)']
  const delta = (cur, prev, lowerIsBetter = true) => cur == null || prev == null || prev === cur ? '' : `<span class="small ${(cur < prev) === lowerIsBetter ? 'ok-text' : 'bad'}">${cur < prev ? '↓' : '↑'}</span>`
  el.innerHTML = `<section class="card">${pipeline(a, latest, lastRun)}</section>
    <section class="card flush"><div class="card-head"><div><h2>How each version did</h2><p class="sub">${esc(cmp.note)}</p></div></div>
      ${rows.length ? `<div class="ws-bars">${rows.map((r) => `<div class="ws-bar-row"><span class="mono">${r.version === 'unversioned' ? 'Before registry' : `v${r.version}`}${a.channels.production === r.version ? ' <span class="ws-pill ok">live</span>' : ''}</span>
          <span class="ws-bar" title="${fmtPct(r.failRate ?? 0)} of ${r.calls} calls failed">${Object.entries(r.kinds).map(([k, n], i) => `<i style="width:${(100 * (n / r.calls) / max).toFixed(2)}%;background:${KC[kinds.indexOf(k) % KC.length]}" title="${esc(k)}: ${n}"></i>`).join('')}</span>
          <span class="mono small">${fmtPct(r.failRate ?? 0)} failed</span><span class="small faint">${fmtN(r.calls)} calls${r.enough ? '' : ' · few'}</span></div>`).join('')}
        <div class="ws-bar-key small faint"><span>Track: 0 to ${fmtPct(max)} of calls failed</span>${kinds.map((k, i) => `<span><i style="background:${KC[i % KC.length]}"></i>${esc(k.replace(/-/g, ' '))}</span>`).join('')}</div></div>
        <table class="t ws-table"><thead><tr><th>Version</th><th class="r">Calls</th><th class="r">Runs</th><th class="r">Failed</th><th class="r">Invalid args</th><th class="r">Identical retries</th><th class="r">p50</th><th class="r">p95</th><th class="r">Result size</th><th class="r">Runs succeeded</th><th>Period</th></tr></thead><tbody>
        ${rows.map((r, i) => { const p = rows[i - 1]; return `<tr><td class="mono">${r.version === 'unversioned' ? 'Before registry' : `v${r.version}`}</td><td class="r mono">${fmtN(r.calls)}</td><td class="r mono">${r.runs}</td><td class="r mono">${fmtPct(r.failRate ?? 0)} ${delta(r.failRate, p?.failRate)}</td><td class="r mono">${a.kind === 'tool' ? fmtPct(r.invalidRate ?? 0) : '–'}</td><td class="r mono">${r.retries} ${delta(r.retries, p?.retries)}</td><td class="r mono">${fmtMs(r.p50)}</td><td class="r mono">${fmtMs(r.p95)}</td><td class="r mono">${r.avgResultChars != null ? `${fmtN(r.avgResultChars)} ch` : '–'}</td><td class="r mono">${r.runSuccess != null ? fmtPct(r.runSuccess) : '–'} ${delta(r.runSuccess, p?.runSuccess, false)}</td><td class="small faint nowrap">${new Date(r.firstAt).toLocaleDateString()} – ${new Date(r.lastAt).toLocaleDateString()}</td></tr>` }).join('')}</tbody></table>`
      : `<p class="ws-pad faint">No recorded calls yet. Agents report the version they used when they load definitions with <span class="mono">aho.tools({ project, channel })</span> or through the MCP gateway.</p>`}
    </section>
    <section class="card"><h2>Use it from an agent</h2><p class="sub">Agents load the definition for their channel and stamp each call with its version.</p>
      <pre class="code ws-snippet">${esc(`const aho = new Aho()\nconst { tools } = await aho.tools({ project: ${JSON.stringify(a.project ?? '')}, channel: 'eval' })\n// declare tools.${a.name}.description and .parameters to the model\nawait run.tool('${a.name}', args, () => callYourApi(args)) // recorded with v${a.channels.eval ?? a.channels.production ?? latest.version}`)}</pre>
      <p class="small faint" style="margin:8px 0 0">MCP: <span class="mono">aho mcp-gateway --agent ${esc(a.project ?? 'agent')} --env eval -- your-server</span> serves eval definitions in tools/list.</p></section>`
  bindActions(el, a)
}

// Line diff (LCS) for definitions: small inputs, readable output.
function diffLines(a, b) {
  const A = String(a ?? '').split('\n'), B = String(b ?? '').split('\n')
  if (A.length * B.length > 250000) return [...A.map((t) => ({ t, k: '-' })), ...B.map((t) => ({ t, k: '+' }))]
  const m = A.length, n = B.length, L = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1))
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const out = []; let i = 0, j = 0
  while (i < m && j < n) { if (A[i] === B[j]) { out.push({ t: A[i], k: ' ' }); i++; j++ } else if (L[i + 1][j] >= L[i][j + 1]) out.push({ t: A[i++], k: '-' }); else out.push({ t: B[j++], k: '+' }) }
  while (i < m) out.push({ t: A[i++], k: '-' }); while (j < n) out.push({ t: B[j++], k: '+' })
  return out
}
const defText = (kind, d) => !d ? '' : kind === 'tool' ? `${d.description ?? ''}\n\n${JSON.stringify(d.parameters ?? {}, null, 2)}` : `${d.description ?? ''}\n\n${d.body ?? ''}`
function diffHtml(kind, before, after) {
  const rows = diffLines(defText(kind, before), defText(kind, after))
  if (!rows.some((r) => r.k !== ' ')) return '<p class="small faint" style="margin:0">No differences.</p>'
  return `<pre class="ws-diff">${rows.map((r) => `<span class="${r.k === '+' ? 'add' : r.k === '-' ? 'del' : ''}">${r.k} ${esc(r.t)}</span>`).join('\n')}</pre>`
}

function checksHtml(c) {
  if (!c) return ''
  return `<ul class="ws-checks">${c.checks.map((x) => `<li class="${x.level}"><span class="ws-check-mark">${LEVEL_WORD[x.level]}</span><div><b>${esc(x.title)}</b>${x.detail ? `<div class="small faint">${esc(x.detail)}</div>` : ''}${x.refs?.length ? `<ul class="ws-refs">${x.refs.slice(0, 6).map((r) => `<li><a href="#/run/${enc(r.runId)}/trajectory?sel=${r.seq}">${esc(r.title ?? r.runId)}</a> <span class="mono faint">#${r.seq}</span></li>`).join('')}${x.refs.length > 6 ? `<li class="faint">and ${x.refs.length - 6} more</li>` : ''}</ul>` : ''}</div></li>`).join('')}</ul>`
}

async function tabDefinition(el, a, latest) {
  const q = parseRoute().query
  const base = a.versions.find((v) => v.version === Number(q.from)) ?? latest
  const isTool = a.kind === 'tool'
  const d = base.def
  el.innerHTML = `<div class="ws-def">
    <section class="card ws-editor"><div class="ws-editor-head"><h2>Edit</h2><label class="small">Start from <select class="field" id="ws-from">${a.versions.map((v) => `<option value="${v.version}" ${v.version === base.version ? 'selected' : ''}>v${v.version} · ${esc(v.status)}</option>`).join('')}</select></label></div>
      <form id="ws-def-form" class="ws-def-form">
        <label>Description<span class="small faint">${isTool ? 'What the model reads to decide when and how to call it' : 'What the agent reads to decide when to load it'}</span><textarea class="field" name="description" rows="5">${esc(d.description ?? '')}</textarea></label>
        ${isTool ? `<label>Parameters<span class="small faint">JSON schema, type object</span><textarea class="field mono" name="parameters" rows="14" spellcheck="false">${esc(JSON.stringify(d.parameters ?? { type: 'object', properties: {} }, null, 2))}</textarea></label>
          <div class="ws-form-row"><label>Implemented by<select class="field" name="handlerType"><option value="">Agent code (SDK)</option><option value="mcp" ${d.handler?.type === 'mcp' ? 'selected' : ''}>MCP server</option><option value="http" ${d.handler?.type === 'http' ? 'selected' : ''}>HTTP endpoint</option></select></label><label>Target<input class="field mono" name="handlerTarget" value="${esc(d.handler?.target ?? '')}" placeholder="orders-mcp or https://…"></label></div>`
        : `<label>Instructions<span class="small faint">Markdown the agent reads after loading the skill</span><textarea class="field mono" name="body" rows="16" spellcheck="false">${esc(d.body ?? '')}</textarea></label>`}
        <label>What changed<input class="field" name="note" placeholder="One line for reviewers" required></label>
        <div class="row wrap"><button class="btn primary" ${gate('registry.write')}>Save as v${latest.version + 1}</button><span class="small faint" id="ws-save-hint">Saving creates a draft. Nothing changes for agents until you release it.</span></div>
      </form></section>
    <div class="ws-side">
      <section class="card"><h2>Checks</h2><p class="sub">Run as you type, against ${isTool ? 'the schema and every recorded call of this tool' : 'the other skills of this agent'}.</p><div id="ws-checks" class="small faint">Checking…</div></section>
      <section class="card"><h2>Changes from v${base.version}</h2><div id="ws-diff"></div></section>
    </div></div>`
  $('#ws-from').onchange = (e) => { location.hash = `#/tools/${enc(a.id)}/definition?from=${e.target.value}` }
  const form = $('#ws-def-form')
  const read = () => {
    const f = Object.fromEntries(new FormData(form))
    if (!isTool) return { def: { description: f.description, body: f.body }, note: f.note }
    let parameters
    try { parameters = JSON.parse(f.parameters || '{}') } catch (e) { return { error: `Parameters are not valid JSON: ${e.message}` } }
    return { def: { description: f.description, parameters, ...(f.handlerType ? { handler: { type: f.handlerType, target: f.handlerTarget } } : {}) }, note: f.note }
  }
  let timer = null, seq = 0
  const refresh = () => {
    clearTimeout(timer)
    timer = setTimeout(async () => {
      if (!form.isConnected) return
      const r = read(), me = ++seq
      if (r.error) { $('#ws-checks').innerHTML = `<ul class="ws-checks"><li class="fail"><span class="ws-check-mark">Fix</span><div><b>${esc(r.error)}</b></div></li></ul>`; return }
      $('#ws-diff').innerHTML = diffHtml(a.kind, base.def, r.def)
      try { const c = await api('POST', `/api/registry/assets/${enc(a.id)}/check`, { def: r.def }); if (me === seq && form.isConnected) { $('#ws-checks').classList.remove('faint'); $('#ws-checks').innerHTML = checksHtml(c) } } catch (e) { $('#ws-checks').textContent = e.message }
    }, 300)
  }
  form.oninput = refresh
  refresh()
  form.onsubmit = async (e) => {
    e.preventDefault()
    const r = read(); if (r.error) return toast(r.error, 'err')
    clearTimeout(timer)
    try { const v = await api('POST', `/api/registry/assets/${enc(a.id)}/versions`, r); toast(`Saved v${v.version}`); location.hash = `#/tools/${enc(a.id)}/tests` } catch (err) { toast(err.message, 'err') }
  }
}

async function tabTests(el, a, latest) {
  const calls = await get(`/api/registry/assets/${enc(a.id)}/calls?limit=30`)
  const run = a.runs[0]
  const pick = Number(parseRoute().query.v ?? latest.version)
  const isTool = a.kind === 'tool'
  const expectText = (e) => isTool ? (e.mustNotCall ? `Should not call ${esc(a.name)}` : `Calls ${esc(e.tool ?? a.name)}${e.args ? ` with <span class="mono">${esc(JSON.stringify(e.args))}</span>` : ''}`) : (e.mustNotLoad ? `Should not load ${esc(a.name)}` : `Loads ${esc(e.skillLoaded ?? a.name)}`)
  const res = (x) => !x ? '<span class="faint">–</span>' : `<span class="ws-res ${x.status}" title="${esc(x.reason)}">${RESULT_WORD[x.status]}</span><div class="small faint">${esc(x.reason)}</div>${x.called !== undefined && x.called !== null ? `<div class="small mono">${esc(x.called)} ${esc(JSON.stringify(x.args ?? {}))}</div>` : ''}`
  el.innerHTML = `<div class="ws-tests">
    <section class="card"><div class="ws-run-bar"><div><h2>Run tests</h2><p class="sub">Each case is run with this version and the one in production, side by side.${isTool ? ' Recorded calls of this tool, failures first, are included.' : ' Recorded loads of this skill are included.'}</p></div>
      <div class="row wrap"><select class="field" id="ws-test-v">${a.versions.map((v) => `<option value="${v.version}" ${v.version === pick ? 'selected' : ''}>v${v.version} · ${esc(v.status)}</option>`).join('')}</select><button class="btn primary" id="ws-run" ${gate('registry.write')}>Run tests</button></div></div>
      ${run ? runHtml(run, res) : '<p class="small faint" style="margin:0">Not run yet.</p>'}</section>
    <section class="card flush"><div class="card-head"><div><h2>Test cases <span class="small faint">${a.tests.length}</span></h2><p class="sub">What a user says, and what the agent should do with it.</p></div></div>
      ${a.tests.length ? `<ul class="ws-cases">${a.tests.map((t) => `<li><div><b>${esc(t.title)}</b><div class="small ws-prompt">“${esc(t.prompt.slice(0, 240))}${t.prompt.length > 240 ? '…' : ''}”</div><div class="small faint">${expectText(t.expect)}${t.source?.runId ? ` · from <a href="#/run/${enc(t.source.runId)}/trajectory?sel=${t.source.seq}">a recorded call</a>` : ''}</div></div><button class="btn sm ghost" data-del="${esc(t.id)}" ${gate('registry.write')} aria-label="Delete ${esc(t.title)}">Delete</button></li>`).join('')}</ul>` : '<p class="ws-pad small faint">No cases yet. Add one below, or turn a recorded call into a case.</p>'}
      <form id="ws-case" class="ws-case-form">
        <label>Title<input class="field" name="title" required placeholder="Customer quotes an order id"></label>
        <label class="span">User says<textarea class="field" name="prompt" rows="2" required placeholder="Where is my order LK-20481?"></textarea></label>
        <label>Expect<select class="field" name="mode">${isTool ? `<option value="call">Calls ${esc(a.name)}</option><option value="not">Does not call it</option>` : `<option value="load">Loads ${esc(a.name)}</option><option value="not">Does not load it</option>`}</select></label>
        ${isTool ? '<label>With arguments<input class="field mono" name="args" placeholder=\'{"order_id": "LK-20481"} (optional, strings can be /regex/)\'></label>' : ''}
        <div class="span"><button class="btn" ${gate('registry.write')}>Add case</button></div>
      </form></section>
    <section class="card flush"><div class="card-head"><div><h2>Recorded calls</h2><p class="sub">Turn a real call into a case. Failed ones are the most useful.</p></div></div>
      ${calls.length ? `<table class="t ws-table"><tbody>${calls.map((c) => `<tr><td class="small"><a href="#/run/${enc(c.runId)}/trajectory?sel=${c.seq}">${esc(c.title)}</a> <span class="faint mono">#${c.seq}</span></td><td class="small mono ellip" style="max-width:280px">${esc(JSON.stringify(c.args ?? {}))}</td><td>${c.ok === false ? `<span class="bad small">${esc(c.kind ?? 'failed')}</span>` : '<span class="small faint">ok</span>'}</td><td class="mono small faint">${c.version ? `v${c.version}` : ''}</td><td class="r"><button class="btn sm" data-from="${esc(c.runId)}" data-seq="${c.seq}" ${gate('registry.write')}>Make a case</button></td></tr>`).join('')}</tbody></table>` : '<p class="ws-pad small faint">No recorded calls.</p>'}</section>
    ${a.runs.length > 1 ? `<section class="card flush"><div class="card-head"><h2>Earlier test runs</h2></div><table class="t ws-table"><thead><tr><th>When</th><th>Version</th><th>Against</th><th>Mode</th><th>Result</th><th>By</th></tr></thead><tbody>${a.runs.slice(1).map((r) => `<tr><td class="small">${ago(r.at)}</td><td class="mono">v${r.version}</td><td class="mono">${r.baselineVersion ? `v${r.baselineVersion}` : '–'}</td><td class="small">${esc(r.mode)}</td><td class="small">${r.summary.candidate.pass} pass · ${r.summary.candidate.fail} fail · ${r.summary.candidate.unknown} not run · ${verdictText(r.summary)}</td><td class="small faint">${who(r.by)}</td></tr>`).join('')}</tbody></table></section>` : ''}
  </div>`
  $('#ws-run').onclick = async (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Running…'; await act(a, 'test', Number($('#ws-test-v').value)) }
  $$('[data-del]', el).forEach((b) => b.onclick = async () => { try { await api('DELETE', `/api/registry/assets/${enc(a.id)}/tests/${enc(b.dataset.del)}`); renderAsset(a.id, 'tests') } catch (err) { toast(err.message, 'err') } })
  $$('[data-from]', el).forEach((b) => b.onclick = async () => { try { await api('POST', `/api/registry/assets/${enc(a.id)}/tests`, { fromRecording: { runId: b.dataset.from, seq: Number(b.dataset.seq) } }); toast('Case added'); renderAsset(a.id, 'tests') } catch (err) { toast(err.message, 'err') } })
  $('#ws-case').onsubmit = async (e) => {
    e.preventDefault()
    const f = Object.fromEntries(new FormData(e.target))
    const expect = isTool ? (f.mode === 'not' ? { mustNotCall: true } : { tool: a.name, ...(f.args?.trim() ? { args: f.args } : {}) }) : (f.mode === 'not' ? { mustNotLoad: true } : { skillLoaded: a.name })
    try { await api('POST', `/api/registry/assets/${enc(a.id)}/tests`, { title: f.title, prompt: f.prompt, expect }); toast('Case added'); renderAsset(a.id, 'tests') } catch (err) { toast(err.message, 'err') }
  }
}

function runHtml(run, res) {
  const s = run.summary
  const bar = (x) => x ? `<span class="ws-tally"><b class="ok-text">${x.pass}</b> pass${x.likely ? ` · <b>${x.likely}</b> likely` : ''} · <b class="${x.fail ? 'bad' : ''}">${x.fail}</b> fail · <b class="faint">${x.unknown}</b> not run</span>` : '<span class="faint">no baseline</span>'
  return `<div class="ws-run-sum"><div><span class="small faint">v${run.version}</span> ${bar(s.candidate)}</div><div><span class="small faint">${run.baselineVersion ? `v${run.baselineVersion}` : 'Baseline'}</span> ${bar(s.baseline)}</div><div class="small">${verdictText(s)} · ${esc(run.mode)} · ${ago(run.at)} by ${who(run.by)}</div></div>
    <p class="small faint">${esc(run.note)}</p>
    <div class="cult-table-scroll ws-results"><table class="t"><thead><tr><th>Case</th><th>v${run.version}</th><th>${run.baselineVersion ? `v${run.baselineVersion}` : 'Baseline'}</th></tr></thead><tbody>${run.results.map((r) => `<tr class="${r.candidate.status !== r.baseline?.status && r.baseline ? 'changed' : ''}"><td><b class="small">${esc(r.title)}</b>${r.runId ? `<div class="small"><a class="mono" href="#/run/${enc(r.runId)}/trajectory?sel=${r.seq}">#${r.seq}</a></div>` : ''}</td><td>${res(r.candidate)}</td><td>${res(r.baseline)}</td></tr>`).join('')}</tbody></table></div>`
}

async function tabVersions(el, a, latest) {
  const q = parseRoute().query
  const x = a.versions.find((v) => v.version === Number(q.a)) ?? a.versions.find((v) => v.version === a.channels.production) ?? a.versions[0]
  const y = a.versions.find((v) => v.version === Number(q.b)) ?? latest
  const me = S.me?.actor?.id
  const actions = (v) => {
    const out = []
    if (a.channels.eval !== v.version && a.channels.production !== v.version) out.push(`<button class="btn sm" data-act="eval" data-v="${v.version}" ${gate('registry.write')}>Release to eval</button>`)
    if (!v.review && !v.observed && a.channels.production !== v.version) out.push(`<button class="btn sm" data-act="review" data-v="${v.version}" ${gate('registry.write')}>Request review</button>`)
    if (v.review?.status === 'pending') { const self = v.by.id === me || v.review.requestedBy.id === me; out.push(`<button class="btn sm" data-act="approve" data-v="${v.version}" ${self ? 'disabled title="Someone other than the author must review"' : gate('registry.promote')}>Approve</button><button class="btn sm" data-act="reject" data-v="${v.version}" ${self ? 'disabled' : gate('registry.promote')}>Reject</button>`) }
    if ((v.review?.status === 'approved' || v.observed) && a.channels.production !== v.version) out.push(`<button class="btn sm primary" data-act="production" data-v="${v.version}" ${gate('registry.promote')}>Release to production</button>`)
    return out.join('')
  }
  const canRollback = (ch) => a.history.some((h) => h.channel === ch && h.version !== a.channels[ch])
  el.innerHTML = `<section class="card flush"><div class="card-head"><div><h2>Versions</h2><p class="sub">Every release, review and rollback is in the audit log.</p></div><div class="row wrap">${canRollback('production') ? `<button class="btn sm" data-act="rollback" data-channel="production" ${gate('registry.promote')}>Roll back production</button>` : ''}${canRollback('eval') ? `<button class="btn sm" data-act="rollback" data-channel="eval" ${gate('registry.write')}>Roll back eval</button>` : ''}</div></div>
    <ol class="ws-versions">${[...a.versions].reverse().map((v) => `<li><div class="ws-v-head"><b class="mono">v${v.version}</b>${pill(v.status)}<span class="small faint">${who(v.by)} · ${ago(v.at)}${v.source?.type === 'finding' ? ' · from an Agent chain finding' : v.observed ? ' · adopted from runs' : ''}</span></div>
      ${v.note ? `<div class="small">${esc(v.note)}</div>` : ''}
      ${v.review ? `<div class="small faint">Review ${esc(v.review.status)}${v.review.requestedBy ? ` · asked by ${who(v.review.requestedBy)}` : ''}${v.review.decidedBy ? ` · ${esc(v.review.status)} by ${who(v.review.decidedBy)}` : ''}${v.review.reason ? ` · “${esc(v.review.reason)}”` : ''}</div>` : ''}
      <div class="row wrap ws-v-actions">${actions(v)}<a class="btn sm ghost" href="#/tools/${enc(a.id)}/definition?from=${v.version}">Edit from here</a></div></li>`).join('')}</ol></section>
    <section class="card"><div class="ws-editor-head"><h2>Compare definitions</h2><div class="row wrap"><select class="field" id="ws-a">${a.versions.map((v) => `<option ${v.version === x.version ? 'selected' : ''}>${v.version}</option>`).join('')}</select><span class="faint">→</span><select class="field" id="ws-b">${a.versions.map((v) => `<option ${v.version === y.version ? 'selected' : ''}>${v.version}</option>`).join('')}</select></div></div>
      ${diffHtml(a.kind, x.def, y.def)}</section>
    ${a.history.length ? `<section class="card flush"><div class="card-head"><h2>Release history</h2></div><table class="t ws-table"><thead><tr><th>When</th><th>What</th><th>Channel</th><th>Version</th><th>By</th></tr></thead><tbody>${[...a.history].reverse().map((h) => `<tr><td class="small">${ago(h.at)}</td><td>${esc(h.action)}</td><td>${esc(h.channel)}</td><td class="mono">${h.from ? `v${h.from} → ` : ''}v${h.version}</td><td class="small faint">${who(h.by)}</td></tr>`).join('')}</tbody></table></section>` : ''}`
  const go = () => { location.hash = `#/tools/${enc(a.id)}/versions?a=${$('#ws-a').value}&b=${$('#ws-b').value}` }
  $('#ws-a').onchange = go; $('#ws-b').onchange = go
  $$('[data-act="reject"],[data-act="approve"]', el).forEach((b) => b.onclick = () => { const reason = b.dataset.act === 'reject' ? prompt('Why are you rejecting this version?') ?? '' : ''; act(a, b.dataset.act, Number(b.dataset.v), { reason }) })
  $$('[data-act]:not([data-act="reject"]):not([data-act="approve"])', el).forEach((b) => b.onclick = () => act(a, b.dataset.act, Number(b.dataset.v), { channel: b.dataset.channel }))
}

async function tabUsage(el, a) {
  const calls = await get(`/api/registry/assets/${enc(a.id)}/calls?limit=100`)
  el.innerHTML = `<section class="card flush"><div class="card-head"><div><h2>Recent calls</h2><p class="sub">Newest first, with the version each one ran.</p></div></div>
    ${calls.length ? `<table class="t ws-table"><thead><tr><th>Run</th><th>Arguments</th><th>Version</th><th>Result</th><th class="r">Time</th><th></th></tr></thead><tbody>${calls.map((c) => `<tr><td class="small"><a href="#/run/${enc(c.runId)}/trajectory?sel=${c.seq}">${esc(c.title)}</a></td><td class="small mono ellip" style="max-width:320px">${esc(JSON.stringify(c.args ?? {}))}</td><td class="mono small">${c.version ? `v${c.version}` : '<span class="faint">–</span>'}</td><td>${c.ok === false ? `<span class="bad small">${esc(c.kind ?? 'failed')}</span>` : c.ok ? '<span class="small faint">ok</span>' : '<span class="small faint">no result</span>'}</td><td class="r mono small">${fmtMs(c.durationMs)}</td><td class="r"><a class="btn sm" href="#/run/${enc(c.runId)}/debugger?sel=${c.seq}">Debug</a></td></tr>`).join('')}</tbody></table>` : '<p class="ws-pad small faint">No recorded calls.</p>'}</section>`
}
