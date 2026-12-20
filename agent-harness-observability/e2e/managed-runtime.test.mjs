// System test for `aho run`: a real agent process runs under the macOS sandbox, may only touch the project through
// the policy-enforced broker, and its run is recorded in a real `aho serve`.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startDemo, cli } from './system.mjs'

const supported = process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')
let s, project, policy
before(async () => {
  if (!supported) return
  s = await startDemo({ demo: false })
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'aho-managed-project-'))
  fs.writeFileSync(path.join(project, 'notes.txt'), 'hello from the project')
  fs.writeFileSync(path.join(project, '.env'), 'API_KEY=do-not-leak')
  policy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aho-managed-policy-')), 'p.policy')
  fs.writeFileSync(policy, 'policy "managed-e2e"\nmode enforce\ndeny tool write_file when args.path matches /locked/ because "Locked files are read-only"\n')
  // The agent: probes the sandbox directly, then works through the broker the way an MCP client would.
  fs.writeFileSync(path.join(project, 'agent.mjs'), `
const fs = await import('node:fs')
const out = {}
const tryIt = async (k, f) => { try { out[k] = { ok: true, value: await f() } } catch (e) { out[k] = { ok: false, error: String(e.message).slice(0, 120) } } }
await tryIt('directEnv', () => fs.readFileSync('.env', 'utf8'))
await tryIt('directWrite', () => fs.writeFileSync('direct.txt', 'x'))
await tryIt('directNetwork', () => fetch('https://example.com', { signal: AbortSignal.timeout(3000) }).then((r) => r.status))
let n = 0
const call = (name, args) => fetch(process.env.AHO_BROKER + '/tools/call', { method: 'POST', headers: { authorization: 'Bearer ' + process.env.AHO_CAPABILITY, 'content-type': 'application/json' }, body: JSON.stringify({ name, arguments: args, id: String(++n) }) }).then(async (r) => ({ status: r.status, body: await r.json() }))
out.read = await call('read_file', { path: 'notes.txt' })
out.readEnv = await call('read_file', { path: '.env' })
out.escape = await call('read_file', { path: '../../etc/passwd' })
out.write = await call('write_file', { path: 'result.txt', content: 'done' })
out.locked = await call('write_file', { path: 'locked.txt', content: 'nope' })
out.unknown = await call('delete_file', { path: 'notes.txt' })
console.log('RESULT ' + JSON.stringify(out))
`)
})
after(async () => { await s?.stop(); if (project) fs.rmSync(project, { recursive: true, force: true }) })

test('aho run confines the agent to the broker and records every decision', { skip: !supported && 'needs macOS sandbox-exec' }, async () => {
  const r = await cli(s.url, ['run', '--project', project, '--policy', policy, '--', process.execPath, 'agent.mjs'])
  assert.equal(r.code, 0, r.out + r.err)
  const line = r.out.split('\n').find((l) => l.startsWith('RESULT '))
  assert.ok(line, r.out + r.err)
  const res = JSON.parse(line.slice(7))

  assert.equal(res.directEnv.ok, false, 'the sandbox blocks reading .env directly')
  assert.equal(res.directWrite.ok, false, 'the sandbox blocks writing the project directly')
  assert.equal(res.directNetwork.ok, false, 'the sandbox blocks outbound network')
  assert.equal(fs.existsSync(path.join(project, 'direct.txt')), false)

  assert.equal(res.read.status, 200); assert.equal(res.read.body.content, 'hello from the project')
  assert.equal(res.readEnv.status, 403, 'the broker refuses credential files')
  assert.equal(res.escape.status, 403, 'the broker refuses paths outside the project')
  assert.equal(res.write.status, 200); assert.equal(fs.readFileSync(path.join(project, 'result.txt'), 'utf8'), 'done')
  assert.equal(res.locked.status, 403, 'the policy denies the locked file'); assert.match(res.locked.body.error, /Policy denied/)
  assert.equal(fs.existsSync(path.join(project, 'locked.txt')), false)
  assert.equal(res.unknown.status, 403)
  assert.doesNotMatch(r.out + r.err, /do-not-leak/)

  const summary = JSON.parse(r.out.slice(r.out.lastIndexOf('\n{')))
  assert.equal(summary.pendingEvents, 0, 'every event reached the server')
  const thread = await s.api('GET', `/api/threads/${summary.id}`)
  assert.equal(thread.status, 200)
  const events = (await s.api('GET', `/api/threads/${summary.id}/events`)).body
  const list = Array.isArray(events) ? events : events.events
  const decisions = list.filter((e) => e.kind === 'policy.decision')
  assert.ok(decisions.some((e) => e.data.decision === 'deny'), 'the deny decision is recorded')
  assert.ok(decisions.some((e) => e.data.decision === 'allow'))
  assert.equal(list.at(-1).kind, 'thread.end')
  assert.doesNotMatch(JSON.stringify(list), /do-not-leak/)
})

test('aho run refuses a monitor-mode policy instead of running unenforced', { skip: !supported && 'needs macOS sandbox-exec' }, async () => {
  const p = path.join(path.dirname(policy), 'monitor.policy')
  fs.writeFileSync(p, 'policy "m"\nmode monitor\n')
  const r = await cli(s.url, ['run', '--project', project, '--policy', p, '--', process.execPath, 'agent.mjs'])
  assert.notEqual(r.code, 0)
  assert.match(r.err, /enforce mode/)
})
