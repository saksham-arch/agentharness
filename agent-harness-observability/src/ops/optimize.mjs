// Cost optimization lab: re-price recorded runs under "what if" scenarios and
// generate ranked recommendations with estimated monthly savings.
// Prices are list prices in USD per million tokens — demo values, not live quotes.

import { harnessProfile } from '../analysis/harness.mjs'

export const PRICES = {
  'deepseek-chat': { provider: 'DeepSeek', in: 0.27, out: 1.1, cache: 0.07, window: 128000 },
  'deepseek-reasoner': { provider: 'DeepSeek', in: 0.55, out: 2.19, cache: 0.14, window: 128000 },
  'claude-haiku-5-5': { provider: 'Anthropic', in: 0.8, out: 4, cache: 0.08, window: 200000 },
  'claude-sonnet-5-5': { provider: 'Anthropic', in: 3, out: 15, cache: 0.3, window: 200000 },
  'claude-opus-5-5': { provider: 'Anthropic', in: 15, out: 75, cache: 1.5, window: 200000 },
  'gpt-5.6-sol': { provider: 'OpenAI', in: 1.25, out: 10, cache: 0.125, window: 272000 },
}
const DEFAULT_PRICE = { provider: 'Unknown', in: 1, out: 4, cache: 0.25, window: 128000 }
export const priceOf = (m) => PRICES[m] ?? DEFAULT_PRICE
export const tokensOfText = (s) => Math.ceil(String(s ?? '').length / 4)

/** Token profile of one run, from its recorded model calls. */
export function runProfile(thread, events) {
  const llm = events.filter((e) => e.kind === 'llm.response' && (e.attrs?.tokensIn || e.attrs?.tokensOut))
  const results = events.filter((e) => e.kind === 'tool.result')
  const calls = llm.map((e, i) => {
    // Context added after this call by tool results (what an output cap would trim).
    return { ts: e.ts, in: e.attrs.tokensIn ?? 0, out: e.attrs.tokensOut ?? 0, cached: e.attrs.cacheRead ?? 0, model: e.attrs.model ?? thread.model, i }
  })
  return { calls, results, model: thread.model }
}

function costOf(calls, { model, cacheHitRate, promptDelta = 0, trimByCall = [] }) {
  let total = 0
  calls.forEach((c, k) => {
    const p = priceOf(model ?? c.model)
    const input = Math.max(0, c.in + promptDelta - (trimByCall[k] ?? 0))
    const cached = cacheHitRate != null ? input * cacheHitRate : Math.min(input, c.cached)
    total += ((input - cached) * p.in + cached * p.cache + c.out * p.out) / 1e6
  })
  return total
}

/**
 * Simulate a scenario over a set of runs.
 * scenario: { model?, cacheHitRate?, promptDeltaTokens?, dropUnusedTools?, outputCapChars?, removeRetries? }
 */
export function simulate({ runs, events, scenario = {}, monthlyFactor = 30 / 14 }) {
  let base = 0, next = 0
  const perRun = []
  let tokensBase = 0, tokensNext = 0
  for (const t of runs) {
    const ev = events(t.id)
    const { calls, results } = runProfile(t, ev)
    if (!calls.length) continue
    const b = costOf(calls, {})
    let promptDelta = scenario.promptDeltaTokens ?? 0
    let unused = 0
    if (scenario.dropUnusedTools) {
      const h = harnessProfile(t, ev, [])
      for (const n of h.unusedTools) {
        const d = h.declaredTools.find((x) => x.name === n)
        const decl = h.declarations[n]
        unused += d ? tokensOfText(d.description) + tokensOfText(JSON.stringify(d.parameters ?? {})) : decl ? tokensOfText(decl.doc + decl.args + decl.output) : 0
      }
      promptDelta -= unused
    }
    // Capping a tool output shrinks the prompt of every later model call in the run.
    const trimByCall = calls.map(() => 0)
    if (scenario.outputCapChars) {
      for (const r of results) {
        const extra = Math.max(0, String(typeof r.data?.output === 'string' ? r.data.output : JSON.stringify(r.data?.output ?? '')).length - scenario.outputCapChars)
        if (!extra) continue
        calls.forEach((c, k) => { if (c.ts > r.ts) trimByCall[k] += Math.ceil(extra / 4) })
      }
    }
    let callsUsed = calls
    if (scenario.removeRetries) {
      // Drop the model calls that only re-issued an identical failing tool call.
      const seen = new Set(), retryTs = []
      for (const e of ev) if (e.kind === 'tool.call') { const k = `${e.name}:${JSON.stringify(e.data?.arguments)}`; if (seen.has(k)) retryTs.push(e.ts); seen.add(k) }
      callsUsed = calls.filter((c) => !retryTs.some((ts) => ts >= c.ts && ts - c.ts < 5000))
    }
    const n = costOf(callsUsed, { model: scenario.model, cacheHitRate: scenario.cacheHitRate, promptDelta, trimByCall: callsUsed.map((c) => trimByCall[c.i]) })
    const w = t.meta?.weight ?? 1
    base += b * w; next += n * w
    tokensBase += calls.reduce((s, c) => s + c.in + c.out, 0)
    tokensNext += callsUsed.reduce((s, c) => s + Math.max(0, c.in + promptDelta - trimByCall[c.i]) + c.out, 0)
    perRun.push({ id: t.id, title: t.title, project: t.meta?.project, model: t.model, calls: calls.length, base: +b.toFixed(5), next: +n.toFixed(5), unusedTokens: unused, weight: w })
  }
  const target = scenario.model ? priceOf(scenario.model) : null
  const warnings = []
  if (target) {
    const maxCtx = Math.max(0, ...runs.flatMap((t) => runProfile(t, events(t.id)).calls.map((c) => c.in + (scenario.promptDeltaTokens ?? 0))))
    if (maxCtx > target.window) warnings.push(`Some runs used ${maxCtx.toLocaleString('en-US')} prompt tokens, more than ${scenario.model}'s ${target.window.toLocaleString('en-US')} window`)
    warnings.push('Quality is not simulated. Validate a model change with an eval suite before rolling it out')
  }
  if (scenario.outputCapChars && scenario.outputCapChars < 2000) warnings.push('A cap below 2,000 characters often hides the error text the agent needs to recover')
  return {
    runs: perRun.length, represents: perRun.reduce((s, r) => s + r.weight, 0), baseUsd: +base.toFixed(4), nextUsd: +next.toFixed(4), savingUsd: +(base - next).toFixed(4), savingPct: base ? (base - next) / base : 0,
    tokensBase, tokensNext, monthlyBaseUsd: +(base * monthlyFactor).toFixed(2), monthlyNextUsd: +(next * monthlyFactor).toFixed(2),
    perRun: perRun.sort((a, b) => (b.base - b.next) - (a.base - a.next)).slice(0, 25), warnings, scenario,
  }
}

/** Data-driven recommendations, ranked by estimated monthly savings. */
export function recommendations({ threads, events, diagnose, monthlyFactor = 30 / 14 }) {
  const byProject = new Map()
  for (const t of threads) { const p = t.meta?.project ?? t.harness; if (!byProject.has(p)) byProject.set(p, []); byProject.get(p).push(t) }
  const recs = []
  for (const [project, runs] of byProject) {
    const sample = runs.filter((t) => t.status !== 'running')
    if (!sample.length) continue
    const sim = (scenario) => simulate({ runs: sample, events, scenario, monthlyFactor })
    const model = sample[0].model
    // 1. Unused tool declarations
    const unusedSim = sim({ dropUnusedTools: true })
    const unusedNames = new Set(sample.slice(0, 20).flatMap((t) => harnessProfile(t, events(t.id), []).unusedTools))
    if (unusedNames.size && unusedSim.savingUsd > 0) recs.push({ id: `${project}:unused`, project, kind: 'prompt', title: `Stop declaring ${unusedNames.size} tools ${project} never calls`, detail: `${[...unusedNames].slice(0, 6).join(', ')}${unusedNames.size > 6 ? '…' : ''} are sent on every model call but were not used in ${sample.length} runs`, monthlyUsd: +(unusedSim.monthlyBaseUsd - unusedSim.monthlyNextUsd).toFixed(2), effort: 'Low', risk: 'Low', scenario: { dropUnusedTools: true }, evidence: { runs: sample.length } })
    // 2. Prompt caching
    const prof = sample.flatMap((t) => runProfile(t, events(t.id)).calls)
    const inTok = prof.reduce((s, c) => s + c.in, 0), cached = prof.reduce((s, c) => s + c.cached, 0)
    const hit = inTok ? cached / inTok : 0
    if (inTok && hit < 0.5) {
      const s = sim({ cacheHitRate: 0.7 })
      if (s.savingUsd > 0) recs.push({ id: `${project}:cache`, project, kind: 'caching', title: `Raise ${project}'s prompt cache hit rate from ${(hit * 100).toFixed(0)}% to 70%`, detail: 'Keep the system prompt and tool declarations byte-stable at the start of the request and mark them cacheable', monthlyUsd: +(s.monthlyBaseUsd - s.monthlyNextUsd).toFixed(2), effort: 'Low', risk: 'Low', scenario: { cacheHitRate: 0.7 }, evidence: { cacheHit: hit } })
    }
    // 3. Oversized tool outputs
    const big = sample.flatMap((t) => events(t.id).filter((e) => e.kind === 'tool.result' && String(typeof e.data?.output === 'string' ? e.data.output : JSON.stringify(e.data?.output ?? '')).length > 6000))
    if (big.length >= 3) {
      const s = sim({ outputCapChars: 4000 })
      const tools = [...new Set(big.map((e) => e.name))]
      if (s.savingUsd > 0) recs.push({ id: `${project}:cap`, project, kind: 'context', title: `Cap ${tools.slice(0, 3).join(', ')} output at 4,000 characters`, detail: `${big.length} tool results over 6,000 characters stay in context for every later step. Return a summary or a file handle instead`, monthlyUsd: +(s.monthlyBaseUsd - s.monthlyNextUsd).toFixed(2), effort: 'Medium', risk: 'Medium', scenario: { outputCapChars: 4000 }, evidence: { results: big.length, tools } })
    }
    // 4. Cheaper model where outputs are short
    const avgOut = prof.length ? prof.reduce((s, c) => s + c.out, 0) / prof.length : 0
    const cheaper = { 'claude-opus-5-5': 'claude-sonnet-5-5', 'claude-sonnet-5-5': 'claude-haiku-5-5', 'deepseek-reasoner': 'deepseek-chat', 'gpt-5.6-sol': 'deepseek-chat' }[model]
    if (cheaper && avgOut < 700) {
      const s = sim({ model: cheaper })
      if (s.savingUsd > 0) recs.push({ id: `${project}:model`, project, kind: 'model', title: `Try ${cheaper} for ${project}`, detail: `Model calls average ${Math.round(avgOut)} output tokens on ${model}. Run the eval suite on ${cheaper} before switching`, monthlyUsd: +(s.monthlyBaseUsd - s.monthlyNextUsd).toFixed(2), effort: 'Low', risk: 'High', scenario: { model: cheaper }, evidence: { avgOut } })
    }
    // 5. Retry loops
    const retry = sim({ removeRetries: true })
    if (retry.savingUsd > 0.001) {
      const flaky = sample.map((t) => diagnose(t.id)).flatMap((d) => d.findings.filter((f) => f.layer === 'L4' && /Repeated|No-progress/.test(f.title)))
      if (flaky.length) recs.push({ id: `${project}:retries`, project, kind: 'reliability', title: `Stop ${project} retrying identical failing calls`, detail: `${flaky.length} runs looped on the same tool call. A repeat-call guard with backoff removes those model calls`, monthlyUsd: +(retry.monthlyBaseUsd - retry.monthlyNextUsd).toFixed(2), effort: 'Medium', risk: 'Low', scenario: { removeRetries: true }, evidence: { runs: flaky.length } })
    }
  }
  return recs.filter((r) => r.monthlyUsd > 0).sort((a, b) => b.monthlyUsd - a.monthlyUsd)
}
