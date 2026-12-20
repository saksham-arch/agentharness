import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { convert as codex } from '../src/adapters/codex.mjs'
import { convert as claude } from '../src/adapters/claude-code.mjs'
import { convert as dsh } from '../src/adapters/dsh.mjs'
import { convert as antigravity, discover as discoverAntigravity, readLog as readAntigravity } from '../src/adapters/antigravity.mjs'
import { Core } from '../src/core.mjs'
import { outcomeOf } from '../src/ops/ops.mjs'

const timestamp = '2026-01-01T00:00:00Z'
const event = (type, payload) => ({ timestamp, type, payload })
const start = () => event('event_msg', { type: 'task_started' })
const complete = () => event('event_msg', { type: 'task_complete' })
const tempCore = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aho-import-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return new Core({ dir })
}

test('Codex uses structured tool status and does not treat successful stderr examples as failures', () => {
  const cases = [
    [{ exit_code: 2, output: 'command failed' }, true],
    [{ exit_code: -9, output: '' }, true],
    [{ isError: true, content: [] }, true],
    [{ exit_code: 0, output: 'Traceback example: exit code 1' }, false],
    [{ exit_code: null, session_id: 42, output: '' }, false],
  ]
  for (const [output, failed] of cases) {
    for (const wrapped of [JSON.stringify(output), [{ type: 'input_text', text: JSON.stringify(output) }]]) {
      const result = codex([start(), event('response_item', { type: 'function_call', call_id: 'c', name: 'exec_command', arguments: '{}' }), event('response_item', { type: 'function_call_output', call_id: 'c', output: wrapped }), complete()], 'log.jsonl')
      assert.equal(result.events.find(e => e.kind === 'tool.result').status, failed ? 'error' : 'ok')
    }
  }
  for (const [output, failed] of [['Process exited with code 1\nOutput:\noops', true], ['Exit code: 0\nOutput:\nTraceback (most recent call last):', false]]) {
    const result = codex([start(), event('response_item', { type: 'function_call_output', call_id: 'c', output })], 'log.jsonl')
    assert.equal(result.events.find(e => e.kind === 'tool.result').status, failed ? 'error' : 'ok')
  }
})

test('Codex keeps an unfinished turn open, records cancellation and extracts image-prefixed prompts', () => {
  const rs = [start(), event('response_item', { type: 'message', role: 'user', content: [{ text: '<image name="example"></image>Fix the import failure' }] })]
  const open = codex(rs, 'log.jsonl')
  assert.equal(open.thread.title, 'Fix the import failure')
  assert.equal(open.thread.status, 'running')
  assert.equal(open.events.some(e => e.kind === 'thread.end'), false)
  assert.equal(codex([...rs, complete()], 'log.jsonl').thread.status, 'completed')
  assert.equal(codex([...rs, event('event_msg', { type: 'turn_aborted' })], 'log.jsonl').thread.status, 'aborted')
})

test('Codex does not charge repeated cumulative usage twice and records compaction', () => {
  const usage = event('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 100 }, last_token_usage: { input_tokens: 100, output_tokens: 10 } } })
  const result = codex([start(), usage, usage, event('compacted', {})], 'log.jsonl')
  assert.equal(result.events.filter(e => e.kind === 'llm.response').length, 1)
  assert.equal(result.events.filter(e => e.kind === 'context.compaction').length, 1)
})

test('Claude completion needs an assistant stop reason; a later user request reopens it', () => {
  const user = { timestamp, type: 'user', message: { content: 'Check the service' } }
  const assistant = { timestamp, type: 'assistant', message: { id: 'a', stop_reason: 'end_turn', content: [] } }
  assert.equal(claude([user], 'log.jsonl').thread.status, 'running')
  assert.equal(claude([user, assistant], 'log.jsonl').events.find(e => e.kind === 'llm.response').attrs.contextWindow, undefined)
  assert.equal(claude([user, assistant], 'log.jsonl').thread.status, 'completed')
  const open = claude([user, assistant, user], 'log.jsonl')
  assert.equal(open.thread.status, 'running')
  assert.equal(open.events.some(e => e.kind === 'thread.end'), false)
  assert.equal(claude([{ sessionId: 's', type: 'summary' }, { ...user, cwd: '/project' }], 'log.jsonl').thread.cwd, '/project')
})

test('Antigravity imports trajectory steps, decoded arguments, results and compaction without inventing completion or usage', () => {
  const step = (step_index, type, content, extra = {}) => ({ step_index, type, content, source: 'MODEL', status: 'DONE', created_at: timestamp, ...extra })
  const result = antigravity([
    step(0, 'USER_INPUT', '<USER_REQUEST>Fix a test</USER_REQUEST><ADDITIONAL_METADATA>injected</ADDITIONAL_METADATA>', { source: 'USER_EXPLICIT' }),
    step(1, 'PLANNER_RESPONSE', '', { tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm test"', Cwd: '"/project"' } }] }),
    step(2, 'RUN_COMMAND', 'pending', { status: 'RUNNING' }),
    step(2, 'RUN_COMMAND', 'exit status 1', { status: 'ERROR' }),
    step(3, 'CHECKPOINT', 'context summary'),
    step(4, 'PLANNER_RESPONSE', 'Reported the test failure'),
  ], '/brain/example/.system_generated/logs/transcript.jsonl')
  assert.equal(result.thread.id, 'antigravity:example')
  assert.equal(result.thread.title, 'Fix a test')
  assert.equal(result.thread.cwd, '/project')
  assert.equal(result.thread.status, 'unknown')
  assert.equal(result.events.find(e => e.kind === 'tool.call').data.arguments.CommandLine, 'npm test')
  assert.equal(result.events.filter(e => e.kind === 'tool.result').length, 1)
  assert.equal(result.events.find(e => e.kind === 'tool.result').status, 'error')
  assert.equal(result.events.filter(e => e.kind === 'context.compaction').length, 1)
  assert.equal(result.events.some(e => e.kind === 'checkpoint' || e.kind === 'thread.end' || e.attrs?.tokensIn != null), false)
})

test('Antigravity discovery imports one journal per conversation and rejects opaque files', (t) => {
  const core = tempCore(t)
  const root = path.join(core.dir, 'antigravity', 'brain', 's', '.system_generated', 'logs')
  fs.mkdirSync(root, { recursive: true })
  const compact = path.join(root, 'transcript.jsonl'), full = path.join(root, 'transcript_full.jsonl')
  const record = JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', created_at: timestamp, content: 'Example' })
  fs.writeFileSync(compact, record); fs.writeFileSync(full, record)
  fs.utimesSync(compact, 1000, 1000); fs.utimesSync(full, 2000, 2000)
  assert.deepEqual(discoverAntigravity(core.dir), [full])
  assert.equal(core.import({ source: 'antigravity', target: full }).imported, 1)
  assert.equal(core.import({ source: 'antigravity', target: full }).imported, 1)
  assert.equal(core.store.threads.size, 1)
  assert.throws(() => readAntigravity('/example.pb'), /plaintext/)
  assert.throws(() => antigravity([{ unrelated: true }], compact), /Unsupported/)
})

test('DSH completed earlier turns cannot hide an unfinished final turn', () => {
  const result = dsh([{ type: 'session', id: 'd', createdAt: 1000 }, { type: 'turn/start', time: 1000 }, { type: 'turn/end', time: 2000, data: { reason: { kind: 'completed' } } }, { type: 'turn/start', time: 3000 }], '/d/session.jsonl')
  assert.equal(result.thread.status, 'running')
  assert.equal(result.events.some(e => e.kind === 'thread.end'), false)
})

test('duplicate imports retain the newest copy and reimports retain source timestamps', (t) => {
  const core = tempCore(t)
  const root = path.join(core.dir, 'logs')
  fs.mkdirSync(root)
  for (const [name, title, mtime] of [['old', 'Old prompt', 2000], ['new', 'New prompt', 1000]]) {
    const file = path.join(root, `rollout-${name}.jsonl`)
    const records = [event('session_meta', { id: 'same' }), start(), event('response_item', { type: 'message', role: 'user', content: [{ text: title }] }), complete()]
    if (name === 'old') for (const r of records) r.timestamp = '2025-12-31T00:00:00Z'
    fs.writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n'))
    fs.utimesSync(file, mtime, mtime)
  }
  for (let i = 0; i < 2; i++) {
    const result = core.import({ source: 'codex', target: root })
    assert.equal(result.imported, 1)
    assert.equal(result.skipped.length, 1)
    assert.equal(core.store.getThread('same').title, 'New prompt')
    assert.equal(core.store.getThread('same').updatedAt, Date.parse(timestamp))
  }
})

test('diagnoses refresh after same-length event replacement and when a run becomes idle', (t) => {
  const core = tempCore(t)
  const now = Date.now()
  core.store.upsertThread({ id: 'r', status: 'running' })
  core.store.replaceEvents('r', [{ kind: 'tool.result', name: 'exec', ts: now, status: 'ok' }])
  assert.equal(core.diagnose('r').rootCause, null)
  core.store.replaceEvents('r', [{ kind: 'tool.result', name: 'exec', ts: now, status: 'error', data: { output: 'failed' } }])
  assert.equal(core.diagnose('r').rootCause.layer, 'L5')
  const originalNow = Date.now
  try {
    Date.now = () => now + 31 * 60 * 1000
    const diagnosis = core.diagnose('r')
    assert.ok(diagnosis.findings.some(f => f.title === 'Stalled or crashed run'))
    assert.equal(outcomeOf(core.store.getThread('r'), diagnosis), 'stalled')
  } finally { Date.now = originalNow }
  assert.equal(outcomeOf({ status: 'unknown' }, null), 'unknown')
})
