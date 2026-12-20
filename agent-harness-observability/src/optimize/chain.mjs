// Chain optimizer: finds problems in everything the model is given — tool names,
// tool descriptions, parameter schemas, the toolset as a whole and the system prompt —
// using both static lint rules and evidence from recorded runs, then proposes concrete
// candidates and verifies them on decision points replayed from those runs.
//
// Verification follows the lesson from reflective prompt optimizers (GEPA): improvements
// on the examples used to build a candidate can hide regressions, so every candidate is
// scored on a held-out split and can only be applied when the held-out score does not drop.

import { createHash } from 'node:crypto'
import { parseDeclarations } from '../analysis/harness.mjs'
import { priceOf, tokensOfText } from '../ops/optimize.mjs'

const GENERIC_NAMES = /^(run|do|exec|execute|call|tool|action|process|handle|query|get|data|api|helper|util|misc|task)$/i
const STOP = new Set('a an the to of and or for in on with by is are be this that it its from as at use used using when if then not can will your you'.split(' '))
const parse = (a) => { if (typeof a === 'string') { try { return JSON.parse(a) } catch { return a } } return a }
const words = (s) => new Set(String(s ?? '').toLowerCase().replace(/[^a-z0-9_ ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w)))
const jaccard = (a, b) => { const x = words(a), y = words(b); if (!x.size || !y.size) return 0; let i = 0; for (const w of x) if (y.has(w)) i++; return i / (x.size + y.size - i) }
const hash = (s) => createHash('sha1').update(String(s)).digest('hex').slice(0, 10)

/** Classify a failed tool result by what an agent would have to change to avoid it. */
export function failureKind(output) {
  const s = String(typeof output === 'string' ? output : JSON.stringify(output ?? '')).slice(0, 800)
  if (/invalid|validation|required|schema|must be|expected .* got|unexpected (?:token|type)|is not of type|parameter|argument/i.test(s)) return 'bad-arguments'
  if (/not found|no such file|ENOENT|does not exist|unknown (?:id|order|path)|404/i.test(s)) return 'not-found'
  if (/permission|denied|EACCES|not allowed|forbidden|blocked by policy|403/i.test(s)) return 'permission'
  if (/timed? ?out|deadline|SIGTERM|ETIMEDOUT/i.test(s)) return 'timeout'
  if (/429|rate.?limit|too many requests|overloaded|5\d\d|ECONNRESET|ECONNREFUSED/i.test(s)) return 'upstream'
  if (/exit code [1-9]|exited with|command failed|traceback|error:/i.test(s)) return 'command-failed'
  return 'other'
}
export const KIND_LABEL = { 'bad-arguments': 'Bad arguments', 'not-found': 'Not found', permission: 'Permission', timeout: 'Timeout', upstream: 'Upstream error', 'command-failed': 'Command failed', other: 'Other' }

/** The definitions the model was given for a set of runs (latest header wins). */
export function chainDefinition(runs, eventsOf) {
  let header = null
  for (const t of [...runs].sort((a, b) => b.createdAt - a.createdAt)) {
    header = eventsOf(t.id).find((e) => e.kind === 'llm.request' && (e.data?.system || e.data?.tools?.length))
    if (header) break
  }
  const system = header?.data?.system ?? ''
  const decls = parseDeclarations(system)
  const tools = new Map()
  for (const d of header?.data?.tools ?? []) tools.set(d.name, { name: d.name, description: d.description ?? '', parameters: d.parameters ?? { type: 'object', properties: {} }, source: 'json-schema' })
  for (const [n, d] of Object.entries(decls)) if (!tools.has(n)) tools.set(n, { name: n, description: d.doc ?? '', parameters: tsToSchema(d.args), source: 'typescript', ts: d })
  return { system, tools: [...tools.values()], model: header?.attrs?.model ?? runs[0]?.model ?? null }
}

/** Rough TypeScript object type → JSON schema, enough to reason about parameters. */
function tsToSchema(ts = '') {
  const props = {}, required = []
  let doc = ''
  for (const line of String(ts).split('\n')) {
    const d = line.match(/\/\*\*\s*(.*?)\s*\*\//); if (d) { doc = d[1]; continue }
    const m = line.match(/^\s*([\w-]+)(\?)?:\s*([^;]+);?/)
    if (!m) continue
    const t = m[3].trim()
    props[m[1]] = { type: /number/.test(t) ? 'number' : /boolean/.test(t) ? 'boolean' : /\[\]|Array/.test(t) ? 'array' : /\{/.test(t) ? 'object' : 'string', ...(doc ? { description: doc } : {}) }
    if (!m[2]) required.push(m[1])
    doc = ''
  }
  return { type: 'object', properties: props, ...(required.length ? { required } : {}) }
}

/** Observed usage per tool: calls, failures by kind, argument keys and values, confusions. */
export function chainUsage(runs, eventsOf) {
  const usage = new Map()
  const get = (n) => usage.get(n) ?? usage.set(n, { name: n, calls: 0, errors: 0, kinds: {}, args: {}, examples: [], retries: 0, substitutes: {}, runs: new Set(), firstFail: 0, firsts: 0 }).get(n)
  for (const t of runs) {
    const ev = eventsOf(t.id)
    const res = new Map(ev.filter((e) => e.kind === 'tool.result' && e.callId).map((e) => [e.callId, e]))
    const calls = ev.filter((e) => e.kind === 'tool.call')
    const seen = new Set()
    calls.forEach((c, i) => {
      const u = get(c.name)
      u.calls++; u.runs.add(t.id)
      const a = parse(c.data?.arguments)
      const r = res.get(c.callId)
      if (a && typeof a === 'object' && !Array.isArray(a)) for (const [k, v] of Object.entries(a)) {
        const s = (u.args[k] ??= { count: 0, values: new Map(), okValues: new Map(), types: new Set() })
        s.count++; s.types.add(Array.isArray(v) ? 'array' : typeof v)
        if (typeof v === 'string' && v.length <= 40 && s.values.size < 40) s.values.set(v, (s.values.get(v) ?? 0) + 1)
        if (r?.status !== 'error' && (typeof v === 'string' ? v.length <= 40 : typeof v === 'number') && s.okValues.size < 40) s.okValues.set(v, (s.okValues.get(v) ?? 0) + 1)
      }
      const first = !seen.has(c.name); seen.add(c.name)
      if (first) u.firsts++
      if (r?.status === 'error') {
        const k = failureKind(r.data?.output)
        u.errors++; u.kinds[k] = (u.kinds[k] ?? 0) + 1
        if (first) u.firstFail++
        if (u.examples.length < 8) u.examples.push({ runId: t.id, seq: c.seq, kind: k, args: a, output: String(typeof r.data?.output === 'string' ? r.data.output : JSON.stringify(r.data?.output ?? '')).slice(0, 300), fixedBy: null })
        const next = calls[i + 1]
        if (next) {
          const nr = res.get(next.callId)
          if (next.name === c.name) { u.retries++; if (nr?.status !== 'error' && u.examples.at(-1)?.seq === c.seq) u.examples.at(-1).fixedBy = parse(next.data?.arguments) }
          else {
            // A different tool fed the same value right after a failure is the model correcting a wrong choice.
            const na = parse(next.data?.arguments)
            const vals = (o) => (o && typeof o === 'object' ? Object.values(o).filter((v) => typeof v === 'string' && v.length >= 3) : [])
            if (vals(a).some((v) => vals(na).includes(v))) u.substitutes[next.name] = (u.substitutes[next.name] ?? 0) + 1
          }
        }
      }
    })
  }
  for (const u of usage.values()) u.runs = u.runs.size
  return usage
}

function finding(target, rule, severity, title, detail, evidence = {}, fix = null, impact = {}) {
  return { id: `${target.kind}:${target.name ?? 'prompt'}:${rule}`, target, rule, severity, title, detail, evidence, fix, impact }
}

/** Build a deterministic improved description from the old one plus what runs taught us. */
function candidateDescription(tool, u, confused) {
  const base = String(tool.description ?? '').trim().replace(/\s+/g, ' ')
  const purpose = base ? base.replace(/\.$/, '') + '.' : `${tool.name.replace(/[_-]/g, ' ')}.`
  const props = tool.parameters?.properties ?? {}
  const req = new Set(tool.parameters?.required ?? [])
  const lines = [purpose]
  const params = Object.keys(props)
  const typical = u ? Object.entries(u.args).sort((a, b) => b[1].count - a[1].count).slice(0, 2).map(([k, s]) => { const top = [...s.okValues.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]; return top == null ? null : `${k}: ${JSON.stringify(top)}` }).filter(Boolean) : []
  if (typical.length) lines.push(`Typical call: ${typical.join(', ')}.`)
  if (confused.length) lines.push(`Not for the job ${confused.join(' or ')} does; when you have that kind of identifier, call ${confused.join(' / ')} instead.`)
  if (params.length) lines.push(`Arguments: ${params.map((k) => `${k}${req.has(k) ? ' (required)' : ''}`).join(', ')}.`)
  if (u?.kinds['not-found']) lines.push(params.some((k) => /path|file/i.test(k)) ? 'Only pass paths that an earlier listing or search returned; do not guess file names.' : 'Pass identifiers exactly as returned by earlier tool calls; do not reformat or guess them.')
  if (u?.kinds['bad-arguments']) lines.push('Send numbers as numbers and match the declared types exactly.')
  if (u?.kinds.permission) lines.push('Some calls are refused by policy for certain employees; if refused, explain and escalate instead of retrying.')
  if (u?.kinds.timeout) lines.push('Long operations can time out; narrow the request rather than retrying the same call.')
  return lines.join(' ')
}

function candidateSchema(tool, u) {
  const schema = JSON.parse(JSON.stringify(tool.parameters ?? { type: 'object', properties: {} }))
  schema.properties ??= {}
  const changes = []
  if (u) for (const [k, s] of Object.entries(u.args)) {
    const p = (schema.properties[k] ??= { type: [...s.types][0] === 'number' ? 'number' : 'string' })
    if (!p.description) { p.description = describeParam(k, s); changes.push(`describe ${k}`) }
    const vals = [...s.values.keys()]
    if (p.type === 'string' && !p.enum && s.count >= 10 && vals.length >= 2 && vals.length <= 8 && vals.every((v) => /^[\w.-]{1,24}$/.test(v)) && [...s.values.values()].reduce((a, b) => a + b, 0) >= s.count * 0.95) { p.enum = vals.sort(); changes.push(`enum for ${k}`) }
    if (s.count >= Math.max(3, u.calls * 0.95) && !(schema.required ?? []).includes(k)) { (schema.required ??= []).push(k); changes.push(`require ${k}`) }
  }
  for (const [k, p] of Object.entries(schema.properties)) if (!p.description) { p.description = describeParam(k); changes.push(`describe ${k}`) }
  return { schema, changes: [...new Set(changes)] }
}

function describeParam(k, s) {
  const examples = s ? [...(s.okValues?.size ? s.okValues : s.values).entries()].filter(([v]) => typeof v === 'string').sort((a, b) => b[1] - a[1]).slice(0, 2).map(([v]) => `"${v}"`) : []
  const base = /path|file/i.test(k) ? 'Absolute or workspace-relative file path' : /url|uri/i.test(k) ? 'Full URL including https://' : /id$/i.test(k) ? 'Identifier exactly as returned by a previous call' : /amount|price|usd|cents/i.test(k) ? 'Numeric amount, not a string' : /query|q$|pattern/i.test(k) ? 'Search text; keep it specific' : /command|cmd/i.test(k) ? 'Shell command to run' : k.replace(/[_-]/g, ' ')
  return examples.length ? `${base}. For example ${examples.join(' or ')}` : base
}

function renameFor(name) {
  const map = { exec: 'run_shell_command', run: 'run_command', query: 'run_sql_query', call: 'call_api', get: 'get_record', do: 'perform_action', tool: 'use_tool', process: 'process_item' }
  return map[name.toLowerCase()] ?? `${name}_action`
}

/** Static + evidence-based analysis of one agent's chain. */
export function analyzeChain({ runs, eventsOf, settings = {} }) {
  const def = chainDefinition(runs, eventsOf)
  const usage = chainUsage(runs, eventsOf)
  // Some harnesses (Claude Code, Codex transcripts) record calls but not the tool declarations. Build the
  // tool list from what was observed so failures still show; description and schema checks need the declaration.
  def.observedOnly = !def.tools.length && usage.size > 0
  if (def.observedOnly) def.tools = [...usage.values()].sort((a, b) => b.calls - a.calls).map((u) => ({ name: u.name, source: 'observed', description: null, parameters: null }))
  const findings = []
  const price = priceOf(def.model)
  const callsPerMonth = runs.reduce((s, t) => s + eventsOf(t.id).filter((e) => e.kind === 'llm.response').length * (t.meta?.weight ?? 1), 0) / 14 * 30
  const tokCost = (tok) => +((tok * price.in * callsPerMonth) / 1e6).toFixed(2)
  const defined = new Set(def.tools.map((t) => t.name))
  // Recorded runs may be a sample (meta.weight); scale counts from the 14-day window to a month.
  const avgWeight = runs.length ? runs.reduce((s, t) => s + (t.meta?.weight ?? 1), 0) / runs.length : 1
  const perMonth = (n) => Math.round((n * avgWeight / 14) * 30)

  for (const tool of def.tools) {
    const u = usage.get(tool.name)
    const target = { kind: 'tool', name: tool.name }
    if (tool.source === 'observed') {
      // Built into the harness: its description cannot be edited here, so report how it fails, not a rewrite.
      const kinds = Object.entries(u.kinds).sort((a, b) => b[1] - a[1])
      if (u.errors >= 3) findings.push(finding(target, 'unreliable', u.errors / u.calls >= 0.1 ? 'high' : 'medium', `${tool.name} failed ${u.errors} of ${u.calls} calls`, `Mostly ${kinds.map(([k, n]) => `${KIND_LABEL[k]?.toLowerCase() ?? k} (${n})`).join(', ')}. The declaration is not in these transcripts, so only the failures are shown.`, { examples: u.examples.slice(0, 4), calls: u.calls }, null, { errorsPerMonth: perMonth(u.errors) }))
      continue
    }
    const descTok = tokensOfText(tool.description) + tokensOfText(JSON.stringify(tool.parameters ?? {}))
    if (!u || u.calls === 0) {
      findings.push(finding(target, 'unused', 'medium', `${tool.name} is declared but never called`, `Its declaration costs about ${descTok} tokens on every model call and widens the choice the model has to make.`, { runs: runs.length }, { kind: 'remove' }, { tokensPerCall: -descTok, monthlyUsd: -tokCost(descTok) }))
      continue
    }
    if (GENERIC_NAMES.test(tool.name)) findings.push(finding(target, 'generic-name', 'medium', `“${tool.name}” does not say what it acts on`, 'Generic names make the model rely on the description alone. Use verb_object names.', {}, { kind: 'rename', to: renameFor(tool.name) }))
    const d = String(tool.description ?? '')
    const confused = Object.entries(u.substitutes).filter(([, n]) => n >= 2).map(([k]) => k).filter((k) => defined.has(k))
    const props = Object.entries(tool.parameters?.properties ?? {})
    const undocumented = props.filter(([, p]) => !p.description).map(([k]) => k)
    const rate = u.errors / u.calls
    const bad = u.kinds['bad-arguments'] ?? 0, nf = u.kinds['not-found'] ?? 0
    // Everything the description should fix is one finding with one candidate, so verify and apply act once.
    const reasons = []
    if (d.length < 40) reasons.push({ rule: 'thin-description', text: `The description is only “${d || 'none'}”` })
    else if (d.length > 1200) reasons.push({ rule: 'long-description', text: `The description is ${d.length} characters` })
    if (nf >= 2) reasons.push({ rule: 'not-found', text: `${nf} calls failed with “not found”: identifiers were reformatted or guessed` })
    if (confused.length) reasons.push({ rule: 'confusion', text: `After failing, the model retried the same value with ${confused.join(', ')}: the two tools are not told apart` })
    if (reasons.length) {
      const src = d.length > 1200 ? { ...tool, description: d.split(/(?<=\.)\s/).slice(0, 3).join(' ') } : tool
      const main = reasons.find((r) => r.rule === 'confusion') ?? reasons.find((r) => r.rule === 'not-found') ?? reasons[0]
      const title = main.rule === 'confusion' ? `${tool.name} is mistaken for ${confused.join(', ')}` : main.rule === 'not-found' ? `${tool.name} is called with identifiers that do not exist` : main.rule === 'long-description' ? `${tool.name}'s description is ${d.length} characters` : `${tool.name} has almost no description`
      const errs = nf + Object.entries(u.substitutes).filter(([k]) => confused.includes(k)).reduce((s2, [, n]) => s2 + n, 0)
      findings.push(finding(target, 'description', (nf >= 2 || confused.length) ? 'high' : d.length < 40 ? 'medium' : 'low', title, reasons.map((r) => r.text).join('. ') + '.', { reasons, examples: u.examples.filter((x) => x.kind === 'not-found').slice(0, 4), substitutes: u.substitutes, calls: u.calls }, { kind: 'description', candidate: candidateDescription(src, u, confused) }, { errorsPerMonth: perMonth(errs), tokensPerCall: tokensOfText(candidateDescription(src, u, confused)) - tokensOfText(d) }))
    }
    if (bad >= 2 || (undocumented.length && props.length)) {
      const { schema, changes } = candidateSchema(tool, u)
      if (changes.length) findings.push(finding(target, 'schema', bad >= 2 ? 'high' : 'low', bad >= 2 ? `${bad} calls to ${tool.name} sent invalid arguments` : `${undocumented.length} of ${props.length} ${tool.name} parameters have no description`, bad >= 2 ? 'The schema does not tell the model what valid values look like. Describe parameters, add enums for closed sets and mark always-sent fields required.' : `Undocumented: ${undocumented.join(', ')}.`, { examples: u.examples.filter((x) => x.kind === 'bad-arguments').slice(0, 4), calls: u.calls }, { kind: 'schema', candidate: schema, changes }, { errorsPerMonth: perMonth(bad) }))
    }
    if (rate >= 0.25 && u.calls >= 8 && !bad && !nf) findings.push(finding(target, 'unreliable', 'high', `${tool.name} fails ${(rate * 100).toFixed(0)}% of the time`, `Mostly ${Object.entries(u.kinds).sort((a, b) => b[1] - a[1])[0][0].replace('-', ' ')}. This is a tool or environment problem more than a description problem.`, { examples: u.examples.slice(0, 3) }, null))
  }
  // Toolset: overlapping tools (ToolScope-style merge candidates) and size.
  for (let i = 0; i < def.tools.length; i++) for (let j = i + 1; j < def.tools.length; j++) {
    const a = def.tools[i], b = def.tools[j]
    const sim = Math.max(jaccard(a.description, b.description), a.name.toLowerCase() === b.name.toLowerCase() ? 1 : 0)
    if (sim >= 0.45) findings.push(finding({ kind: 'toolset', name: `${a.name}+${b.name}` }, 'overlap', 'medium', `${a.name} and ${b.name} overlap`, `Their descriptions are ${(sim * 100).toFixed(0)}% similar. Overlapping tools are a known cause of wrong tool selection; merge them or state when to use each.`, {}, { kind: 'merge', tools: [a.name, b.name] }))
  }
  if (def.tools.length > 20) findings.push(finding({ kind: 'toolset', name: 'size' }, 'too-many-tools', 'medium', `${def.tools.length} tools are declared on every call`, 'Selection accuracy drops as toolsets grow. Load tools by task, or route to a smaller set.', {}, null))
  // System prompt
  if (def.system) findings.push(...analyzePrompt(def, usage, tokCost))
  findings.sort((a, b) => ({ high: 0, medium: 1, low: 2 }[a.severity] - { high: 0, medium: 1, low: 2 }[b.severity]))
  const used = [...usage.values()]
  return {
    model: def.model, system: def.system ? { chars: def.system.length, tokens: tokensOfText(def.system) } : null,
    tools: def.tools.map((t) => { const u = usage.get(t.name); return { name: t.name, source: t.source, description: t.description, parameters: t.parameters, calls: u?.calls ?? 0, errors: u?.errors ?? 0, kinds: u?.kinds ?? {}, tokens: tokensOfText(t.description) + tokensOfText(JSON.stringify(t.parameters ?? {})) } }),
    undeclaredCalls: used.filter((u) => !defined.has(u.name)).map((u) => ({ name: u.name, calls: u.calls })),
    findings, runs: runs.length, callsPerMonth: Math.round(callsPerMonth), observedOnly: !!def.observedOnly,
  }
}

function analyzePrompt(def, usage, tokCost) {
  const out = []
  const s = def.system
  const target = { kind: 'prompt', name: 'system prompt' }
  const head = s.slice(0, 2000)
  const dyn = head.match(/\b(20\d\d-\d\d-\d\d|\d{1,2}:\d\d(:\d\d)?|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}|today is|current (date|time))/i)
  const paras = s.split(/\n{2,}/).map((p) => p.trim()).filter((p) => p.length > 40)
  const dupes = paras.filter((p, i) => paras.indexOf(p) !== i)
  const sentences = s.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter((x) => x.length > 30)
  const dupSent = [...new Set(sentences.filter((x, i) => sentences.indexOf(x) !== i))]
  const declared = def.tools.map((t) => t.name)
  const mentionedMissing = [...s.matchAll(/\b(?:the |use )?`?([a-z][a-z0-9_]{2,})`? tool\b/gi)].map((m) => m[1]).filter((n) => !declared.includes(n) && !/the|this|that|each|any|which/i.test(n))
  const tok = tokensOfText(s)
  let candidate = s
  const changes = []
  if (dupes.length || dupSent.length) {
    const seen = new Set()
    candidate = candidate.split(/(?<=[.!?])\s+/).filter((x) => { const k = x.trim(); if (k.length > 30 && seen.has(k)) return false; seen.add(k); return true }).join(' ')
    changes.push(`remove ${dupSent.length || dupes.length} repeated passages`)
    out.push(finding(target, 'duplicates', 'medium', `The system prompt repeats ${dupSent.length || dupes.length} passages`, 'Repeated instructions cost tokens on every call and make later edits drift out of sync.', { examples: (dupSent.length ? dupSent : dupes).slice(0, 3) }, null, { tokensPerCall: -(tok - tokensOfText(candidate)), monthlyUsd: -tokCost(tok - tokensOfText(candidate)) }))
  }
  if (dyn) {
    out.push(finding(target, 'dynamic-prefix', 'medium', 'Changing values appear near the start of the system prompt', `“${dyn[0]}” appears in the first 2,000 characters. Anything that changes per request in the prefix defeats prompt caching for everything after it.`, {}, null))
    changes.push('move changing values to the end')
  }
  if (mentionedMissing.length) out.push(finding(target, 'missing-tools', 'low', `The prompt refers to tools that are not declared: ${[...new Set(mentionedMissing)].slice(0, 4).join(', ')}`, 'The model may try to call them and fail.', {}, null))
  if (tok > 6000) out.push(finding(target, 'long-prompt', tok > 12000 ? 'high' : 'medium', `The system prompt is about ${tok.toLocaleString('en-US')} tokens`, 'It is sent on every model call. Move rarely needed guidance into skills or retrieved context.', {}, null, { tokensPerCall: tok, monthlyUsd: tokCost(tok) }))
  const never = [...s.matchAll(/\bnever ([a-z]+(?: [a-z]+){0,2})/gi)].map((m) => m[1].toLowerCase())
  const always = [...s.matchAll(/\balways ([a-z]+(?: [a-z]+){0,2})/gi)].map((m) => m[1].toLowerCase())
  const conflicts = never.filter((n) => always.includes(n))
  if (conflicts.length) out.push(finding(target, 'conflict', 'high', 'The prompt both requires and forbids the same thing', `“always ${conflicts[0]}” and “never ${conflicts[0]}”.`, {}, null))
  if (changes.length) { const f = out.find((x) => x.rule === 'duplicates') ?? out[0]; if (f) { f.fix = { kind: 'prompt', candidate: dyn ? moveDynamic(candidate) : candidate, changes }; f.evidence.current = s } }
  return out
}

function moveDynamic(s) {
  const lines = s.split('\n')
  const isDyn = (l) => /\b(20\d\d-\d\d-\d\d|\d{1,2}:\d\d|today is|current (date|time)|[0-9a-f]{8}-[0-9a-f]{4})/i.test(l)
  return [...lines.filter((l) => !isDyn(l)), '', '# Session context (changes per request)', ...lines.filter(isDyn)].join('\n')
}

// ------------------------------------------------------------------ verification
/** Decision points: recorded calls of a tool, split deterministically into train / held-out. */
export function decisionPoints(runs, eventsOf, toolName, limit = 40) {
  const pts = []
  for (const t of runs) {
    const ev = eventsOf(t.id)
    const res = new Map(ev.filter((e) => e.kind === 'tool.result' && e.callId).map((e) => [e.callId, e]))
    const user = ev.find((e) => e.kind === 'message.user' && !String(e.data?.text ?? '').startsWith('<'))?.data?.text ?? ''
    for (const c of ev.filter((e) => e.kind === 'tool.call' && (!toolName || e.name === toolName))) {
      const r = res.get(c.callId)
      pts.push({ runId: t.id, seq: c.seq, user: String(user).slice(0, 600), tool: c.name, args: parse(c.data?.arguments), ok: r ? r.status !== 'error' : null, kind: r?.status === 'error' ? failureKind(r.data?.output) : null, output: r ? String(r.data?.output ?? '').slice(0, 200) : null })
      if (pts.length >= limit * 3) break
    }
  }
  const split = (p) => parseInt(hash(`${p.runId}:${p.seq}`).slice(0, 4), 16) % 10 < 7 ? 'train' : 'heldout'
  const all = pts.slice(0, limit * 3).map((p) => ({ ...p, split: split(p) }))
  return { train: all.filter((p) => p.split === 'train').slice(0, limit), heldout: all.filter((p) => p.split === 'heldout').slice(0, Math.ceil(limit / 2)) }
}

/** Would a call with these args satisfy the schema? */
export function validArgs(schema, args) {
  if (!schema || !args || typeof args !== 'object') return !schema?.required?.length
  for (const k of schema.required ?? []) if (args[k] == null || args[k] === '') return false
  for (const [k, v] of Object.entries(args)) {
    const p = schema.properties?.[k]
    if (!p) continue
    if (p.type === 'number' && typeof v !== 'number') return false
    if (p.type === 'string' && typeof v !== 'string') return false
    if (p.enum && !p.enum.includes(v)) return false
  }
  return true
}

/**
 * Score baseline vs candidate on decision points.
 * mode "estimate": a failure counts as addressed when the candidate documents what went
 * wrong (type, enum, required field or identifier guidance). No model is called.
 * mode "model": replays each decision point through a model with the baseline and the
 * candidate definitions and checks the tool chosen and the validity of its arguments.
 */
export async function verifyCandidate({ tool, candidate, points, model = null, apiKey = null }) {
  const baseSchema = tool.parameters ?? {}
  const candSchema = candidate.schema ?? baseSchema
  const candDesc = candidate.description ?? tool.description ?? ''
  if (apiKey && model) return verifyWithModel({ tool, candSchema, candDesc, points, model, apiKey })
  const scoreSplit = (pts) => {
    if (!pts.length) return { n: 0, baseline: null, candidate: null }
    let base = 0, cand = 0
    for (const p of pts) {
      if (p.ok) { base++; cand += validArgs(candSchema, p.args) || !candSchema.required ? 1 : 0; continue }
      const addressed = (p.kind === 'bad-arguments' && (candSchema !== baseSchema || /number|type/i.test(candDesc))) || (p.kind === 'not-found' && /identifier|exactly as returned/i.test(candDesc)) || (p.kind === 'permission' && /policy|refused/i.test(candDesc))
      if (addressed) cand += 0.7
    }
    return { n: pts.length, baseline: base / pts.length, candidate: cand / pts.length }
  }
  const train = scoreSplit(points.train), heldout = scoreSplit(points.heldout)
  return finish({ mode: 'estimate', model: null, train, heldout, note: 'Estimated without a model: failures count as addressed when the candidate documents their cause. Set ANTHROPIC_API_KEY to verify by replay.' })
}

async function verifyWithModel({ tool, candSchema, candDesc, points, model, apiKey }) {
  const ask = async (p, description, schema) => {
    const body = { model, max_tokens: 400, tools: [{ name: tool.name, description, input_schema: schema?.type ? schema : { type: 'object', properties: {} } }], tool_choice: { type: 'auto' },
      messages: [{ role: 'user', content: `${p.user || 'Continue the task.'}\n\n(Recorded context: the agent decided to use ${tool.name} here. Make the call you would make.)` }] }
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, body: JSON.stringify(body) })
    if (!r.ok) throw new Error(`model call failed: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    const use = j.content?.find((c) => c.type === 'tool_use')
    return use && use.name === tool.name && validArgs(schema, use.input) ? 1 : 0
  }
  const run = async (pts) => {
    let base = 0, cand = 0
    for (const p of pts) { base += await ask(p, tool.description ?? '', tool.parameters); cand += await ask(p, candDesc, candSchema) }
    return { n: pts.length, baseline: pts.length ? base / pts.length : null, candidate: pts.length ? cand / pts.length : null }
  }
  const train = await run(points.train.slice(0, 8)), heldout = await run(points.heldout.slice(0, 6))
  return finish({ mode: 'model', model, train, heldout, note: `Replayed ${train.n + heldout.n} recorded decision points through ${model} with both definitions` })
}

function finish(r) {
  const d = (s) => (s.baseline == null ? null : s.candidate - s.baseline)
  const held = d(r.heldout), tr = d(r.train)
  r.verdict = held == null ? (tr > 0 ? 'improves' : 'no-change') : held < -0.001 ? 'regresses' : held > 0.001 || (tr > 0.001 && held >= 0) ? 'improves' : 'no-change'
  r.canApply = r.verdict !== 'regresses'
  return r
}
