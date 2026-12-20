// Static checks for a tool or skill version. Instant, deterministic, no model.
// Each check: { id, level: 'pass' | 'warn' | 'fail', title, detail, refs?: [{ runId, seq }] }.
import { validArgs } from '../optimize/chain.mjs'
import { tokensOfText } from '../ops/optimize.mjs'

const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'null'])
export const NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/
export const parseArgs = (a) => { if (typeof a === 'string') { try { return JSON.parse(a) } catch { return a } } return a }

/** Problems with a JSON schema that a model provider would reject or a model would misread. */
export function schemaProblems(schema) {
  const out = []
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return ['Parameters must be a JSON schema object']
  if (schema.type !== 'object') out.push('The top-level schema type must be "object"')
  const props = schema.properties ?? {}
  if (typeof props !== 'object' || Array.isArray(props)) return [...out, '"properties" must be an object']
  for (const [k, p] of Object.entries(props)) {
    if (!p || typeof p !== 'object') { out.push(`Parameter ${k} has no definition`); continue }
    const types = Array.isArray(p.type) ? p.type : [p.type]
    if (p.type == null && !p.enum && !p.anyOf && !p.oneOf) out.push(`Parameter ${k} has no type`)
    else if (p.type != null && types.some((t) => !TYPES.has(t))) out.push(`Parameter ${k} has an unknown type ${JSON.stringify(p.type)}`)
    if (p.enum != null && (!Array.isArray(p.enum) || !p.enum.length)) out.push(`Parameter ${k} has an empty or invalid enum`)
  }
  if (schema.required != null) {
    if (!Array.isArray(schema.required)) out.push('"required" must be a list of parameter names')
    else for (const r of schema.required) if (!Object.hasOwn(props, r)) out.push(`Required parameter ${r} is not defined in properties`)
  }
  return out
}

/** What changed between two schemas that would break existing callers. */
export function breakingChanges(before, after) {
  if (!before?.properties || !after?.properties) return []
  const out = []
  const bReq = new Set(before.required ?? []), aReq = new Set(after.required ?? [])
  for (const k of Object.keys(before.properties)) if (!Object.hasOwn(after.properties, k)) out.push(`Removed parameter ${k}`)
  for (const k of aReq) if (!bReq.has(k)) out.push(`${k} is now required`)
  for (const [k, p] of Object.entries(after.properties)) {
    const q = before.properties[k]
    if (q && q.type && p.type && JSON.stringify(q.type) !== JSON.stringify(p.type)) out.push(`${k} changed type from ${q.type} to ${p.type}`)
    if (q && p.enum && (!q.enum || q.enum.some((v) => !p.enum.includes(v)))) out.push(`${k} now only accepts ${p.enum.slice(0, 6).join(', ')}`)
  }
  return out
}

const words = (s) => new Set(String(s ?? '').toLowerCase().match(/[a-z]{4,}/g) ?? [])
const overlap = (a, b) => { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.min(A.size, B.size) }

/**
 * @param asset the registry asset
 * @param def the version definition being checked
 * @param ctx { parent?: def, siblings: [{ name, kind, def }], calls: [{ runId, seq, args, ok }] } recorded calls of this asset
 */
export function staticChecks(asset, def, ctx = {}) {
  const checks = []
  const add = (id, level, title, detail = '', refs) => checks.push({ id, level, title, detail, ...(refs?.length ? { refs } : {}) })
  const name = asset.name
  add('name', NAME_RE.test(name) ? 'pass' : 'fail', NAME_RE.test(name) ? 'Name is valid' : 'Name is not valid', 'Letters, digits, _ and -, starting with a letter, at most 64 characters.')
  const clash = (ctx.siblings ?? []).find((s) => s.name === name && s.kind === asset.kind)
  if (clash) add('collision', 'fail', `Another ${asset.kind} in this project is already called ${name}`)
  const desc = String(def.description ?? '').trim()
  if (!desc) add('description', 'fail', 'No description', asset.kind === 'skill' ? 'The description is what the agent reads to decide when to load the skill.' : 'The description is what the model reads to decide when and how to call the tool.')
  else if (desc.length < 40) add('description', 'warn', 'Description is very short', `${desc.length} characters. Say when to use it, where its inputs come from and what it returns.`)
  else add('description', 'pass', 'Description says what it is for')

  if (asset.kind === 'tool') {
    const schema = def.parameters ?? { type: 'object', properties: {} }
    const problems = schemaProblems(schema)
    add('schema', problems.length ? 'fail' : 'pass', problems.length ? 'Parameter schema has problems' : 'Parameter schema is valid', problems.join('. '))
    const undocumented = Object.entries(schema.properties ?? {}).filter(([, p]) => p && !p.description).map(([k]) => k)
    if (!problems.length && undocumented.length) add('param-docs', 'warn', `${undocumented.length} parameter${undocumented.length === 1 ? ' has' : 's have'} no description`, undocumented.join(', '))
    const tokens = tokensOfText(desc) + tokensOfText(JSON.stringify(schema))
    add('cost', tokens > 600 ? 'warn' : 'pass', `Costs about ${tokens} tokens on every model call`, tokens > 600 ? 'Long definitions are sent with every request. Move rare detail into the result or an error message.' : '')
    if (ctx.parent?.parameters) {
      const br = breakingChanges(ctx.parent.parameters, schema)
      const from = ctx.parentVersion ? `v${ctx.parentVersion}` : 'the previous version'
      add('breaking', br.length ? 'warn' : 'pass', br.length ? `${br.length} breaking change${br.length === 1 ? '' : 's'} from ${from}` : `No breaking changes from ${from}`, br.join('. '))
    }
    const calls = ctx.calls ?? []
    if (calls.length && !problems.length) {
      const okCalls = calls.filter((c) => c.ok !== false && c.args && typeof c.args === 'object')
      const broken = okCalls.filter((c) => !validArgs(schema, c.args))
      add('compat', broken.length ? 'warn' : 'pass', broken.length ? `${broken.length} of ${okCalls.length} recorded successful calls would be rejected` : `All ${okCalls.length} recorded successful calls still fit`, broken.length ? 'Agents making these calls today would get a validation error with this version.' : 'Checked against the recorded arguments of this tool.', broken.slice(0, 12).map((c) => ({ runId: c.runId, seq: c.seq })))
    } else if (!calls.length) add('compat', 'pass', 'No recorded calls to check against', 'Nothing in the recorded runs calls this tool yet.')
    if (def.handler?.type && !def.handler.target) add('handler', 'warn', 'Handler has no target', 'Set the MCP server or URL that implements the tool.')
  } else {
    const body = String(def.body ?? '')
    const tokens = tokensOfText(body)
    if (!body.trim()) add('body', 'fail', 'The skill has no instructions')
    else add('body', tokens > 5000 ? 'warn' : 'pass', `Instructions are about ${tokens} tokens`, tokens > 5000 ? 'Large skills crowd the context when loaded. Split reference material into separate files.' : '')
    if (body && !/^#{1,3}\s/m.test(body)) add('structure', 'warn', 'No headings', 'Headings help the agent find the part it needs.')
    const near = (ctx.siblings ?? []).filter((s) => s.kind === 'skill' && s.name !== name).map((s) => ({ s, o: overlap(desc, s.def?.description) })).filter((x) => x.o >= 0.5).sort((a, b) => b.o - a.o)
    add('overlap', near.length ? 'warn' : 'pass', near.length ? `Description overlaps with ${near.map((x) => x.s.name).slice(0, 3).join(', ')}` : 'Description is distinct from other skills', near.length ? 'The agent may load the wrong skill when two descriptions say the same thing.' : '')
  }
  const worst = checks.some((c) => c.level === 'fail') ? 'fail' : checks.some((c) => c.level === 'warn') ? 'warn' : 'pass'
  return { level: worst, checks }
}
