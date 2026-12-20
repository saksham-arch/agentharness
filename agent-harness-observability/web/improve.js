import { emptyState } from './lib.js'
import { compareRunsLearnHtml, releaseBehaviourHtml, wasteHtml } from './system.js'
// Improve: Evals and release gates, run-vs-run comparison, the cost optimization lab,
// and the cross-run tools and skills catalog.
import { chart, palette, pixelGrid, level, $, $$, esc, enc, fmtMs, fmtN, fmtCost, fmtUsd0, fmtPct, ago, agoLong, clock, dateShort, SEV_RANK, icon, lchip, statusDot, avatar, outcomePill, envTag, api, get, act, toast, S, harnessName, weight, projects } from './lib.js'
import { renderWorkProfile } from './work-profile.js'
import { tuff } from './lib.js'
import { spansFromEvents } from './run-charts.js'
import { chartGrid } from './tuff-charts.js'

const changePill = (c) => `<span class="cpill ${esc(c)}">${esc({ regressed: 'Regressed', fixed: 'Fixed', pass: 'Pass', fail: 'Fail', missing: 'Missing' }[c] ?? c)}</span>`
const signed = (v, fmt) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmt(Math.abs(v))}`

// ------------------------------------------------------------------ evals
export async function renderEvals(suite) {
  const center = $('#center')
  const suites = await get('/api/evals')
  if (!suite) {
    // The release owner's question: can this candidate ship? Each candidate is judged against the version live
    // in production for that agent, with the same gate CI runs.
    const live = (p) => { const by = {}; for (const t of S.fleet.threads.filter((x) => x.project === p && x.env === 'production' && x.version)) by[t.version] = (by[t.version] ?? 0) + 1; return Object.entries(by).sort((x, y) => y[1] - x[1])[0]?.[0] }
    const pairs = suites.flatMap((s) => { const base = s.versions.find((v) => v.version === live(s.project)) ?? s.versions[0]; return s.versions.filter((v) => v.version !== base.version).map((v) => ({ s, base, head: v })) })
    const results = await Promise.all(pairs.map((x) => get(`/api/evals/compare?suite=${enc(x.s.suite)}&base=${enc(x.base.version)}&head=${enc(x.head.version)}`).then((r) => ({ ...x, r }))))
    const ship = results.filter((x) => x.r.verdict.pass)
    center.innerHTML = `<div class="page wide evals-page">
      <header class="page-toolbar uim fill-panel stroke-lit"><div class="bar-l"><h1>Evals and releases</h1><span class="crumb">Compare recorded task pairs · missing or ungraded tasks block release</span></div></header>
      <div class="sumline four"><div class="si"><span class="si-l">Candidates</span><span class="si-v">${results.length}</span><span class="si-s">across ${suites.length} suites</span></div><div class="si"><span class="si-l">Gate passed</span><span class="si-v">${ship.length}</span><span class="si-s">can ship against live</span></div><div class="si ${results.length - ship.length ? 'bad strong' : ''}"><span class="si-l">Held</span><span class="si-v">${results.length - ship.length}</span><span class="si-s">${results.length - ship.length ? 'regressions or cost over limit' : 'nothing held'}</span></div><div class="si"><span class="si-l">Tasks graded</span><span class="si-v">${fmtN(suites.reduce((n, x) => n + x.tasks * x.versions.length, 0))}</span><span class="si-s">reference answers per version</span></div></div>
      <section><div class="sb-head"><div><b>Release decisions</b><span class="faint">Held when any task regresses, the pass rate falls more than 2 points, or cost rises more than 20%</span></div></div>
        <table class="t dense rel"><colgroup><col style="width:120px"><col><col style="width:180px"><col style="width:184px"><col style="width:128px"><col style="width:120px"><col style="width:200px"></colgroup>
          <thead><tr><th>Verdict</th><th>Candidate</th><th>Against live</th><th class="r">Pass rate</th><th class="r">Regressions</th><th class="r">Suite cost</th><th></th></tr></thead><tbody>
          ${results.map(({ s, base, head, r }) => { const dp = (r.b.passRate - r.a.passRate) * 100, failPts = dp < -2, failReg = r.regressions > 0, failCost = r.costChange > 0.2; return `<tr class="click" data-href="#/evals/${enc(s.suite)}?base=${enc(base.version)}&head=${enc(head.version)}">
            <td><span class="verdict ${r.verdict.pass ? 'ship' : 'hold'}">${r.coverage.incomplete ? 'Incomplete' : r.verdict.pass ? 'Gate passed' : 'Held'}</span></td>
            <td><div class="mono w5">${esc(head.version)}</div><div class="small faint">${esc(s.project)} · ${esc(s.suite)} · ${s.tasks} tasks</div></td>
            <td class="mono small">${esc(base.version)} <span class="faint">live</span></td>
            <td class="r"><div class="mono">${r.a.pass}/${r.a.runs} → <b class="${failPts ? 'bad' : dp > 0 ? 'ok-text' : ''}">${r.b.pass}/${r.b.runs}</b></div><div class="lim ${failPts ? 'bad' : ''}">${dp >= 0 ? '+' : '−'}${Math.abs(dp).toFixed(1)} pts · limit −2</div></td>
            <td class="r"><div class="mono ${failReg ? 'bad' : ''}">${r.regressions}${r.fixed ? ` <span class="ok-text">+${r.fixed} fixed</span>` : ''}</div><div class="lim ${failReg ? 'bad' : ''}">limit 0</div></td>
            <td class="r"><div class="mono ${failCost ? 'bad' : r.costChange < 0 ? 'ok-text' : ''}">${signed(r.costChange * 100, (x) => `${x.toFixed(0)}%`)}</div><div class="lim ${failCost ? 'bad' : ''}">limit +20%</div></td>
            <td class="r"><a class="btn ${r.verdict.pass ? 'ghost' : ''} sm" href="#/evals/${enc(s.suite)}?base=${enc(base.version)}&head=${enc(head.version)}${r.verdict.pass ? '' : '&failures=1'}">${r.coverage.incomplete ? 'Review coverage' : r.verdict.pass ? 'Review release' : 'Review regressions'}${icon('chevRight')}</a></td></tr>` }).join('') || '<tr><td colspan="7" class="empty"><div class="cult-notice"><div><h2>No evaluation suites yet</h2><p>Upload runs with suite, task, version, and outcome metadata to compare releases.</p><div class="toolbar"><a class="btn" href="#/sources">Upload evaluation runs</a><a class="btn" href="#/runs">View recorded runs</a></div></div></div></td></tr>'}</tbody></table></section>
      <section><div class="sb-head"><div><b>Run the gate in CI</b><span class="faint">Exits 1 when a candidate is held, so the pipeline stops</span></div></div>
        <div class="codecopy"><pre class="code" id="ci-cmd">aho eval gate --suite support-regression --base v2.3.1 --head v2.4.0-rc1</pre><button class="icon-btn sm" id="ci-copy" title="Copy" aria-label="Copy the command">${icon('copy')}</button></div></section></div>`
    $$('tr[data-href]', center).forEach((tr) => tr.onclick = (e) => { if (!e.target.closest('a')) location.hash = tr.dataset.href })
    $('#ci-copy').onclick = () => navigator.clipboard?.writeText($('#ci-cmd').textContent).then(() => toast('Copied'))
    return
  }
  const S0 = suites.find((s) => s.suite === suite)
  if (!S0) { center.innerHTML = `<div class="page">${emptyState('Suite not found', '', { ic: 'Flask' })}</div>`; return }
  const q = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] ?? ''))
  const base = q.base ?? S0.versions[0].version, head = q.head ?? S0.versions.at(-1).version
  const r = await get(`/api/evals/compare?suite=${enc(suite)}&base=${enc(base)}&head=${enc(head)}`)
  const failuresOnly = q.failures === '1'
  const tasks = failuresOnly ? r.tasks.filter(t => ['regressed','fail','missing'].includes(t.change)) : r.tasks
  const opt = (sel) => S0.versions.map((v) => `<option ${v.version === sel ? 'selected' : ''}>${esc(v.version)}</option>`).join('')
  const norm = (x) => (x == null ? undefined : x > 1 ? x / 100 : x)
  const evalData = { suite, label: `${base} → ${head}`, baselinePassRate: r.a.passRate,
    cases: tasks.map((t) => ({ id: t.task, name: t.title, status: { regressed: 'regressed', fixed: 'improved', pass: 'pass', fail: 'fail', missing: 'pending' }[t.change] ?? 'pending', score: norm(t.head?.score), reason: t.head?.reason || t.base?.reason || undefined, expected: t.base ? `${base}: ${t.base.outcome}` : undefined, actual: t.head ? `${head}: ${t.head.outcome}` : undefined })),
    metrics: [
      { id: 'pass', label: 'Pass rate', baseline: r.a.passRate, candidate: r.b.passRate, better: 'higher', format: (v) => fmtPct(v) },
      { id: 'cost', label: 'Suite cost', baseline: r.a.costUsd, candidate: r.b.costUsd, better: 'lower', format: fmtCost },
      { id: 'p50', label: 'p50 duration', baseline: r.a.p50Ms ?? 0, candidate: r.b.p50Ms ?? 0, better: 'lower', format: fmtMs },
      { id: 'reg', label: 'Regressions', baseline: 0, candidate: r.regressions, better: 'lower', format: (v) => String(Math.round(v)) },
    ] }
  const openCase = (c) => { const t = r.tasks.find((x) => x.task === c.id); if(t?.head) openEvalEvidence(t.head.id); else if(t?.base) openEvalEvidence(t.base.id) }
  const kpi = (l, a, b, d, good) => `<div class="stat"><div class="l">${l}</div><div class="v">${b}</div><div class="c"><span class="delta ${good}">${d}</span> <span class="faint">from ${a}</span></div></div>`
  center.innerHTML = `<div class="page">
    <div class="crumbs"><a href="#/evals">Evals</a>${icon('chevRight')}<span>${esc(suite)}</span></div>
    <div class="page-head"><div><h1>${esc(suite)}</h1><p>${esc(S0.project)} · ${S0.tasks} tasks graded against reference answers</p></div>
      <div class="row"><label class="small faint" for="ev-base">Base</label><select class="field compact" id="ev-base">${opt(base)}</select>${icon('arrowRight')}<label class="small faint" for="ev-head">Head</label><select class="field compact" id="ev-head">${opt(head)}</select></div></div>
    <p class="sub">${r.coverage.pairs} / ${r.coverage.total} paired tasks · ${r.coverage.incomplete ? "Incomplete" : "Complete coverage"}</p><div class="gate ${r.verdict.pass ? 'pass' : 'block'}">${icon(r.verdict.pass ? 'ok' : 'ban')}<div><b>${r.verdict.pass ? `${esc(head)} passes the release gate` : `${esc(head)} is blocked from release`}</b><div class="small">${r.verdict.pass ? 'No regressions, pass rate and cost within limits' : esc(r.verdict.reasons.join(' · '))}</div></div></div>
    <div id="ev-behaviour-slot"></div>
    <div class="eval-pair">
      ${tuff('EvalResults', { view: 'compare', data: evalData, className: 'max-w-none', onSelectCase: openCase }, { block: true })}
      ${tuff('EvalResults', { view: 'grid', data: evalData, className: 'max-w-none', onSelectCase: openCase }, { block: true })}
    </div>
    <div class="card flush" style="margin-top:16px"><div class="card-head"><h2>Tasks</h2><a class="btn ghost" href="#/evals/${enc(suite)}?base=${enc(base)}&head=${enc(head)}${failuresOnly?'':'&failures=1'}">${failuresOnly?'Show all tasks':'Show failing cases'}</a></div><table class="t"><thead><tr><th>Change</th><th>Task</th><th>${esc(base)}</th><th>${esc(head)}</th><th>Grader note on ${esc(head)}</th><th class="r">Cost change</th><th></th></tr></thead><tbody>
      ${tasks.map((t) => `<tr><td>${changePill(t.change)}</td><td><div class="w5">${esc(t.title)}</div><div class="mono small faint">${esc(t.task)}</div></td>
        <td>${t.base ? `${outcomePill(t.base.outcome === 'pass' ? 'succeeded' : 'failed')} <span class="mono small faint">${t.base.score ?? ''}</span>` : '–'}</td><td>${t.head ? `${outcomePill(t.head.outcome === 'pass' ? 'succeeded' : 'failed')} <span class="mono small faint">${t.head.score ?? ''}</span>` : '–'}</td>
        <td class="small ${t.change === 'regressed' ? 'bad' : 'faint'}" style="max-width:300px">${esc(t.head?.reason ?? '')}</td><td class="r mono small">${t.base && t.head ? signed(t.head.costUsd - t.base.costUsd, fmtCost) : ''}</td>
        <td class="r">${t.head ? `<button class="btn" data-eval-evidence="${esc(t.head.id)}">Open evidence</button>` : ''}${t.base && t.head ? `<a class="btn ghost" href="#/compare/${enc(t.base.id)}/${enc(t.head.id)}">${icon('compare')}Compare runs</a>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <div class="cols halves" style="margin-top:16px">
      <div class="card"><h2>Run this gate in CI</h2><p class="sub">Exits 1 when the gate blocks</p>${tuff('CodeBlock', { data: { code: `aho eval gate --suite ${suite} --base ${base} --head ${head}`, language: 'bash' }, className: 'max-w-none' }, { block: true })}
        <div style="margin-top:8px">${tuff('CodeBlock', { data: { filename: '.github/workflows/agent-release.yml', language: 'text', code: `- name: Agent release gate
  run: npx aho eval gate --suite ${suite} --base \${{ vars.PROD_VERSION }} --head \${{ github.sha }}
  env:
    AHO_URL: https://observatory.internal
    AHO_TOKEN: \${{ secrets.AHO_TOKEN }}` }, className: 'max-w-none' }, { block: true })}</div></div>
      <div class="card"><h2>Versions in this suite</h2>${S0.versions.map((v) => `<div class="op"><span class="mono">${esc(v.version)}</span><span class="faint small">${v.pass}/${v.runs} passed</span><span class="k">${fmtCost(v.costUsd)} · p50 ${fmtMs(v.p50Ms)}</span></div>`).join('')}</div>
    </div></div>`
  const go = () => (location.hash = `#/evals/${enc(suite)}?base=${enc($('#ev-base').value)}&head=${enc($('#ev-head').value)}`)
  $$('[data-eval-evidence]',center).forEach(b=>b.onclick=()=>openEvalEvidence(b.dataset.evalEvidence))
  $('#ev-base').onchange = go; $('#ev-head').onchange = go
  releaseBehaviourHtml({ suite, base, head }).then(html => { const slot = $('#ev-behaviour-slot'); if (slot) slot.innerHTML = html }).catch(() => {})
}

// ------------------------------------------------------------------ run compare
export async function renderCompare(a, b) {
  const center = $('#center')
  const [ta, tb, ea, eb, diff, da, db] = await Promise.all([get(`/api/threads/${enc(a)}`), get(`/api/threads/${enc(b)}`), get(`/api/threads/${enc(a)}/events`), get(`/api/threads/${enc(b)}/events`), api('POST', '/api/compare', { a, b }), get(`/api/threads/${enc(a)}/diagnose`), get(`/api/threads/${enc(b)}/diagnose`)])
  const steps = (ev) => {
    const res = new Map(ev.filter((e) => e.kind === 'tool.result').map((e) => [e.callId, e]))
    return ev.filter((e) => ['tool.call', 'llm.response', 'turn.end', 'error'].includes(e.kind)).map((e) => {
      const r = e.kind === 'tool.call' ? res.get(e.callId) : null
      const args = e.data?.arguments
      const argText = typeof args === 'string' ? args : JSON.stringify(args ?? '')
      return { kind: e.kind, sub: !!e.parentId, label: e.kind === 'tool.call' ? e.name : e.kind === 'llm.response' ? 'Model' : e.kind === 'error' ? 'Error' : 'Turn end', detail: e.kind === 'tool.call' ? argText.slice(0, 90) : e.kind === 'llm.response' ? `${fmtN(e.attrs?.tokensIn ?? 0)} → ${fmtN(e.attrs?.tokensOut ?? 0)} tok` : '', status: r?.status ?? e.status, seq: e.seq }
    })
  }
  const sa = steps(ea), sb = steps(eb)
  const firstDiv = diff.identical ? -1 : diff.commonPrefix
  // The server compares tool calls, results and model calls; map that index onto our step list approximately.
  // Structural divergence: the first step where the runs call a different tool or one fails.
  let divIdx = -1
  for (let k = 0; k < Math.max(sa.length, sb.length); k++) { const x = sa[k], y = sb[k]; if (!x || !y || x.label !== y.label || x.status !== y.status) { divIdx = k; break } }
  const argDiffs = sa.filter((x, k) => sb[k] && x.label === sb[k].label && x.detail !== sb[k].detail && x.kind === 'tool.call').length
  void firstDiv
  const n = Math.max(sa.length, sb.length)
  const cell = (s, t) => s ? `<div class="cstep ${s.status === 'error' ? 'err' : ''} ${s.sub ? 'sub' : ''}"><a href="#/run/${enc(t)}/trajectory?sel=${s.seq}" class="mono small">${esc(s.label)}</a><span class="faint small ellip">${esc(s.detail)}</span></div>` : '<div class="cstep empty-step"></div>'
  const sum = (t, d) => { const m = t.meta ?? {}; return `<div class="card"><div class="small faint">${esc(m.version ?? '')} ${m.variant ? `· ${esc(m.variant)}` : ''}</div><a href="#/run/${enc(t.id)}" class="w5">${esc(t.title)}</a>
    <div class="kv" style="margin-top:12px"><span>Outcome</span><span>${outcomePill(m.outcome === 'pass' ? 'succeeded' : m.outcome === 'fail' ? 'failed' : t.status === 'completed' ? 'succeeded' : 'failed')}${m.grader?.reason ? ` <span class="small faint">${esc(m.grader.reason)}</span>` : ''}</span><span>Cost</span><span class="mono">${fmtCost(t.stats.costUsd)}</span><span>Duration</span><span class="mono">${fmtMs(t.stats.durationMs)}</span><span>Tokens</span><span class="mono">${fmtN(t.stats.tokensIn + t.stats.tokensOut)}</span><span>Tool calls</span><span class="mono">${t.stats.toolCalls} · ${t.stats.toolErrors} failed</span><span>Root cause</span><span>${d.rootCause ? `${lchip(d.rootCause.layer, d.rootCause.severity)} ${esc(d.rootCause.title)}` : 'None'}</span></div></div>` }
  center.innerHTML = `<div class="page">
    <div class="crumbs"><a href="#/runs">Runs</a>${icon('chevRight')}<span>Compare</span></div>
    <div class="page-head"><div><h1>Compare runs</h1><p>${divIdx < 0 ? `The two runs took the same steps${argDiffs ? `, with different arguments in ${argDiffs}` : ''}` : `Same steps until step ${divIdx + 1}, where ${esc(sa[divIdx]?.label ?? 'nothing')} in the first run meets ${esc(sb[divIdx]?.label ?? 'nothing')} in the second`}</p></div></div>
    <div class="cols halves">${sum(ta, da)}${sum(tb, db)}</div>
    ${chartGrid(tuff('RunTrace', { data: spansFromEvents(ea, ta.title), view: 'flame', className: 'max-w-none' }, { block: true, cls: 'tchart' }), tuff('RunTrace', { data: spansFromEvents(eb, tb.title), view: 'flame', className: 'max-w-none' }, { block: true, cls: 'tchart' }))}
    ${chartGrid(tuff('RunTrace', { data: spansFromEvents(ea, ta.title), view: 'breakdown', className: 'max-w-none' }, { block: true, cls: 'tchart' }), tuff('RunTrace', { data: spansFromEvents(eb, tb.title), view: 'breakdown', className: 'max-w-none' }, { block: true, cls: 'tchart' }))}
    <div id="cmp-learn-slot"></div>
    <div class="card flush" style="margin-top:16px"><div class="card-head"><h2>Step by step</h2><span class="small faint">${divIdx >= 0 ? `First difference at step ${divIdx + 1}` : 'Same structure'}</span></div>
      <div class="cgrid">${Array.from({ length: Math.min(n, 160) }, (_, k) => `<div class="crow ${k === divIdx ? 'div' : ''}"><span class="mono small faint cnum">${k + 1}</span>${cell(sa[k], a)}${cell(sb[k], b)}</div>${k === divIdx ? `<div class="divnote">Runs diverge here${sa[k] && sb[k] ? `: ${esc(sa[k].label)} vs ${esc(sb[k].label)}` : sa[k] ? ': the second run has ended' : ': the first run has ended'}</div>` : ''}`).join('')}</div></div></div>`
  compareRunsLearnHtml(a, b).then(html => { const slot = $('#cmp-learn-slot'); if (slot) slot.innerHTML = html }).catch(() => {})
}

// ------------------------------------------------------------------ optimize
export async function renderOptimize() {
  const center = $('#center')
  const q = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] ?? ''))
  const [recs, prices, settings, evals] = await Promise.all([get('/api/optimize/recommendations'), get('/api/optimize/prices'), get('/api/settings'), get('/api/evals')])
  const prod = S.fleet.threads.filter((t) => t.env === 'production' && t.createdAt >= Date.now() - 14 * 86400e3)
  const spend = (p) => prod.filter((t) => !p || t.project === p).reduce((s, t) => s + t.stats.costUsd * weight(t), 0) / 14 * 30
  const total = spend()
  const savings = recs.reduce((s, r) => s + r.monthlyUsd, 0)
  const top = recs.find((r) => r.kind !== 'model') ?? recs[0]
  const st = (S.opt ??= { project: q.project || top?.project || projects()[0], scenario: q.project ? {} : { ...(top?.scenario ?? {}) }, prompt: null, base: null })
  if (q.project && q.project !== st.project) { st.project = q.project; st.prompt = null; st.base = null; st.scenario = {} }
  const suiteFor = (p) => evals.find((e) => e.project === p)
  // Who reads this first: the manager or FinOps owner. Lead with spend against budget and what drives it,
  // then the changes ranked by money and by how much evidence stands behind each estimate.
  const budgets = settings.budgets ?? {}
  const agents = [...new Set(prod.map((t) => t.project))].sort((x, y) => spend(y) - spend(x))
  const budgetTotal = Object.values(budgets).reduce((n, b) => n + b.monthlyUsd, 0)
  const over = agents.filter((p) => budgets[p] && spend(p) > budgets[p].monthlyUsd)
  const drivers = (p) => { const by = {}; for (const t of prod.filter((x) => x.project === p)) by[t.model ?? 'unknown'] = (by[t.model ?? 'unknown'] ?? 0) + t.stats.costUsd * weight(t); const tot = Object.values(by).reduce((n, v) => n + v, 0) || 1; return Object.entries(by).sort((x, y) => y[1] - x[1]).map(([m, v]) => ({ m, share: v / tot })) }
  const evidence = (r) => {
    if (r.kind === 'model') { const e = suiteFor(r.project); const v = e?.versions.find((x) => x.version.includes(r.scenario?.model ?? '__')); return v ? { id: 'eval', label: `Validated in eval · ${fmtPct(v.passRate, 0)} pass`, href: `#/evals/${enc(e.suite)}` } : { id: 'none', label: 'Not validated', title: 'Quality on the cheaper model is unknown until the eval suite runs on it' } }
    return { id: 'runs', label: 'Usage-derived estimate', title: 'Re-priced from recorded production runs over the last 14 days' }
  }
  // Recommendations for the same agent overlap (a cheaper model also shrinks prompt savings), so the
  // conservative figure counts only the largest one per agent.
  const largestPerAgent = Object.values(recs.reduce((m, r) => ((m[r.project] = Math.max(m[r.project] ?? 0, r.monthlyUsd)), m), {})).reduce((n, v) => n + v, 0)
  const measured = recs.filter((r) => evidence(r).id !== 'none').reduce((n, r) => n + r.monthlyUsd, 0)
  const maxSpend = Math.max(1, ...agents.map((p) => Math.max(spend(p), budgets[p]?.monthlyUsd ?? 0)))
  center.innerHTML = `<div class="page wide opt-page">
    <header class="page-toolbar uim fill-panel stroke-lit"><div class="bar-l"><h1>Optimize</h1><span class="crumb">Production, last 14 days, projected to a month · estimated list prices</span></div></header>
    <div class="sumline four">
      <div class="si"><span class="si-l">Projected spend</span><span class="si-v">${fmtUsd0(total)}</span><span class="si-s">this month, from the last 14 days of production</span></div>
      <div class="si ${total > budgetTotal ? 'bad strong' : ''}"><span class="si-l">Budget remaining</span><span class="si-v">${fmtUsd0(budgetTotal - total)}</span><span class="si-s">of ${fmtUsd0(budgetTotal)} across ${Object.keys(budgets).length} agents</span></div>
      <div class="si ${over.length ? 'bad strong' : ''}"><span class="si-l">Agents over budget</span><span class="si-v">${over.length}</span><span class="si-s">${over.length ? over.map((p) => `${esc(p)} by ${fmtUsd0(spend(p) - budgets[p].monthlyUsd)}`).join(', ') : 'every agent is within its budget'}</span></div>
      <div class="si"><span class="si-l">Estimated opportunities</span><span class="si-v">${fmtUsd0(measured)}<span class="of"> /mo</span></span><span class="si-s">usage-derived · ${fmtUsd0(savings - measured)} more needs an eval</span></div>
    </div>

    <section><div class="sb-head"><div><b>Monthly spend</b><span class="faint">Projected monthly spend by agent and model</span></div></div><div class="rv" id="opt-tree" style="height:220px"></div></section>

    <section><div class="sb-head"><div><b>Spend against budget</b></div></div>
      <div class="bledger">${agents.map((p) => { const sp = spend(p), b = budgets[p], d = drivers(p), v = b ? sp - b.monthlyUsd : null
        return `<div class="brow"><div class="b-name"><b>${esc(p)}</b><span class="faint small">${esc(b?.owner ?? 'No owner')}</span></div>
          <div class="b-track"><span class="b-fill ${b && sp > b.monthlyUsd ? 'over' : b && sp > b.monthlyUsd * 0.8 ? 'near' : ''}" style="width:${(sp / maxSpend) * 100}%"></span>${b ? `<span class="b-tick" style="left:${(b.monthlyUsd / maxSpend) * 100}%" title="Budget ${fmtUsd0(b.monthlyUsd)}"></span>` : ''}</div>
          <div class="b-num mono">${fmtUsd0(sp)}<span class="faint"> / ${b ? fmtUsd0(b.monthlyUsd) : 'no budget'}</span></div>
          <div class="b-var mono ${v > 0 ? 'bad' : 'faint'}">${v == null ? '' : v > 0 ? `+${fmtUsd0(v)} over` : `${fmtUsd0(-v)} left`}</div>
          <div class="b-drv small">${d.slice(0, 2).map((x) => `<span class="mono">${esc(x.m)}</span> <span class="faint">${fmtPct(x.share, 0)}</span>`).join('<span class="faint"> · </span>')}</div></div>` }).join('')}</div></section>

    ${[['runs', 'Estimated opportunities', 'Re-priced from recorded production runs. Each is an estimate until it ships and before and after spend is compared'], ['none', 'Model switches to evaluate', 'Cheaper on paper. Quality is unknown until the agent\'s eval suite runs on the cheaper model']].map(([kind, title, sub]) => {
      const list = recs.filter((r) => (kind === 'none' ? evidence(r).id === 'none' : evidence(r).id !== 'none'))
      if (!list.length) return ''
      return `<section><div class="sb-head"><div><b>${title}</b><span class="faint">${sub}</span></div><span class="spacer"></span><span class="mono small faint">${fmtUsd0(list.reduce((n, r) => n + r.monthlyUsd, 0))} a month</span></div>
      <table class="t worklist"><colgroup><col><col style="width:200px"><col style="width:120px"><col style="width:${kind === 'none' ? 120 : 160}px"><col style="width:208px"></colgroup>
        <thead><tr><th>Change</th><th>Agent</th><th class="r">Saving / month</th><th>${kind === 'none' ? 'Risk' : 'Evidence'}</th><th></th></tr></thead><tbody>
        ${list.map((r) => { const e = evidence(r); return `<tr><td><div class="w5 ellip">${esc(r.title)}</div><div class="small faint ellip">${esc(r.detail)}</div></td><td class="mono small">${esc(r.project)}</td>
          <td class="r mono">${fmtUsd0(r.monthlyUsd)}</td>
          <td>${kind === 'none' ? `<span class="small ${r.risk === 'High' ? 'warn-text' : 'faint'}">${esc(r.risk)} risk</span>` : `<span class="ev ${e.id}" title="${esc(e.title ?? '')}">${e.href ? `<a href="${e.href}">${esc(e.label)}</a>` : esc(e.label)}</span>`}</td>
          <td class="r"><span class="row" style="gap:8px;justify-content:flex-end">${kind === 'none' && suiteFor(r.project) ? `<a class="btn sm" href="#/evals/${enc(suiteFor(r.project).suite)}">Run eval</a>` : ''}<button class="btn ghost sm" data-sim='${esc(JSON.stringify({ project: r.project, scenario: r.scenario }))}'>Simulate</button></span></td></tr>` }).join('')}</tbody></table></section>` }).join('')}
    <p class="small faint" style="margin-top:12px">Changes to the same agent overlap. Taking only the largest change per agent saves about ${fmtUsd0(largestPerAgent)} a month. Simulated figures re-price recorded tokens; they are estimates</p>

    <section id="sim"><div class="sb-head"><div><b>What-if simulator</b><span class="faint">Re-price recorded runs as if the agent had been configured differently. Quality is never simulated</span></div></div>
      <div class="cols main-side">
        <div class="card" id="sim-form"></div>
        <div class="card" id="sim-result">${emptyState('Choose a scenario and run the simulation', '', { ic: 'Coins' })}</div>
      </div></section>
    <div id="opt-waste-slot"></div>
  </div>`
  wasteHtml().then(html => { const slot = $('#opt-waste-slot'); if (slot) slot.innerHTML = html }).catch(() => {})
  $$('[data-sim]', center).forEach((b) => b.onclick = () => { const x = JSON.parse(b.dataset.sim); if (x.project !== st.project) { st.prompt = null; st.base = null } st.project = x.project; st.scenario = { ...x.scenario }; simForm(prices).then(runSim); $('#sim').scrollIntoView({ behavior: 'smooth' }) })
  // reaviz treemap: area is projected monthly spend, grouped agent → model.
  const P = palette()
  if(!agents.length) { $('#opt-tree').style.height='auto'; $('#opt-tree').innerHTML=emptyState('No production spend recorded', '', { ic: 'Tray' }) }
  else chart('#opt-tree', { type: 'treemap', height: 220, colors: ['#2c2c31', '#3a3a41', '#26262b', '#33333a', '#41414a'],
    data: agents.map((p) => ({ key: p, data: drivers(p).map((d) => ({ key: d.m, data: Math.max(1, Math.round(spend(p) * d.share)) })) })) })
  await simForm(prices)
  runSim()
}

async function simForm(prices) {
  const st = S.opt
  const el = $('#sim-form')
  if (!el) return
  if (st.base == null) {
    const sample = S.fleet.threads.filter((t) => t.project === st.project && t.env === 'production').sort((a, b) => b.createdAt - a.createdAt)[0]
    if (sample) { const h = await get(`/api/threads/${enc(sample.id)}/harness`); st.base = h.system?.text ?? ''; st.prompt ??= st.base; st.model = sample.model }
    else { st.base = ''; st.prompt = '' }
  }
  if (!el.isConnected) return // the reader left Optimize while the prompt loaded
  const sc = st.scenario
  const model = sc.model ?? ''
  el.innerHTML = `
    <div class="form-grid">
      <label class="lbl" for="sim-project">Agent</label><select class="field" id="sim-project">${projects().map((p) => `<option ${p === st.project ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
      <span class="lbl">Model</span>${tuff('Select', { value: model || '__rec', options: [{ value: '__rec', label: `As recorded (${st.model ?? '–'})` }, ...Object.entries(prices).map(([m, p]) => ({ value: m, label: m, description: `${p.provider} · $${p.in} in / $${p.out} out per million tokens` }))], onValueChange: (v) => { sc.model = v === '__rec' ? undefined : v; schedule() }, className: 'w-full' })}
      <span class="lbl">Prompt cache</span>${tuff('Slider', { label: 'Prompt cache hit rate', defaultValue: sc.cacheHitRate != null ? Math.round(sc.cacheHitRate * 100) : -5, min: -5, max: 95, step: 5, marks: [{ value: -5, label: 'As recorded' }, { value: 50, label: '50%' }, { value: 95, label: '95%' }], format: (v) => (v < 0 ? 'As recorded' : `${v}%`), onValueChange: (v) => { sc.cacheHitRate = v < 0 ? undefined : v / 100; schedule() }, className: 'w-full' })}
      <span class="lbl">Cap tool output</span>${tuff('Segmented', { label: 'Cap tool output', size: 'sm', value: String(sc.outputCapChars ?? 0), options: [['0', 'No cap'], ['8000', '8k chars'], ['4000', '4k chars'], ['2000', '2k chars']].map(([value, label]) => ({ value, label })), onValueChange: (v) => { sc.outputCapChars = Number(v) || undefined; schedule() } })}
      <span class="lbl">Prompt</span><div class="checks tuff-stack">${tuff('Switch', { label: 'Stop declaring tools the agent never calls', description: 'Removes their definitions from every model call', defaultChecked: !!sc.dropUnusedTools, onCheckedChange: (on) => { sc.dropUnusedTools = on || undefined; schedule() } })}${tuff('Switch', { label: 'Guard against identical retries', description: 'A repeated call with the same arguments is answered from the first result', defaultChecked: !!sc.removeRetries, onCheckedChange: (on) => { sc.removeRetries = on || undefined; schedule() } })}</div>
    </div>
    <details class="prompt-ed" ${st.prompt !== st.base ? 'open' : ''}><summary>Edit the system prompt <span class="faint small" id="sim-tok"></span></summary>
      <textarea class="field" id="sim-prompt" rows="10" spellcheck="false">${esc(st.prompt ?? '')}</textarea>
      <div class="row" style="margin-top:8px"><span class="small faint">Token change is applied to every model call in every run</span><span class="spacer"></span><button class="btn ghost" id="sim-reset">Reset prompt</button></div></details>
    <div class="row" style="margin-top:16px"><span class="spacer"></span><button class="btn" id="sim-run">Re-run</button></div>`
  const tok = () => { const d = Math.ceil(($('#sim-prompt').value.length) / 4) - Math.ceil((st.base ?? '').length / 4); $('#sim-tok').textContent = d ? `${d > 0 ? '+' : '−'}${fmtN(Math.abs(d))} tokens per call` : '' }
  tok()
  $('#sim-project').onchange = (e) => { st.project = e.target.value; st.base = null; st.prompt = null; simForm(prices).then(runSim) }
  $('#sim-prompt').oninput = (e) => { st.prompt = e.target.value; tok(); schedule(600) }
  $('#sim-reset').onclick = () => { st.prompt = st.base; $('#sim-prompt').value = st.base; tok(); schedule() }
  $('#sim-run').onclick = () => runSim()
}

let simTimer = null
function schedule(ms = 250) { clearTimeout(simTimer); simTimer = setTimeout(runSim, ms) }

let simSeq = 0
async function runSim() {
  const st = S.opt
  const out = $('#sim-result')
  if (!out || !st) return
  const seq = ++simSeq
  out.classList.add('busy')
  let r
  try { r = await api('POST', '/api/optimize/simulate', { project: st.project, env: 'production', scenario: st.scenario, promptText: st.prompt ?? '', baselinePromptText: st.base ?? '' }) }
  catch (e) { if (seq === simSeq) { out.classList.remove('busy'); out.innerHTML = `<div class="cite high">${icon('alert')}<span>The simulation failed: ${esc(e.message)}</span></div>` } return }
  if (seq !== simSeq || !$('#sim-result')) return // a newer run superseded this one
  out.classList.remove('busy')
  if (!r.runs) { out.innerHTML = `<div class="empty small">${esc(st.project)} has no finished production runs in the last 14 days to re-price</div>`; return }
  const max = Math.max(r.monthlyBaseUsd, r.monthlyNextUsd, 0.01)
  const promptDelta = r.scenario.promptDeltaTokens ?? 0
  const unused = r.perRun.length ? Math.round(r.perRun.reduce((s, x) => s + (x.unusedTokens ?? 0), 0) / r.perRun.length) : 0
  const changes = [st.scenario.model && `model ${st.scenario.model}`, st.scenario.cacheHitRate != null && `cache ${fmtPct(st.scenario.cacheHitRate, 0)}`, st.scenario.outputCapChars && `cap ${fmtN(st.scenario.outputCapChars)} chars`, st.scenario.dropUnusedTools && 'no unused tools', st.scenario.removeRetries && 'retry guard', promptDelta && 'edited prompt'].filter(Boolean)
  const diff = r.monthlyBaseUsd - r.monthlyNextUsd
  const moved = r.perRun.filter((x) => Math.abs(x.base - x.next) > 1e-6)
  out.innerHTML = `<div class="row"><h2 style="margin:0">${esc(st.project)}</h2><span class="spacer"></span><span class="small faint">${r.runs} stored runs · represents ${fmtN(r.represents)}</span></div>
    <p class="sub">${changes.length ? esc(changes.join(' · ')) : 'No changes'}</p>
    <div class="simbars tuff-stack">
      <div class="simbar"><span class="small faint">Now</span>${tuff('ProgressBar', { value: r.monthlyBaseUsd, max, tone: 'neutral', kind: 'meter', label: 'Monthly cost now', valueText: `${fmtUsd0(r.monthlyBaseUsd)} a month` }, { block: true })}<span class="mono">${fmtUsd0(r.monthlyBaseUsd)}/mo</span></div>
      <div class="simbar"><span class="small faint">Scenario</span>${tuff('ProgressBar', { value: r.monthlyNextUsd, max, tone: r.monthlyNextUsd <= r.monthlyBaseUsd ? 'positive' : 'negative', kind: 'meter', label: 'Monthly cost in the scenario', valueText: `${fmtUsd0(r.monthlyNextUsd)} a month` }, { block: true })}<span class="mono">${fmtUsd0(r.monthlyNextUsd)}/mo</span></div>
    </div>
    ${changes.length ? `<div class="simsave ${diff >= 0 ? 'good' : 'bad'}">${Math.abs(diff) < 0.5 ? 'About the same cost' : diff >= 0 ? `Saves <b>${fmtUsd0(diff)}</b> a month` : `Costs <b>${fmtUsd0(-diff)}</b> more a month`} · ${fmtPct(Math.abs(r.savingPct), 0)} ${diff >= 0 ? 'less' : 'more'}${promptDelta || unused ? ` · prompt ${promptDelta - unused > 0 ? '+' : '−'}${fmtN(Math.abs(promptDelta - unused))} tokens per call` : ''}</div>` : ''}
    ${r.warnings.map((w) => `<div class="cite medium" style="margin-top:8px">${icon('alert')}<span>${esc(w)}</span></div>`).join('')}
    ${moved.length ? `<h3 class="h3">Runs that change most</h3><table class="t"><tbody>${moved.slice(0, 6).map((x) => `<tr class="click" onclick="location.hash='#/run/${enc(x.id)}/harness'"><td class="ellip" style="max-width:240px">${esc(x.title)}</td><td class="r mono small">${fmtCost(x.base)} → ${fmtCost(x.next)}</td></tr>`).join('')}</tbody></table>` : ''}`
}

// ------------------------------------------------------------------ tools and skills (fleet catalog)
export async function renderTools() {
  if (new URLSearchParams(location.hash.split('?')[1] ?? '').get('view') === 'work') return renderWorkProfile()
  const c = await get('/api/tools')
  const KINDS = { native: 'Native', subtool: 'Subtool', mcp: 'MCP', skill: 'Skill', delegate: 'Delegation', code: 'Code mode' }
  const view = S.toolsView ?? 'tools'
  const kind = S.toolsKind ?? ''
  const q = (S.toolsQ ?? '').toLowerCase()
  const totalCalls = c.tools.reduce((s, t) => s + t.calls, 0)
  const failing = c.tools.filter((t) => t.calls >= 5 && t.errorRate >= 0.1).length
  const list = c.tools.filter((t) => (!kind || t.kind === kind) && (!q || t.name.toLowerCase().includes(q)))
  const seg = (k, l, n) => `<button data-v="${k}" class="${view === k ? 'on' : ''}">${l}<span class="n">${n}</span></button>`
  $('#center').innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Tools and skills</h1><p>${fmtN(totalCalls)} calls · ${failing} tools above 10% errors</p></div></div>
    <div class="toolbar" style="margin-top:0"><div class="seg">${seg('tools', 'Tools', c.tools.length)}${seg('skills', 'Skills', c.skills.length)}${seg('mcp', 'MCP servers', c.mcp.length)}<button id="work-profile-open">Work profile</button></div>
      ${view === 'tools' ? `<div class="seg">${['', 'native', 'subtool', 'code', 'delegate', 'skill', 'mcp'].map((k) => `<button data-k="${k}" class="${kind === k ? 'on' : ''}">${k ? KINDS[k] : 'All kinds'}</button>`).join('')}</div>` : ''}
      <span class="spacer"></span>${view === 'tools' ? `<label class="search">${icon('search')}<input id="tq" placeholder="Search tools" value="${esc(S.toolsQ ?? '')}"></label>` : ''}</div>
    <div class="card" style="padding:8px 20px">${view === 'tools' ? (list.length ? `<table class="t"><thead><tr><th>Tool</th><th>Kind</th><th class="r">Runs</th><th class="r">Calls</th><th class="r">Failed</th><th class="r">p50</th><th class="r">p95</th><th>Last 14 days</th><th>Most failures in</th></tr></thead><tbody>
      ${list.map((t) => `<tr><td class="mono">${esc(t.name)}</td><td class="faint">${KINDS[t.kind] ?? t.kind}</td><td class="r mono">${t.runs}</td><td class="r mono">${fmtN(t.calls)}</td><td class="r mono" style="${t.errorRate >= 0.1 && t.calls >= 5 ? 'color:var(--err)' : ''}">${t.errors ? `${t.errors} · ${fmtPct(t.errorRate)}` : '0'}</td><td class="r mono">${fmtMs(t.p50Ms)}</td><td class="r mono">${fmtMs(t.p95Ms)}</td><td>${(() => { const mx = Math.max(1, ...t.days.map((d) => d[0])); return pixelGrid({ rows: [{ cells: t.days.map((d, k) => ({ l: level(d[0], mx), tone: d[1] && d[1] / d[0] > 0.1 ? 'bad' : '', title: `${13 - k ? `${13 - k} days ago` : 'Today'} · ${d[0]} calls · ${d[1]} failed` })) }], legend: false, size: 'sm' }) })()}</td>
        <td class="small ellip" style="max-width:240px">${t.worstRuns[0] ? `<a href="#/run/${enc(t.worstRuns[0].id)}/trajectory?q=${enc(t.name)}" style="color:var(--accent)">${esc(t.worstRuns[0].title)}</a> <span class="faint">${t.worstRuns[0].errors}</span>` : '<span class="faint">–</span>'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty small"><div class="cult-notice"><div><h2>No recorded tools in this view</h2><p>Choose another kind or import a transcript containing tool calls.</p><a class="btn" href="#/sources">Import transcripts</a></div></div></div>')
      : view === 'skills' ? (c.skills.length ? `<table class="t"><thead><tr><th>Skill</th><th class="r">Loads</th><th class="r">Runs</th><th class="r">Failed</th><th>Harnesses</th></tr></thead><tbody>${c.skills.map((s) => `<tr><td class="mono">${esc(s.name)}</td><td class="r mono">${s.loads}</td><td class="r mono">${s.runs}</td><td class="r mono">${s.errors}</td><td class="faint small">${esc(s.harnesses.map(harnessName).join(', '))}</td></tr>`).join('')}</tbody></table>` : emptyState('No skill loads recorded. Skills show up when a run calls a skill tool or a slash command', '', { ic: 'Tray' }))
      : (c.mcp.length ? `<table class="t"><thead><tr><th>Server</th><th>Tools</th><th class="r">Calls</th><th class="r">Failed</th><th class="r">Runs</th></tr></thead><tbody>${c.mcp.map((m) => `<tr><td class="mono">${esc(m.server)}</td><td class="faint small ellip" style="max-width:420px">${esc(m.tools.join(', '))}</td><td class="r mono">${m.calls}</td><td class="r mono" style="${m.errors ? 'color:var(--err)' : ''}">${m.errors}</td><td class="r mono">${m.runs}</td></tr>`).join('')}</tbody></table>` : emptyState('No MCP tools used', '', { ic: 'Tray' }))}</div></div>`
  $$('[data-v]').forEach((b) => b.onclick = () => { S.toolsView = b.dataset.v; renderTools() })
  $('#work-profile-open').onclick = () => { location.hash = '#/tools?view=work' }
  $$('[data-k]').forEach((b) => b.onclick = () => { S.toolsKind = b.dataset.k; renderTools() })
  const tq = $('#tq'); if (tq) tq.oninput = () => { S.toolsQ = tq.value; renderTools().then(() => { const n = $('#tq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length) }) }
}

async function openEvalEvidence(id) {
 try {
  const events=await get(`/api/threads/${enc(id)}/events`)
  const e=events.find(e=>e.kind==='error'||e.status==='error'||e.status==='denied')??events.find(e=>e.kind==='tool.result')??events.find(e=>e.kind==='llm.response')??events[0]
  location.hash=`#/run/${enc(id)}/trajectory${e?'?sel='+e.seq:''}`
 } catch(e) { toast(e.message,'err') }
}
