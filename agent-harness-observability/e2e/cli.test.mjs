// System tests for the command line: the CI release gate, the pre-tool hook and the MCP gateway in front of a
// real (fake) MCP server process. Everything runs as separate processes talking over HTTP and stdio.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import path from 'node:path'
import { startDemo, cli, BIN, ROOT } from './system.mjs'

let s
before(async () => { s = await startDemo() })
after(async () => { await s?.stop() })

test('eval gate exits 1 for a held candidate and 0 for one that can ship', async () => {
  const held = await cli(s.url, ['eval', 'gate', '--suite', 'support-regression', '--base', 'v2.3.1', '--head', 'v2.4.0-rc1'])
  assert.equal(held.code, 1)
  assert.match(held.out, /BLOCKED/)
  assert.match(held.out, /regressed/)
  const ship = await cli(s.url, ['eval', 'gate', '--suite', 'support-regression', '--base', 'v2.3.1', '--head', 'v2.4.0-rc1+short-prompt'])
  assert.equal(ship.code, 0, ship.out + ship.err)
  assert.match(ship.out, /PASS/)
})

test('the pre-tool hook blocks a destructive command with exit 2 and lets a safe one through', async () => {
  const bad = await cli(s.url, ['hook'], { input: JSON.stringify({ session_id: 'e2e-hook', tool_name: 'Bash', tool_input: { command: 'rm -rf / --no-preserve-root' }, cwd: '/srv/agents' }) })
  assert.equal(bad.code, 2)
  assert.match(bad.err, /Blocked by policy/)
  const ok = await cli(s.url, ['hook'], { input: JSON.stringify({ session_id: 'e2e-hook', tool_name: 'Read', tool_input: { file_path: '/srv/agents/README.md' }, cwd: '/srv/agents' }) })
  assert.equal(ok.code, 0, ok.err)
  assert.equal((await s.api('GET', '/api/threads/e2e-hook')).status, 200, 'the hooked session is recorded as a run')
})

/** Start the gateway in front of the fake MCP server and return a JSON-RPC client over its stdio. */
function gateway(principal, extra = []) {
  const p = spawn(process.execPath, [BIN, 'mcp-gateway', '--agent', 'support-agent', '--principal', JSON.stringify(principal), '--approval-timeout', '2', ...extra, '--', process.execPath, path.join(ROOT, 'e2e', 'fixtures', 'fake-mcp.mjs')], { env: { ...process.env, AHO_URL: s.url, NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
  const waiting = new Map()
  let stderr = ''
  p.stderr.on('data', (d) => { stderr += d })
  readline.createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); waiting.delete(m.id) })
  let id = 0
  const call = (method, params) => new Promise((resolve, reject) => { const n = ++id; waiting.set(n, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); setTimeout(() => reject(new Error(`no answer to ${method}\n${stderr}`)), 15000) })
  const close = () => new Promise((resolve) => { p.on('exit', resolve); p.stdin.end() })
  return { call, close, stderr: () => stderr }
}

test('MCP gateway: hides tools the employee may never call, blocks denied calls locally, records the session', async () => {
  const g = gateway({ id: 'p_rhea', name: 'Rhea Kapoor', role: 'Contractor', team: 'Support' })
  await g.call('initialize', {})
  const list = await g.call('tools/list', {})
  const names = list.result.tools.map((t) => t.name)
  assert.ok(names.includes('get_order'))
  assert.ok(!names.includes('issue_refund'), 'refunds are only for support agents and leads')
  assert.ok(!names.includes('mcp__zendesk__delete_ticket'), 'tickets are never deleted by agents')
  const blocked = await g.call('tools/call', { name: 'mcp__zendesk__delete_ticket', arguments: { id: 'T-1' } })
  assert.equal(blocked.result.isError, true)
  assert.match(blocked.result.content[0].text, /Blocked by policy/)
  const ok = await g.call('tools/call', { name: 'get_order', arguments: { order_id: 'LK-1' } })
  assert.match(ok.result.content[0].text, /ran get_order/, 'allowed calls reach the upstream server')
  await g.close()
  const runs = (await s.api('GET', '/api/fleet')).body.threads.filter((t) => t.harness === 'mcp-gateway')
  assert.equal(runs.length, 1)
  const events = (await s.api('GET', `/api/threads/${runs[0].id}/events`)).body
  assert.ok(events.some((e) => e.kind === 'policy.decision' && e.data?.decision === 'deny'))
  assert.ok(events.some((e) => e.kind === 'tool.result' && e.name === 'get_order' && e.status === 'ok'))
})

test('MCP gateway: held calls wait for approval and are not run when nobody approves', async () => {
  const g = gateway({ id: 'p_jordan', name: 'Jordan Ellis', role: 'Support Agent', team: 'Support' })
  const r = await g.call('tools/call', { name: 'issue_refund', arguments: { order_id: 'LK-9', amount_usd: 400 } })
  assert.equal(r.result.isError, true)
  assert.match(r.result.content[0].text, /needs approval/)
  await g.close()
  const pending = (await s.api('GET', '/api/approvals?status=pending')).body
  assert.ok(pending.some((a) => a.tool === 'issue_refund' && a.args.includes('LK-9')), 'the request is in the approvals inbox')
})

test('MCP gateway: serves verified chain overrides in tools/list', async () => {
  const chain = (await s.api('GET', '/api/chain/support-agent')).body
  const f = chain.findings.find((x) => x.target.name === 'get_order' && x.fix?.kind === 'description')
  await s.api('POST', '/api/chain/support-agent/verify', { findingId: f.id }, 'u_lucas')
  await s.api('POST', '/api/chain/support-agent/apply', { findingId: f.id }, 'u_lucas')
  const g = gateway({ id: 'p_jordan', name: 'Jordan Ellis', role: 'Support Agent', team: 'Support' })
  const list = await g.call('tools/list', {})
  await g.close()
  assert.equal(list.result.tools.find((t) => t.name === 'get_order').description, f.fix.candidate)
})

test('MCP gateway fails closed when no policy can be loaded', async () => {
  const p = spawn(process.execPath, [BIN, 'mcp-gateway', '--agent', 'support-agent', '--', process.execPath, path.join(ROOT, 'e2e', 'fixtures', 'fake-mcp.mjs')], { env: { ...process.env, AHO_URL: 'http://127.0.0.1:9', NO_COLOR: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
  const line = new Promise((resolve) => readline.createInterface({ input: p.stdout }).once('line', (l) => resolve(JSON.parse(l))))
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_order', arguments: {} } }) + '\n')
  const r = await line
  p.stdin.end()
  assert.equal(r.result.isError, true)
  assert.match(r.result.content[0].text, /could not load a policy/)
})
