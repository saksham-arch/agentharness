// What a recorded run teaches: the parts of the software the agent touched, how those parts interacted during the
// run, its edit → validate loops, how it recovered from failures, and lessons that each cite the events behind them.
// Everything is derived from recorded tool calls and results. Nothing here infers hidden reasoning.
import path from 'node:path'

const STRIP = 2000
const CATS = ['read', 'search', 'write', 'validate', 'exec', 'vcs', 'browser', 'web', 'delegate', 'plan', 'skill', 'other']

const READ = /^(read|read_file|view|view_file|notebookread|open_file|cat_file)$/i
const SEARCH = /^(grep|glob|find|search|list_dir|ls|list_files|codebase_search|file_search|toolsearch|tool_search)$/i
const WRITE = /^(write|edit|multiedit|write_file|edit_file|apply_patch|notebookedit|str_replace\w*|create_file|insert)$/i
const SHELL = /^(bash|shell|exec_command|run_command|local_shell_call|run_terminal_cmd|terminal|exec|run_code|js)$/i
const WEB = /^(webfetch|websearch|web_fetch|web_search|fetch|search_web|browse)$/i
const DELEGATE = /^(agent|task|subagent|invoke_subagent|spawn_agent|sendmessage|send_message|list_agents|interrupt_agent|start_session)$/i
const PLAN = /^(todowrite|todo_write|update_plan|wrap_up|report|exitplanmode|enterplanmode)$/i
const SKILL = /^(skill|load_skill)$/i
const BROWSER_SERVER = /browser|chrome|playwright|puppeteer|preview/i

const VALIDATE = /\b(?:npm|pnpm|bun|yarn)\s+(?:run\s+)?(?:test|typecheck|lint|check|build|e2e)\b|\bnpx\s+(?:tsc|eslint|vitest|jest|playwright|prettier\s+--check)\b|\bpytest\b|\bnode\s+--test\b|\btsc\b|\b(?:eslint|vitest|jest|mocha|ruff|mypy|flake8)\b|\bplaywright\s+test\b|\bpython\S*\s+-m\s+(?:unittest|pytest)\b|\b(?:cargo|go)\s+(?:test|build|check|vet)\b|\bmake\s+(?:test|check|build)\b|\bxcodebuild\b|\bswift\s+(?:build|test)\b|\bgradlew?\s+\w*test/i
const INSPECT = /^(ls|cat|head|tail|sed|rg|grep|find|wc|tree|pwd|echo|stat|file|du|jq|awk|diff|less|which|type|printf|realpath|basename|dirname|nl|sort|uniq|cut|tr|xxd|md5|shasum|date|env|whoami|uname|lsof|ps)$/
const PACKAGE = /^(npm|pnpm|yarn|bun|pip3?|uv|brew|cargo|go|poetry|gem|apt|apt-get)$/
const NETWORK = /^(curl|wget|ssh|scp|rsync|nc|http|httpie)$/
const DELIVER = /\bgit\s+(?:push|commit|tag)\b|\bgh\s+(?:pr|release|repo\s+create)\b|\bvercel\b|\bnetlify\s+deploy\b|\bfly\s+deploy\b|\brailway\s+up\b|\bnpm\s+publish\b/
const FAILED_OUTPUT = /Exit code [1-9]\d*|exited with (?:code|status) [1-9]|\(exit [1-9]\d*\)|Process exited with code [1-9]|^\s*(?:not ok|FAIL)\b|\b[1-9]\d* (?:failed|failing)\b|ℹ fail [1-9]|error TS\d{4}|npm ERR!|Traceback \(most recent call last\)|command not found/m
const CONTAINERS = new Set(['src', 'app', 'apps', 'packages', 'lib', 'libs', 'web', 'server', 'services', 'components', 'pages', 'api', 'internal', 'cmd', 'pkg', 'modules', 'crates', 'e2e', 'test', 'tests', 'docs', 'scripts', 'mobile', 'ios', 'android'])

const shortName = n => String(n ?? '').replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '').replace(/^functions\./, '')
const mcpServer = n => String(n ?? '').match(/^mcp__(.+?)__/)?.[1] ?? null
const argsOf = e => { const a = e.data?.arguments ?? e.data?.input ?? e.data?.args; if (typeof a === 'string') { try { return JSON.parse(a) } catch { return a } } return a ?? {} }
const outputOf = r => { const o = r?.data?.output ?? r?.data?.result ?? r?.data?.text ?? ''; return typeof o === 'string' ? o : JSON.stringify(o ?? '') }

/** Pull the shell command strings out of a call, including commands embedded in code-mode programs. */
function commandsOf(name, args) {
  if (typeof args === 'string') {
    const found = [...args.matchAll(/\bcmd\s*:\s*"((?:\\.|[^"\\])*)"|"cmd"\s*:\s*"((?:\\.|[^"\\])*)"|\bcommand\s*:\s*"((?:\\.|[^"\\])*)"/g)].map(m => { try { return JSON.parse(`"${m[1] ?? m[2] ?? m[3]}"`) } catch { return m[1] ?? m[2] ?? m[3] } })
    return found.length ? found : /^(exec_command|bash|shell)$/i.test(name) ? [args] : []
  }
  const c = args?.command ?? args?.cmd ?? args?.script
  if (Array.isArray(c)) return [c.join(' ')]
  if (typeof c === 'string') return [c]
  return []
}

/** Split a shell line into simple commands and classify each by what it does to the software. */
function parseShell(line) {
  const out = []
  const text = String(line)
  const urls = [...text.matchAll(/https?:\/\/[^\s'"]+/g)].map(m => m[0])
  // Heredoc bodies and quoted strings are data, not commands: drop them before splitting.
  const masked = text.replace(/<<-?\s*['"]?(\w+)['"]?([^\n]*)\n[\s\S]*?\n\s*\1\s*(?=\n|$)/g, '<<$1$2').replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, m => m.length > 80 || /[;&|\n]/.test(m) ? '""' : m)
  for (let part of masked.split(/&&|\|\||;|\n|\|/)) {
    part = part.trim().replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, '').replace(/^(?:(?:sudo|time|exec|nohup|command|env)\s+|timeout\s+\S+\s+|xargs(?:\s+-\S+(?:\s+\d+)?)*\s+)+/, '')
    if (!part || /^cd\b/.test(part) || /^(?:then|do|done|fi|else|esac|\{|\})$/.test(part)) continue
    const tokens = part.split(/\s+/)
    const prog = path.basename(tokens[0].replace(/^['"]|['"]$/g, ''))
    if (!/^[\w][\w.+-]*$/.test(prog) || /^(if|for|while|case|function|return|import|const|let|var|export|EOF|do|done|then|else|fi|true|false|wait|sleep|set|trap|exit|read)$/.test(prog)) continue
    if (prog === 'git') { const i = tokens.findIndex((t, k) => k > 0 && !t.startsWith('-') && tokens[k - 1] !== '-C' && tokens[k - 1] !== '-c'); if (i > 0) tokens.splice(1, i - 1) }
    let intent = 'exec'
    if (VALIDATE.test(part)) intent = 'validate'
    else if (prog === 'git' || prog === 'gh') intent = DELIVER.test(part) ? 'deliver' : 'vcs'
    else if (DELIVER.test(part)) intent = 'deliver'
    else if (prog === 'sed' && /\s-i\b/.test(part)) intent = 'write'
    else if (INSPECT.test(prog)) intent = 'inspect'
    else if (PACKAGE.test(prog) && /\b(install|add|ci|i|sync)\b/.test(tokens[1] ?? '')) intent = 'package'
    else if (NETWORK.test(prog)) intent = 'network'
    else if (/^(mv|cp|rm|mkdir|touch|tee|ln|chmod)$/.test(prog) || /(?:^|\s)>{1,2}\s*[^&\s]/.test(part)) intent = 'write'
    const label = intent === 'validate' ? part.match(VALIDATE)[0].replace(/\s+/g, ' ') : prog === 'git' || prog === 'gh' || PACKAGE.test(prog) ? tokens.slice(0, 2).join(' ') : prog
    const files = intent === 'inspect' && /^(cat|head|tail|sed|nl|wc|less)$/.test(prog) ? tokens.slice(1).filter(t => !t.startsWith('-') && /[./]/.test(t) && !/^\d/.test(t) && !/[*?$|<>]/.test(t)).map(t => t.replace(/^['"]|['"]$/g, '')) : []
    const host = intent === 'network' ? hostOf(part.match(/https?:\/\/[^\s'"]+/)?.[0] ?? urls[0] ?? '') : null
    out.push({ prog, intent, label: label.slice(0, 60), files, host, text: part.slice(0, 200) })
  }
  return out
}

const hostOf = u => { try { const x = new URL(u); return /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(x.hostname) ? `localhost:${x.port || (x.protocol === 'https:' ? 443 : 80)}` : x.hostname } catch { return null } }

function patchFiles(args) {
  const text = String(typeof args === 'string' ? args : args?.patch ?? args?.input ?? '').replace(/\\n/g, '\n')
  return [...new Set([...text.matchAll(/\*\*\* (?:Update|Add|Delete) File: ([^\n"\\]+)/g)].map(m => m[1].trim()))]
}

/** Classify a tool call into one action category and the resources it touched. */
function classify(e) {
  const raw = String(e.name ?? ''), name = shortName(raw), args = argsOf(e), server = mcpServer(raw)
  const file = typeof args === 'object' ? args.file_path ?? args.path ?? args.notebook_path ?? args.filename ?? args.target_file ?? null : null
  const url = typeof args === 'object' ? args.url ?? args.input?.url ?? (Array.isArray(args.actions) ? args.actions.find(a => a?.input?.url)?.input?.url : null) : null
  if (server && BROWSER_SERVER.test(server) || /^(navigate|computer|screenshot|preview_\w+|browser_\w+|read_page|find|form_input|javascript_tool|get_page_text|read_console_messages|read_network_requests|resize_window|tabs_\w+)$/i.test(name) && server) {
    const target = url ? hostOf(url) : args?.name ? `preview:${args.name}` : null
    return { cat: 'browser', name, server, resources: target ? [{ kind: 'service', id: target }] : [{ kind: 'service', id: 'browser' }] }
  }
  if (READ.test(name)) return { cat: 'read', name, server, resources: file ? [{ kind: 'file', id: String(file), op: 'read' }] : [] }
  if (WRITE.test(name)) { const files = file ? [file] : patchFiles(args); return { cat: 'write', name, server, resources: files.map(f => ({ kind: 'file', id: String(f), op: 'write' })) } }
  if (SEARCH.test(name)) return { cat: 'search', name, server, resources: file ? [{ kind: 'file', id: String(file), op: 'search' }] : [] }
  if (WEB.test(name)) { const h = url ? hostOf(url) : 'web search'; return { cat: 'web', name, server, resources: [{ kind: 'external', id: h ?? 'web' }] } }
  if (DELEGATE.test(name)) { const label = args?.subagent_type ?? args?.description ?? args?.to ?? args?.subagent_id ?? args?.agent_id ?? 'subagent'; return { cat: 'delegate', name, server, resources: [{ kind: 'agent', id: String(label).slice(0, 48) }] } }
  if (PLAN.test(name)) return { cat: 'plan', name, server, resources: [] }
  if (SKILL.test(name)) return { cat: 'skill', name, server, resources: [{ kind: 'skill', id: String(args?.name ?? args?.skill ?? 'skill') }] }
  if (SHELL.test(name)) {
    const cmds = commandsOf(name, args).flatMap(parseShell), files = patchFiles(args)
    const order = ['deliver', 'validate', 'write', 'package', 'network', 'vcs', 'exec', 'inspect']
    const top = order.find(k => cmds.some(c => c.intent === k)) ?? (files.length ? 'write' : 'exec')
    const cat = top === 'validate' ? 'validate' : top === 'deliver' || top === 'vcs' ? 'vcs' : top === 'write' ? 'write' : top === 'inspect' ? 'read' : 'exec'
    const resources = [
      ...cmds.filter(c => c.intent !== 'inspect' && c.intent !== 'write').map(c => ({ kind: 'toolchain', id: c.label, intent: c.intent })),
      ...cmds.flatMap(c => c.files.map(f => ({ kind: 'file', id: f, op: 'read' }))),
      ...cmds.filter(c => c.host).map(c => ({ kind: c.host.startsWith('localhost') ? 'service' : 'external', id: c.host })),
      ...files.map(f => ({ kind: 'file', id: f, op: 'write' })),
    ]
    return { cat, name, server, resources, commands: cmds }
  }
  if (server) return { cat: 'other', name, server, resources: [{ kind: 'mcp', id: server }] }
  return { cat: 'other', name, server, resources: file ? [{ kind: 'file', id: String(file), op: 'read' }] : [] }
}

/** Group a file into the module of the software it belongs to. */
function moduleOf(file, root, deep = []) {
  const abs = path.isAbsolute(file) ? path.normalize(file) : path.join(root || '/', file)
  if (root && (abs === root || abs.startsWith(root + path.sep))) {
    const parts = path.relative(root, abs).split(path.sep)
    if (parts.length === 1) return { module: '(project root)', rel: parts[0], inside: true }
    const rel = parts.join('/')
    const base = deep.find(d => rel.startsWith(d + '/'))
    const skip = base ? base.split('/').length : 0
    const depth = skip + (CONTAINERS.has(parts[skip]) && parts.length > skip + 2 ? 2 : 1)
    return { module: parts.slice(0, Math.min(depth, parts.length - 1)).join('/') || '(project root)', rel, inside: true }
  }
  const home = abs.match(/^\/(?:Users|home)\/[^/]+/)?.[0]
  const shown = home ? '~' + abs.slice(home.length) : abs
  const parts = shown.split('/')
  return { module: 'outside · ' + parts.slice(0, Math.min(parts.length - 1, 3)).join('/'), rel: shown, inside: false }
}

function commonRoot(files) {
  const abs = files.filter(f => path.isAbsolute(f)).map(f => path.dirname(path.normalize(f)).split(path.sep))
  if (!abs.length) return null
  const counts = new Map()
  for (const parts of abs) for (let i = 3; i <= Math.min(parts.length, 6); i++) { const p = parts.slice(0, i).join(path.sep); counts.set(p, (counts.get(p) ?? 0) + 1) }
  const need = abs.length * 0.5
  return [...counts].filter(([, n]) => n >= need).sort((a, b) => b[0].length - a[0].length)[0]?.[0] ?? null
}

/** Analyse one run. `thread` supplies the working directory when it was recorded. */
export function learnRun(events, thread = {}) {
  const results = new Map(), pendingByName = new Map()
  for (const e of events) if (e.kind === 'tool.result') { if (e.callId) results.set(e.callId, e) }
  const calls = []
  for (const e of events) {
    if (e.kind === 'tool.call') { const c = { seq: e.seq, ts: e.ts, raw: e.name, args: argsOf(e), ...classify(e) }; c.result = e.callId ? results.get(e.callId) ?? null : null; calls.push(c); if (!e.callId) { const q = pendingByName.get(e.name) ?? []; q.push(c); pendingByName.set(e.name, q) } }
    else if (e.kind === 'tool.result' && !e.callId) { const q = pendingByName.get(e.name); const c = q?.shift(); if (c) c.result = e }
    else if (e.kind === 'policy.decision' && e.data?.decision && e.data.decision !== 'allow') { const c = calls.findLast(x => x.raw === e.name); if (c) c.policy = e.data.decision }
  }
  for (const c of calls) {
    const out = outputOf(c.result)
    c.ok = c.result ? !(c.result.status === 'error' || c.result.data?.isError === true || ((c.cat === 'validate' || c.cat === 'exec' || c.cat === 'vcs') && FAILED_OUTPUT.test(out.slice(0, 20000)))) : null
    if (c.policy && c.policy !== 'allow') c.ok = false
  }

  const files = calls.flatMap(c => c.resources.filter(r => r.kind === 'file').map(r => r.id))
  const root = thread.cwd && path.isAbsolute(thread.cwd) ? path.normalize(thread.cwd) : commonRoot(files)
  // When most files share one directory (a monorepo folder, a work tree), group one level below it.
  const deep = []
  if (root) {
    let rels = files.map(f => path.isAbsolute(f) ? path.relative(root, path.normalize(f)) : f).filter(r => r && !r.startsWith('..')).map(r => r.split(path.sep))
    let prefix = []
    for (let level = 0; level < 3 && rels.length >= 5; level++) {
      const counts = new Map(); for (const r of rels) if (r.length > level + 2) counts.set(r[level], (counts.get(r[level]) ?? 0) + 1)
      const [top, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? []
      if (!top || n < rels.length * 0.7 || CONTAINERS.has(top)) break
      prefix.push(top); rels = rels.filter(r => r[level] === top); deep.unshift(prefix.join('/'))
    }
  }
  const moduleOf_ = (f) => moduleOf(f, root, deep)
  const comps = new Map(), fileStats = new Map(), edges = new Map(), rereadSeqs = [], waste = { rereadCalls: 0, rereadChars: 0, retryCalls: 0, retryChars: 0 }
  const comp = (kind, id) => { const key = `${kind}:${id}`; let x = comps.get(key); if (!x) { x = { id: key, kind, label: id, calls: 0, reads: 0, writes: 0, runs: 0, failures: 0, files: new Set(), firstSeq: null, lastSeq: null }; comps.set(key, x) } return x }

  let prevKeys = [], prevCat = null
  const timeline = []
  for (const c of calls) {
    const keys = []
    for (const r of c.resources) {
      let x
      if (r.kind === 'file') {
        const m = moduleOf_(r.id)
        x = comp(m.inside ? 'module' : 'outside', m.module); x.files.add(m.rel)
        let f = fileStats.get(m.rel); if (!f) { f = { path: m.rel, module: m.module, reads: 0, rereads: 0, writes: 0, searches: 0, seqs: [], readSinceWrite: false, lastWriteSeq: null, validatedAfterWrite: null }; fileStats.set(m.rel, f) }
        if (r.op === 'write') { x.writes++; f.writes++; f.readSinceWrite = false; f.lastWriteSeq = c.seq; f.validatedAfterWrite = false }
        else if (r.op === 'search') { f.searches++ }
        else { x.reads++; if (f.readSinceWrite) { f.rereads++; rereadSeqs.push(c.seq); waste.rereadChars += outputOf(c.result).length; waste.rereadCalls++ } f.reads++; f.readSinceWrite = true }
        if (f.seqs.length < 30) f.seqs.push(c.seq)
      } else { x = comp(r.kind, r.id); x.runs++ }
      x.calls++; if (c.ok === false) x.failures++
      x.firstSeq ??= c.seq; x.lastSeq = c.seq
      if (!keys.includes(x.id)) keys.push(x.id)
    }
    if (c.cat === 'validate' && c.ok) for (const f of fileStats.values()) if (f.validatedAfterWrite === false) f.validatedAfterWrite = true
    if (timeline.length < 800) timeline.push({ seq: c.seq, cat: c.cat, ok: c.ok, tool: c.name, comps: keys.slice() })
    if (keys.length) {
      for (const a of prevKeys) for (const b of keys) if (a !== b) {
        const k = `${a}→${b}`; let ed = edges.get(k)
        if (!ed) { ed = { from: a, to: b, count: 0, relations: {}, seqs: [] }; edges.set(k, ed) }
        ed.count++; const rel = `${prevCat}→${c.cat}`; ed.relations[rel] = (ed.relations[rel] ?? 0) + 1; if (ed.seqs.length < 12) ed.seqs.push(c.seq)
      }
      prevKeys = keys.slice(0, 3); prevCat = c.cat
    }
  }

  // Edit → validate loops: every validation run, what changed since the previous one, and whether it passed.
  const loops = []
  let dirty = new Set(), streak = 0
  for (const c of calls) {
    for (const r of c.resources) if (r.kind === 'file' && r.op === 'write') dirty.add(moduleOf_(r.id).rel)
    if (c.cat !== 'validate') continue
    const command = c.resources.find(r => r.kind === 'toolchain' && r.intent === 'validate')?.id ?? c.name
    streak = c.ok === false ? streak + 1 : 0
    loops.push({ seq: c.seq, command, ok: c.ok, changed: [...dirty].slice(0, 20), changedCount: dirty.size, failStreak: streak })
    if (c.ok !== false) dirty = new Set()
  }
  const cycles = []
  for (let i = 0; i < loops.length; i++) if (loops[i].ok === false) { let j = i; while (j < loops.length && loops[j].ok === false) j++; cycles.push({ startSeq: loops[i].seq, attempts: j - i + (j < loops.length ? 1 : 0), fixedAtSeq: j < loops.length ? loops[j].seq : null, command: loops[i].command }); i = j }

  // Recovery: what the agent did next after each failed call.
  const recovery = []
  for (let i = 0; i < calls.length; i++) {
    const c = calls[i]; if (c.ok !== false) continue
    const next = calls[i + 1]
    const sameArgs = next && next.raw === c.raw && JSON.stringify(next.args) === JSON.stringify(c.args)
    const how = !next ? 'ended' : sameArgs ? 'retried unchanged' : next.raw === c.raw ? 'adjusted arguments' : 'switched tool'
    if (sameArgs) { waste.retryCalls++; waste.retryChars += outputOf(next.result).length + JSON.stringify(next.args ?? '').length }
    const later = calls.slice(i + 1, i + 6).find(x => x.ok && (x.raw === c.raw || x.cat === c.cat))
    recovery.push({ seq: c.seq, tool: c.name, cat: c.cat, how, recovered: !!later, recoveredAtSeq: later?.seq ?? null, error: outputOf(c.result).replace(/\s+/g, ' ').slice(0, 160), policy: c.policy ?? null })
  }

  // Work strip: one cell per call, so the UI can draw the run's shape.
  const step = Math.max(1, Math.ceil(calls.length / STRIP))
  const strip = calls.filter((_, i) => i % step === 0).map(c => ({ seq: c.seq, cat: c.cat, ok: c.ok }))
  const mix = Object.fromEntries(CATS.map(k => [k, 0])); for (const c of calls) mix[c.cat]++

  const firstWrite = calls.findIndex(c => c.cat === 'write')
  const writes = calls.filter(c => c.cat === 'write').length
  const changedFiles = [...fileStats.values()].filter(f => f.writes)
  const unverified = loops.length || changedFiles.length ? changedFiles.filter(f => f.validatedAfterWrite === false) : []
  const browserChecks = calls.filter(c => c.cat === 'browser')
  const uiChanged = changedFiles.filter(f => /\.(tsx|jsx|vue|svelte|css|scss|html)$/.test(f.path))
  const lessons = []
  const L = (kind, tone, title, detail, seqs = [], metric = null) => lessons.push({ kind, tone, title, detail, seqs: seqs.slice(0, 20), metric })

  if (calls.length >= 8 && firstWrite > 0) {
    const share = firstWrite / calls.length
    if (share >= 0.5) L('late-first-edit', 'warn', 'Most of the run was exploration', `${firstWrite} of ${calls.length} calls (${Math.round(share * 100)}%) came before the first change. Context the agent had to rediscover is a candidate for AGENTS.md or a skill.`, [calls[firstWrite].seq], share)
  }
  if (calls.length >= 8 && writes === 0 && mix.read + mix.search > calls.length * 0.5) L('read-only', 'info', 'No changes made', `${mix.read + mix.search} of ${calls.length} calls read or searched; nothing was written.`, [], 0)
  const rereads = [...fileStats.values()].filter(f => f.rereads >= 2).sort((a, b) => b.rereads - a.rereads)
  if (rereads.length) L('rereads', 'warn', `${rereads.length} file${rereads.length === 1 ? ' was' : 's were'} re-read without changing`, `${rereads.slice(0, 3).map(f => `${f.path} (${f.reads} reads)`).join(', ')}. Re-reads between writes usually mean the content fell out of context.`, rereads[0].seqs, rereads.reduce((s, f) => s + f.rereads, 0))
  const churn = changedFiles.filter(f => f.writes >= 4).sort((a, b) => b.writes - a.writes)
  if (churn.length) L('churn', 'warn', `${churn.length} file${churn.length === 1 ? '' : 's'} edited 4 or more times`, `${churn.slice(0, 3).map(f => `${f.path} × ${f.writes}`).join(', ')}. Repeated edits to one file mark the hardest part of the change.`, churn[0].seqs, churn[0].writes)
  for (const cy of cycles.filter(c => c.attempts >= 2).slice(0, 3)) L('fix-cycle', cy.fixedAtSeq ? 'info' : 'bad', cy.fixedAtSeq ? `${cy.command} passed after ${cy.attempts} attempts` : `${cy.command} never passed`, cy.fixedAtSeq ? `Failed ${cy.attempts - 1} time${cy.attempts === 2 ? '' : 's'} from #${cy.startSeq} before passing at #${cy.fixedAtSeq}.` : `Failed from #${cy.startSeq} and no later run of it passed.`, [cy.startSeq, cy.fixedAtSeq].filter(x => x != null), cy.attempts)
  if (changedFiles.length && !loops.length) L('never-validated', 'bad', 'Changes were never validated', `${changedFiles.length} file${changedFiles.length === 1 ? '' : 's'} changed and no test, type check, lint or build ran.`, changedFiles.slice(0, 5).map(f => f.lastWriteSeq), changedFiles.length)
  else if (unverified.length) L('unverified-tail', 'warn', `${unverified.length} file${unverified.length === 1 ? '' : 's'} changed after the last passing check`, unverified.slice(0, 4).map(f => f.path).join(', '), unverified.map(f => f.lastWriteSeq), unverified.length)
  if (uiChanged.length && !browserChecks.length) L('ui-unseen', 'warn', 'Interface changed but never opened', `${uiChanged.length} interface file${uiChanged.length === 1 ? '' : 's'} changed with no browser or preview call recorded.`, uiChanged.slice(0, 5).map(f => f.lastWriteSeq), uiChanged.length)
  const blind = recovery.filter(r => r.how === 'retried unchanged')
  if (blind.length >= 2) L('blind-retry', 'warn', `${blind.length} failures were retried with identical arguments`, `Most common: ${mostCommon(blind.map(r => r.tool))}. An identical retry only helps with transient errors.`, blind.map(r => r.seq), blind.length)
  const unrecovered = recovery.filter(r => !r.recovered && !r.policy)
  if (recovery.length >= 3) L('recovery', unrecovered.length > recovery.length / 2 ? 'bad' : 'info', `Recovered from ${recovery.length - unrecovered.length} of ${recovery.length} failures`, unrecovered.length ? `Not recovered within five calls: ${unrecovered.slice(0, 3).map(r => `#${r.seq} ${r.tool}`).join(', ')}.` : 'Every failure was followed by a successful call of the same kind within five calls.', unrecovered.map(r => r.seq), (recovery.length - unrecovered.length) / recovery.length)
  const denied = recovery.filter(r => r.policy)
  if (denied.length) L('policy', 'info', `Policy stopped ${denied.length} call${denied.length === 1 ? '' : 's'}`, denied.slice(0, 3).map(r => `#${r.seq} ${r.tool} (${r.policy})`).join(', '), denied.map(r => r.seq), denied.length)
  const outside = [...comps.values()].filter(x => x.kind === 'outside' && x.writes)
  if (outside.length) L('outside-writes', 'warn', 'Wrote outside the project', outside.map(x => x.label.replace('outside · ', '')).join(', '), [outside[0].firstSeq], outside.reduce((s, x) => s + x.writes, 0))
  const delegated = calls.filter(c => c.cat === 'delegate')
  if (delegated.length >= 3) L('delegation', 'info', `Delegated ${delegated.length} times`, `To ${[...new Set(delegated.flatMap(c => c.resources.map(r => r.id)))].slice(0, 4).join(', ')}.`, delegated.map(c => c.seq), delegated.length)
  const failingTool = [...comps.values()].filter(x => x.kind === 'toolchain' && x.failures >= 3).sort((a, b) => b.failures - a.failures)[0]
  if (failingTool) L('failing-command', 'warn', `${failingTool.label} failed ${failingTool.failures} of ${failingTool.runs} times`, 'The command that failed most in this run.', [], failingTool.failures)

  // Row markers for the trajectory: what each event meant for the run, keyed by sequence number.
  const marks = {}
  const mark = (seq, kind, label, tone = 'info') => { if (seq == null) return; (marks[seq] ??= []).some(m => m.kind === kind) || marks[seq].push({ kind, label, tone }) }
  if (firstWrite >= 0) mark(calls[firstWrite].seq, 'first-change', 'First change', 'info')
  for (const seq of rereadSeqs) mark(seq, 'reread', 'Re-read', 'warn')
  for (const l of loops) mark(l.seq, 'check', l.ok === false ? (l.failStreak > 1 ? `Check failed ×${l.failStreak}` : 'Check failed') : l.ok ? 'Check passed' : 'Check', l.ok === false ? 'bad' : 'ok')
  for (const r of recovery) { if (r.how === 'retried unchanged') mark(r.seq, 'blind-retry', 'Retried unchanged', 'warn'); if (!r.recovered && !r.policy) mark(r.seq, 'unrecovered', 'Not recovered', 'bad') }
  for (const f of unverified) mark(f.lastWriteSeq, 'unverified', 'Unchecked change', 'warn')
  for (const c of calls) if (c.resources.some(r => r.kind === 'file' && r.op === 'write' && !moduleOf_(r.id).inside)) mark(c.seq, 'outside-write', 'Outside project', 'bad')

  // Reach: every service, host and place outside the project the run touched, for policy review.
  const reach = [...comps.values()].filter(x => x.kind === 'external' || x.kind === 'service' || x.kind === 'mcp' || (x.kind === 'outside')).map(x => ({ kind: x.kind, target: x.label.replace(/^outside · /, ''), calls: x.calls, writes: x.writes, failures: x.failures, firstSeq: x.firstSeq, local: /^(localhost|preview:|browser$)/.test(x.label) })).sort((a, b) => b.writes - a.writes || b.calls - a.calls)
  waste.tokens = Math.round((waste.rereadChars + waste.retryChars) / 4)

  const components = [...comps.values()].map(x => ({ ...x, files: [...x.files].slice(0, 40), fileCount: x.files.size })).sort((a, b) => b.calls - a.calls)
  const shape = summarize({ calls, firstWrite, changedFiles, comps: components, loops, cycles, unverified })
  return {
    root: root ? root.replace(/^\/(?:Users|home)\/[^/]+/, '~') : null, shape,
    totals: { calls: calls.length, writes, changedFiles: changedFiles.length, modules: components.filter(x => x.kind === 'module').length, validations: loops.length, validationFailures: loops.filter(l => l.ok === false).length, failures: recovery.length, recovered: recovery.filter(r => r.recovered).length, explorationShare: calls.length && firstWrite >= 0 ? +(firstWrite / calls.length).toFixed(3) : null, unverified: unverified.length, browserChecks: browserChecks.length, delegations: delegated.length },
    mix, strip, stripStep: step, timeline,
    components: components.slice(0, 60),
    interactions: [...edges.values()].sort((a, b) => b.count - a.count).slice(0, 80),
    files: [...fileStats.values()].map(({ readSinceWrite, ...f }) => f).sort((a, b) => b.writes - a.writes || b.reads - a.reads).slice(0, 200),
    loops: loops.slice(0, 200), cycles, recovery: recovery.slice(0, 200), lessons, marks, reach, waste,
    note: 'Derived from recorded tool calls and results. A validation is a test, type check, lint or build command; pass or fail comes from the result status and exit codes in its output.',
  }
}

function mostCommon(list) { const m = new Map(); for (const x of list) m.set(x, (m.get(x) ?? 0) + 1); return [...m].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '' }

function summarize({ calls, firstWrite, changedFiles, comps, loops, cycles, unverified }) {
  if (!calls.length) return 'No tool calls were recorded.'
  const parts = []
  parts.push(firstWrite < 0 ? `Made ${calls.length} tool calls without changing a file` : `Explored for ${firstWrite} call${firstWrite === 1 ? '' : 's'} before the first change`)
  const mods = new Set(changedFiles.map(f => f.module))
  if (changedFiles.length) parts.push(`changed ${changedFiles.length} file${changedFiles.length === 1 ? '' : 's'} in ${mods.size} module${mods.size === 1 ? '' : 's'}`)
  if (loops.length) { const failed = loops.filter(l => l.ok === false).length; parts.push(`validated ${loops.length} time${loops.length === 1 ? '' : 's'}${failed ? ` (${failed} failed${cycles.some(c => c.fixedAtSeq) ? ', then passed' : ''})` : ''}`) }
  else if (changedFiles.length) parts.push('never ran a test, type check or build')
  const services = comps.filter(x => x.kind === 'service' || x.kind === 'external').length
  if (services) parts.push(`reached ${services} service${services === 1 ? '' : 's'}`)
  let s = parts.join(', ')
  if (unverified.length && loops.length) s += `, and ended with ${unverified.length} file${unverified.length === 1 ? '' : 's'} changed after the last passing check`
  return s + '.'
}

/** Aggregate lessons across many runs: what keeps happening, by harness and across the software. */
export function learnAcross(items) {
  const byHarness = new Map(), lessonKinds = new Map(), files = new Map(), commands = new Map(), modules = new Map()
  let runs = 0
  const waste = []
  for (const { thread, learn } of items) {
    if (!learn.totals.calls) continue
    runs++
    const h = thread.harness ?? thread.source ?? 'unknown'
    let x = byHarness.get(h); if (!x) { x = { harness: h, runs: 0, calls: 0, changedRuns: 0, validatedRuns: 0, unverifiedRuns: 0, failures: 0, recovered: 0, exploration: [], browserRuns: 0, rereads: 0, blindRetries: 0, wasteTokens: 0, validations: 0, validationFailures: 0 }; byHarness.set(h, x) }
    x.runs++; x.calls += learn.totals.calls; x.failures += learn.totals.failures; x.recovered += learn.totals.recovered
    x.rereads += learn.waste?.rereadCalls ?? 0; x.blindRetries += learn.waste?.retryCalls ?? 0; x.wasteTokens += learn.waste?.tokens ?? 0; x.validations += learn.totals.validations; x.validationFailures += learn.totals.validationFailures
    waste.push({ id: thread.id, title: thread.title, harness: h, project: thread.meta?.project ?? null, tokens: learn.waste?.tokens ?? 0, rereads: learn.waste?.rereadCalls ?? 0, retries: learn.waste?.retryCalls ?? 0 })
    if (learn.totals.changedFiles) { x.changedRuns++; if (learn.totals.validations) x.validatedRuns++; if (learn.totals.unverified || !learn.totals.validations) x.unverifiedRuns++; if (learn.totals.browserChecks) x.browserRuns++ }
    if (learn.totals.explorationShare != null) x.exploration.push(learn.totals.explorationShare)
    for (const l of learn.lessons) { let k = lessonKinds.get(l.kind); if (!k) { k = { kind: l.kind, tone: l.tone, title: l.title, runs: 0, examples: [] }; lessonKinds.set(l.kind, k) } k.runs++; if (k.examples.length < 6) k.examples.push({ id: thread.id, title: thread.title, detail: l.title, seq: l.seqs[0] ?? null }) }
    const project = learn.root ?? thread.meta?.project ?? '–'
    for (const f of learn.files) if (f.writes) { const key = `${project}::${f.path}`; let y = files.get(key); if (!y) { y = { project, path: f.path, runs: 0, writes: 0, rereads: 0, ids: [] }; files.set(key, y) } y.runs++; y.writes += f.writes; y.rereads += f.rereads; if (y.ids.length < 5) y.ids.push(thread.id) }
    for (const c of learn.components) {
      if (c.kind === 'toolchain') { let y = commands.get(c.label); if (!y) { y = { command: c.label, runs: 0, calls: 0, failures: 0 }; commands.set(c.label, y) } y.runs++; y.calls += c.runs; y.failures += c.failures }
      if (c.kind === 'module') { const key = `${project}::${c.label}`; let y = modules.get(key); if (!y) { y = { project, module: c.label, runs: 0, writes: 0, reads: 0, failures: 0 }; modules.set(key, y) } y.runs++; y.writes += c.writes; y.reads += c.reads; y.failures += c.failures }
    }
  }
  const median = a => { if (!a.length) return null; const s = [...a].sort((p, q) => p - q); return s[Math.floor(s.length / 2)] }
  return {
    runs,
    waste: { tokens: waste.reduce((a, w) => a + w.tokens, 0), runs: waste.filter(w => w.tokens).sort((a, b) => b.tokens - a.tokens).slice(0, 20) },
    harnesses: [...byHarness.values()].map(({ exploration, ...x }) => ({ ...x, explorationMedian: median(exploration) })).sort((a, b) => b.runs - a.runs),
    lessons: [...lessonKinds.values()].sort((a, b) => b.runs - a.runs),
    hotFiles: [...files.values()].filter(f => f.runs >= 2 || f.writes >= 6).sort((a, b) => b.runs - a.runs || b.writes - a.writes).slice(0, 25),
    commands: [...commands.values()].filter(c => c.calls >= 2).sort((a, b) => b.failures - a.failures || b.calls - a.calls).slice(0, 25),
    modules: [...modules.values()].sort((a, b) => b.writes - a.writes || b.reads - a.reads).slice(0, 30),
  }
}

/** Behaviour of one set of runs as rates, so two releases can be compared on how they work, not only on outcomes. */
export function behaviour(items) {
  const L = items.map(i => i.learn).filter(l => l.totals.calls)
  const changed = L.filter(l => l.totals.changedFiles)
  const sum = (f) => L.reduce((a, l) => a + f(l), 0)
  const rate = (n, d) => d ? n / d : null
  const exp = L.map(l => l.totals.explorationShare).filter(x => x != null).sort((a, b) => a - b)
  return {
    runs: L.length, changedRuns: changed.length,
    metrics: {
      validatedShare: rate(changed.filter(l => l.totals.validations).length, changed.length),
      unverifiedShare: rate(changed.filter(l => l.totals.unverified || !l.totals.validations).length, changed.length),
      uiOpenedShare: rate(changed.filter(l => l.totals.browserChecks).length, changed.length),
      recoveryRate: rate(sum(l => l.totals.recovered), sum(l => l.totals.failures)),
      rereadsPerRun: rate(sum(l => l.waste?.rereadCalls ?? 0), L.length),
      blindRetriesPerRun: rate(sum(l => l.waste?.retryCalls ?? 0), L.length),
      callsPerRun: rate(sum(l => l.totals.calls), L.length),
      explorationMedian: exp.length ? exp[Math.floor(exp.length / 2)] : null,
      wasteTokensPerRun: rate(sum(l => l.waste?.tokens ?? 0), L.length),
    },
  }
}

// Which direction is better for each behaviour metric, and how big a change counts as a shift worth a look.
const BETTER = { validatedShare: 'up', unverifiedShare: 'down', uiOpenedShare: 'up', recoveryRate: 'up', rereadsPerRun: 'down', blindRetriesPerRun: 'down', callsPerRun: 'down', explorationMedian: 'down', wasteTokensPerRun: 'down' }
const LABEL = { validatedShare: 'Checked their changes', unverifiedShare: 'Ended with unchecked changes', uiOpenedShare: 'Opened the interface after changing it', recoveryRate: 'Recovered from failures', rereadsPerRun: 'Re-reads per run', blindRetriesPerRun: 'Identical retries per run', callsPerRun: 'Tool calls per run', explorationMedian: 'Calls before the first change (median share)', wasteTokensPerRun: 'Tokens spent on re-reads and retries per run' }
const SHARE = new Set(['validatedShare', 'unverifiedShare', 'uiOpenedShare', 'recoveryRate', 'explorationMedian'])

/** Compare two sets of runs (for example a release candidate against production) on how they worked. */
export function compareBehaviour(baseItems, headItems) {
  const a = behaviour(baseItems), b = behaviour(headItems)
  const rows = Object.keys(BETTER).map(k => {
    const x = a.metrics[k], y = b.metrics[k]
    if (x == null || y == null) return { key: k, label: LABEL[k], base: x, head: y, share: SHARE.has(k), change: null, verdict: 'unknown' }
    const change = y - x
    const big = SHARE.has(k) ? Math.abs(change) >= 0.15 : Math.abs(change) >= Math.max(0.5, Math.abs(x) * 0.25)
    const worse = BETTER[k] === 'up' ? change < 0 : change > 0
    return { key: k, label: LABEL[k], base: x, head: y, share: SHARE.has(k), change, verdict: !big ? 'same' : worse ? 'worse' : 'better' }
  })
  return { base: { runs: a.runs, changedRuns: a.changedRuns }, head: { runs: b.runs, changedRuns: b.changedRuns }, rows, worse: rows.filter(r => r.verdict === 'worse').map(r => r.label), note: 'Behaviour is measured from recorded tool calls. A share changes by 15 points or a count by 25% before it is called a shift. It is advisory and does not change the release gate.' }
}
