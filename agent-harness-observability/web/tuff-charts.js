// TUFFUI (tuffui.com, MIT) charts built from recorded runs.
// Every builder takes stored runs (S.fleet.threads rows) and returns a TUFFUI host string,
// so any page can drop a chart in with one call. Values are stored runs unless a label says otherwise.
import { tuff, fmtMs, fmtN, fmtCost, fmtPct, fmtUsd0, LAYERS, LAYER_SHORT, harnessName, aggregate } from './lib.js'

const DAY = 86400e3
// Day axes end on the day of the latest stored run, so a quiet tail does not squeeze the chart.
let anchor = Date.now()
const setAnchor = (rows) => { anchor = rows.length ? Math.min(Date.now(), Math.max(...rows.map((t) => t.createdAt))) : Date.now() }
const dayStart = (days) => { const d = new Date(anchor); d.setHours(0, 0, 0, 0); return d.getTime() - (days - 1) * DAY }
const dayLabel = (ts) => new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
export const spanDays = (rows, min = 7, max = 30) => {
  if (!rows.length) return min
  setAnchor(rows)
  const first = Math.min(...rows.map((t) => t.createdAt))
  return Math.max(min, Math.min(max, Math.ceil((anchor - first) / DAY) + 1))
}
const perDay = (rows, days, f = () => 1) => {  const start = dayStart(days), out = Array(days).fill(0)
  for (const t of rows) { const k = Math.floor((t.createdAt - start) / DAY); if (k >= 0 && k < days) out[k] += f(t) }
  return out
}
const labelsFor = (days) => { const s = dayStart(days); return Array.from({ length: days }, (_, k) => dayLabel(s + k * DAY)) }
const pct = (q, xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))] }
const agentsOf = (rows) => [...new Set(rows.map((t) => t.project))].sort()
const failed = (t) => t.outcome === 'failed'
const ok = (t) => t.outcome === 'succeeded'
const COLORS = ['var(--brand)', '#bf5af2', '#ff9f0a', '#30d158', '#64d2ff', '#ff375f', '#ffd60a', '#ac8e68']
const block = { block: true, cls: 'tchart' }
const wide = 'max-w-none'

/** Outcomes per day: finished runs stacked up, failures hanging below. */
export function outcomeBars(rows, { days = spanDays(rows), title = 'Run outcomes', onSelect } = {}) {
  const fails = perDay(rows.filter(failed), days)
  return tuff('DivergingBars', {
    title, subtitle: `Stored runs per day · last ${days} days`, labels: labelsFor(days), className: wide,
    series: [{ id: 'ok', label: 'Succeeded', values: perDay(rows.filter(ok), days), color: 'color-mix(in oklab, var(--foreground) 38%, transparent)' },
      { id: 'other', label: 'Running or stalled', values: perDay(rows.filter((t) => !ok(t) && !failed(t)), days), color: 'var(--brand)' }],
    below: { id: 'failed', label: 'Failed', values: fails, color: 'var(--negative)' },
    headline: { value: fmtPct(rows.length ? rows.filter(ok).length / rows.length : null), caption: 'of stored runs succeeded' },
    aside: `${fmtN(fails.reduce((a, b) => a + b, 0))} failed`, format: (v) => fmtN(v), onSelect,
  }, block)
}

/** Duration of every stored run as dots; runs past the p95 are flagged. */
export function durationDots(rows, { title = 'How long runs take', threshold, unit = 'runs', onSelect } = {}) {
  const v = rows.map((t) => t.stats?.durationMs).filter((x) => x > 0)
  const th = threshold ?? pct(0.95, v)
  return tuff('DotHistogram', { title, subtitle: `${fmtN(v.length)} stored ${unit} · flagged above ${fmtMs(th)}`, values: v, threshold: th, thresholdLabel: 'slower than p95', bins: 28, unit, format: fmtMs, onSelect, className: wide }, block)
}

/** Share of runs with a finding in each of the eight layers, against the previous period. */
export function layerRadar(rows, prev = [], { title = 'Where runs degrade', subtitle, baselineLabel = 'Previous period' } = {}) {
  setAnchor(rows)
  const share = (rs) => LAYERS.map((_, i) => rs.length ? Math.round((rs.filter((t) => (t.layers?.[i] ?? 100) < 100).length / rs.length) * 1000) / 10 : 0)
  const cur = share(rows), base = prev.length ? share(prev) : null
  const top = Math.max(5, ...cur, ...(base ?? []))
  const max = Math.ceil(top / 5) * 5
  const members = agentsOf(rows).slice(0, 6).map((p, k) => ({ id: p, label: p.split('-').map((w) => w[0]).join('').toUpperCase(), name: p, values: share(rows.filter((t) => t.project === p)), color: COLORS[(k + 1) % COLORS.length] }))
  const worst = cur.indexOf(Math.max(...cur))
  return tuff('RadarChart', {
    title, subtitle: subtitle ?? 'Share of stored runs with a finding in each layer · dots are agents', axes: LAYERS.map((l) => `${l.id} ${LAYER_SHORT[l.id] ?? ''}`.trim()), max,
    series: { id: 'now', label: 'This period', values: cur }, baseline: base ? { label: baselineLabel, values: base } : undefined,
    members, headline: { value: `${cur[worst]}%`, caption: `of runs degrade in ${LAYERS[worst]?.id} ${LAYER_SHORT[LAYERS[worst]?.id] ?? ''}` }, format: (x) => `${x}%`, className: wide,
  }, block)
}

/** When runs happen: by hour of day, failures stacked outside. */
export function hourDots(rows, { title = 'Runs by hour of day', onSelect } = {}) {
  const by = (f) => { const a = Array(24).fill(0); for (const t of rows.filter(f)) a[new Date(t.createdAt).getHours()]++; return a }
  const all = by(() => true), peak = all.indexOf(Math.max(...all))
  return tuff('RadialDots', {
    title, subtitle: 'Local time · stored runs', labels: Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`), axis: [0, 6, 12, 18],
    series: [{ id: 'ok', label: 'Finished', values: by((t) => !failed(t)) }, { id: 'failed', label: 'Failed', values: by(failed), color: 'var(--negative)' }],
    center: { value: `${String(peak).padStart(2, '0')}:00`, caption: 'busiest hour' }, format: (v) => fmtN(v), onSelect, className: wide,
  }, block)
}

/** Cost against duration for every run, as density. */
export function costHex(rows, { title = 'Cost against duration', threshold } = {}) {
  const pts = rows.filter((t) => t.stats?.durationMs > 0).map((t) => [t.stats.durationMs / 1000, t.stats.costUsd ?? 0])
  const th = threshold ?? pct(0.9, pts.map((p) => p[1]))
  return tuff('HexDensity', {
    title, subtitle: 'One point per stored run', points: pts, unit: 'runs',
    x: { label: 'Duration', format: (v) => fmtMs(v * 1000) }, y: { label: 'Cost', format: (v) => fmtCost(v) },
    threshold: { value: th, label: `${fmtCost(th)} p90`, above: 'expensive', below: 'typical' }, className: wide,
  }, block)
}

/** One strip per agent: successes above the line, failures below, per day. */
export function agentStrips(rows, { days = spanDays(rows, 7, 21), title = 'Agents day by day', onSelect } = {}) {
  const agents = agentsOf(rows)
  return tuff('MirrorStrips', {
    title, subtitle: 'Stored runs per day · succeeded above, failed below', columns: labelsFor(days),
    rows: agents.map((p, k) => { const r = rows.filter((t) => t.project === p); return { id: p, label: p, sublabel: `${fmtN(r.length)} runs`, up: perDay(r.filter(ok), days), down: perDay(r.filter(failed), days), current: k === 0 } }),
    series: { up: { label: 'Succeeded' }, down: { label: 'Failed', color: 'var(--negative)' } }, onSelect, className: wide,
  }, block)
}

/** Spend per day stacked by agent, with the spend on failed runs in front. */
export function spendIso(rows, { days = Math.min(14, spanDays(rows)), title = 'Spend per day' } = {}) {
  const agents = agentsOf(rows)
  const total = rows.reduce((n, t) => n + (t.stats?.costUsd ?? 0), 0), wasted = rows.filter(failed).reduce((n, t) => n + (t.stats?.costUsd ?? 0), 0)
  return tuff('IsoBars', {
    title, subtitle: 'Stored runs · back row by agent, front row spent on failed runs', labels: labelsFor(days).map((l) => l.split(' ')[1]),
    back: agents.map((p, k) => ({ id: p, label: p, values: perDay(rows.filter((t) => t.project === p), days, (t) => t.stats?.costUsd ?? 0), color: COLORS[k % COLORS.length] })),
    front: [{ id: 'failed', label: 'On failed runs', values: perDay(rows.filter(failed), days, (t) => t.stats?.costUsd ?? 0), color: 'var(--negative)' }],
    aside: { value: fmtCost(total), caption: 'stored spend', flag: total ? `${fmtPct(wasted / total, 0)} on failures` : undefined, tone: wasted / Math.max(total, 1e-9) > 0.15 ? 'negative' : 'warning' },
    format: fmtCost, className: wide,
  }, block)
}

/** Success rate as a tick gauge against a target. */
export function successGauge(rows, { target = 0.95, title = 'Task success', aside } = {}) {
  const done = rows.filter((t) => ok(t) || failed(t)), v = done.length ? done.filter(ok).length / done.length : 0
  return tuff('TickGauge', { title, subtitle: 'Finished stored runs', value: v, target, targetLabel: `Target ${fmtPct(target, 0)}`, caption: `${fmtN(done.filter(failed).length)} of ${fmtN(done.length)} failed`, aside, className: wide }, block)
}

/** Agents × days as a heatmap of attempts and failures. */
export function agentHeatmap(rows, { days = Math.min(24, spanDays(rows, 7, 24)), title = 'Failures by agent and day', section = 'Runs', key = 'project', label = (k) => k } = {}) {
  const keys = [...new Set(rows.map((t) => t[key]).filter(Boolean))].sort()
  const n = rows.length, f = rows.filter(failed).length
  return tuff('DeliveryHeatmap', {
    title, section, heading: 'Stored runs', date: `Last ${days} days`, labels: labelsFor(days), failThreshold: 0.2, intro: false,
    endpoints: keys.map((k) => { const r = rows.filter((t) => t[key] === k), a = perDay(r, days), b = perDay(r.filter(failed), days); return { id: String(k), label: label(k), buckets: a.map((x, i) => ({ attempts: x, failed: b[i] })) } }),
    stats: [{ label: 'Runs', value: n }, { label: 'Succeeded', value: rows.filter(ok).length, tone: 'brand' }, { label: 'Failed', value: f, tone: 'negative' }], className: wide,
  }, block)
}

/** Versions as deploys on a timeline, scored by their success rate. */
export function versionTimeline(rows, { title = 'Versions in production', threshold = 0.9, onSelect } = {}) {
  const byV = new Map()
  for (const t of rows) if (t.version) { const k = `${t.project}@${t.version}`; const v = byV.get(k) ?? { project: t.project, version: t.version, at: t.createdAt, rs: [] }; v.at = Math.min(v.at, t.createdAt); v.rs.push(t); byV.set(k, v) }
  const deploys = [...byV.values()].map((v) => { const d = v.rs.filter((t) => ok(t) || failed(t)); return { id: `${v.project}@${v.version}`, version: v.version, kind: /model|^m/i.test(v.version) ? 'model' : 'prompt', label: `${v.project} · ${v.rs.length} stored runs`, at: new Date(v.at), score: d.length ? d.filter(ok).length / d.length : 1 } })
  if (!deploys.length) return ''
  return tuff('DeployTimeline', { title, subtitle: 'Each marker is the first stored run on a version · score is task success', deploys, threshold, now: new Date(), intro: false, onSelect, formatScore: (s) => fmtPct(s, 0), className: wide }, block)
}

/** Token and cost use per day, split by model. */
export function usageByModel(rows, { days = Math.min(30, spanDays(rows)), budget, prev = [] } = {}) {
  const models = [...new Set(rows.map((t) => t.model).filter(Boolean))]
  const start = dayStart(days)
  const dayRows = Array.from({ length: days }, (_, k) => { const d = new Date(start + k * DAY), byModel = {}; for (const m of models) byModel[m] = { tokens: 0, cost: 0 }; return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, byModel } })
  for (const t of rows) { const k = Math.floor((t.createdAt - start) / DAY); if (k < 0 || k >= days || !t.model) continue; const b = dayRows[k].byModel[t.model]; b.tokens += (t.stats?.tokensIn ?? 0) + (t.stats?.tokensOut ?? 0); b.cost += t.stats?.costUsd ?? 0 }
  return tuff('UsageSummary', { title: 'Tokens and spend by model', data: { days: dayRows, models: models.map((m, k) => ({ id: m, name: m, color: COLORS[k % COLORS.length] })), previousCost: prev.length ? prev.reduce((n, t) => n + (t.stats?.costUsd ?? 0), 0) : undefined, budget }, className: wide }, block)
}

/** Runs per harness or source as a tool-call style graph from the workspace. */
export function harnessGraph(rows, { title = 'Where runs come from', key = 'harness' } = {}) {
  const keys = [...new Set(rows.map((t) => t[key]).filter(Boolean))]
  const tools = keys.map((k) => { const r = rows.filter((t) => t[key] === k), d = r.map((t) => t.stats?.durationMs ?? 0); return { id: k, label: key === 'harness' ? harnessName(k) : k, calls: r.length, p50Ms: pct(0.5, d), errorRate: r.length ? r.filter(failed).length / r.length : 0, retries: r.reduce((n, t) => n + (t.stats?.toolErrors ?? 0), 0) } }).sort((a, b) => b.calls - a.calls)
  if (!tools.length) return ''
  return tuff('ToolCallGraph', { title, subtitle: 'Stored runs · edge weight by the chosen metric', agent: { label: 'Workspace', meta: `${fmtN(rows.length)} stored runs` }, tools, errorThreshold: 0.15, formatLatency: fmtMs, className: wide }, block)
}

/** Tools an agent calls, from per-tool aggregates { name, calls, p50Ms, errorRate, retries }. */
export function toolGraph(agent, tools, { title = 'Tool calls', onSelect, meta } = {}) {
  if (!tools?.length) return ''
  return tuff('ToolCallGraph', { title, subtitle: 'Recorded calls · pick a metric', agent: { label: agent, meta }, tools: tools.slice(0, 9).map((t) => ({ id: t.name, label: t.name, calls: t.calls, p50Ms: t.p50Ms ?? 0, errorRate: t.errorRate ?? 0, retries: t.retries ?? 0 })), errorThreshold: 0.1, formatLatency: fmtMs, onSelect, className: wide }, block)
}

/** People who run agents, placed by success rate, grouped by team. */
export function principalField(rows, { title = 'Who the agents act for' } = {}) {
  const by = new Map()
  for (const t of rows) if (t.principal?.name) { const p = by.get(t.principal.name) ?? { name: t.principal.name, team: t.principal.team ?? t.principal.role ?? 'Other', rs: [] }; p.rs.push(t); by.set(t.principal.name, p) }
  const people = [...by.values()]
  if (!people.length) return ''
  const sectors = [...new Set(people.map((p) => p.team))].slice(0, 6)
  return tuff('MatchField', { title, subtitle: 'Closer to the middle: more of their runs succeed · grouped by team', sectors, rings: [0.5, 0.75, 0.9], threshold: 0.9, min: 0.3, icon: 'Robot',
    items: people.filter((p) => sectors.includes(p.team)).slice(0, 24).map((p) => { const d = p.rs.filter((t) => ok(t) || failed(t)); return { id: p.name, name: `${p.name} · ${p.rs.length} runs`, initials: p.name.split(' ').map((w) => w[0]).join('').slice(0, 2), sector: sectors.indexOf(p.team), score: d.length ? d.filter(ok).length / d.length : 1 } }), className: wide }, block)
}

/** A plain TUFFUI chart card. */
export function chartCard({ title, subtitle, labels, series, type = 'bar', total, format, onSelect, partialLast = false }) {
  return tuff('ChartCard', { title, subtitle, type, total, format, onSelect, partialLast, data: { labels, series }, className: wide }, block)
}

/** Runs per day as a chart card, one series per agent. */
export function runsByAgent(rows, { days = spanDays(rows, 7, 21), type = 'area' } = {}) {
  return chartCard({ title: 'Runs per agent', subtitle: `Stored runs per day · last ${days} days`, type, labels: labelsFor(days), total: fmtN(rows.length), format: (v) => fmtN(v), series: agentsOf(rows).map((p, k) => ({ id: p, label: p, values: perDay(rows.filter((t) => t.project === p), days), color: COLORS[k % COLORS.length] })) })
}

/** Share of stored runs by a key as a donut. */
export function shareDonut(rows, { key = 'model', title = 'Runs by model', label = (k) => k } = {}) {
  const keys = [...new Set(rows.map((t) => (typeof key === 'function' ? key(t) : t[key])).filter(Boolean))]
  return chartCard({ title, subtitle: 'Share of stored runs', type: 'donut', labels: ['Runs'], total: fmtN(rows.length), format: (v) => fmtN(v), series: keys.map((k, i) => ({ id: String(k), label: label(k), values: [rows.filter((t) => (typeof key === 'function' ? key(t) : t[key]) === k).length], color: COLORS[i % COLORS.length] })) })
}

export const chartGrid = (...charts) => `<div class="tchart-grid">${charts.filter(Boolean).join('')}</div>`

// ------------------------------------------------------------------ lenses
// A page's charts grouped by the question they answer. One lens is open at a time; the choice is
// remembered per page. Only the open lens is built, so a page never draws charts nobody looks at.
const LENS = new Map()
const lensKey = (id) => `aho-lens:${id}`
/** Layout row: items with fractional widths, e.g. row([a, 2], [b, 1]). Plain items get 1. */
export const row = (...items) => {
  const xs = items.filter((x) => (Array.isArray(x) ? x[0] : x))
  if (!xs.length) return ''
  const fr = xs.map((x) => (Array.isArray(x) ? x[1] : 1))
  return `<div class="lens-row" style="--cols:${fr.map((f) => `minmax(0,${f}fr)`).join(' ')}">${xs.map((x) => (Array.isArray(x) ? x[0] : x)).join('')}</div>`
}
function drawLens(id) {
  const L = LENS.get(id)
  const host = document.querySelector(`[data-lens="${id}"]`)
  if (!L || !host) return
  const lens = L.list.find((l) => l.id === L.sel) ?? L.list[0]
  host.querySelector('.lens-q').textContent = lens.question ?? ''
  let html = ''
  try { html = lens.build() } catch (err) { console.warn('lens', id, err) }
  host.querySelector('.lens-body').innerHTML = html || '<div class="lens-empty">Not enough stored runs in this scope for this view</div>'
}
/** A section of lenses: [{ id, label, question, build: () => html }]. */
export function lenses(id, title, list, { sub = '' } = {}) {
  let sel = list[0]?.id
  try { const v = localStorage.getItem(lensKey(id)); if (list.some((l) => l.id === v)) sel = v } catch {}
  LENS.set(id, { list, sel })
  // Draw once the host is in the page: right away for synchronous renders, on the next frame otherwise.
  queueMicrotask(() => { if (document.querySelector(`[data-lens="${id}"] .lens-body:empty`)) drawLens(id); else requestAnimationFrame(() => { if (document.querySelector(`[data-lens="${id}"] .lens-body:empty`)) drawLens(id) }) })
  return `<section class="lenses" data-lens="${id}">
    <div class="lens-head"><div class="lens-title"><b>${title}</b>${sub ? `<span class="faint">${sub}</span>` : ''}</div>
      ${tuff('Segmented', { label: title, size: 'sm', value: sel, options: list.map((l) => ({ value: l.id, label: l.label })), onValueChange: (v) => { LENS.get(id).sel = v; try { localStorage.setItem(lensKey(id), v) } catch {} drawLens(id) } })}</div>
    <p class="lens-q"></p><div class="lens-body"></div></section>`
}
/** Re-draw any lens hosts that were inserted after their lenses() call (pages that insert HTML late). */
export const drawLenses = () => { for (const id of LENS.keys()) if (document.querySelector(`[data-lens="${id}"] .lens-body:empty`)) drawLens(id) }

// ------------------------------------------------------------------ targets: SLOs, budgets, policy limits
/** One tick gauge per agent: task success against that agent's SLO target. */
export function sloGauges(rows, slos = {}) {
  const agents = agentsOf(rows).filter((p) => slos[p]?.success != null)
  return agents.map((p) => {
    const a = aggregate(rows.filter((t) => t.project === p)), target = slos[p].success
    const met = a.success != null && a.success >= target
    return tuff('TickGauge', { title: p, subtitle: `SLO ${fmtPct(target, 0)} task success`, value: a.success ?? 0, target, targetLabel: `SLO ${fmtPct(target, 0)}`, caption: `${fmtN(a.failed)} of about ${fmtN(a.runs)} runs failed`, aside: { $el: 'StatusPill', props: { tone: met ? 'positive' : 'negative', size: 'sm', children: met ? 'Inside SLO' : 'Outside SLO' } }, ticks: 40, className: wide + ' compact-slo' }, block)
  })
}
/** Spend in the last 30 days against each agent's monthly budget, extrapolated from stored runs. */
export function budgetGauges(all, budgets = {}) {
  const since = Date.now() - 30 * DAY
  return Object.entries(budgets).map(([p, b]) => {
    const spent = aggregate(all.filter((t) => t.project === p && t.createdAt >= since)).cost
    const v = b.monthlyUsd ? spent / b.monthlyUsd : 0
    return tuff('TickGauge', { title: p, subtitle: `${b.owner ?? ''} · budget ${fmtUsd0(b.monthlyUsd)} a month`, value: Math.min(1.5, v), target: 1, targetLabel: 'Budget', caption: `${fmtUsd0(spent)} in the last 30 days, extrapolated from stored runs`, format: (x) => fmtPct(x, 0), aside: { $el: 'StatusPill', props: { tone: v > 1 ? 'negative' : v > 0.8 ? 'warning' : 'positive', size: 'sm', children: v > 1 ? 'Over budget' : v > 0.8 ? 'Close to budget' : 'Within budget' } }, className: wide }, block)
  })
}
/** How close runs get to a policy limit: one dot per run, the limit as the flag line. */
export function limitDots(rows, { metric, max, title, unit = 'runs', origin }) {
  const get = { tool_calls: (t) => t.stats?.toolCalls, errors: (t) => t.stats?.errors ?? t.stats?.toolErrors }[metric]
  if (!get) return ''
  const v = rows.map(get).filter((x) => x != null)
  const over = v.filter((x) => x >= max).length
  return tuff('DotHistogram', { title, subtitle: `${origin ?? ''}${origin ? ' · ' : ''}${over ? `${over} runs reached the limit` : `highest ${fmtN(Math.max(0, ...v))} of ${fmtN(max)}`}`, values: v, threshold: max, thresholdLabel: 'at the policy limit', bins: 24, unit, format: (x) => fmtN(x), className: wide }, block)
}
