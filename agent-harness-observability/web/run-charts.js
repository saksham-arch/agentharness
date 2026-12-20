// Run → Charts tab: TUFFUI (tuffui.com, MIT) charts of one recorded run.
// Flame graph and breakdown of model and tool time, context use per call, tokens per call,
// tool latencies, the tools this run called, and this run's layer scores against its agent.
import { tuff, S, fmtMs, fmtN, fmtCost, LAYERS, LAYER_SHORT, emptyState } from './lib.js'
import { chartCard, chartGrid, toolGraph } from './tuff-charts.js'

const pct = (q, xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))] }

function spans(R) {
  const recs = R.recs.filter((r) => r.type === 'model' || r.type === 'tool' || r.type === 'subtool')
  if (!recs.length) return null
  const t0 = Math.min(...recs.map((r) => r.start ?? r.ts)), t1 = Math.max(...recs.map((r) => r.end ?? r.ts), ...recs.map((r) => (r.start ?? r.ts) + (r.dur ?? 0)))
  const parentOf = new Map()
  for (const r of recs) for (const c of r.children ?? []) parentOf.set(c, r.i)
  const out = [{ id: 'run', name: R.t.title, kind: 'agent', startMs: 0, endMs: Math.max(1, t1 - t0), status: R.row?.outcome === 'failed' ? 'error' : 'ok' }]
  for (const r of recs) {
    const start = (r.start ?? r.ts) - t0, end = start + Math.max(1, r.dur ?? ((r.end ?? r.ts) - (r.start ?? r.ts)) ?? 1)
    const a = r.events?.find((e) => e.kind === 'llm.response')?.attrs ?? {}
    out.push({ id: `r${r.i}`, parentId: parentOf.has(r.i) ? `r${parentOf.get(r.i)}` : 'run', name: r.type === 'model' ? (a.model ?? 'model') : (r.call?.name ?? r.name ?? 'tool'), kind: r.type === 'model' ? 'llm' : 'tool',
      startMs: start, endMs: end, model: a.model, tokens: a.tokensIn != null ? { input: a.tokensIn, output: a.tokensOut ?? 0 } : undefined, costUsd: a.costUsd, status: r.status === 'error' ? 'error' : 'ok' })
  }
  return { spans: out, elapsedMs: Math.max(1, t1 - t0) }
}

export function renderRunCharts(el, R) {
  const data = spans(R)
  if (!data) { el.innerHTML = `<div class="page">${emptyState('Nothing to chart yet', 'This run has no model or tool calls recorded', { ic: 'ChartBar' })}</div>`; return }
  const models = R.recs.filter((r) => r.type === 'model').map((r) => ({ r, a: r.events?.find((e) => e.kind === 'llm.response')?.attrs ?? {} })).filter((x) => x.a.tokensIn != null)
  const tools = R.recs.filter((r) => (r.type === 'tool' || r.type === 'subtool') && r.dur != null)
  const last = models.at(-1)?.a
  const byTool = new Map()
  for (const r of tools) { const n = r.call?.name ?? r.name ?? 'tool'; const x = byTool.get(n) ?? { name: n, d: [], err: 0 }; x.d.push(r.dur); if (r.status === 'error') x.err++; byTool.set(n, x) }
  const toolAgg = [...byTool.values()].map((x) => ({ name: x.name, calls: x.d.length, p50Ms: pct(0.5, x.d), errorRate: x.err / x.d.length, retries: Math.max(0, x.d.length - 1) })).sort((a, b) => b.calls - a.calls)
  const agentRuns = (S.fleet?.threads ?? []).filter((x) => x.project === R.row?.project)
  const avg = LAYERS.map((_, i) => { const xs = agentRuns.map((t) => t.layers?.[i]).filter((v) => v != null); return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 100 })
  const mine = R.row?.layers ?? avg
  const callLabels = models.map((_, k) => `Call ${k + 1}`)

  el.innerHTML = `<div class="run-charts">
    ${chartGrid(tuff('RunTrace', { data, view: 'flame', className: 'max-w-none' }, { block: true, cls: 'tchart' }), tuff('RunTrace', { data, view: 'breakdown', className: 'max-w-none' }, { block: true, cls: 'tchart' }))}
    ${chartGrid(
      last?.contextWindow ? tuff('ContextWindowMeter', { data: { limit: last.contextWindow, model: last.model, segments: [
        { id: 'cached', label: 'Cached prompt', tokens: Math.min(last.cacheRead ?? 0, last.contextUsed ?? last.tokensIn), detail: 'read from cache', pinned: true },
        { id: 'fresh', label: 'New input', tokens: Math.max(0, (last.contextUsed ?? last.tokensIn) - (last.cacheRead ?? 0)), detail: 'this call' },
        { id: 'out', label: 'Output', tokens: last.tokensOut ?? 0, detail: 'last response' }] }, warnAt: 0.8, className: 'max-w-none' }, { block: true, cls: 'tchart' }) : '',
      models.length > 1 ? chartCard({ title: 'Context used per model call', subtitle: last?.contextWindow ? `Window ${fmtN(last.contextWindow)} tokens` : 'Tokens in the prompt', type: 'line', labels: callLabels, format: (v) => fmtN(v), total: fmtN(Math.max(...models.map((x) => x.a.contextUsed ?? x.a.tokensIn))),
        series: [{ id: 'ctx', label: 'Context used', values: models.map((x) => x.a.contextUsed ?? x.a.tokensIn), color: 'var(--brand)' }, { id: 'cache', label: 'From cache', values: models.map((x) => x.a.cacheRead ?? 0), color: '#30d158' }] }) : '')}
    ${chartGrid(
      models.length ? chartCard({ title: 'Tokens and cost per call', subtitle: `${models.length} model calls`, type: 'bar', labels: callLabels, total: fmtCost(models.reduce((n, x) => n + (x.a.costUsd ?? 0), 0)), format: (v) => fmtN(v),
        series: [{ id: 'in', label: 'Input', values: models.map((x) => x.a.tokensIn ?? 0), color: 'color-mix(in oklab, var(--foreground) 40%, transparent)' }, { id: 'out', label: 'Output', values: models.map((x) => x.a.tokensOut ?? 0), color: 'var(--brand)' }] }) : '',
      models.length ? chartCard({ title: 'Model latency per call', subtitle: 'Time to first token and total', type: 'bar', labels: callLabels, format: fmtMs,
        series: [{ id: 'ttft', label: 'First token', values: models.map((x) => x.a.ttftMs ?? 0), color: '#bf5af2' }, { id: 'dur', label: 'Total', values: models.map((x) => x.r.dur ?? 0), color: 'var(--brand)' }] }) : '')}
    ${chartGrid(
      toolAgg.length ? toolGraph(R.row?.project ?? 'This run', toolAgg, { title: 'Tools this run called', meta: `${tools.length} calls` }) : '',
      tools.length > 2 ? tuff('DotHistogram', { title: 'Tool call durations', subtitle: `${tools.length} calls · flagged above p90`, values: tools.map((r) => r.dur), threshold: pct(0.9, tools.map((r) => r.dur)), thresholdLabel: 'slow', unit: 'calls', bins: 20, format: fmtMs, className: 'max-w-none' }, { block: true, cls: 'tchart' }) : '')}
    ${chartGrid(
      tuff('RadarChart', { title: 'This run against its agent', subtitle: 'Layer scores, 100 is clean · dashed is the agent average', axes: LAYERS.map((l) => `${l.id} ${LAYER_SHORT[l.id] ?? ''}`.trim()), max: 100, series: { id: 'run', label: 'This run', values: mine }, baseline: { label: `${R.row?.project ?? 'Agent'} average`, values: avg }, headline: { value: String(R.row?.score ?? Math.round(mine.reduce((a, b) => a + b, 0) / 8)), caption: 'run score' }, format: (v) => String(Math.round(v)), className: 'max-w-none' }, { block: true, cls: 'tchart' }),
      tuff('TickGauge', { title: 'Run score', subtitle: 'Across the eight layers', value: (R.row?.score ?? 0) / 100, target: avg.reduce((a, b) => a + b, 0) / 800, targetLabel: 'Agent average', caption: `${R.t.stats.toolErrors ?? 0} failed tool calls · ${fmtMs(R.t.stats.durationMs)}`, format: (v) => `${Math.round(v * 100)}`, className: 'max-w-none' }, { block: true, cls: 'tchart' }))}
  </div>`
}

/** RunTrace spans straight from raw events (for views without the run page's records). */
export function spansFromEvents(events, title = 'Run') {
  const res = new Map(events.filter((e) => e.kind === 'tool.result' && e.callId).map((e) => [e.callId, e]))
  const items = []
  let lastModel = null
  for (const e of events) {
    if (e.kind === 'llm.response') { const start = e.ts - (e.durationMs ?? 0); lastModel = `m${e.seq}`; items.push({ id: lastModel, parentId: 'run', name: e.attrs?.model ?? e.name ?? 'model', kind: 'llm', start, end: e.ts, model: e.attrs?.model, tokens: e.attrs?.tokensIn != null ? { input: e.attrs.tokensIn, output: e.attrs.tokensOut ?? 0 } : undefined, costUsd: e.attrs?.costUsd, status: e.status === 'error' ? 'error' : 'ok' }) }
    if (e.kind === 'tool.call') { const r = res.get(e.callId); items.push({ id: `t${e.seq}`, parentId: lastModel ?? 'run', name: e.name ?? 'tool', kind: 'tool', start: e.ts, end: r ? r.ts : e.ts + 1, status: r?.status === 'error' || r?.data?.isError ? 'error' : 'ok' }) }
  }
  if (!items.length) return { spans: [{ id: 'run', name: title, kind: 'agent', startMs: 0, endMs: 1 }], elapsedMs: 1 }
  const t0 = Math.min(...items.map((x) => x.start)), t1 = Math.max(...items.map((x) => x.end))
  return { elapsedMs: Math.max(1, t1 - t0), spans: [{ id: 'run', name: title, kind: 'agent', startMs: 0, endMs: Math.max(1, t1 - t0) }, ...items.map(({ start, end, ...x }) => ({ ...x, startMs: start - t0, endMs: Math.max(start - t0 + 1, end - t0) }))] }
}
