// TUFFUI (tuffui.com, MIT) chart lenses for the Improve, Govern and Workspace pages.
// The router calls decorate() after a page renders. Each page gets one lens section built around the
// questions its owner asks; it fetches what the charts need and appends the section to the page.
// A page the reader has already left is never touched.
import { $, get, S, tuff, fmtN, fmtCost, fmtMs, fmtPct, fmtUsd0, dateShort, inScope, harnessName } from './lib.js'
import { lenses, drawLenses, row, chartCard, usageByModel, spendIso, costHex, agentHeatmap, harnessGraph, shareDonut, principalField, versionTimeline, outcomeBars, toolGraph, hourDots, durationDots, budgetGauges, limitDots, layerRadar, agentStrips } from './tuff-charts.js'

const block = { block: true, cls: 'tchart' }
const wide = 'max-w-none'
const COLORS = ['var(--brand)', '#bf5af2', '#ff9f0a', '#30d158', '#64d2ff', '#ff375f', '#ffd60a', '#ac8e68']
const hours = (ts) => { const a = Array(24).fill(0); for (const t of ts) a[new Date(t).getHours()]++; return a }
const hourLabels = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`)
const countBy = (xs, f) => { const m = new Map(); for (const x of xs) { const k = f(x); if (k != null) m.set(k, (m.get(k) ?? 0) + 1) } return [...m.entries()].sort((a, b) => b[1] - a[1]) }
const byDay = (xs, ts) => { const m = new Map(); for (const x of xs) { const d = new Date(ts(x)); d.setHours(0, 0, 0, 0); m.set(+d, (m.get(+d) ?? []).concat([x])) } return [...m.entries()].sort((a, b) => a[0] - b[0]) }
const radial = (title, subtitle, ts, center, color) => tuff('RadialDots', { title, subtitle, labels: hourLabels, axis: [0, 6, 12, 18], series: [{ id: 'n', label: 'Count', values: hours(ts), color }], center, className: wide }, block)

// Release manager: which version should ship, and how did each release do?
async function evals() {
  const suites = await get('/api/evals')
  if (!suites.length) return ''
  return lenses('evals', 'Versions, side by side', suites.map((s) => {
    const best = s.versions.slice().sort((a, b) => b.passRate - a.passRate || a.costUsd - b.costUsd)[0]
    return { id: s.suite, label: s.suite, question: `${s.project} · ${s.tasks} tasks. Best so far: ${best.version} at ${fmtPct(best.passRate, 0)} for ${fmtCost(best.costUsd)} a suite run.`, build: () =>
      row([tuff('EvalRace', { title: 'Standings', subtitle: 'Cases passed per version · lap time is the median task', total: s.tasks, perLap: Math.max(1, Math.ceil(s.tasks / 4)), layout: 'standings', status: 'final',
        racers: s.versions.map((v) => ({ id: v.version, label: v.version, scored: v.pass, laps: [v.p50Ms / 1000] })), formatTime: (x) => fmtMs(x * 1000), className: wide }, block), 3],
      [chartCard({ title: 'Pass rate against cost', subtitle: 'Per version', type: 'bar', labels: s.versions.map((v) => v.version), format: (x) => String(Math.round(x)), total: fmtPct(best.passRate, 0),
        series: [{ id: 'pass', label: 'Pass rate %', values: s.versions.map((v) => Math.round(v.passRate * 100)), color: 'var(--positive)' }, { id: 'cost', label: 'Cost, cents per suite', values: s.versions.map((v) => Math.round(v.costUsd * 100)), color: 'var(--brand)' }] }), 2])
      + row(tuff('DeployTimeline', { title: 'Release line', subtitle: 'Each version scored by its pass rate · dashed is the 90% bar', threshold: 0.9, intro: false, formatScore: (x) => fmtPct(x, 0),
        deploys: s.versions.map((v) => ({ id: v.version, version: v.version, kind: 'prompt', label: `${v.pass} of ${v.runs} passed · ${fmtCost(v.costUsd)} · median ${fmtMs(v.p50Ms)}`, at: new Date(v.lastRunAt), score: v.passRate })), className: wide }, block)) }
  }), { sub: 'Eval suites run against each version' })
}

// Platform lead: are we on budget, which model and agent cost what, what can we save?
async function optimize() {
  const rows = S.fleet.threads.filter((t) => inScope(t)), prev = S.fleet.threads.filter((t) => inScope(t, { offset: 1 }))
  const [recs, settings] = await Promise.all([get('/api/optimize/recommendations').catch(() => []), get('/api/settings').catch(() => ({}))])
  return lenses('optimize', 'Spend', [
    { id: 'budget', label: 'Budgets', question: 'Is each agent on track for its monthly budget?', build: () => row(...budgetGauges(S.fleet.threads, settings.budgets ?? {})) },
    { id: 'models', label: 'By model', question: 'Which models take the tokens and the money, day by day?', build: () => row(usageByModel(rows, { prev })) },
    { id: 'agents', label: 'By agent', question: 'Which agent spends the most, and how much of it goes on runs that fail?', build: () => row(spendIso(rows)) },
    { id: 'outliers', label: 'Outliers', question: 'Which runs are unusually expensive for how long they take?', build: () => row([costHex(rows), 3], [durationDots(rows, { title: 'Duration' }), 2]) },
    { id: 'savings', label: 'Savings', question: 'What would each recommendation save in a month?', build: () => recs.length ? row(chartCard({ title: 'Savings on the table', subtitle: 'Monthly estimate per recommendation, before you verify it', type: 'bar', labels: recs.map((r) => `${r.project.split('-')[0]} ${r.kind}`), total: fmtUsd0(recs.reduce((n, r) => n + (r.monthlyUsd ?? 0), 0)), format: (v) => fmtUsd0(v),
      series: [{ id: 's', label: 'Monthly savings', values: recs.map((r) => Math.round(r.monthlyUsd ?? 0)), color: 'var(--positive)' }] })) : '' },
  ], { sub: 'Stored runs in this scope · totals are extrapolated from the sample' })
}

// Tool owner: which tools are hot, slow or failing, and since when?
async function tools() {
  const { tools: list = [] } = await get('/api/tools').catch(() => ({}))
  if (!list.length) return ''
  const top = list.slice().sort((a, b) => b.calls - a.calls).slice(0, 8)
  const failing = list.slice().sort((a, b) => b.errorRate - a.errorRate).slice(0, 8)
  const days = Math.max(...top.map((t) => t.days?.length ?? 0))
  const d0 = new Date(); d0.setHours(0, 0, 0, 0)
  const strips = (set, title) => tuff('MirrorStrips', { title, subtitle: 'Calls above the line, failures below, per day', columns: Array.from({ length: days }, (_, k) => dateShort(d0.getTime() - (days - 1 - k) * 86400e3)),
    rows: set.filter((t) => t.days?.length).map((t, k) => ({ id: t.name, label: t.name, sublabel: `${fmtPct(t.errorRate)} fail`, up: t.days.map((d) => d[0]), down: t.days.map((d) => d[1]), current: k === 0 })),
    series: { up: { label: 'Calls' }, down: { label: 'Failed', color: 'var(--negative)' } }, className: wide }, block)
  const graph = (set, title) => toolGraph('All agents', set.map((t) => ({ name: t.name, calls: t.calls, p50Ms: t.p50Ms, errorRate: t.errorRate, retries: t.errors })), { title, meta: `${fmtN(list.reduce((n, t) => n + t.calls, 0))} calls` })
  return lenses('tools', 'Tool calls', [
    { id: 'traffic', label: 'Traffic', question: 'Which tools carry the work?', build: () => row([graph(top, 'Most called tools'), 3], [chartCard({ title: 'Share of calls', type: 'donut', labels: ['Calls'], total: fmtN(list.reduce((n, t) => n + t.calls, 0)), series: top.map((t, i) => ({ id: t.name, label: t.name, values: [t.calls], color: COLORS[i % COLORS.length] })) }), 2]) },
    { id: 'failing', label: 'Failing', question: 'Which tools fail most, and since when?', build: () => row(graph(failing, 'Highest failure rate')) + (days ? row(strips(failing, 'Failing tools day by day')) : '') },
    { id: 'latency', label: 'Latency', question: 'Which tools are slow at the median and at the tail?', build: () => row(chartCard({ title: 'Latency by tool', subtitle: 'p50 against p95', type: 'bar', labels: top.map((t) => t.name), format: fmtMs, series: [{ id: 'p50', label: 'p50', values: top.map((t) => t.p50Ms ?? 0), color: 'var(--brand)' }, { id: 'p95', label: 'p95', values: top.map((t) => t.p95Ms ?? 0), color: '#bf5af2' }] })) },
    { id: 'history', label: 'History', question: 'How has traffic on the busiest tools moved?', build: () => days ? row(strips(top, 'Busiest tools day by day')) : '' },
  ], { sub: 'Every recorded call, all agents' })
}

// Agent engineer tuning one agent: is it getting better, and which version did that?
async function chain() {
  const p = new URLSearchParams(location.hash.split('?')[1] ?? '').get('project')
  const rows = S.fleet.threads.filter((t) => !p || t.project === p)
  return lenses('chain', p ? `${p}, before and after` : 'All agents, before and after', [
    { id: 'outcomes', label: 'Outcomes', question: 'Did runs start failing less after a change?', build: () => row(outcomeBars(rows)) + row(versionTimeline(rows)) },
    { id: 'layers', label: 'Layers', question: 'Which layer does this agent degrade in?', build: () => row([layerRadar(rows), 2], [durationDots(rows), 3]) },
  ])
}

// Security approver: is the queue healthy, and what do approvals let through?
async function approvals() {
  const list = await get('/api/approvals').catch(() => [])
  if (!list.length) return ''
  const status = countBy(list, (a) => a.status), tools = countBy(list, (a) => a.tool), people = countBy(list, (a) => a.principal?.name)
  const waits = list.filter((a) => a.decidedAt).map((a) => a.decidedAt - a.requestedAt)
  const nodes = []
  for (const [tool, n] of tools) nodes.push({ id: `t:${tool}`, label: tool, kind: 'tool', affected: list.some((a) => a.tool === tool && a.status === 'approved'), note: `${n} requests` })
  for (const a of list) { const id = `p:${a.tool}:${a.principal?.name}`; if (a.principal && !nodes.some((x) => x.id === id)) nodes.push({ id, label: a.principal.name, parent: `t:${a.tool}`, kind: 'person', indirect: a.status !== 'approved', note: `${a.principal.role} · ${a.status}` }) }
  return lenses('approvals', 'The queue', [
    { id: 'health', label: 'Queue health', question: 'How long do agents wait, and how do requests end?', build: () => row([waits.length ? tuff('DotHistogram', { title: 'Time to a decision', subtitle: `${waits.length} decided requests · flagged past one hour`, values: waits, threshold: 3600e3, thresholdLabel: 'waited over an hour', bins: 18, unit: 'requests', format: fmtMs, className: wide }, block) : '', 3],
      [chartCard({ title: 'How requests ended', type: 'donut', labels: ['Requests'], total: String(list.length), series: status.map(([k, n], i) => ({ id: k, label: k[0].toUpperCase() + k.slice(1), values: [n], color: { approved: 'var(--positive)', denied: 'var(--negative)', pending: 'var(--warning)', expired: 'color-mix(in oklab, var(--foreground) 35%, transparent)' }[k] ?? COLORS[i] })) }), 2]) },
    { id: 'reach', label: 'What gets through', question: 'Which tools and people have approvals opened up? Red paths were approved.', build: () => row([tuff('BlastRadius', { title: 'Reach of approved calls', subtitle: 'Policy → held tool → who the agent acted for', center: { label: 'Policy', initials: 'P', icon: 'ShieldCheck' }, nodes, kinds: { tool: { label: 'Tool', color: 'var(--brand)' }, person: { label: 'Person', color: '#bf5af2' } }, aside: `${tools.length} tools`, className: wide }, block), 3],
      [chartCard({ title: 'Requests by person', type: 'bar', labels: people.map(([k]) => k.split(' ')[0]), format: (v) => String(v), series: [{ id: 'n', label: 'Requests', values: people.map(([, n]) => n), color: 'var(--warning)' }] }), 2]) },
    { id: 'when', label: 'When', question: 'When do agents ask for approval?', build: () => row(radial('Requests by hour', 'Local time', list.map((a) => a.requestedAt), { value: String(list.length), caption: 'requests' }), radial('Decisions by hour', 'Local time', list.filter((a) => a.decidedAt).map((a) => a.decidedAt), { value: String(waits.length), caption: 'decided' }, 'var(--positive)')) },
  ], { sub: `${list.length} requests` })
}

// Security lead: is the policy working, how close do runs get to its limits, how has it changed?
async function policies() {
  const rows = S.fleet.threads.filter((t) => inScope(t))
  const [versions, policy] = await Promise.all([get('/api/policy/versions').catch(() => []), get('/api/policy').catch(() => ({}))])
  const limits = policy.compiled?.limits ?? []
  const blocked = rows.filter((t) => t.stats?.policyBlocks)
  const days = byDay(rows, (t) => t.createdAt)
  return lenses('policies', 'Enforcement', [
    { id: 'working', label: 'Blocks', question: 'Is the policy stopping calls, and on which days?', build: () => row(tuff('DivergingBars', { title: 'Policy at work', subtitle: 'Runs per day · calls blocked hang below', labels: days.map(([d]) => dateShort(d)),
      series: [{ id: 'clean', label: 'Runs', values: days.map(([, r]) => r.length), color: 'color-mix(in oklab, var(--foreground) 38%, transparent)' }],
      below: { id: 'blocked', label: 'Calls blocked', values: days.map(([, r]) => r.reduce((n, t) => n + (t.stats?.policyBlocks ?? 0), 0)), color: 'var(--negative)' },
      headline: { value: fmtN(blocked.reduce((n, t) => n + t.stats.policyBlocks, 0)), caption: 'calls blocked' }, aside: `${blocked.length} runs`, className: wide }, block)) },
    { id: 'limits', label: 'Limits', question: 'How close do runs get to the policy limits? A limit nobody approaches can be tightened.', build: () => row(...limits.map((l) => limitDots(rows, { metric: l.metric, max: l.max, title: `${l.id}: ${l.metric.replace('_', ' ')} per ${l.scope}`, origin: l.origin }))) },
    { id: 'history', label: 'Versions', question: 'How has the policy changed, and who changed it?', build: () => versions.length ? row(tuff('DeployTimeline', { title: 'Policy versions', subtitle: 'Height is the number of rules in each version', intro: false, threshold: 0, stats: [], formatScore: (x) => `${Math.round(x * Math.max(...versions.map((v) => v.rules)))} rules`,
      deploys: versions.map((v) => ({ id: String(v.version), version: `v${v.version}`, kind: 'prompt', label: `${v.note ?? ''} · ${v.by}`, at: new Date(v.ts), score: v.rules / Math.max(...versions.map((x) => x.rules)) })), className: wide }, block)) : '' },
  ], { sub: 'Stored runs in this scope' })
}

// Auditor: who changes what, and when?
async function audit() {
  const { entries = [] } = await get('/api/audit').catch(() => ({}))
  if (!entries.length) return ''
  const actions = countBy(entries, (e) => e.action.split('.')[0]), actors = countBy(entries, (e) => e.actor?.name)
  const days = byDay(entries, (e) => e.ts)
  return lenses('audit', 'Changes', [
    { id: 'what', label: 'What changed', question: 'Which areas change, day by day?', build: () => row(chartCard({ title: 'Changes per day', subtitle: 'By area', type: 'bar', labels: days.map(([d]) => dateShort(d)), format: (v) => String(v), total: String(entries.length),
      series: actions.slice(0, 6).map(([a], i) => ({ id: a, label: a, values: days.map(([, es]) => es.filter((e) => e.action.startsWith(a)).length), color: COLORS[i] })) })) },
    { id: 'who', label: 'Who', question: 'Who makes the changes, and at what hour?', build: () => row(chartCard({ title: 'Who changed what', type: 'donut', labels: ['Entries'], total: String(entries.length), series: actors.map(([k, n], i) => ({ id: k, label: k, values: [n], color: COLORS[i % COLORS.length] })) }),
      radial('Changes by hour', 'Local time', entries.map((e) => e.ts), { value: actors[0]?.[0]?.split(' ')[0] ?? '–', caption: 'most active' })) },
  ], { sub: `${entries.length} hash-chained entries` })
}

// Workspace admin: where do runs come from, and is any source unhealthy?
async function sources() {
  const rows = S.fleet.threads
  return lenses('sources', 'Sources', [
    { id: 'where', label: 'Where runs come from', question: 'Which harnesses send runs, and how do they do?', build: () => row([harnessGraph(rows), 3], [shareDonut(rows, { key: 'harness', title: 'Runs by harness', label: harnessName }), 2]) },
    { id: 'health', label: 'Health', question: 'Is any ingest path failing on a given day?', build: () => row(agentHeatmap(rows, { title: 'Failures by source and day', section: 'Sources', key: 'source' })) },
  ], { sub: 'All stored runs' })
}

// Admin: who is in the workspace, and who do agents act for?
async function settings() {
  const rows = S.fleet.threads
  const s = await get('/api/settings').catch(() => ({ members: [] }))
  const roles = countBy(s.members ?? [], (m) => m.role)
  return lenses('settings', 'People', [
    { id: 'principals', label: 'Who agents act for', question: 'Which people do agents work for, and how well do their runs go?', build: () => row([principalField(rows), 3], [chartCard({ title: 'Members by role', type: 'donut', labels: ['Members'], total: String(s.members?.length ?? 0), series: roles.map(([k, n], i) => ({ id: k, label: k, values: [n], color: COLORS[i % COLORS.length] })) }), 2]) },
    { id: 'budgets', label: 'Budgets', question: 'Is each agent within the monthly budget set here?', build: () => row(...budgetGauges(rows, s.budgets ?? {})) },
  ])
}

// Reviewer: whose work do agents do, and when?
async function review() {
  const rows = S.fleet.threads.filter((t) => inScope(t))
  return lenses('review', 'The work', [
    { id: 'when', label: 'When', question: 'When does agent work happen?', build: () => row([hourDots(rows), 2], [shareDonut(rows, { key: (t) => t.principal?.team, title: 'Runs by team' }), 3]) },
    { id: 'agents', label: 'Agents', question: 'Which agent is doing the work, day by day?', build: () => row(agentStrips(rows)) },
  ])
}

const PAGES = { evals, optimize, tools, chain, approvals, policies, policy: policies, audit, sources, connect: sources, settings, review }

export async function decorate(route, isCurrent) {
  const build = PAGES[route.page]
  if (!build || route.id) return
  let html = ''
  try { html = await build() } catch (err) { console.warn('page charts', err); return }
  if (!html || !isCurrent()) return
  const page = $('#center .page')
  if (!page || page.querySelector('.lenses')) return
  page.insertAdjacentHTML('beforeend', html)
  drawLenses()
}
