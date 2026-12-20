#!/usr/bin/env node
// aho — Agent Harness Observability CLI.
// Talks to a running `aho serve` (AHO_URL, default http://127.0.0.1:7070); if no
// server is reachable it operates directly on the local data dir, so every
// command works from any terminal, script, CI job or harness hook.

import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { route } from '../src/core.mjs'
import { newId } from '../src/schema.mjs'

const AHO_URL = process.env.AHO_URL ?? 'http://127.0.0.1:7070'
const argv = process.argv.slice(2)
const [cmd, ...rest] = argv

// ------------------------------------------------------------- arg parsing
function parse(args) {
  const o = { _: [] }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') { o['--'] = args.slice(i + 1); break }
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=')
      const val = v ?? (args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true)
      if (o[k] !== undefined) o[k] = [].concat(o[k], val); else o[k] = val
    } else o._.push(a)
  }
  return o
}
const list = (v) => (v == null ? [] : [].concat(v))

// ------------------------------------------------------------- transport
let local = null
async function call(method, url, body) {
  if (!local) {
    try {
      const res = await fetch(AHO_URL + url, { method, headers: { 'content-type': 'application/json', ...(process.env.AHO_TOKEN ? { authorization: `Bearer ${process.env.AHO_TOKEN}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120000) })
      const json = await res.json()
      if (!res.ok) throw Object.assign(new Error(json.error ?? res.statusText), { remote: true })
      return json
    } catch (err) {
      if (err.remote) throw err
      const { Core } = await import('../src/core.mjs')
      local = new Core()
      if (process.env.AHO_DEBUG) console.error(`[aho] server not reachable at ${AHO_URL}; using local data dir ${local.dir}`)
    }
  }
  const out = await route(local, method, url, body)
  if (out.status >= 400) throw new Error(out.body.error)
  return out.body
}

// ------------------------------------------------------------- output helpers
const C = process.stdout.isTTY && !process.env.NO_COLOR ? { r: '\x1b[31m', g: '\x1b[32m', y: '\x1b[33m', b: '\x1b[34m', m: '\x1b[35m', c: '\x1b[36m', d: '\x1b[2m', B: '\x1b[1m', x: '\x1b[0m' } : new Proxy({}, { get: () => '' })
const sevColor = { critical: C.r + C.B, high: C.r, medium: C.y, low: C.c, info: C.d }
const statusColor = { completed: C.g, running: C.b, failed: C.r, aborted: C.y, unknown: C.d }
const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2))
const ago = (ts) => { const s = (Date.now() - ts) / 1000; return s < 60 ? `${s | 0}s` : s < 3600 ? `${(s / 60) | 0}m` : s < 86400 ? `${(s / 3600) | 0}h` : `${(s / 86400) | 0}d` }
const pad = (s, n) => String(s ?? '').slice(0, n).padEnd(n)

async function resolveId(id) {
  if (!id) throw new Error('thread id required (prefix ok)')
  const threads = await call('GET', `/api/threads?limit=5000`)
  const hit = threads.find((t) => t.id === id) ?? threads.filter((t) => t.id.startsWith(id))
  if (Array.isArray(hit)) { if (hit.length === 1) return hit[0].id; if (!hit.length) throw new Error(`no thread matches "${id}"`); throw new Error(`ambiguous id "${id}": ${hit.slice(0, 5).map((t) => t.id).join(', ')}`) }
  return hit.id
}

function parseData(v) { if (v == null || v === true) return undefined; try { return JSON.parse(v) } catch { return v } }

// ------------------------------------------------------------- commands
const commands = {
  async run(a) {
    const { runManaged } = await import('../src/runtime/runtime.mjs')
    const kind = a.provider
    if(kind && !['anthropic','openai'].includes(kind)) throw new Error('Provider must be anthropic or openai')
    const provider = kind ? {kind,origin:kind==='anthropic'?'https://api.anthropic.com':'https://api.openai.com',key:process.env[kind==='anthropic'?'ANTHROPIC_API_KEY':'OPENAI_API_KEY']} : undefined
    if(provider&&!provider.key)throw new Error('Provider API key required in the supervisor environment; existing agent login files are not exposed')
    const result=await runManaged({project:a.project,policyFile:a.policy,argv:a['--'],url:AHO_URL,provider})
    out(result);process.exitCode=result.code
  },
  async serve(a) {
    const { startServer } = await import('../src/server.mjs')
    const port = Number(a.port ?? process.env.AHO_PORT ?? 7070)
    const host = a.host ?? process.env.AHO_HOST ?? '127.0.0.1'
    // --demo serves the corporate demo workspace from its own data dir, seeded on first start.
    a.demo = a.demo === true || process.env.AHO_DEMO === '1'
    const dir = a.demo ? (process.env.AHO_DEMO_DIR ?? path.join(process.env.HOME ?? '.', '.aho-demo')) : undefined
    if (a.demo && a.reset && dir) fs.rmSync(dir, { recursive: true, force: true })
    const { server, core, url } = startServer({ port, host, dir, mode: a.demo ? 'demo' : 'live' })
    if (a.demo) { const { ensureDemo } = await import('../src/demo/enterprise.mjs'); const r = ensureDemo(core); if (r) console.log(`${C.d}seeded demo workspace: ${r.runs} runs, ${r.approvals} approvals${C.x}`) }
    server.on('error', async (err) => {
      if (err.code !== 'EADDRINUSE') { console.error(`${C.r}error:${C.x} ${err.message}`); process.exit(1) }
      const existing = await fetch(`http://${host}:${port}/api/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).catch(() => null)
      if (existing?.ok) console.error(`${C.y}aho is already running${C.x} at ${C.c}http://${host}:${port}${C.x} (data: ${existing.dataDir}, threads: ${existing.threads}).\nOpen it, or start another instance with ${C.B}--port ${port + 1}${C.x}.`)
      else console.error(`${C.r}port ${port} is in use by another program.${C.x} Start on a different port: ${C.B}aho serve --port ${port + 1}${C.x}`)
      process.exit(1)
    })
    server.on('listening', () => {
      console.log(`${C.B}aho${C.x} observability server → ${C.c}${url}${C.x}  ${C.d}(data: ${core.dir}, threads: ${core.store.threads.size})${C.x}`)
      console.log(`${C.d}OTLP/HTTP JSON: POST ${url}/v1/traces · API: ${url}/api · live: ${url}/api/stream${C.x}`)
      if (a.live) commands.live({ ...a, _: [] })
    })
  },

  async demo(a) {
    const result = await call('POST', '/api/demo')
    out(`${C.g}Seeded ${result.seeded} demo threads${C.x} (faults planted in L1–L8). Open the dashboard: ${C.c}${AHO_URL}${C.x}`)
  },

  async live(a) {
    if ((await call('GET', '/api/health')).mode !== 'demo') throw new Error('Live demo events require a server started with --demo')
    const { liveDemo } = await import('../src/demo/seed.mjs')
    const id = a._[0] ?? `live-${newId().slice(0, 6)}`
    const gen = liveDemo(id)
    const every = Number(a.interval ?? 1500)
    console.log(`streaming live demo events into thread ${C.c}${id}${C.x} every ${every}ms (ctrl-c to stop)`)
    for (;;) {
      const { value } = gen.next()
      await call('POST', '/api/ingest', value)
      await new Promise((r) => setTimeout(r, every))
    }
  },

  async import(a) {
    const source = a._[0]
    if (!source) throw new Error('usage: aho import <dsh|claude-code|codex|antigravity|generic> [path] [--limit n]')
    const res = await call('POST', '/api/import', { source, target: a._[1] ? path.resolve(a._[1]) : undefined, limit: Number(a.limit ?? 50) })
    out(`${C.g}imported ${res.imported} thread(s)${C.x} from ${source}`)
    for (const t of res.threads.slice(0, 20)) out(`  ${C.d}${t.id}${C.x}  ${pad(t.title, 60)} ${C.d}${t.events} events${C.x}`)
    if (res.threads.length > 20) out(`  ${C.d}… ${res.threads.length - 20} more${C.x}`)
    for (const e of res.errors) out(`  ${C.r}error${C.x} ${e}`)
  },

  async threads(a) {
    const qs = new URLSearchParams(Object.entries({ q: a.q ?? a._[0], source: a.source, status: a.status, tag: a.tag, limit: a.limit ?? 50 }).filter(([, v]) => v != null && v !== true))
    const ts = await call('GET', `/api/threads?${qs}`)
    if (a.json) return out(ts)
    out(`${C.d}${pad('ID', 14)} ${pad('STATUS', 10)} ${pad('SOURCE', 12)} ${pad('TITLE', 48)} ${pad('TOOLS', 6)} ${pad('ERR', 4)} ${pad('COST', 8)} AGE${C.x}`)
    for (const t of ts) out(`${pad(t.id, 14)} ${statusColor[t.status] ?? ''}${pad(t.status, 10)}${C.x} ${pad(t.source, 12)} ${pad((t.depth ? '↳ ' : '') + t.title, 48)} ${pad(t.stats.toolCalls, 6)} ${t.stats.toolErrors ? C.r : ''}${pad(t.stats.toolErrors, 4)}${C.x} ${pad('$' + t.stats.costUsd.toFixed(3), 8)} ${ago(t.updatedAt)}`)
  },

  async thread(a) {
    const [sub, idArg] = a._
    const body = () => ({ title: a.title, status: a.status, harness: a.harness, model: a.model, notes: a.note ?? a.notes, parentId: a.parent, addTags: list(a.tag).filter((t) => !String(t).startsWith('-')).map((t) => String(t).replace(/^\+/, '')), removeTags: list(a.tag).filter((t) => String(t).startsWith('-')).map((t) => String(t).slice(1)), meta: a.meta ? parseData(a.meta) : undefined })
    switch (sub) {
      case 'create': case 'new': {
        const b = body()
        const t = await call('POST', '/api/threads', { id: a.id, title: a.title ?? 'New thread', harness: a.harness ?? 'cli', source: a.source ?? 'cli', model: a.model, tags: b.addTags, notes: b.notes, parentId: a.parent, cwd: a.cwd ?? process.cwd() })
        return a.quiet ? out(t.id) : out(`${C.g}created${C.x} ${t.id}  ${t.title}`)
      }
      case 'set': case 'update': case 'edit': {
        const id = await resolveId(idArg)
        const b = body()
        if (!b.addTags.length) delete b.addTags
        if (!b.removeTags.length) delete b.removeTags
        const t = await call('PATCH', `/api/threads/${encodeURIComponent(id)}`, b)
        return out(`${C.g}updated${C.x} ${t.id}  title="${t.title}" status=${t.status} tags=[${t.tags.join(', ')}]`)
      }
      case 'rm': case 'delete': {
        const id = await resolveId(idArg)
        await call('DELETE', `/api/threads/${encodeURIComponent(id)}`)
        return out(`${C.r}deleted${C.x} ${id}`)
      }
      case 'append': case 'event': {
        const id = await resolveId(idArg)
        const ev = { kind: a.kind ?? 'log', name: a.name, status: a.error ? 'error' : a.status ?? 'ok', turn: a.turn ? Number(a.turn) : undefined, step: a.step ? Number(a.step) : undefined, callId: a.call, durationMs: a.duration ? Number(a.duration) : undefined, data: parseData(a.data), attrs: parseData(a.attrs) }
        const r = await call('POST', `/api/threads/${encodeURIComponent(id)}/events`, [ev])
        return out(`${C.g}appended${C.x} ${r.appended} event(s) to ${id}`)
      }
      case 'note': case 'annotate': {
        const id = await resolveId(idArg)
        await call('POST', `/api/threads/${encodeURIComponent(id)}/annotate`, { text: a._.slice(2).join(' ') || a.text, atSeq: a.at ? Number(a.at) : null, label: a.label })
        return out(`${C.g}annotated${C.x} ${id}`)
      }
      case 'show': case undefined: default: {
        const id = await resolveId(sub === 'show' ? idArg : sub)
        const t = await call('GET', `/api/threads/${encodeURIComponent(id)}`)
        if (a.json) return out(t)
        out(`${C.B}${t.title}${C.x}  ${statusColor[t.status]}${t.status}${C.x}`)
        out(`${C.d}id${C.x} ${t.id}  ${C.d}harness${C.x} ${t.harness}  ${C.d}model${C.x} ${t.model ?? '-'}  ${C.d}tags${C.x} ${t.tags.join(', ') || '-'}`)
        if (t.parentId) out(`${C.d}parent${C.x} ${t.parentId}`)
        if (t.children.length) out(`${C.d}children${C.x} ${t.children.map((c) => `${c.title} (${c.status})`).join(', ')}`)
        const s = t.stats
        out(`${C.d}events${C.x} ${s.events}  ${C.d}turns${C.x} ${s.turns}  ${C.d}steps${C.x} ${s.steps}  ${C.d}tools${C.x} ${s.toolCalls} (${s.toolErrors} err)  ${C.d}tokens${C.x} ${(s.tokensIn + s.tokensOut).toLocaleString()}  ${C.d}cost${C.x} $${s.costUsd}  ${C.d}duration${C.x} ${(s.durationMs / 1000).toFixed(1)}s`)
        if (t.notes) out(`${C.d}notes${C.x} ${t.notes}`)
      }
    }
  },

  async events(a) {
    const id = await resolveId(a._[0])
    const ev = await call('GET', `/api/threads/${encodeURIComponent(id)}/events?${new URLSearchParams(Object.entries({ kind: a.kind, limit: a.limit }).filter(([, v]) => v))}`)
    if (a.json) return out(ev)
    for (const e of ev) printEvent(e)
  },

  async tail(a) {
    const id = await resolveId(a._[0])
    let after = -1
    console.log(`${C.d}tailing ${id} (ctrl-c to stop)${C.x}`)
    for (;;) {
      const ev = await call('GET', `/api/threads/${encodeURIComponent(id)}/events?after=${after}`)
      for (const e of ev) { printEvent(e); after = Math.max(after, e.seq) }
      await new Promise((r) => setTimeout(r, 1000))
    }
  },

  // Pipe JSONL events from ANY process: `my-agent | aho emit --thread x`
  async emit(a) {
    const id = a.thread ?? a._[0] ?? `stdin-${newId().slice(0, 8)}`
    await call('POST', '/api/threads', { id, title: a.title ?? id, harness: a.harness ?? 'stdin', source: 'cli' })
    const rl = readline.createInterface({ input: process.stdin })
    let n = 0, buf = []
    const flush = async () => { if (!buf.length) return; const b = buf; buf = []; await call('POST', `/api/threads/${encodeURIComponent(id)}/events`, b) }
    for await (const line of rl) {
      if (!line.trim()) continue
      let e
      try { e = JSON.parse(line) } catch { e = { kind: 'log', data: { text: line } } }
      buf.push(e.kind ? e : { kind: 'log', data: e }); n++
      if (buf.length >= 50) await flush()
    }
    await flush()
    console.error(`${C.g}emitted${C.x} ${n} event(s) → ${id}`)
  },

  // Wrap ANY agent CLI: aho wrap --title "codex run" -- codex exec "fix the bug"
  async wrap(a) {
    const argv = a['--']
    if (!argv?.length) throw new Error('usage: aho wrap [--thread id] [--title t] -- <command> [args...]')
    const id = a.thread ?? `wrap-${newId().slice(0, 8)}`
    const started = Date.now()
    await call('POST', '/api/threads', { id, title: a.title ?? argv.join(' ').slice(0, 80), harness: a.harness ?? path.basename(argv[0]), source: 'wrap', cwd: process.cwd(), status: 'running', tags: ['wrapped'], meta: { argv } })
    await call('POST', `/api/threads/${encodeURIComponent(id)}/events`, [{ kind: 'thread.start', data: { argv, cwd: process.cwd() } }, { kind: 'turn.start', turn: 1 }])
    let buf = [], timer = null
    const flush = async () => { clearTimeout(timer); timer = null; if (!buf.length) return; const b = buf; buf = []; try { await call('POST', `/api/threads/${encodeURIComponent(id)}/events`, b) } catch (err) { console.error('[aho]', err.message) } }
    const push = (e) => { buf.push({ turn: 1, ...e, ts: Date.now() }); if (buf.length > 40) flush(); else timer ??= setTimeout(flush, 500) }
    const child = spawn(argv[0], argv.slice(1), { stdio: ['inherit', 'pipe', 'pipe'], env: { ...process.env, AHO_THREAD_ID: id, AHO_URL } })
    const lineHandler = (stream, isErr) => readline.createInterface({ input: stream }).on('line', (line) => {
      (isErr ? process.stderr : process.stdout).write(line + '\n')
      // JSON lines that look like AHO events (or tool/LLM records) are ingested structurally.
      let j = null
      if (line.startsWith('{')) { try { j = JSON.parse(line) } catch {} }
      if (j?.kind) push(j)
      else push({ kind: isErr && /error|fatal|exception|traceback/i.test(line) ? 'error' : 'log', name: isErr ? 'stderr' : 'stdout', status: isErr && /error|fatal|exception|traceback/i.test(line) ? 'error' : 'ok', data: j ?? { text: line.slice(0, 8000) } })
    })
    lineHandler(child.stdout, false); lineHandler(child.stderr, true)
    const code = await new Promise((r) => child.on('close', (c) => r(c ?? 1)))
    push({ kind: 'turn.end', status: code ? 'error' : 'ok', data: { reason: { kind: code ? 'error' : 'completed' }, exitCode: code } })
    push({ kind: 'thread.end', status: code ? 'error' : 'ok', data: { status: code ? 'failed' : 'completed', exitCode: code, durationMs: Date.now() - started } })
    await flush()
    await call('PATCH', `/api/threads/${encodeURIComponent(id)}`, { status: code ? 'failed' : 'completed' })
    console.error(`${C.d}[aho] recorded thread ${id} (exit ${code}) → ${AHO_URL}/#/thread/${id}${C.x}`)
    process.exit(code)
  },

  // Watch transcript files/dirs and re-import on change (live tailing of any harness log).
  async watch(a) {
    const source = a._[0]
    const target = a._[1] ? path.resolve(a._[1]) : undefined
    const { adapters } = await import('../src/adapters/index.mjs')
    const root = target ?? adapters[source]?.defaultRoot?.()
    if (!root) throw new Error('usage: aho watch <dsh|claude-code|codex|generic> [path]')
    console.log(`${C.d}watching ${root} for ${source} transcripts (ctrl-c to stop)${C.x}`)
    const pending = new Set()
    let t = null
    fs.watch(root, { recursive: true }, (_e, f) => {
      if (!f) return
      const full = path.join(fs.statSync(root).isDirectory() ? root : path.dirname(root), f)
      if (!/\.jsonl(\.zstd)?$|\.json$/.test(full)) return
      pending.add(full)
      clearTimeout(t)
      t = setTimeout(async () => {
        for (const file of pending) {
          try { const r = await call('POST', '/api/import', { source, target: file, limit: 1 }); for (const th of r.threads) console.log(`${C.g}↻${C.x} ${pad(th.title, 60)} ${C.d}${th.events} events${C.x}`) } catch (err) { console.error(err.message) }
        }
        pending.clear()
      }, 700)
    })
    await new Promise(() => {})
  },

  async diagnose(a) {
    const id = await resolveId(a._[0])
    const d = await call('GET', `/api/threads/${encodeURIComponent(id)}/diagnose`)
    if (a.json) return out(d)
    out(`${C.B}Diagnosis${C.x} ${id}   health ${d.score >= 80 ? C.g : d.score >= 50 ? C.y : C.r}${d.score}/100${C.x}`)
    out(`${C.B}${d.summary}${C.x}\n`)
    out(`${C.d}Layer health${C.x}`)
    for (const l of [...d.layers].reverse()) {
      const bar = '█'.repeat(Math.round(l.health / 5)).padEnd(20, '░')
      out(`  ${l.id} ${pad(l.name, 28)} ${l.health >= 80 ? C.g : l.health >= 50 ? C.y : C.r}${bar}${C.x} ${pad(l.health, 3)} ${l.findings ? `${sevColor[l.worst]}${l.findings} finding(s)${C.x}` : ''}`)
    }
    out('')
    const chain = new Set(d.chain)
    for (const f of d.findings.sort((x, y) => x.layer.localeCompare(y.layer))) {
      out(`${chain.has(f.id) ? (f.id === d.rootCause?.id ? `${C.r}◉ ROOT${C.x} ` : `${C.y}↳${C.x} `) : '  '}${sevColor[f.severity]}${pad(f.severity.toUpperCase(), 8)}${C.x} ${C.B}${f.layer}${C.x} ${f.title}`)
      out(`     ${f.detail}`)
      if (f.evidence.length) out(`     ${C.d}evidence: seq ${f.evidence.slice(0, 8).map((e) => e.seq).join(', ')}${f.evidenceCount > 8 ? ` (+${f.evidenceCount - 8})` : ''}${C.x}`)
      if (f.suggestion) out(`     ${C.c}fix:${C.x} ${f.suggestion}`)
    }
  },

  async policy(a) {
    const [sub, file] = a._
    if (sub === 'compile') {
      const src = file ? fs.readFileSync(file, 'utf8') : (await call('GET', '/api/policy')).source
      const ir = await call('POST', '/api/policy/compile', { source: src })
      if (a.json) return out(ir)
      out(`${C.B}policy "${ir.name}"${C.x}  ${ir.rules.length} rules · ${ir.limits.length} limits · ${ir.redactions.length} redactions · workspace ${ir.workspace}`)
      for (const i of ir.intents) { out(`${C.m}intent${C.x} "${i.text}" ${C.d}(line ${i.line})${C.x}`); for (const x of i.expandsTo) out(`   ${C.d}→${C.x} ${x}`) }
      for (const r of ir.rules) out(`  ${r.effect === 'deny' ? C.r : r.effect === 'require_approval' ? C.y : C.c}${pad(r.effect, 16)}${C.x} ${r.id} tool ${r.tool.spec} ${r.when ? C.d + JSON.stringify(r.when).slice(0, 110) + C.x : ''}`)
      for (const l of ir.limits) out(`  ${C.y}${pad('limit', 16)}${C.x} ${l.id} ${l.metric} per ${l.scope} ≤ ${l.max}${l.tool ? ` (tool ${l.tool.spec})` : ''}`)
      for (const d of ir.diagnostics) out(`  ${C.y}warning${C.x} line ${d.line}: ${d.message}`)
      return
    }
    if (sub === 'apply' || sub === 'set') {
      const ir = await call('PUT', '/api/policy', { source: fs.readFileSync(file, 'utf8') })
      return out(`${C.g}active policy${C.x} "${ir.name}" (${ir.rules.length} rules, ${ir.limits.length} limits)`)
    }
    if (sub === 'show') return out((await call('GET', '/api/policy')).source)
    if (sub === 'check') {
      const d = await call('POST', '/api/policy/check', { tool: a.tool, args: parseData(a.args) ?? {}, threadId: a.thread ? await resolveId(a.thread) : undefined, workspace: a.workspace })
      if (a.json) return out(d)
      out(`${d.decision === 'allow' ? C.g : d.decision === 'deny' ? C.r : C.y}${d.decision.toUpperCase()}${C.x} ${a.tool}`)
      for (const m of d.matched) out(`  ${m.id} ${m.effect}: ${m.reason}${m.origin ? C.d + ` (from intent "${m.origin}")` + C.x : ''}`)
      process.exitCode = d.decision === 'deny' ? 2 : d.decision === 'require_approval' ? 3 : 0
      return
    }
    throw new Error('usage: aho policy <compile [file] | apply <file> | show | check --tool T --args JSON [--thread id]>')
  },

  // PreToolUse hook for Claude Code / Codex: reads the hook JSON on stdin, records the call,
  // enforces the active policy. Exit 2 blocks the tool (reason on stderr).
  async hook(a) {
    let raw = ''
    for await (const c of process.stdin) raw += c
    let h = {}
    try { h = JSON.parse(raw || '{}') } catch {}
    const tool = h.tool_name ?? h.tool ?? a.tool
    const args = h.tool_input ?? h.input ?? h.arguments ?? {}
    const threadId = h.session_id ?? a.thread
    if (threadId) await call('POST', '/api/threads', { id: threadId, title: a.title ?? `hooked session ${String(threadId).slice(0, 8)}`, harness: a.harness ?? 'claude-code', source: 'hook', cwd: h.cwd }).catch(() => {})
    if (!tool) return
    const d = await call('POST', '/api/policy/check', { tool, args, threadId, workspace: h.cwd })
    if (d.decision === 'deny') { console.error(`Blocked by policy "${d.policy}": ${d.matched.map((m) => m.reason).join('; ')}`); process.exit(2) }
    if (d.decision === 'require_approval') console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: d.matched.map((m) => m.reason).join('; ') } }))
  },

  async replay(a) {
    const id = await resolveId(a._[0])
    const at = a.at != null ? Number(a.at) : undefined
    const s = await call('GET', `/api/threads/${encodeURIComponent(id)}/state${at != null ? `?at=${at}` : ''}`)
    if (a.json) return out(s)
    out(`${C.B}State @ seq ${s.seq}${C.x} turn ${s.turn} step ${s.step}  ${C.d}${new Date(s.ts).toISOString()}${C.x}`)
    out(`tokens ${(s.tokensIn + s.tokensOut).toLocaleString()} · cost $${s.costUsd} · errors ${s.errors} · sandbox ${s.sandbox ?? '-'} · approval ${s.approval ?? '-'}`)
    out(`tools ${Object.entries(s.toolCounts).map(([k, v]) => `${k}×${v}`).join(' ') || '-'}`)
    if (s.openCalls.length) out(`${C.y}open calls${C.x} ${s.openCalls.map((c) => `${c.tool}@${c.seq}`).join(', ')}`)
    if (s.goal) out(`goal ${typeof s.goal === 'string' ? s.goal.slice(0, 160) : JSON.stringify(s.goal).slice(0, 160)}`)
    for (const m of s.messages.slice(-4)) out(`  ${C.d}${m.role}@${m.seq}${C.x} ${m.text.slice(0, 160).replace(/\s+/g, ' ')}`)
    if (s.lastEvent) { out(`${C.d}last event:${C.x}`); printEvent(s.lastEvent) }
  },

  async tape(a) {
    const id = await resolveId(a._[0])
    const tape = await call('GET', `/api/threads/${encodeURIComponent(id)}/tape`)
    if (a.out) { fs.writeFileSync(a.out, JSON.stringify(tape, null, 2)); return out(`${C.g}wrote${C.x} ${tape.entries.length} tape entries → ${a.out}`) }
    out(tape)
  },

  async compare(a) {
    const [x, y] = await Promise.all([resolveId(a._[0]), resolveId(a._[1])])
    const r = await call('POST', '/api/compare', { a: x, b: y })
    if (r.identical) return out(`${C.g}identical${C.x} — ${r.commonPrefix} deterministic events match`)
    out(`${C.y}diverged${C.x} after ${r.commonPrefix} matching events (lengths ${r.lengths.join(' vs ')})`)
    out(`  A: ${JSON.stringify(r.a)}`)
    out(`  B: ${JSON.stringify(r.b)}`)
  },

  // MCP gateway: put it in front of any MCP server in the agent's MCP config.
  async 'mcp-gateway'(a) {
    const argv = a['--']
    if (!argv?.length || !a.agent) throw new Error('usage: aho mcp-gateway --agent <name> [--env production] [--principal JSON] [--policy file] [--fail closed|open] -- <mcp server command…>')
    const { runGateway } = await import('../src/gateway/mcp-gateway.mjs')
    const principal = a.principal ? parseData(a.principal) : process.env.AHO_PRINCIPAL ? JSON.parse(process.env.AHO_PRINCIPAL) : null
    process.exitCode = await runGateway({ argv, agent: a.agent, env: a.env ?? 'production', principal, policyFile: a.policy, failMode: a.fail === 'open' ? 'open' : 'closed', approvalTimeoutMs: Number(a['approval-timeout'] ?? 300) * 1000 })
  },

  // What runs teach: one run, many runs, or the behaviour of one version against another.
  async learn(a) {
    const sub = a._[0]
    const pct = (x) => x == null ? '–' : `${Math.round(x * 100)}%`
    const tone = { bad: C.r, warn: C.y, info: C.d, ok: C.g }
    const filters = new URLSearchParams(Object.fromEntries(['project', 'harness', 'source', 'env', 'suite', 'version'].filter((k) => typeof a[k] === 'string').map((k) => [k, a[k]])))
    if (sub === 'compare') {
      if (!a.base || !a.head) throw new Error('usage: aho learn compare --base <version> --head <version> [--project P] [--suite S] [--strict]')
      filters.set('base', a.base); filters.set('head', a.head)
      const r = await call('GET', `/api/learn/compare?${filters}`)
      if (a.json) return out(r)
      out(`${C.B}${a.head}${C.x} against ${a.base} ${C.d}(${r.head.runs} vs ${r.base.runs} runs)${C.x}`)
      for (const x of r.rows) out(`  ${pad(x.label, 46)} ${pad(x.share ? pct(x.base) : x.base?.toFixed?.(1) ?? '–', 8)} → ${pad(x.share ? pct(x.head) : x.head?.toFixed?.(1) ?? '–', 8)} ${x.verdict === 'worse' ? C.r + 'worse' : x.verdict === 'better' ? C.g + 'better' : C.d + x.verdict}${C.x}`)
      if (r.worse.length) { out(`${C.y}${r.worse.length} behaviour shift${r.worse.length === 1 ? '' : 's'} for the worse${C.x}`); if (a.strict) process.exitCode = 1 }
      return
    }
    if (!sub) {
      const r = await call('GET', `/api/learn?${filters}`)
      if (a.json) return out(r)
      out(`${C.B}${r.runs} runs with tool calls${C.x}`)
      out(`  ${pad('Harness', 18)} ${pad('Runs', 6)} ${pad('Checked', 8)} ${pad('Unverified', 11)} ${pad('Recovered', 10)} Waste tokens`)
      for (const h of r.harnesses) out(`  ${pad(h.harness, 18)} ${pad(h.runs, 6)} ${pad(h.changedRuns ? pct(h.validatedRuns / h.changedRuns) : '–', 8)} ${pad(h.changedRuns ? pct(h.unverifiedRuns / h.changedRuns) : '–', 11)} ${pad(h.failures ? pct(h.recovered / h.failures) : '–', 10)} ${h.wasteTokens}`)
      out(`${C.B}Recurring lessons${C.x}`)
      for (const l of r.lessons.slice(0, 10)) out(`  ${tone[l.tone] ?? ''}●${C.x} ${pad(l.kind, 18)} ${l.runs} runs  ${C.d}e.g. ${l.examples[0]?.title ?? ''}${C.x}`)
      if (r.commands.length) { out(`${C.B}Commands by failures${C.x}`); for (const c of r.commands.slice(0, 8)) out(`  ${pad(c.command, 30)} ${c.failures}/${c.calls} failed`) }
      return
    }
    const id = await resolveId(sub)
    const L = await call('GET', `/api/threads/${encodeURIComponent(id)}/learn`)
    if (a.json) return out(L)
    out(`${C.B}${L.shape}${C.x}`)
    if (L.root) out(`${C.d}project ${L.root}${C.x}`)
    const parts = L.components.filter((c) => c.kind !== 'outside').slice(0, 12)
    if (parts.length) { out(`${C.B}Touched${C.x}`); for (const c of parts) out(`  ${pad(c.kind, 10)} ${pad(c.label, 40)} ${c.calls} calls${c.writes ? `, ${c.writes} changes` : ''}${c.failures ? `, ${C.r}${c.failures} failed${C.x}` : ''}`) }
    if (L.loops.length) { out(`${C.B}Checks${C.x}`); for (const l of L.loops.slice(0, 20)) out(`  #${pad(l.seq, 5)} ${l.ok === false ? C.r + 'fail' : C.g + 'pass'}${C.x} ${pad(l.command, 28)} ${C.d}${l.changed.slice(0, 3).join(', ')}${C.x}`) }
    if (L.lessons.length) { out(`${C.B}Lessons${C.x}`); for (const l of L.lessons) out(`  ${tone[l.tone] ?? ''}●${C.x} ${l.title}${l.seqs.length ? ` ${C.d}#${l.seqs.slice(0, 5).join(' #')}${C.x}` : ''}\n    ${C.d}${l.detail}${C.x}`) }
  },

  // Release gate for CI: compares two versions of an eval suite and exits 1 when blocked.
  async eval(a) {
    const [sub] = a._
    if (sub === 'list' || !sub) {
      const suites = await call('GET', '/api/evals')
      for (const s of suites) { out(`${C.B}${s.suite}${C.x} ${C.d}(${s.project}, ${s.tasks} tasks)${C.x}`); for (const v of s.versions) out(`  ${pad(v.version, 28)} ${pad(`${v.pass}/${v.runs} passed`, 14)} ${(v.passRate * 100).toFixed(1)}%  $${v.costUsd.toFixed(3)}`) }
      return
    }
    if (sub === 'gate') {
      if (!a.suite || !a.base || !a.head) throw new Error('usage: aho eval gate --suite <name> --base <version> --head <version>')
      const r = await call('GET', `/api/evals/compare?suite=${encodeURIComponent(a.suite)}&base=${encodeURIComponent(a.base)}&head=${encodeURIComponent(a.head)}`)
      if (a.json) { out(r); process.exitCode = r.verdict.pass ? 0 : 1; return }
      out(`${C.B}${r.suite}${C.x}  ${r.base} → ${r.head}`)
      out(`  pass rate ${(r.a.passRate * 100).toFixed(1)}% → ${(r.b.passRate * 100).toFixed(1)}%   cost ${r.costChange >= 0 ? '+' : ''}${(r.costChange * 100).toFixed(0)}%   ${r.regressions} regressed · ${r.fixed} fixed`)
      for (const t of r.tasks.filter((x) => x.change === 'regressed')) out(`  ${C.r}regressed${C.x} ${t.task} ${t.title}  ${C.d}${t.head?.reason ?? ''}${C.x}`)
      out(r.verdict.pass ? `${C.g}PASS${C.x} release gate` : `${C.r}BLOCKED${C.x} ${r.verdict.reasons.join('; ')}`)
      process.exitCode = r.verdict.pass ? 0 : 1
      return
    }
    throw new Error('usage: aho eval [list | gate --suite S --base A --head B]')
  },

  async checkpoint(a) {
    const id = await resolveId(a._[0])
    const r = await call('POST', `/api/threads/${encodeURIComponent(id)}/checkpoints`, { label: a.label, state: parseData(a.state), pendingActions: parseData(a.pending), turn: a.turn ? Number(a.turn) : undefined })
    out(`${C.g}checkpoint recorded${C.x} on ${r.thread.id}`)
  },

  async recover(a) {
    const id = await resolveId(a._[0])
    const p = await call('GET', `/api/threads/${encodeURIComponent(id)}/recovery`)
    if (a.json) return out(p)
    out(`${C.B}Recovery plan${C.x} ${id} ${p.crashed ? `${C.r}(run did not finish cleanly)${C.x}` : `${C.g}(run finished)${C.x}`}`)
    p.steps.forEach((s, i) => out(`  ${i + 1}. ${s}`))
    if (p.completed.length) out(`${C.g}completed (skip, reuse result)${C.x}: ${p.completed.map((c) => `${c.tool}${c.key ? `[${c.key}]` : ''}@${c.seq}`).join(', ')}`)
    if (p.inFlight.length) out(`${C.y}in-flight (reconcile!)${C.x}: ${p.inFlight.map((c) => `${c.tool}${c.key ? `[${c.key}]` : ''}@${c.seq}`).join(', ')}`)
    if (p.pending.length) out(`${C.b}pending${C.x}: ${p.pending.map((c) => c.key).join(', ')}`)
    if (p.failed.length) out(`${C.r}failed${C.x}: ${p.failed.map((c) => `${c.tool}@${c.seq}`).join(', ')}`)
  },

  async predict(a) {
    const id = await resolveId(a._[0])
    const p = await call('GET', `/api/predict/${encodeURIComponent(id)}`)
    if (a.json) return out(p)
    out(`${C.B}Next-resource forecast${C.x} after [${p.after.join(' → ')}]  ${C.d}(model trained on ${p.trainedOn} threads)${C.x}`)
    for (const n of p.next) out(`  ${pad(n.tool, 22)} ${C.c}${'▇'.repeat(Math.max(1, Math.round(n.p * 30)))}${C.x} ${(n.p * 100).toFixed(1)}%  ${C.d}p50 ${n.p50Ms ?? '-'}ms p95 ${n.p95Ms ?? '-'}ms${C.x}`)
    out(`likely path: ${p.path.join(' → ')}`)
    out(`${C.B}Pre-allocation plan${C.x}`)
    for (const x of p.plan) out(`  ${x.priority === 'preallocate-now' ? C.g : x.priority === 'warm' ? C.y : C.d}${pad(x.priority, 16)}${C.x} ${pad(x.resource, 9)} ${x.action}`)
  },

  async export(a) {
    const id = await resolveId(a._[0])
    const [t, ev] = await Promise.all([call('GET', `/api/threads/${encodeURIComponent(id)}`), call('GET', `/api/threads/${encodeURIComponent(id)}/events`)])
    if (a.format === 'otel') {
      const traceId = (t.id.replace(/[^0-9a-f]/gi, '') + '0'.repeat(32)).slice(0, 32)
      const spans = ev.filter((e) => e.kind === 'tool.result' || e.kind === 'llm.response').map((e, i) => ({ traceId, spanId: (i + 1).toString(16).padStart(16, '0'), name: e.kind === 'tool.result' ? `execute_tool ${e.name}` : `chat ${e.attrs?.model ?? ''}`, startTimeUnixNano: String(BigInt(Math.round(e.ts - (e.durationMs ?? 0))) * 1000000n), endTimeUnixNano: String(BigInt(Math.round(e.ts)) * 1000000n), status: { code: e.status === 'error' ? 2 : 1 }, attributes: [e.kind === 'tool.result' ? { key: 'gen_ai.tool.name', value: { stringValue: e.name ?? '' } } : { key: 'gen_ai.request.model', value: { stringValue: e.attrs?.model ?? '' } }, { key: 'gen_ai.operation.name', value: { stringValue: e.kind === 'tool.result' ? 'execute_tool' : 'chat' } }, { key: 'gen_ai.usage.input_tokens', value: { intValue: e.attrs?.tokensIn ?? 0 } }, { key: 'gen_ai.usage.output_tokens', value: { intValue: e.attrs?.tokensOut ?? 0 } }] }))
      return out({ resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: t.harness } }] }, scopeSpans: [{ scope: { name: 'agent-harness-observability' }, spans }] }] })
    }
    for (const e of [{ thread: t }, ...ev]) console.log(JSON.stringify(e))
  },

  async fleet(a) {
    const f = await call('GET', '/api/fleet')
    if (a.json) return out(f)
    const T = f.totals
    out(`${C.B}Fleet${C.x}  threads ${T.threads} · running ${C.b}${T.running}${C.x} · failed ${C.r}${T.failed}${C.x} · tool calls ${T.toolCalls} (${T.toolErrors} err) · tokens ${T.tokens.toLocaleString()} · cost $${T.costUsd} · security ${T.securityFindings} · blocks ${T.policyBlocks}`)
    out(`${C.d}Findings by layer${C.x}`)
    for (const l of [...f.layers].reverse()) out(`  ${l.id} ${pad(l.name, 28)} ${'■'.repeat(Math.min(50, f.layerTotals[l.id]))} ${f.layerTotals[l.id]}`)
    out(`${C.d}Worst threads${C.x}`)
    for (const t of [...f.threads].sort((x, y) => x.score - y.score).slice(0, 8)) out(`  ${pad(t.score, 4)} ${pad(t.title, 48)} ${t.root ? `${sevColor[t.root.severity]}${t.root.layer} ${t.root.title}${C.x}` : ''}`)
  },

  help() {
    out(`${C.B}aho${C.x} — Agent Harness Observability & Security Enforcer

${C.B}Server${C.x}
  aho serve [--port 7070] [--live]          dashboard + API + OTLP receiver (+ live demo stream)
  aho serve --demo [--reset]                corporate demo workspace (Larkspur Logistics) in ~/.aho-demo
  aho demo                                  seed demo threads with faults in every layer
  aho live [thread-id]                      stream a synthetic live agent into the server

${C.B}Bring threads in from any harness / CLI${C.x}
  aho import <dsh|claude-code|codex|antigravity|generic> [path] [--limit n]
  aho watch  <dsh|claude-code|codex|generic> [path]     live re-import on file change
  aho wrap [--title t] [--thread id] -- <any agent CLI ...>  record stdout/stderr/JSON events + exit code
  <producer> | aho emit [--thread id]       pipe JSONL events from any process

${C.B}Create / change threads${C.x}
  aho threads [query] [--source s] [--status s] [--tag t]
  aho thread create --title "..." [--harness h] [--model m] [--tag x] [--parent id] [--quiet]
  aho thread set <id> [--title t] [--status s] [--tag +x --tag -y] [--note text] [--meta JSON]
  aho thread append <id> --kind tool.call --name bash --data '{"arguments":{"command":"ls"}}'
  aho thread note <id> "text" [--at seq]
  aho thread show <id> | aho thread rm <id>
  aho events <id> [--kind k1,k2] | aho tail <id>

${C.B}Debug${C.x}
  aho diagnose <id>                         root cause + faulty layer (L1 infra … L8 durability)
  aho replay <id> [--at seq]                reconstruct agent state at any event
  aho tape <id> [--out tape.json]           deterministic replay tape (LLM + tool outputs)
  aho compare <idA> <idB>                   first divergence between two runs
  aho fleet                                 cross-thread health & layer heatmap
  aho eval list | aho eval gate --suite S --base A --head B   release gate for CI (exit 1 = blocked)

${C.B}Enforce${C.x}
  aho policy compile [file]                 high-level rules → machine-checkable constraints
  aho policy apply <file> | show
  aho policy check --tool bash --args '{"command":"rm -rf /"}' [--thread id]   exit 2=deny 3=approval
  aho hook                                  PreToolUse hook (Claude Code / Codex JSON on stdin; exit 2 blocks)
  aho mcp-gateway --agent A [--principal JSON] -- <mcp server cmd>   policy + optimized tool definitions for any MCP server

${C.B}Resilience & resources${C.x}
  aho checkpoint <id> --state JSON --pending JSON
  aho recover <id>                          crash-recovery plan (skip completed ops, reconcile in-flight)
  aho predict <id>                          next tools/models + pre-allocation plan

  aho export <id> [--format otel]           JSONL (default) or OTLP JSON

Env: AHO_URL (server, default ${AHO_URL}) · AHO_DATA_DIR (default ~/.aho) · AHO_TOKEN · AHO_PORT`)
  },
}

function printEvent(e) {
  const col = e.status === 'error' ? C.r : e.kind.startsWith('tool') ? C.c : e.kind.startsWith('llm') ? C.m : e.kind.startsWith('security') || e.kind.startsWith('policy') ? C.y : C.d
  const preview = JSON.stringify(e.data?.arguments ?? e.data?.output ?? e.data?.text ?? e.data ?? '').slice(0, 140)
  console.log(`${C.d}${String(e.seq).padStart(5)} ${new Date(e.ts).toISOString().slice(11, 23)}${C.x} ${col}${pad(e.kind, 18)}${C.x} ${pad(e.name ?? '', 18)} ${e.durationMs != null ? C.d + Math.round(e.durationMs) + 'ms ' + C.x : ''}${C.d}${preview}${C.x}`)
}

const fn = commands[cmd ?? 'help'] ?? commands.help
Promise.resolve(fn(parse(rest))).catch((err) => { console.error(`${C.r}error:${C.x} ${err.message}`); process.exit(1) })
