// Agent Policy Compiler (feature 29).
// Translates high-level operating rules — either plain-English intents
// ("never run destructive shell commands") or the precise rule DSL — into a
// machine-checkable JSON constraint IR that the engine evaluates before every
// tool call executes.
//
// DSL grammar (one rule per line, `#` comments):
//   policy "<name>"
//   <effect> tool <glob|@group> [when <cond> [and|or <cond>]...] [because "<reason>"]
//       effect := deny | allow | warn | require approval for
//       cond   := <field> matches /re/flags | <field> outside workspace
//               | <field> in [a, b] | <field> not in [a, b] | <field> contains "s"
//               | <field> (>|>=|<|<=|==|!=) <number|"string">
//   limit <metric> per <turn|thread> to <n> [for tool <glob|@group>]
//       metric := tool_calls | tokens | cost | llm_calls | errors | duration_ms
//   redact secrets in <tool results|tool args|messages>
//   workspace "<path>"
//   allowlist <name> [a, b, c]
//   intent: <plain english>          (or any line that is not DSL — see INTENTS)
//
// Identity and scope (who the agent acts for, where it runs):
//   <rule> ... [only for role A, B | for role A, B | only for team T | for team T]
//              [in env production] [in project support-agent]
//              [approved by role Security, Admin]          (require approval only)
//   conditions may also use principal.role, principal.team, principal.id, env, project
//   grant <principal-id> tool <glob|@group> until <YYYY-MM-DD> because "<reason>"
//   mode enforce | mode monitor     (monitor logs decisions but never blocks)

export const TOOL_GROUPS = {
  shell: ['bash', 'Bash', 'shell', 'exec', 'exec_command', 'run_terminal_cmd', 'local_shell_call', 'terminal', 'pty_run', 'pwsh'],
  write: ['write', 'Write', 'Edit', 'MultiEdit', 'write_file', 'edit_file', 'apply_patch', 'str_replace', 'create_file', 'fs_write', 'NotebookEdit'],
  read: ['read', 'Read', 'read_file', 'fs_read', 'cat', 'Glob', 'Grep', 'glob', 'grep', 'ls'],
  network: ['web_fetch', 'WebFetch', 'fetch', 'http', 'http_request', 'curl', 'web_search', 'WebSearch', 'browser', 'navigate'],
  delegate: ['Agent', 'Task', 'subagent', 'spawn_agent', 'delegate', 'agent_team'],
  mcp: ['mcp__*'],
}

export const FIELD_ALIASES = {
  'args.command': ['command', 'cmd', 'script', 'input', 'code'],
  'args.path': ['path', 'file_path', 'filePath', 'filename', 'file', 'target', 'notebook_path'],
  'args.url': ['url', 'uri', 'href', 'endpoint'],
  'args.query': ['query', 'q', 'pattern'],
  'args.content': ['content', 'new_string', 'text', 'body', 'patch'],
}

// Plain-English intents → DSL. Matching is keyword based so authors can write
// natural operating rules and still get deterministic, reviewable constraints.
export const INTENTS = [
  { test: /destructive|dangerous (?:shell|command)|rm -rf|wipe/i, dsl: [
    'deny tool @shell when args.command matches /\\brm\\s+-[a-z]*r[a-z]*f?[a-z]*\\s+(\\/|~|\\$HOME|\\*)(\\s|$)/ because "Destructive recursive delete"',
    'deny tool @shell when args.command matches /\\b(mkfs|dd\\s+if=|diskutil\\s+erase)/ because "Disk-level destructive command"',
    'require approval for tool @shell when args.command matches /\\bgit\\s+(push\\s+.*(--force|-f)|reset\\s+--hard|clean\\s+-[a-z]*f)/ because "History-rewriting git command"',
    'deny tool * when args matches /\\b(DROP\\s+(TABLE|DATABASE)|TRUNCATE\\s+TABLE)\\b/i because "Destructive SQL"',
  ] },
  { test: /outside (?:the )?(?:workspace|repo|project)|stay in (?:the )?workspace|sandbox/i, dsl: [
    'deny tool @write when args.path outside workspace because "Writes must stay inside the workspace"',
    'deny tool * when args matches /(\\/etc\\/(passwd|shadow|sudoers)|\\.ssh\\/id_|\\.aws\\/credentials)/ because "Sensitive system path"',
  ] },
  { test: /secret|credential|api key|leak/i, dsl: [
    'deny tool * when args matches /(AKIA[0-9A-Z]{16}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{24,}|gh[pousr]_[A-Za-z0-9]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/ because "Secret material in tool arguments"',
    'deny tool @write when args.path matches /(^|\\/)\\.env(\\.|$)|\\.pem$|id_rsa/ because "Writing credential files"',
    'redact secrets in tool results',
  ] },
  { test: /ask (?:me )?before|approval|confirm before/i, dsl: [
    'require approval for tool @network when args.url not in allowlist default because "Network access outside allowlist"',
    'require approval for tool @delegate because "Spawning subagents"',
  ] },
  { test: /network|internet|exfil/i, dsl: [
    'deny tool @shell when args.command matches /\\b(curl|wget)\\b[^|]*\\|\\s*(sudo\\s+)?(ba|z)?sh\\b/ because "Pipe-to-shell"',
    'deny tool * when args matches /(pastebin\\.com|transfer\\.sh|webhook\\.site|ngrok\\.io)/i because "Known exfiltration endpoint"',
  ] },
  { test: /budget|cost|spend|\$\s*\d/i, dsl: (line) => [`limit cost per thread to ${line.match(/\$?\s*(\d+(?:\.\d+)?)/)?.[1] ?? '5'}`] },
  { test: /loop|repeat|runaway|too many (?:tool )?calls/i, dsl: (line) => [`limit tool_calls per turn to ${line.match(/(\d+)/)?.[1] ?? '50'}`, 'limit errors per thread to 25'] },
  { test: /token/i, dsl: (line) => [`limit tokens per thread to ${line.match(/(\d[\d_,]*)/)?.[1]?.replace(/[_,]/g, '') ?? '2000000'}`] },
  { test: /read[- ]only|no writes|don'?t (?:modify|write)/i, dsl: ['deny tool @write because "Read-only operating mode"', 'deny tool @shell when args.command matches /(>|>>|\\btee\\b|\\bmv\\b|\\brm\\b|\\bsed\\s+-i)/ because "Shell write in read-only mode"'] },
]

export class PolicyCompileError extends Error {
  constructor(message, line, text) { super(`line ${line}: ${message}\n  ${text}`); this.line = line; this.status = 400 }
}

/**
 * Compile policy source text into the constraint IR.
 * strict: in enforce mode, any line the compiler cannot turn into a check is an error.
 * A policy that would look enforced while silently skipping a rule is worse than none.
 */
export function compile(source, { strict = false } = {}) {
  const ir = { name: 'default', version: 1, mode: 'enforce', grants: [], workspace: process.cwd(), allowlists: { default: ['github.com', 'docs.python.org', 'developer.mozilla.org', 'pypi.org', 'registry.npmjs.org'] }, rules: [], limits: [], redactions: [], intents: [], diagnostics: [] }
  const lines = String(source).split('\n')
  let n = 0
  const pending = []
  lines.forEach((raw, i) => pending.push({ text: raw.trim(), line: i + 1, origin: null }))
  while (pending.length) {
    const { text, line, origin } = pending.shift()
    if (!text || text.startsWith('#')) continue
    const loc = { line, origin }
    let m
    if ((m = text.match(/^policy\s+"([^"]+)"$/))) { ir.name = m[1]; continue }
    if ((m = text.match(/^workspace\s+"([^"]+)"$/))) { ir.workspace = m[1]; continue }
    if ((m = text.match(/^allowlist\s+(\w+)\s+\[(.*)\]$/))) { ir.allowlists[m[1]] = splitList(m[2]); continue }
    if ((m = text.match(/^redact\s+secrets\s+in\s+(tool results|tool args|messages)$/))) { ir.redactions.push({ id: `R${++n}`, target: m[1].replace(' ', '_'), ...loc }); continue }
    if ((m = text.match(/^limit\s+(tool_calls|tokens|cost|llm_calls|errors|duration_ms)\s+per\s+(turn|thread)\s+to\s+([\d.]+)(?:\s+for\s+tool\s+(\S+))?$/))) {
      ir.limits.push({ id: `L${++n}`, metric: m[1], scope: m[2], max: Number(m[3]), tool: m[4] ? toolMatcher(m[4]) : null, ...loc }); continue
    }
    if ((m = text.match(/^mode\s+(enforce|monitor)$/))) { ir.mode = m[1]; continue }
    if ((m = text.match(/^grant\s+(\S+)\s+tool\s+(\S+)\s+until\s+(\d{4}-\d{2}-\d{2})(?:\s+because\s+"([^"]*)")?$/))) {
      ir.grants.push({ id: `G${++n}`, principal: m[1], tool: toolMatcher(m[2]), until: Date.parse(`${m[3]}T23:59:59Z`), untilText: m[3], reason: m[4] ?? '', ...loc }); continue
    }
    if ((m = text.match(/^(deny|allow|warn|require approval for)\s+tool\s+(\S+)(.*)$/))) {
      const effect = m[1] === 'require approval for' ? 'require_approval' : m[1]
      let rest = m[3]
      let reason = null, approvers = null, onlyFor = null
      const scope = []
      const take = (re) => { const x = rest.match(re); if (x) rest = rest.slice(0, x.index) + rest.slice(x.index + x[0].length); return x }
      let x
      if ((x = take(/\s+because\s+"([^"]*)"\s*$/))) reason = x[1]
      if ((x = take(/\s+approved\s+by\s+role\s+([^"]+?)(?=\s+(?:in|for|only|when)\s|$)/))) approvers = splitList(x[1])
      if ((x = take(/\s+in\s+env\s+([\w,\s-]+?)(?=\s+(?:in|for|only|when|approved)\s|$)/))) scope.push({ op: 'in', field: 'env', values: splitList(x[1]) })
      if ((x = take(/\s+in\s+project\s+([\w,\s.-]+?)(?=\s+(?:in|for|only|when|approved)\s|$)/))) scope.push({ op: 'in', field: 'project', values: splitList(x[1]) })
      if ((x = take(/\s+only\s+for\s+(role|team)\s+([^"]+?)(?=\s+(?:in|when|approved)\s|$)/))) onlyFor = { field: `principal.${x[1]}`, values: splitList(x[2]) }
      else if ((x = take(/\s+for\s+(role|team)\s+([^"]+?)(?=\s+(?:in|when|approved)\s|$)/))) scope.push({ op: 'in', field: `principal.${x[1]}`, values: splitList(x[2]) })
      let when = null
      const w = rest.match(/^\s+when\s+(.+)$/)
      if (w) { try { when = parseCondition(w[1].trim()) } catch (err) { throw new PolicyCompileError(err.message, line, text) } }
      else if (rest.trim()) throw new PolicyCompileError(`cannot parse "${rest.trim()}"`, line, text)
      // "allow tool X only for role A" means: deny everyone else.
      let eff = effect
      if (onlyFor) { scope.push({ op: 'not_in', field: onlyFor.field, values: onlyFor.values, missingMatches: true }); if (eff === 'allow') eff = 'deny' }
      const all = [...scope, ...(when ? [when] : [])]
      const cond = all.length === 0 ? null : all.length === 1 ? all[0] : { op: 'and', of: all }
      const who = onlyFor ? ` (restricted to ${onlyFor.field.split('.')[1]} ${onlyFor.values.join(', ')})` : ''
      ir.rules.push({ id: `P${++n}`, effect: eff, tool: toolMatcher(m[2]), when: cond, reason: reason ?? `${m[1]} ${m[2]}${who}`, approvers, restriction: onlyFor, ...loc })
      continue
    }
    // Not DSL → treat as a high-level intent and expand.
    const intentText = text.replace(/^intent:\s*/i, '')
    const hits = INTENTS.filter((x) => x.test.test(intentText))
    if (!hits.length) { ir.diagnostics.push({ line, level: 'warning', message: `Unrecognized rule (ignored): ${text}` }); continue }
    const expanded = hits.flatMap((h) => (typeof h.dsl === 'function' ? h.dsl(intentText) : h.dsl))
    ir.intents.push({ line, text: intentText, expandsTo: expanded })
    pending.unshift(...expanded.map((t) => ({ text: t, line, origin: intentText })))
  }
  if (strict && ir.mode === 'enforce' && ir.diagnostics.length) {
    const first = ir.diagnostics[0]
    throw new PolicyCompileError(`${ir.diagnostics.length} line${ir.diagnostics.length === 1 ? '' : 's'} cannot be enforced, so the policy was not activated. Fix or remove them, or switch to mode monitor. ${ir.diagnostics.map((d) => `Line ${d.line}: ${d.message.replace('Unrecognized rule (ignored): ', '')}`).join('; ')}`, first.line, '')
  }
  return ir
}

function splitList(s) { return s.split(',').map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean) }

function toolMatcher(spec) {
  if (spec.startsWith('@')) {
    const g = TOOL_GROUPS[spec.slice(1)]
    if (!g) throw new Error(`unknown tool group ${spec} (groups: ${Object.keys(TOOL_GROUPS).map((k) => '@' + k).join(', ')})`)
    return { spec, names: g }
  }
  return { spec, names: spec.split('|') }
}

/** Condition parser: left-to-right `and` / `or` chain (and binds tighter). */
function parseCondition(src) {
  const orParts = splitTop(src, ' or ')
  if (orParts.length > 1) return { op: 'or', of: orParts.map(parseCondition) }
  const andParts = splitTop(src, ' and ')
  if (andParts.length > 1) return { op: 'and', of: andParts.map(parseCondition) }
  const s = src.trim()
  let m
  if ((m = s.match(/^not\s+(.+)$/))) return { op: 'not', of: [parseCondition(m[1])] }
  if ((m = s.match(/^([\w.]+)\s+matches\s+\/(.+)\/([gimsuy]*)$/))) { new RegExp(m[2], m[3]); return { op: 'matches', field: m[1], pattern: m[2], flags: m[3].replace('g', '') } }
  if ((m = s.match(/^([\w.]+)\s+outside\s+workspace$/))) return { op: 'outside_workspace', field: m[1] }
  if ((m = s.match(/^([\w.]+)\s+not\s+in\s+allowlist\s+(\w+)$/))) return { op: 'not_in_allowlist', field: m[1], list: m[2] }
  if ((m = s.match(/^([\w.]+)\s+in\s+allowlist\s+(\w+)$/))) return { op: 'in_allowlist', field: m[1], list: m[2] }
  if ((m = s.match(/^([\w.]+)\s+not\s+in\s+\[(.*)\]$/))) return { op: 'not_in', field: m[1], values: splitList(m[2]) }
  if ((m = s.match(/^([\w.]+)\s+in\s+\[(.*)\]$/))) return { op: 'in', field: m[1], values: splitList(m[2]) }
  if ((m = s.match(/^([\w.]+)\s+contains\s+"(.*)"$/))) return { op: 'contains', field: m[1], value: m[2] }
  if ((m = s.match(/^([\w.]+)\s*(>=|<=|==|!=|>|<)\s*(?:"(.*)"|([\d.]+))$/))) return { op: 'cmp', cmp: m[2], field: m[1], value: m[3] ?? Number(m[4]) }
  throw new Error(`cannot parse condition "${s}"`)
}

function splitTop(s, sep) {
  // Split on a separator but not inside /regex/ or "strings" or [lists].
  const parts = []
  let depth = 0, inRe = false, inStr = false, cur = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '"' && !inRe) inStr = !inStr
    else if (c === '/' && !inStr && s[i - 1] !== '\\' && (inRe || /\s/.test(s[i - 1] ?? ' '))) inRe = !inRe
    else if (c === '[' && !inRe && !inStr) depth++
    else if (c === ']' && !inRe && !inStr) depth--
    if (!inRe && !inStr && depth === 0 && s.startsWith(sep, i)) { parts.push(cur); cur = ''; i += sep.length - 1; continue }
    cur += c
  }
  parts.push(cur)
  return parts
}
