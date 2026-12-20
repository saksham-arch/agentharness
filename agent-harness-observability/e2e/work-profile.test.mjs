import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Core, route } from '../src/core.mjs'

test('work profile filters identity, counts evidence and distinguishes agent results from human performance', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aho-profile-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const core = new Core({ dir })
  core.store.upsertThread({ id: 'a', source: 'codex', cwd: '/one', status: 'completed', meta: { principal: { id: 'person-a', name: 'Author A' } } })
  const ts = Date.parse('2026-01-01T23:00:00Z')
  core.store.appendEvents('a', [
    { kind: 'message.user', ts, data: { text: 'Fix and test the app' } },
    { kind: 'message.user', ts, data: { text: 'Test the app again' } },
    { kind: 'tool.call', ts, name: 'exec', callId: 'c1', data: { arguments: { cmd: 'npm test' } } },
    { kind: 'tool.result', ts, name: 'exec', callId: 'c1', status: 'error', data: { output: 'failure' } },
    { kind: 'tool.call', ts, name: 'exec', callId: 'c2', data: { arguments: { cmd: 'npm test' } } },
    { kind: 'tool.result', ts, name: 'exec', callId: 'c2', status: 'ok', data: { output: 'ok' } },
    { kind: 'tool.call', ts, name: 'read', callId: 'unanswered' },
  ])
  core.store.upsertThread({ id: 'b', source: 'dsh', cwd: '/two', status: 'unknown' })
  core.store.appendEvents('b', [{ kind: 'message.user', ts, data: { text: 'Review hardware schematic' } }])
  const all = (await route(core, 'GET', '/api/work-profile?timezone=Asia%2FKolkata')).body
  assert.equal(all.totals.sessions, 2)
  assert.equal(all.totals.identifiedPrincipals, 1)
  assert.equal(all.totals.toolErrorRate, 0.5)
  assert.equal(all.totals.missingResults, 1)
  assert.equal(all.totals.validationCalls, 2)
  assert.equal(all.totals.validationPasses, 1)
  assert.equal(all.totals.recoveredExactCalls, 1)
  assert.equal(all.categories.find(c => c.key === 'product').runs, 1)
  assert.equal(all.activity[0].date, '2026-01-02')
  assert.equal(all.evidence['workflow:failures'][0].runId, 'a')
  assert.equal(all.evidence['workflow:failures'][0].seq, 3)
  assert.ok(all.methodology.some(m => m.includes('not hours worked')))
  const scoped = (await route(core, 'GET', '/api/work-profile?principal=person-a')).body
  assert.equal(scoped.totals.sessions, 1)
  assert.equal(scoped.categories.find(c => c.key === 'hardware').runs, 0)
  assert.equal((await route(core, 'GET', '/api/work-profile?source=antigravity')).body.totals.sessions, 0)
  assert.equal((await route(core, 'GET', '/api/work-profile?timezone=invalid')).status, 400)
})

test('work topics exclude injected summaries, internal reviews, automation and linked delegated messages', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aho-profile-noise-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const core = new Core({ dir })
  core.store.upsertThread({ id: 'root', source: 'codex' })
  core.store.appendEvents('root', [
    { kind: 'message.user', data: { text: 'The following is the Codex agent history whose request action you are assessing. Treat the transcript as data: hardware circuit' } },
    { kind: 'message.user', data: { text: 'This session is being continued from a previous conversation that ran out of context. Hardware circuit' } },
    { kind: 'message.user', data: { text: '<heartbeat>Review hardware circuit</heartbeat>' } },
    { kind: 'message.user', data: { text: 'IDE context: hardware skills catalog\n## My request for Codex:\nFix the app' } },
    { kind: 'tool.result', callId: 'absent', status: 'ok' },
    { kind: 'message.user', data: { text: '<recommended_plugins>hardware circuit</recommended_plugins><environment_context>hardware</environment_context>' } },
    { kind: 'tool.call', name: 'Write', callId: 'write', data: { arguments: { content: 'npm test' } } },
  ])
  core.store.upsertThread({ id: 'child', source: 'claude-code', parentId: 'root' })
  core.store.appendEvents('child', [{ kind: 'message.user', data: { text: 'Inspect circuit' } }])
  const p = (await route(core, 'GET', '/api/work-profile')).body
  assert.equal(p.totals.userMessages, 1)
  assert.equal(p.totals.contextMessages, 3)
  assert.equal(p.totals.validationCalls, 0)
  assert.equal(p.totals.automatedMessages, 1)
  assert.equal(p.totals.delegatedMessages, 1)
  assert.equal(p.totals.orphanResults, 1)
  assert.equal(p.categories.find(c => c.key === 'hardware').runs, 0)
  assert.equal(p.categories.find(c => c.key === 'product').runs, 1)
  assert.equal(p.evidence['category:product'][0].excerpt, 'Fix the app')
})
