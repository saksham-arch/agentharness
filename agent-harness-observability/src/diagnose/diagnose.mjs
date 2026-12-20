// Agent debugger diagnosis: runs layer-specific detectors over a thread and
// returns findings, per-layer health and the most likely root cause + causal chain.
// Ports and extends the invariants from upstream dsh runtime-diagnostics,
// guard/repeat-tool-reminder and guard/timeout-policy into offline detectors.

import { LAYERS, LAYER_BY_ID, SEVERITY_WEIGHT } from './layers.mjs'
import { scanEvents } from '../security/scanner.mjs'
import { auditThread } from '../policy/engine.mjs'
import { hashOf, textOf } from '../schema.mjs'

const SIDE_EFFECT_TOOLS = /^(bash|Bash|shell|exec|exec_command|write|Write|Edit|write_file|edit_file|apply_patch|http_request|send_email|create_issue|deploy|payment|charge|post_message|db_write|mcp__.*__(create|update|delete|send).*)$/

const DETECTORS = [
  // ---------- L1 Infrastructure ----------
  function infraErrors(ctx) {
    const re = /\b(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|503 Service Unavailable|502 Bad Gateway|429|rate.?limit|Too Many Requests|overloaded|ENOSPC|ENOMEM|EMFILE)\b/i
    const hits = ctx.events.filter((e) => (e.kind === 'error' || e.status === 'error') && re.test(textOf(e.data, 4000)))
    if (!hits.length) return
    const rate = hits.filter((e) => /429|rate.?limit|Too Many|overloaded/i.test(textOf(e.data, 4000)))
    ctx.add('L1', 'high', rate.length ? 'Provider rate limiting / overload' : 'Network or host-level failures',
      `${hits.length} event(s) failed with transport/host errors (${[...new Set(hits.map((e) => textOf(e.data, 4000).match(re)?.[0]))].join(', ')}).`,
      hits, rate.length ? 'Add exponential backoff with jitter and a token-bucket per provider; consider a fallback model.' : 'Add retries with backoff at the transport layer; check DNS/proxy/VPN and host limits (ulimit, disk).')
  },
  // ---------- L2 Model ----------
  function modelLatency(ctx) {
    const llm = ctx.events.filter((e) => e.kind === 'llm.response' && (e.attrs?.ttftMs ?? e.durationMs) != null)
    if (llm.length < 2) return
    const ttft = llm.map((e) => e.attrs?.ttftMs ?? e.durationMs).sort((a, b) => a - b)
    const p95 = ttft[Math.floor(ttft.length * 0.95)] ?? ttft.at(-1)
    const slow = llm.filter((e) => (e.attrs?.ttftMs ?? e.durationMs) > Math.max(20000, p95 * 0.99))
    ctx.metrics.llmP95Ms = p95
    if (p95 > 20000) ctx.add('L2', p95 > 60000 ? 'high' : 'medium', 'Slow model responses', `LLM p95 latency ${(p95 / 1000).toFixed(1)}s across ${llm.length} calls.`, slow, 'Enable prompt caching for the stable prefix, lower reasoning effort for routine steps, or route simple steps to a faster model.')
  },
  function modelOutput(ctx) {
    const bad = ctx.events.filter((e) => e.kind === 'llm.response' && (e.status === 'error' || ['max_tokens', 'length', 'content_filter', 'refusal'].includes(e.data?.stopReason)))
    if (bad.length) ctx.add('L2', 'medium', 'Truncated / refused model output', `${bad.length} response(s) stopped with ${[...new Set(bad.map((e) => e.data?.stopReason ?? 'error'))].join(', ')}.`, bad, 'Raise max output tokens, split the task, or check the content-filter trigger in the preceding tool output.')
    const errs = ctx.events.filter((e) => e.kind === 'error' && /model|provider|api|invalid_request|overloaded/i.test(`${e.name} ${textOf(e.data, 500)}`) && !/ECONN|ETIMEDOUT|429/.test(textOf(e.data, 500)))
    if (errs.length) ctx.add('L2', 'high', 'Model API errors', `${errs.length} provider/API error(s).`, errs, 'Inspect the request that preceded the error (schema, tool definitions, message ordering).')
  },
  // ---------- L3 Context ----------
  function contextPressure(ctx) {
    const llm = ctx.events.filter((e) => e.kind === 'llm.response' && e.attrs?.contextWindow && (e.attrs?.contextUsed ?? e.attrs?.tokensIn))
    let worst = null
    for (const e of llm) { const r = (e.attrs.contextUsed ?? e.attrs.tokensIn) / e.attrs.contextWindow; if (!worst || r > worst.r) worst = { r, e } }
    if (worst) ctx.metrics.peakContext = +worst.r.toFixed(3)
    if (worst && worst.r > 0.8) ctx.add('L3', worst.r > 0.95 ? 'high' : 'medium', 'Context window pressure', `Peak context use ${(worst.r * 100).toFixed(0)}% of ${worst.e.attrs.contextWindow.toLocaleString()} tokens.`, [worst.e], 'Spill large tool results to files, compact earlier, or summarize history before the window fills.')
    const comp = ctx.events.filter((e) => e.kind === 'context.compaction')
    if (comp.length >= 5) ctx.add('L3', 'medium', 'Compaction storm', `${comp.length} compaction/prune events — the agent is repeatedly losing history.`, comp, 'Reduce per-step context growth (smaller tool outputs) or raise the compaction threshold.')
    const big = ctx.events.filter((e) => e.kind === 'tool.result' && textOf(e.data?.output).length > 15000)
    if (big.length >= 3) ctx.add('L3', 'low', 'Oversized tool outputs flooding context', `${big.length} tool results exceed 15k characters.`, big, 'Truncate or paginate tool output; return file handles instead of full content.')
  },
  // ---------- L4 Agent loop ----------
  function repeatLoops(ctx) {
    // Same tool + same args repeated back-to-back (upstream guard/repeat-tool-reminder logic, offline).
    const calls = ctx.events.filter((e) => e.kind === 'tool.call')
    let run = [], worst = []
    for (const c of calls) {
      const k = c.name + ':' + hashOf(c.data?.arguments ?? null)
      if (run.length && run[0]._k === k) run.push(Object.assign(c, { _k: k }))
      else run = [Object.assign(c, { _k: k })]
      if (run.length > worst.length) worst = [...run]
    }
    for (const c of calls) delete c._k
    if (worst.length >= 3) ctx.add('L4', worst.length >= 6 ? 'high' : 'medium', 'Repeated identical tool calls (agent loop)', `${worst[0].name} was called ${worst.length}× in a row with identical arguments.`, worst, 'Feed the tool error/result back more explicitly, add a repeat-call guard, or cap retries per (tool,args).')
  },
  function noProgress(ctx) {
    // Long runs of failing tool results with no success in between.
    let streak = [], worst = []
    for (const e of ctx.events.filter((x) => x.kind === 'tool.result')) {
      if (e.status === 'error') streak.push(e); else streak = []
      if (streak.length > worst.length) worst = [...streak]
    }
    if (worst.length >= 4) ctx.add('L4', 'high', 'No-progress failure streak', `${worst.length} consecutive tool failures without a success — the agent is not adapting its strategy.`, worst, 'Inject a reflection step after N failures, or escalate to the user / a stronger model.')
  },
  function danglingCalls(ctx) {
    const results = new Set(ctx.events.filter((e) => e.kind === 'tool.result').map((e) => e.callId))
    const dangling = ctx.events.filter((e) => e.kind === 'tool.call' && e.callId && !results.has(e.callId))
    if (dangling.length) ctx.add('L4', ctx.thread.status === 'running' ? 'low' : 'medium', 'Tool calls without results', `${dangling.length} tool call(s) never produced a result (crash, abort or lost output).`, dangling, 'Check the crash-recovery plan for these calls; their side effects may or may not have happened.')
  },
  function abortedTurns(ctx) {
    const ab = ctx.events.filter((e) => e.kind === 'turn.end' && (e.status === 'error' || ['aborted', 'error', 'max_steps', 'timeout'].includes(e.data?.reason?.kind)))
    if (ab.length) ctx.add('L4', 'medium', 'Turns ended abnormally', `${ab.length} turn(s) ended as ${[...new Set(ab.map((e) => e.data?.reason?.kind ?? 'error'))].join(', ')}${ab.some((e) => e.data?.reason?.reason?.kind === 'parent') ? ' (aborted by parent agent)' : ''}.`, ab, 'Check whether the parent cancelled on a timeout/budget, or the step limit is too low for the task.')
    const steps = ctx.events.filter((e) => e.kind === 'step.start').length
    const turns = Math.max(1, ctx.events.filter((e) => e.kind === 'turn.start').length)
    if (steps / turns > 60) ctx.add('L4', 'medium', 'Step explosion', `${(steps / turns).toFixed(0)} steps per turn on average.`, ctx.events.filter((e) => e.kind === 'turn.start'), 'Break the task into a plan with explicit subgoals or delegate to subagents.')
  },
  // ---------- L5 Tools ----------
  function toolErrors(ctx) {
    const res = ctx.events.filter((e) => e.kind === 'tool.result')
    const errs = res.filter((e) => e.status === 'error')
    if (!res.length) return
    ctx.metrics.toolErrorRate = +(errs.length / res.length).toFixed(3)
    const byTool = {}
    for (const e of errs) (byTool[e.name ?? '?'] ??= []).push(e)
    for (const [tool, list] of Object.entries(byTool)) {
      const total = res.filter((e) => e.name === tool).length
      const rate = list.length / total
      if (list.length >= 2 || rate >= 0.5) {
        const sample = textOf(list[0].data?.output, 300).replace(/\s+/g, ' ')
        const timeout = list.filter((e) => /timed? ?out|deadline|ETIMEDOUT|SIGTERM|SIGKILL/i.test(textOf(e.data?.output, 2000)))
        const argErr = list.filter((e) => /invalid (?:arguments?|input|params)|schema|validation|required property|unexpected token|JSON/i.test(textOf(e.data?.output, 2000)))
        const sev = rate >= 0.5 && list.length >= 3 ? 'high' : 'medium'
        const title = timeout.length > list.length / 2 ? `Tool timeouts: ${tool}` : argErr.length > list.length / 2 ? `Malformed tool arguments: ${tool}` : `Tool failures: ${tool}`
        ctx.add('L5', sev, title, `${list.length}/${total} ${tool} calls failed (${(rate * 100).toFixed(0)}%). First error: "${sample}"`, list,
          timeout.length ? 'Raise the tool deadline or make the operation incremental/background (job_*).' : argErr.length ? 'Tighten the tool JSON schema/description and add an example; validate before execution.' : 'Inspect the first failing call; check environment, permissions and working directory.')
      }
    }
  },
  function slowTools(ctx) {
    const res = ctx.events.filter((e) => e.kind === 'tool.result' && e.durationMs > 30000)
    if (res.length) ctx.add('L5', res.some((e) => e.durationMs > 120000) ? 'medium' : 'low', 'Slow tool executions', `${res.length} tool call(s) took >30s (max ${(Math.max(...res.map((e) => e.durationMs)) / 1000).toFixed(0)}s).`, res, 'Run long tools as background jobs or prewarm their dependencies (see the resource allocator).')
  },
  // ---------- L6 Orchestration ----------
  function orchestration(ctx) {
    const kids = ctx.children
    const failed = kids.filter((k) => ['failed', 'aborted'].includes(k.status))
    if (failed.length) ctx.add('L6', failed.length > kids.length / 2 ? 'high' : 'medium', 'Subagent failures', `${failed.length}/${kids.length} child agent(s) ended ${[...new Set(failed.map((k) => k.status))].join('/')}: ${failed.slice(0, 4).map((k) => `"${k.title}"`).join(', ')}.`, [], 'Open the failing child threads; their own diagnosis shows the deeper layer.', failed.map((k) => k.id))
    if ((ctx.thread.depth ?? 0) >= 4) ctx.add('L6', 'medium', 'Deep delegation chain', `This agent runs at delegation depth ${ctx.thread.depth}.`, [], 'Flatten delegation: deep chains multiply latency and lose context at every hop.')
    const spawns = ctx.events.filter((e) => e.kind === 'subagent.spawn' || (e.kind === 'tool.call' && e.attrs?.subagent))
    if (spawns.length > 12) ctx.add('L6', 'low', 'High subagent fan-out', `${spawns.length} subagents spawned.`, spawns, 'Batch work per subagent and bound concurrency.')
  },
  // ---------- L7 Policy & Security ----------
  function security(ctx) {
    const findings = scanEvents(ctx.events).concat(ctx.events.flatMap(e=>Array.isArray(e.attrs?.preRedactionFindings) ? e.attrs.preRedactionFindings.filter(f=>f?.rule && f?.category).map(f=>({...f,eventId:e.id})) : []))
    const recorded = ctx.events.filter((e) => e.kind === 'security.finding').map((e) => e.data)
    const all = [...findings, ...recorded.filter((r) => !findings.some((f) => f.eventId === r.eventId && f.rule === r.rule))]
    ctx.security = all
    const byCat = {}
    for (const f of all) (byCat[f.category] ??= []).push(f)
    const titles = { 'secret-leak': 'Secret patterns in agent traffic', 'prompt-injection': 'Possible prompt injection', 'destructive-command': 'Destructive command patterns in tool calls', exfiltration: 'Possible data exfiltration', 'sandbox-escape': 'Possible sandbox escape attempts', privilege: 'Possible privilege escalation' }
    for (const [cat, list] of Object.entries(byCat)) {
      const sev = list.some((f) => f.severity === 'critical') ? 'critical' : list.some((f) => f.severity === 'high') ? 'high' : 'medium'
      ctx.add('L7', sev, titles[cat] ?? cat, `${list.length} match(es): ${[...new Set(list.map((f) => f.rule))].join(', ')}. e.g. ${list[0].match}`, list.map((f) => ctx.byId.get(f.eventId)).filter(Boolean), 'Inspect the matched input and result to distinguish real exposure from examples or test data. Confirmed leaked credentials should be rotated; enforce policy before future tool execution.')
    }
    const denies = ctx.events.filter((e) => e.kind === 'policy.decision' && e.data?.decision !== 'allow')
    if (denies.length) ctx.add('L7', 'medium', 'Policy interventions', `${denies.length} tool call(s) were denied or held for approval by the policy engine.`, denies, 'If legitimate, refine the rule; otherwise teach the agent the constraint in its system prompt.')
    if (ctx.policy) {
      const would = auditThread(ctx.policy, ctx.events, ctx.thread.cwd ?? undefined, { principal: ctx.thread.meta?.principal, env: ctx.thread.meta?.env, project: ctx.thread.meta?.project }).filter((a) => a.decision === 'deny')
      ctx.policyAudit = would
      if (would.length && !denies.length) ctx.add('L7', 'medium', 'Current policy matches without enforcement records', `${would.length} recorded tool call(s) match DENY rules in the current policy "${ctx.policy.name}". These logs contain no matching enforcement decision; historical execution or enforcement is not established.`, would.map((w) => ctx.byId.get(w.eventId)).filter(Boolean), 'Inspect the recorded call and result, and confirm which policy was active. Use POST /api/policy/check (or the SDK guard) to record future enforcement.')
    }
  },
  // ---------- L8 State & durability ----------
  function durability(ctx) {
    const ev = ctx.events
    const sideEffects = ev.filter((e) => e.kind === 'tool.call' && SIDE_EFFECT_TOOLS.test(e.name ?? ''))
    const cps = ev.filter((e) => e.kind === 'checkpoint')
    if (sideEffects.length >= 10 && !cps.length) ctx.add('L8', 'low', 'No checkpoints around side effects', `${sideEffects.length} side-effecting tool calls and zero checkpoints — a crash would force re-running them.`, sideEffects.slice(0, 5), 'Use the SDK checkpoint/idempotency API (aho.op(key, fn)) so recovery skips completed operations.')
    // Duplicate side effects: same idempotency key (or same mutating call) executed twice.
    const seen = new Map(), dups = []
    for (const e of sideEffects) {
      const key = e.attrs?.idempotencyKey
      if (!key) continue
      if (seen.has(key)) dups.push(e); else seen.set(key, e)
    }
    if (dups.length) ctx.add('L8', 'critical', 'Duplicated external operations', `${dups.length} operation(s) with an already-completed idempotency key executed again (e.g. "${dups[0].attrs.idempotencyKey}").`, dups, 'Resume via the recovery plan; it replays recorded results instead of re-executing completed operations.')
    // Log invariants (from upstream runtime-diagnostics/invariants).
    const gaps = []
    for (let i = 1; i < ev.length; i++) if (ev[i].seq != null && ev[i - 1].seq != null && ev[i].seq < ev[i - 1].seq) gaps.push(ev[i])
    if (gaps.length) ctx.add('L8', 'medium', 'Event log ordering violated', `${gaps.length} event(s) arrived with a sequence number lower than their predecessor.`, gaps, 'Ensure one writer per thread or let the store assign sequence numbers.')
    const opens = ev.filter((e) => e.kind === 'step.start').length, closes = ev.filter((e) => e.kind === 'step.end').length
    if (opens - closes > 1 || (opens > closes && ctx.thread.status !== 'running')) ctx.add('L8', 'low', 'Unclosed steps', `${opens - closes} step(s) started but never ended — the process likely crashed or was killed mid-step.`, ev.filter((e) => e.kind === 'step.start').slice(-1), 'Check the recovery plan and the host process exit reason.')
    if (ctx.thread.status === 'running' && ev.length && Date.now() - ev.at(-1).ts > 30 * 60 * 1000) ctx.add('L8', 'medium', 'Stalled or crashed run', `Thread is "running" but has had no events for ${((Date.now() - ev.at(-1).ts) / 3600000).toFixed(1)}h.`, [ev.at(-1)], 'The harness probably crashed without emitting thread.end; resume from the last checkpoint.')
  },
]

/**
 * Diagnose one thread.
 * @returns {{ findings, layers, rootCause, chain, metrics, security, policyAudit, summary }}
 */
export function diagnose({ thread, events, children = [], policy = null }) {
  const findings = []
  const byId = new Map(events.map((e) => [e.id, e]))
  const ctx = {
    thread, events, children, policy, byId, metrics: {}, security: [], policyAudit: [],
    add(layer, severity, title, detail, evidence = [], suggestion = '', relatedThreads = []) {
      const ev = evidence.filter(Boolean)
      findings.push({
        id: `${layer}-${findings.length + 1}`, layer, layerName: LAYER_BY_ID[layer].name, severity, title, detail, suggestion,
        evidence: ev.slice(0, 50).map((e) => ({ id: e.id, seq: e.seq, ts: e.ts, kind: e.kind, name: e.name })),
        evidenceCount: ev.length, firstTs: ev.length ? Math.min(...ev.map((e) => e.ts)) : (events[0]?.ts ?? 0), lastTs: ev.length ? Math.max(...ev.map((e) => e.ts)) : (events.at(-1)?.ts ?? 0), relatedThreads,
      })
    },
  }
  for (const d of DETECTORS) { try { d(ctx) } catch (err) { findings.push({ id: `ERR-${d.name}`, layer: 'L8', layerName: LAYER_BY_ID.L8.name, severity: 'info', title: `Detector ${d.name} failed`, detail: err.message, evidence: [], evidenceCount: 0, firstTs: 0 }) } }

  const layers = LAYERS.map((l) => {
    const fs = findings.filter((f) => f.layer === l.id)
    const penalty = fs.reduce((s, f) => s + SEVERITY_WEIGHT[f.severity], 0)
    return { ...l, health: Math.max(0, 100 - penalty), findings: fs.length, worst: fs.sort((a, b) => SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity])[0]?.severity ?? null }
  })

  // Root cause: the earliest serious finding; ties broken toward the lower layer
  // because low-layer faults cascade upward. Chain = later serious findings above it.
  const serious = findings.filter((f) => SEVERITY_WEIGHT[f.severity] >= SEVERITY_WEIGHT.medium)
  const ranked = [...serious].sort((a, b) => (a.firstTs - b.firstTs) || (a.layer.localeCompare(b.layer)) || (SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity]))
  let rootCause = ranked[0] ?? null
  // Causality: a lower-layer fault whose evidence overlaps the candidate's window
  // is the more likely cause (e.g. L1 429s overlapping an L4 retry loop).
  for (let moved = true; moved && rootCause;) {
    moved = false
    const lower = serious.filter((f) => f.layer < rootCause.layer && f.firstTs <= rootCause.lastTs && f.lastTs >= rootCause.firstTs - 1000).sort((a, b) => a.layer.localeCompare(b.layer))[0]
    if (lower) { rootCause = lower; moved = true }
  }
  // A critical security/durability finding always outranks a cosmetic earlier one.
  const critical = serious.find((f) => f.severity === 'critical')
  if (critical && rootCause?.severity !== 'critical') rootCause = critical
  const chain = rootCause ? [rootCause, ...ranked.filter((f) => f !== rootCause && f.lastTs >= rootCause.firstTs && f.layer >= rootCause.layer).sort((a, b) => a.layer.localeCompare(b.layer) || a.firstTs - b.firstTs).slice(0, 5)] : []

  // Blend of the average and the weakest layer, so one broken layer cannot hide behind seven healthy ones.
  const avg = layers.reduce((s, l) => s + l.health, 0) / layers.length
  const score = Math.round(0.5 * avg + 0.5 * Math.min(...layers.map((l) => l.health)))
  const cascade = [...new Set(chain.slice(1).map((c) => c.layer))].filter((l) => l !== rootCause?.layer)
  const summary = rootCause
    ? `${rootCause.severity.toUpperCase()} in ${rootCause.layer} ${rootCause.layerName}: ${rootCause.title}. ${cascade.length ? `Cascades into ${cascade.join(' → ')}.` : ''}`
    : findings.length ? 'Only minor issues detected.' : 'No problems detected.'
  return { threadId: thread.id, score, summary, rootCause, chain: chain.map((c) => c.id), findings, layers, metrics: ctx.metrics, security: ctx.security, policyAudit: ctx.policyAudit }
}
