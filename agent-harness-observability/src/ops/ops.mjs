// Production operations: alert rules → incidents, SLOs with error budgets, and
// release gating from eval suites. All derived from the event store.

import { createHash } from 'node:crypto'
import { pct } from '../analysis/harness.mjs'

const DAY = 86400e3
const dayStart = (ts) => Math.floor(ts / DAY) * DAY

/** A run succeeded when it completed, its grader (if any) passed, and nothing serious was found. */
export function outcomeOf(t, dx) {
  if (t.meta?.outcome === 'pass') return 'succeeded'
  if (t.meta?.outcome === 'fail') return 'failed'
  if (t.status === 'running') return dx?.findings?.some((f) => f.title === 'Stalled or crashed run') ? 'stalled' : 'running'
  if (t.status === 'unknown') return 'unknown'
  if (t.status === 'failed' || t.status === 'aborted') return 'failed'
  if (dx?.rootCause && ['critical', 'high'].includes(dx.rootCause.severity)) return 'failed'
  return 'succeeded'
}

export const DEFAULT_RULES = [
  { id: 'task-failure-rate', name: 'Task failure rate', metric: 'failureRate', threshold: 0.15, minRuns: 3, severity: 'high', unit: 'pct', channels: ['slack:#agent-oncall', 'pagerduty:agents-primary'], desc: 'Share of finished runs that failed, per agent and environment, per day' },
  { id: 'tool-error-rate', name: 'Tool error rate', metric: 'toolErrorRate', threshold: 0.12, minRuns: 2, severity: 'medium', unit: 'pct', channels: ['slack:#agent-oncall'], desc: 'Failed tool calls over all tool calls, per agent and environment, per day' },
  { id: 'p95-duration', name: 'p95 run duration', metric: 'p95DurationMs', threshold: 'slo', minRuns: 4, severity: 'medium', unit: 'ms', channels: ['slack:#agent-oncall'], desc: '95th percentile wall time of finished runs per day, against the agent\'s latency SLO' },
  { id: 'daily-spend', name: 'Daily spend over budget', metric: 'dailyCost', threshold: 'budget', minRuns: 1, severity: 'medium', unit: 'usd', channels: ['email:finops@larkspur.example'], desc: 'Spend per agent per day against monthly budget ÷ 30' },
  { id: 'security-critical', name: 'Critical security finding', metric: 'criticalSecurity', threshold: 0, minRuns: 1, severity: 'critical', unit: 'count', channels: ['pagerduty:security-oncall', 'slack:#sec-alerts'], desc: 'Any secret leak or exfiltration classified critical' },
  { id: 'stuck-runs', name: 'Stuck runs', metric: 'stuckRuns', threshold: 0, minRuns: 1, severity: 'high', unit: 'count', channels: ['pagerduty:agents-primary'], desc: 'Runs still marked running with no events for 30 minutes and no pending approval' },
  { id: 'context-saturation', name: 'Context window saturation', metric: 'contextSaturation', threshold: 0.25, minRuns: 2, severity: 'low', unit: 'pct', channels: ['slack:#agent-platform'], desc: 'Share of runs that used more than 90% of the context window' },
]

const fmtV = (v, unit) => unit === 'pct' ? `${(v * 100).toFixed(1)}%` : unit === 'ms' ? `${(v / 1000).toFixed(0)}s` : unit === 'usd' ? `$${v.toFixed(2)}` : String(v)

/**
 * Evaluate alert rules over daily buckets per (agent, environment).
 * Consecutive breached days form one incident; it is open while the latest day still breaches.
 */
export function evaluateIncidents({ threads, diagnose, events, settings, approvals, now = Date.now(), rules = DEFAULT_RULES }) {
  const buckets = new Map()
  for (const t of threads) {
    const project = t.meta?.project ?? t.harness, env = t.meta?.env ?? 'default'
    const key = `${project}|${env}|${dayStart(t.createdAt)}`
    if (!buckets.has(key)) buckets.set(key, { project, env, day: dayStart(t.createdAt), runs: [] })
    buckets.get(key).runs.push(t)
  }
  const pending = new Set(approvals.filter((a) => a.status === 'pending').map((a) => a.threadId))
  const metrics = (b) => {
    const finished = b.runs.filter((t) => ['completed', 'failed', 'aborted'].includes(t.status))
    const dx = new Map(b.runs.map((t) => [t.id, diagnose(t.id)]))
    const failed = finished.filter((t) => outcomeOf(t, dx.get(t.id)) === 'failed')
    const calls = b.runs.reduce((s, t) => s + t.stats.toolCalls, 0), errs = b.runs.reduce((s, t) => s + t.stats.toolErrors, 0)
    return {
      failureRate: finished.length ? failed.length / finished.length : 0, failedRuns: failed.map((t) => t.id),
      toolErrorRate: calls ? errs / calls : 0, toolErrRuns: b.runs.filter((t) => t.stats.toolErrors).map((t) => t.id),
      p95DurationMs: pct(finished.map((t) => t.stats.durationMs), 0.95) ?? 0,
      dailyCost: b.runs.reduce((s, t) => s + t.stats.costUsd * (t.meta?.weight ?? 1), 0),
      criticalSecurity: b.runs.filter((t) => dx.get(t.id)?.security.some((f) => f.severity === 'critical')).length, secRuns: b.runs.filter((t) => dx.get(t.id)?.security.some((f) => f.severity === 'critical')).map((t) => t.id),
      stuckRuns: b.runs.filter((t) => t.status === 'running' && !pending.has(t.id) && now - (events(t.id).at(-1)?.ts ?? t.updatedAt) > 30 * 60e3).length,
      stuckIds: b.runs.filter((t) => t.status === 'running' && !pending.has(t.id) && now - (events(t.id).at(-1)?.ts ?? t.updatedAt) > 30 * 60e3).map((t) => t.id),
      contextSaturation: b.runs.length ? b.runs.filter((t) => (dx.get(t.id)?.metrics.peakContext ?? 0) > 0.9).length / b.runs.length : 0,
      ctxRuns: b.runs.filter((t) => (dx.get(t.id)?.metrics.peakContext ?? 0) > 0.9).map((t) => t.id),
      n: b.runs.length, finished: finished.length,
    }
  }
  const affectedKey = { failureRate: 'failedRuns', toolErrorRate: 'toolErrRuns', criticalSecurity: 'secRuns', stuckRuns: 'stuckIds', contextSaturation: 'ctxRuns' }
  const series = new Map() // project|env → sorted buckets with metrics
  for (const b of buckets.values()) { const k = `${b.project}|${b.env}`; if (!series.has(k)) series.set(k, []); series.get(k).push({ ...b, m: metrics(b) }) }
  const incidents = []
  const today = dayStart(now)
  for (const [k, list] of series) {
    list.sort((a, b) => a.day - b.day)
    const [project, env] = k.split('|')
    for (const rule of rules) {
      // No budget configured means no budget alert, not an alert against $0.
      const budget = settings.budgets?.[project]?.monthlyUsd
      const threshold = rule.threshold === 'budget' ? (budget ? budget / 30 : null) : rule.threshold === 'slo' ? settings.slos?.[project]?.p95Ms ?? null : rule.threshold
      if (env === 'eval') continue
      if (threshold == null || Number.isNaN(threshold)) continue
      let cur = null
      const flush = () => { if (cur) incidents.push(cur); cur = null }
      for (const b of list) {
        const v = b.m[rule.metric]
        const breached = b.m.n >= rule.minRuns && v > threshold
        if (!breached) { flush(); continue }
        if (!cur) {
          const id = 'inc_' + createHash('sha1').update(`${rule.id}|${k}|${b.day}`).digest('hex').slice(0, 10)
          cur = { id, ruleId: rule.id, rule: rule.name, severity: rule.severity, project, env, threshold, unit: rule.unit, openedAt: Math.min(...b.runs.map((t) => t.createdAt)), lastBreachDay: b.day, peak: v, days: [], runs: new Set(), channels: rule.channels }
        }
        cur.lastBreachDay = b.day
        cur.peak = Math.max(cur.peak, v)
        cur.days.push(b.day)
        for (const id of b.m[affectedKey[rule.metric]] ?? b.runs.map((t) => t.id)) cur.runs.add(id)
      }
      flush()
    }
  }
  const state = settings.incidentState ?? {}
  return incidents.map((inc) => {
    const runs = [...inc.runs]
    const causes = new Map()
    for (const id of runs) { const r = diagnose(id)?.rootCause; if (r) { const key = `${r.layer}|${r.title}`; causes.set(key, (causes.get(key) ?? 0) + 1) } }
    const top = [...causes.entries()].sort((a, b) => b[1] - a[1])[0]
    const s = series.get(`${inc.project}|${inc.env}`)
    const autoOpen = inc.lastBreachDay >= today - DAY
    const st = state[inc.id] ?? {}
    const status = st.status === 'resolved' ? 'resolved' : !autoOpen ? 'resolved' : st.status ?? 'open'
    return {
      ...inc, runs, affected: runs.length,
      title: `${inc.rule} ${inc.unit === 'count' ? 'detected' : `above ${fmtV(inc.threshold, inc.unit)}`} · ${inc.project}`,
      peakText: fmtV(inc.peak, inc.unit), thresholdText: fmtV(inc.threshold, inc.unit),
      suspected: top ? { layer: top[0].split('|')[0], title: top[0].split('|')[1], share: top[1] / Math.max(1, runs.length), runs: top[1] } : null,
      series: s.map((b) => ({ day: b.day, value: b.m[DEFAULT_RULES.find((r) => r.id === inc.ruleId).metric], n: b.m.n })),
      status, autoResolved: !autoOpen && st.status !== 'resolved', resolvedAt: st.resolvedAt ?? (!autoOpen ? inc.lastBreachDay + DAY : null),
      assignee: st.assignee ?? null, ackBy: st.ackBy ?? null, ackAt: st.ackAt ?? null, notes: st.notes ?? [],
      notifications: inc.channels.map((c) => ({ channel: c, at: inc.openedAt, delivered: false, note: 'Not sent: integration not connected' })),
    }
  }).sort((a, b) => (a.status === 'resolved') - (b.status === 'resolved') || ({ critical: 0, high: 1, medium: 2, low: 3 }[a.severity] - { critical: 0, high: 1, medium: 2, low: 3 }[b.severity]) || b.openedAt - a.openedAt)
}

/** SLOs per agent over a window, with remaining error budget. */
export function sloReport({ threads, diagnose, settings, now = Date.now(), days = 14, env = 'production' }) {
  const from = now - days * DAY
  const out = []
  for (const [project, slo] of Object.entries(settings.slos ?? {})) {
    const runs = threads.filter((t) => (t.meta?.project ?? t.harness) === project && (t.meta?.env ?? 'default') === env && t.createdAt >= from && ['completed', 'failed', 'aborted'].includes(t.status))
    if (!runs.length) continue
    const ok = runs.filter((t) => outcomeOf(t, diagnose(t.id)) === 'succeeded')
    const success = ok.length / runs.length
    const allowed = (1 - slo.success) * runs.length
    const failures = runs.length - ok.length
    const p95 = pct(runs.map((t) => t.stats.durationMs), 0.95)
    const costPer = ok.length ? runs.reduce((s, t) => s + t.stats.costUsd, 0) / ok.length : null
    out.push({
      project, env, runs: runs.length, days,
      success: { target: slo.success, actual: success, budgetRemaining: allowed > 0 ? Math.max(-1, 1 - failures / allowed) : (failures ? -1 : 1), met: success >= slo.success },
      latency: { targetMs: slo.p95Ms, actualMs: p95, met: p95 <= slo.p95Ms },
      cost: { target: slo.costPerSuccess, actual: costPer, met: costPer != null && costPer <= slo.costPerSuccess },
    })
  }
  return out
}

// ---------------------------------------------------------------- evals and release gates
export function evalSuites(threads) {
  const suites = new Map()
  const latest=new Map()
  for (const t of threads) {
    const key=JSON.stringify([t.meta?.suite,t.meta?.project,t.meta?.version,t.meta?.task??t.id])
    if(!latest.has(key)||latest.get(key).createdAt<t.createdAt)latest.set(key,t)
  }
  for (const t of latest.values()) {
    const s = t.meta?.suite
    if (!s) continue
    if (!suites.has(s)) suites.set(s, { suite: s, project: t.meta.project, tasks: new Set(), versions: new Map() })
    const S = suites.get(s)
    S.tasks.add(t.meta.task)
    const v = t.meta.version ?? 'unversioned'
    if (!S.versions.has(v)) S.versions.set(v, { version: v, runs: 0, pass: 0, costUsd: 0, durations: [], lastRunAt: 0 })
    const V = S.versions.get(v)
    V.runs++; if (t.meta.outcome === 'pass') V.pass++
    V.costUsd += t.stats.costUsd; V.durations.push(t.stats.durationMs); V.lastRunAt = Math.max(V.lastRunAt, t.createdAt)
  }
  return [...suites.values()].map((S) => ({
    suite: S.suite, project: S.project, tasks: S.tasks.size,
    versions: [...S.versions.values()].map((v) => ({ version: v.version, runs: v.runs, pass: v.pass, passRate: v.runs ? v.pass / v.runs : 0, costUsd: +v.costUsd.toFixed(4), p50Ms: pct(v.durations, 0.5), lastRunAt: v.lastRunAt })).sort((a, b) => a.lastRunAt - b.lastRunAt),
  }))
}

export const GATE = { maxRegressions: 0, maxPassRateDrop: 0.02, maxCostIncrease: 0.2 }

export function compareEval({ threads, diagnose, suite, base, head, gate = GATE }) {
  const pick = (v) => new Map(threads.filter((t) => t.meta?.suite === suite && t.meta?.version === v).sort((a, b) => a.createdAt - b.createdAt).map((t) => [t.meta.task, t]))
  const A = pick(base), B = pick(head)
  const agg = (M) => { const l = [...M.values()]; const pass = l.filter((t) => t.meta.outcome === 'pass').length; return { runs: l.length, pass, passRate: l.length ? pass / l.length : 0, costUsd: l.reduce((s, t) => s + t.stats.costUsd, 0), p50Ms: pct(l.map((t) => t.stats.durationMs), 0.5), toolCalls: l.reduce((s, t) => s + t.stats.toolCalls, 0), toolErrors: l.reduce((s, t) => s + t.stats.toolErrors, 0) } }
  const brief = (t) => t && { id: t.id, outcome: t.meta.outcome, score: t.meta.grader?.score ?? null, reason: t.meta.grader?.reason ?? null, costUsd: t.stats.costUsd, durationMs: t.stats.durationMs, toolCalls: t.stats.toolCalls, root: diagnose(t.id)?.rootCause ? { layer: diagnose(t.id).rootCause.layer, title: diagnose(t.id).rootCause.title, severity: diagnose(t.id).rootCause.severity } : null }
  const tasks = [...new Set([...A.keys(), ...B.keys()])].map((task) => {
    const a = A.get(task), b = B.get(task)
    const change = !a || !b ? 'missing' : a.meta.outcome === 'pass' && b.meta.outcome !== 'pass' ? 'regressed' : a.meta.outcome !== 'pass' && b.meta.outcome === 'pass' ? 'fixed' : b.meta.outcome === 'pass' ? 'pass' : 'fail'
    return { task, title: (b ?? a).meta.taskTitle ?? (b ?? a).title, change, base: brief(a), head: brief(b) }
  }).sort((x, y) => ['regressed', 'fixed', 'fail', 'missing', 'pass'].indexOf(x.change) - ['regressed', 'fixed', 'fail', 'missing', 'pass'].indexOf(y.change))
  const a = agg(A), b = agg(B)
  const regressions = tasks.filter((t) => t.change === 'regressed').length
  const reasons = []
  const pairs=tasks.filter(t=>t.base && t.head).length
  const rows=threads.filter(t=>t.meta?.suite===suite && [base,head].includes(t.meta.version))
  const projects=new Set(rows.map(t=>t.meta.project??''))
  const invalid=[...A.values(),...B.values()].filter(t=>!t.meta.task || !['pass','fail'].includes(t.meta.outcome) || !['completed','failed'].includes(t.status) || (t.meta.outcome==='pass'&&t.status==='failed'))
  if(!base||!head||!suite)reasons.push('Suite and two versions are required')
  if(base===head) reasons.push('Choose two distinct versions')
  if(projects.size>1) reasons.push('Suite spans multiple projects')
  if(!A.size || !B.size) reasons.push('Both versions must have graded runs')
  if(tasks.length>pairs) reasons.push((tasks.length-pairs)+' unpaired task(s)')
  if(invalid.length) reasons.push(invalid.length+' unfinished or invalid result(s)')
  const incomplete=reasons.length>0
  if (regressions > gate.maxRegressions) reasons.push(`${regressions} task${regressions === 1 ? '' : 's'} regressed (allowed ${gate.maxRegressions})`)
  if (a.passRate - b.passRate > gate.maxPassRateDrop) reasons.push(`pass rate fell ${((a.passRate - b.passRate) * 100).toFixed(1)} points (allowed ${(gate.maxPassRateDrop * 100).toFixed(0)})`)
  const costUp = a.costUsd ? (b.costUsd - a.costUsd) / a.costUsd : 0
  if(!a.costUsd && b.costUsd>0)reasons.push('Cost rose from zero or missing baseline cost')
  if (costUp > gate.maxCostIncrease) reasons.push(`cost rose ${(costUp * 100).toFixed(0)}% (allowed ${(gate.maxCostIncrease * 100).toFixed(0)}%)`)
  return { suite, base, head, gate, coverage:{pairs,total:tasks.length,incomplete}, a, b, costChange: costUp, tasks, regressions, fixed: tasks.filter((t) => t.change === 'fixed').length, verdict: { pass: reasons.length === 0, reasons } }
}
