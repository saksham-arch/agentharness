// Test a tool or skill version against test cases and recorded decision points, side by side with a baseline.
// With ANTHROPIC_API_KEY each case is asked of a model with each definition. Without it, results are static or
// estimated and say so: a test that cannot be run is reported as "unknown", never as a pass.
import { validArgs, failureKind } from '../optimize/chain.mjs'

export const MAX_MODEL_CASES = 12

/** Does `actual` contain every key/value in `expected`? Strings in expected may be /regex/. */
export function argsMatch(expected, actual) {
  if (expected == null) return true
  if (!actual || typeof actual !== 'object') return false
  return Object.entries(expected).every(([k, v]) => {
    const a = actual[k]
    if (typeof v === 'string' && /^\/.+\/[a-z]*$/.test(v)) { const m = v.match(/^\/(.+)\/([a-z]*)$/); try { return new RegExp(m[1], m[2]).test(String(a)) } catch { return false } }
    if (v && typeof v === 'object') return argsMatch(v, a)
    return a === v
  })
}

function toolSpec(asset, def, siblings) {
  if (asset.kind === 'tool') return [{ name: asset.name, description: def.description ?? '', input_schema: def.parameters?.type ? def.parameters : { type: 'object', properties: {} } }]
  const skills = [...siblings.filter((s) => s.kind === 'skill' && s.name !== asset.name), { name: asset.name, def }]
  return [{ name: 'load_skill', description: `Load a skill before doing work it covers. Available skills:\n${skills.map((s) => `- ${s.name}: ${s.def?.description ?? ''}`).join('\n')}`, input_schema: { type: 'object', properties: { name: { type: 'string', enum: skills.map((s) => s.name) } }, required: ['name'] } }]
}

async function ask({ apiKey, model, tools, prompt, context }) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: 500, tools, tool_choice: { type: 'auto' }, ...(context ? { system: context } : {}), messages: [{ role: 'user', content: prompt || 'Continue the task.' }] }),
    signal: AbortSignal.timeout(30000),
  })
  if (!r.ok) throw Object.assign(new Error(`Model call failed: ${r.status} ${(await r.text()).slice(0, 200)}`), { status: 502 })
  const j = await r.json()
  const use = j.content?.find((c) => c.type === 'tool_use')
  return { called: use?.name ?? null, args: use?.input ?? null, text: j.content?.filter((c) => c.type === 'text').map((c) => c.text).join('\n').slice(0, 400) ?? '' }
}

function judge(asset, def, c, out) {
  const expect = c.expect ?? {}
  if (asset.kind === 'skill') {
    const want = expect.skillLoaded ?? asset.name
    const got = out.called === 'load_skill' ? out.args?.name : null
    if (expect.mustNotLoad) return got === asset.name ? { status: 'fail', reason: `Loaded ${asset.name} when it should not have` } : { status: 'pass', reason: got ? `Loaded ${got}` : 'Did not load a skill' }
    return got === want ? { status: 'pass', reason: `Loaded ${got}` } : { status: 'fail', reason: got ? `Loaded ${got} instead of ${want}` : 'Did not load a skill' }
  }
  if (expect.mustNotCall) return out.called === asset.name ? { status: 'fail', reason: `Called ${asset.name} when it should not have` } : { status: 'pass', reason: out.called ? `Called ${out.called}` : 'Did not call a tool' }
  if (out.called !== (expect.tool ?? asset.name)) return { status: 'fail', reason: out.called ? `Called ${out.called}` : 'Did not call the tool' }
  if (!validArgs(def.parameters, out.args)) return { status: 'fail', reason: 'Arguments do not fit the schema' }
  if (!argsMatch(expect.args, out.args)) return { status: 'fail', reason: 'Arguments differ from the expected ones' }
  return { status: 'pass', reason: 'Called with valid arguments' }
}

// Without a model: only what can be decided from the definition itself.
function estimate(asset, def, c, isCandidate, baselineDef) {
  if (c.source === 'recorded' && asset.kind === 'tool') {
    const args = c.args
    if (c.ok) return validArgs(def.parameters, args) ? { status: 'pass', reason: 'Recorded arguments still fit' } : { status: 'fail', reason: 'Recorded arguments would now be rejected' }
    if (!isCandidate) return { status: 'fail', reason: `Recorded failure: ${c.kind ?? 'error'}` }
    const desc = String(def.description ?? ''), changedSchema = JSON.stringify(def.parameters) !== JSON.stringify(baselineDef?.parameters)
    const addressed = (c.kind === 'bad-arguments' && (changedSchema || /number|type|format/i.test(desc))) || (c.kind === 'not-found' && /identifier|exactly as|as returned/i.test(desc)) || (c.kind === 'permission' && /policy|refused|permission/i.test(desc))
    return addressed ? { status: 'likely', reason: `This version documents the cause (${c.kind})` } : { status: 'fail', reason: `Nothing in this version addresses ${c.kind ?? 'the failure'}` }
  }
  if (asset.kind === 'tool' && c.expect?.args && !c.expect?.mustNotCall) return validArgs(def.parameters, c.expect.args) ? { status: 'unknown', reason: 'Expected arguments fit the schema; the choice of tool needs a model' } : { status: 'fail', reason: 'Expected arguments do not fit this schema' }
  return { status: 'unknown', reason: 'Needs a model to run. Set ANTHROPIC_API_KEY on the server.' }
}

/**
 * @param asset registry asset; candidate/baseline are version definitions (baseline may be null for a new asset)
 * @param cases [{ id, title, prompt, context?, expect, source: 'manual' }]
 * @param recorded decision points from chain.decisionPoints: [{ runId, seq, user, args, ok, kind }]
 */
export async function runTests({ asset, candidate, baseline, cases = [], recorded = [], siblings = [], apiKey = null, model = null }) {
  const all = [
    ...cases.map((c) => ({ ...c, source: 'manual' })),
    ...recorded.map((p) => ({ id: `rec:${p.runId}:${p.seq}`, title: asset.kind === 'skill' ? 'Recorded load' : p.ok ? 'Recorded call' : `Recorded failure (${p.kind ?? 'error'})`, prompt: p.user, source: 'recorded', runId: p.runId, seq: p.seq, args: p.args, ok: p.ok, kind: p.kind ?? (p.ok === false ? failureKind(p.output) : null) })),
  ]
  const useModel = !!(apiKey && model)
  const results = []
  let modelCalls = 0
  for (const c of all) {
    const row = { id: c.id, title: c.title, source: c.source, ...(c.runId ? { runId: c.runId, seq: c.seq } : {}) }
    if (useModel && modelCalls < MAX_MODEL_CASES * 2) {
      const [b, k] = await Promise.all([
        baseline ? ask({ apiKey, model, tools: toolSpec(asset, baseline, siblings), prompt: c.prompt, context: c.context }) : null,
        ask({ apiKey, model, tools: toolSpec(asset, candidate, siblings), prompt: c.prompt, context: c.context }),
      ])
      modelCalls += baseline ? 2 : 1
      row.baseline = b ? { ...judge(asset, baseline, c, b), called: b.called, args: b.args } : null
      row.candidate = { ...judge(asset, candidate, c, k), called: k.called, args: k.args }
    } else {
      row.baseline = baseline ? estimate(asset, baseline, c, false, baseline) : null
      row.candidate = estimate(asset, candidate, c, true, baseline)
    }
    results.push(row)
  }
  const count = (side, st) => results.filter((r) => r[side]?.status === st).length
  const summary = { n: results.length, candidate: { pass: count('candidate', 'pass'), likely: count('candidate', 'likely'), fail: count('candidate', 'fail'), unknown: count('candidate', 'unknown') }, baseline: baseline ? { pass: count('baseline', 'pass'), likely: count('baseline', 'likely'), fail: count('baseline', 'fail'), unknown: count('baseline', 'unknown') } : null }
  const score = (s) => s ? s.pass + 0.7 * s.likely : 0
  summary.verdict = !baseline ? (summary.candidate.fail ? 'has-failures' : 'ok') : score(summary.candidate) < score(summary.baseline) ? 'regresses' : score(summary.candidate) > score(summary.baseline) ? 'improves' : 'no-change'
  return {
    mode: useModel ? 'model' : results.some((r) => r.candidate.status !== 'unknown') ? 'estimate' : 'static', model: useModel ? model : null, results, summary,
    note: useModel ? `Asked ${model} at each case with both definitions.` : 'No model configured: recorded calls are checked against the schema and failures are estimated from what the definition documents. Cases marked unknown need ANTHROPIC_API_KEY.',
  }
}
