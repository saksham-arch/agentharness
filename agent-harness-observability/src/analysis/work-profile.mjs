import path from 'node:path'
import { hashOf, textOf } from '../schema.mjs'
import { redactText } from '../security/scanner.mjs'

// These classify requests, not a person's skills. Categories deliberately overlap.
const CATEGORIES = [
  ['product', 'Application development', /\b(app|application|frontend|backend|react|django|api|feature|database)\b/i],
  ['design', 'Design and interface work', /\b(ui|ux|design|layout|spacing|cards?|typography|figma|screens?)\b/i],
  ['debug', 'Debugging and validation', /\b(debug|bug|fix|test|testing|verify|verification|audit|review|crash|works?|working)\b/i],
  ['agents', 'Agent tooling and automation', /\b(agent|agents|harness|mcp|plugin|skills?|automation|automations)\b/i],
  ['data', 'Data and research', /\b(data|dataset|research|analysis|analytics|machine learning|model training|notebook|water quality)\b/i],
  ['hardware', 'Hardware and engineering', /\b(pcb|circuit|firmware|hardware|electrical|electronics|battery|manufactur\w*|bom)\b/i],
  ['delivery', 'Delivery and documentation', /\b(deploy|deployment|publish|release|documentation|document|report|presentation|pdf|docx|readme)\b/i],
]
const VALIDATION = /\b(?:npm|pnpm|bun|yarn)\s+(?:run\s+)?(?:test\b|test:|typecheck\b|lint\b)|\bpytest\b|\bnode\s+--test\b|\btsc\s+--noEmit\b|\bplaywright\s+test\b|\bpython\S*\s+-m\s+unittest\b/
const DEPLOYMENT = /\bgit\s+push\b|\bvercel\b|\bnetlify\s+deploy\b|\bfly\s+deploy\b|\brailway\s+up\b/
const COMMAND_TOOL = /(?:^|[._])(?:bash|exec|exec_command|shell|run_command|run_code|local_shell_call)$/i
const DELEGATION = /^(?:Agent|Task|subagent|invoke_subagent|spawn_agent|.*__spawn_agent)$/

function userPrompt(e) {
  let value = e.data?.text ?? ''
  value = value.replace(/<(environment_context|recommended_plugins|skills_instructions|app-context|INSTRUCTIONS|external_codex_apps_open_page)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, '').trim()
  if (/<heartbeat>|^\s*(?:This is an automated|Run the following scheduled)/i.test(value) || /heartbeat|automation/i.test(e.data?.source ?? '')) return { kind: 'automated', text: '' }
  if (/The following is the Codex agent history whose request action you are assessing|This session is being continued from a previous conversation|^\s*(?:<environment_context>|<external_codex_apps_open_page>|# AGENTS\.md|<INSTRUCTIONS>|<system-reminder>|<task-notification>)/i.test(value)) return { kind: 'context', text: '' }
  if (value.includes('## My request for Codex:')) value = value.split('## My request for Codex:').slice(1).join('## My request for Codex:')
  value = value.replace(/<image[^>]*>.*?<\/image>/gs, '').replace(/<image[^>]*\/?>(?:\s*)/g, '').trim()
  return { kind: value ? 'request' : 'context', text: value }
}

export function workProfile(store, diagnose, { source, project, principal, timezone = 'UTC', settings = {} } = {}) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const projectOf = t => t.meta?.project ?? t.cwd ?? 'Unattributed'
  const all = store.listThreads({ limit: Number.MAX_SAFE_INTEGER })
  const threads = all.filter(t => (!source || t.source === source) && (!project || projectOf(t) === project) && (!principal || t.meta?.principal?.id === principal))
  const environments = new Map(), eventTypes = new Map(), models = new Map()
  const scope = { recordedPasses: 0, recordedFailures: 0, completedSessions: 0, environmentTagged: 0 }
  const evidence = {}, projects = new Map(), sources = new Map(), findings = new Map(), activity = new Map(), categories = new Map(CATEGORIES.map(([key, label]) => [key, { key, label, runs: 0 }]))
  const totals = { sessions: threads.length, rootSessions: 0, childSessions: 0, userMessages: 0, delegatedMessages: 0, automatedMessages: 0, contextMessages: 0, requestSessions: 0, toolCalls: 0, toolResults: 0, toolErrors: 0, missingResults: 0, orphanResults: 0, validationCalls: 0, validationPasses: 0, validationRuns: 0, deploymentCalls: 0, delegationCalls: 0, recoveredExactCalls: 0, knownProjects: 0, identifiedPrincipals: 0, usageRuns: 0, contextWindowRuns: 0, tokensIn: 0, tokensOut: 0, estimatedCostUsd: 0, observedEventSpanMs: 0 }
  const addEvidence = (key, t, event, explanation, excerpt) => {
    const list = evidence[key] ??= []
    if (list.length >= 30) return
    list.push({ runId: t.id, title: redactText(t.title), source: t.source, seq: event?.seq ?? null, ts: event?.ts ?? t.updatedAt, kind: event?.kind, name: event?.name, explanation, excerpt: redactText(excerpt ?? textOf(event?.data?.arguments ?? event?.data?.output ?? event?.data?.text, 600)).slice(0, 360) })
  }
  for (const t of threads) {
    const events = store.getEvents(t.id), dx = diagnose(t.id), calls = new Map(events.filter(e => e.kind === 'tool.call' && e.callId).map(e => [e.callId, e]))
    const results = new Map(events.filter(e => e.kind === 'tool.result' && e.callId).map(e => [e.callId, e]))
    const environment = t.meta?.env ?? 'Unspecified'
    environments.set(environment, (environments.get(environment) ?? 0) + 1)
    models.set(t.model ?? 'Unavailable', (models.get(t.model ?? 'Unavailable') ?? 0) + 1)
    if (t.meta?.env) scope.environmentTagged++
    if (t.status === 'completed') scope.completedSessions++
    if (t.meta?.outcome === 'pass') scope.recordedPasses++
    if (t.meta?.outcome === 'fail') scope.recordedFailures++
    const projectKey = projectOf(t)
    const p = projects.get(projectKey) ?? { key: projectKey, label: t.meta?.project ?? (t.cwd ? path.basename(t.cwd) : 'Unattributed'), runs: 0, toolCalls: 0, errors: 0 }
    p.runs++; p.toolCalls += t.stats.toolCalls; p.errors += t.stats.toolErrors; projects.set(projectKey, p)
    sources.set(t.source, (sources.get(t.source) ?? 0) + 1)
    if (t.parentId) totals.childSessions++; else totals.rootSessions++
    if (projectKey !== 'Unattributed') totals.knownProjects++
    if (t.meta?.principal?.id) totals.identifiedPrincipals++
    totals.tokensIn += t.stats.tokensIn; totals.tokensOut += t.stats.tokensOut
    totals.estimatedCostUsd += t.stats.costUsd
    totals.observedEventSpanMs += Math.max(0, t.stats.durationMs)
    if (events.some(e => e.attrs?.contextWindow > 0)) totals.contextWindowRuns++
    if (events.some(e => e.attrs?.tokensIn != null || e.attrs?.tokensOut != null)) totals.usageRuns++
    addEvidence(`project:${projectKey}`, t, events.find(e => e.kind === 'message.user'), 'Grouped by explicit project tag or recorded working directory')
    addEvidence(`source:${t.source}`, t, events[0], 'Imported session source')
    const matched = new Set(), failedKeys = new Map()
    let hasValidation = false, hasRequest = false
    for (const e of events) {
      eventTypes.set(e.kind, (eventTypes.get(e.kind) ?? 0) + 1)
      if (Number.isFinite(e.ts)) { const key = day.format(e.ts); activity.set(key, (activity.get(key) ?? 0) + 1) }
      if (e.kind === 'message.user') {
        const parsed = userPrompt(e)
        if (parsed.kind === 'automated') totals.automatedMessages++
        else if (parsed.kind === 'context') totals.contextMessages++
        else if (t.parentId || /subagent|delegat/i.test(e.data?.source ?? '')) totals.delegatedMessages++
        else {
          const prompt = parsed.text
          totals.userMessages++
          hasRequest = true
          for (const [key, , re] of CATEGORIES) if (!matched.has(key) && re.test(prompt)) {
            const match = re.exec(prompt), start = Math.max(0, match.index - 120)
            matched.add(key); categories.get(key).runs++; addEvidence(`category:${key}`, t, e, `Request matched “${match[0]}” in ${categories.get(key).label.toLowerCase()}; a topic indicator, not a skill assessment`, prompt.slice(start, start + 360))
          }
        }
      }
      if (e.kind === 'tool.call') {
        totals.toolCalls++
        if (!e.callId || !results.has(e.callId)) { totals.missingResults++; addEvidence('coverage:missing', t, e, 'No matching tool result in this imported transcript') }
        const args = textOf(e.data?.arguments)
        if (COMMAND_TOOL.test(e.name ?? '') && VALIDATION.test(args)) {
          totals.validationCalls++; hasValidation = true
          const result = results.get(e.callId)
          if (result?.status === 'ok') totals.validationPasses++
          addEvidence('workflow:validation', t, e, `Validation command pattern; recorded result: ${result?.status ?? 'missing'}. Does not prove the delivered artifact passed all checks`)
        }
        if (COMMAND_TOOL.test(e.name ?? '') && DEPLOYMENT.test(args)) { totals.deploymentCalls++; addEvidence('workflow:delivery', t, e, 'Delivery-related command pattern; verify remote deployment separately') }
        if (e.attrs?.subagent || DELEGATION.test(e.name ?? '')) { totals.delegationCalls++; addEvidence('workflow:delegation', t, e, 'Delegation tool call; nested calls hidden inside wrapper tools may be absent') }
      }
      if (e.kind === 'tool.result') {
        totals.toolResults++
        if (!e.callId || !calls.has(e.callId)) { totals.orphanResults++; addEvidence('coverage:orphan', t, e, 'No matching tool call in this imported transcript') }
        const call = calls.get(e.callId), key = call ? `${call.name}:${hashOf(call.data?.arguments ?? null)}` : null
        if (e.status === 'error') {
          totals.toolErrors++
          addEvidence('workflow:failures', t, e, 'Tool reported an error; this is an agent/tool outcome, not a rating of the uploader')
          if (key) failedKeys.set(key, e)
        } else if (e.status === 'ok' && key && failedKeys.has(key)) {
          totals.recoveredExactCalls++; failedKeys.delete(key)
          addEvidence('workflow:recovery', t, e, 'An identical tool name and argument payload succeeded after an earlier failure in this session')
        }
      }
    }
    if (hasValidation) totals.validationRuns++
    if (hasRequest) totals.requestSessions++
    for (const f of dx?.findings ?? []) {
      const row = findings.get(f.title) ?? { key: f.title, layer: f.layer, runs: 0, severity: f.severity }
      row.runs++; findings.set(f.title, row)
      const first = f.evidence?.[0]
      addEvidence(`finding:${f.title}`, t, events.find(e => e.seq === first?.seq), f.detail)
    }
  }
  totals.toolErrorRate = totals.toolResults ? totals.toolErrors / totals.toolResults : null
  totals.estimatedCostUsd = +totals.estimatedCostUsd.toFixed(2)
  return {
    generatedAt: Date.now(), timezone, filters: { source: source ?? null, project: project ?? null, principal: principal ?? null },
    options: { sources: [...new Set(all.map(t => t.source))].sort(), projects: [...new Set(all.map(projectOf))].sort(), principals: [...new Map(all.filter(t => t.meta?.principal?.id).map(t => [t.meta.principal.id, { id: t.meta.principal.id, name: t.meta.principal.name ?? t.meta.principal.id }])).values()] },
    scope: { ...scope, environments: [...environments].map(([name, sessions]) => ({ name, sessions })), models: [...models].map(([name, sessions]) => ({ name, sessions })), eventTypes: [...eventTypes].map(([kind, count]) => ({ kind, count })), configuredBudgets: Object.entries(settings.budgets ?? {}).filter(([key]) => threads.some(t => (t.meta?.project ?? t.harness) === key)).map(([project, value]) => ({ project, ...value })), providerQuota: null, note: 'Recorded pass/fail labels are explicit run metadata, not independent artifact verification. Completion records are lifecycle signals. Provider subscription limits, remaining quota and human acceptance are unavailable unless separately instrumented.' },
    totals, sources: [...sources].map(([key, runs]) => ({ key, runs })), projects: [...projects.values()].sort((a, b) => b.runs - a.runs),
    categories: [...categories.values()], findings: [...findings.values()].sort((a, b) => b.runs - a.runs),
    activity: [...activity].sort(([a], [b]) => a.localeCompare(b)).map(([date, events]) => ({ date, events })), evidence,
    methodology: [
      'Scope is the selected imported sessions. The uploader is not automatically the author of every message or tool action; principal attribution requires recorded identity.',
      'Work topics use keyword matches in request messages from root or unlinked sessions, once per session per topic. Known continuation summaries, internal reviews, automation prompts and linked subagent messages are excluded and counted separately. Unrecognized wrappers and unlinked delegated work may remain; categories overlap.',
      'Validation and delivery counts are command-pattern indicators with links to evidence. A successful tool result is not proof of product quality, acceptance or deployment.',
      'Activity counts log events in the selected timezone. Session spans include idle time and overlap; they are not hours worked or productivity.',
      'Costs use the application’s approximate price table and can omit usage. They are neither invoices nor a basis for ranking people.',
      'Diagnostics are rule-based hypotheses. Missing declarations, checkpoints or results can reflect incomplete telemetry rather than missing capabilities.',
      'No employability, personality, seniority, comprehension or individual performance score is inferred. Review the artifacts and ask the author to explain their decisions.',
      'The evidence inspector shows up to 30 examples per metric; metric totals use all selected sessions.',
    ],
  }
}
