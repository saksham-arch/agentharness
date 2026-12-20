// System test for run learning: a realistic coding session is ingested over HTTP, then the per-run and cross-run
// analysis must recover the system it touched, its edit → validate loops, failure recovery and lessons.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startDemo } from './system.mjs'

let s
before(async () => { s = await startDemo({ demo: false }) })
after(async () => { await s?.stop() })

const P = '/work/shop'
function session(id) {
  let seq = 0, n = 0
  const ev = []
  const call = (name, args, result, error = false) => { const callId = `${id}-${++n}`; ev.push({ seq: seq++, ts: 1_700_000_000_000 + seq * 1000, kind: 'tool.call', name, callId, data: { arguments: args } }, { seq: seq++, ts: 1_700_000_000_000 + seq * 1000, kind: 'tool.result', name, callId, status: error ? 'error' : 'ok', data: { output: result } }) }
  ev.push({ seq: seq++, ts: 1_700_000_000_000, kind: 'message.user', data: { text: 'Fix the cart total bug' } })
  call('Read', { file_path: `${P}/src/cart/total.ts` }, 'export const total = ...')
  call('Grep', { path: `${P}/src`, pattern: 'total(' }, 'src/cart/total.ts')
  call('Read', { file_path: `${P}/src/cart/total.ts` }, 'export const total = ...')
  call('Read', { file_path: `${P}/src/cart/total.ts` }, 'export const total = ...')
  call('Edit', { file_path: `${P}/src/cart/total.ts`, old_string: 'a', new_string: 'b' }, 'ok')
  call('Bash', { command: `cd ${P} && npm test` }, 'Exit code 1\n1 failing', true)
  call('Bash', { command: `cd ${P} && npm test` }, 'Exit code 1\n1 failing', true)
  call('Edit', { file_path: `${P}/src/cart/total.ts`, old_string: 'b', new_string: 'c' }, 'ok')
  call('Bash', { command: `cd ${P} && npm test` }, 'ok 12 passing')
  call('Edit', { file_path: `${P}/web/cart.tsx`, old_string: 'x', new_string: 'y' }, 'ok')
  call('Bash', { command: `cd ${P} && git add -A && git commit -m fix && curl -s https://api.example.com/health` }, 'ok')
  ev.push({ seq: seq++, ts: 1_700_000_000_000 + seq * 1000, kind: 'thread.end', status: 'ok' })
  return { thread: { id, title: 'Fix cart total', harness: 'claude-code', source: 'claude-code', cwd: P }, events: ev }
}

test('a run teaches what it touched, how it validated and what went wrong', async () => {
  const body = session('learn-1')
  assert.equal((await s.api('POST', '/api/ingest', body)).status, 200)
  const r = await s.api('GET', '/api/threads/learn-1/learn')
  assert.equal(r.status, 200, JSON.stringify(r.body))
  const L = r.body
  assert.equal(L.totals.calls, 11)
  assert.equal(L.totals.validations, 2 + 1)
  assert.equal(L.totals.validationFailures, 2)
  assert.deepEqual(L.cycles.map(c => [c.attempts, !!c.fixedAtSeq]), [[3, true]])

  const kinds = Object.fromEntries(L.components.map(c => [c.id, c]))
  assert.ok(kinds['module:src/cart'], 'src/cart is a module of the software')
  assert.equal(kinds['module:src/cart'].writes, 2)
  assert.ok(kinds['toolchain:npm test'], 'the test command is part of the toolchain')
  assert.equal(kinds['toolchain:npm test'].failures, 2)
  assert.ok(kinds['toolchain:git commit'], 'git commit inside a compound command is found')
  assert.ok(kinds['external:api.example.com'], 'the host curl reached is an external service')
  assert.ok(L.interactions.some(e => e.from === 'module:src/cart' && e.to === 'toolchain:npm test' && e.relations['write→validate']), 'edits hand off to the test command')

  const file = L.files.find(f => f.path === 'src/cart/total.ts')
  assert.equal(file.rereads, 2); assert.equal(file.writes, 2); assert.equal(file.validatedAfterWrite, true)
  assert.equal(L.files.find(f => f.path === 'web/cart.tsx').validatedAfterWrite, false)

  const lessons = Object.fromEntries(L.lessons.map(l => [l.kind, l]))
  assert.ok(lessons['fix-cycle'] && /passed after 3 attempts/.test(lessons['fix-cycle'].title))
  assert.ok(lessons['unverified-tail'] && /web\/cart\.tsx/.test(lessons['unverified-tail'].detail))
  assert.ok(lessons['ui-unseen'], 'an interface change with no browser check is flagged')
  assert.ok(lessons['blind-retry'] == null, 'one identical retry is not yet a pattern')
  for (const l of L.lessons) for (const seq of l.seqs) assert.ok(body.events.some(e => e.seq === seq), `lesson ${l.kind} cites a recorded event`)
  assert.match(L.shape, /changed 2 files in 2 modules/)
  assert.equal(L.recovery.find(x => x.tool === 'Bash').how, 'retried unchanged')
})

test('lessons aggregate across runs by harness, file and command', async () => {
  await s.api('POST', '/api/ingest', session('learn-2'))
  const r = await s.api('GET', '/api/learn')
  assert.equal(r.status, 200)
  const h = r.body.harnesses.find(x => x.harness === 'claude-code')
  assert.equal(h.runs, 2); assert.equal(h.changedRuns, 2); assert.equal(h.validatedRuns, 2); assert.equal(h.unverifiedRuns, 2)
  assert.equal(r.body.lessons.find(l => l.kind === 'fix-cycle').runs, 2)
  const hot = r.body.hotFiles.find(f => f.path === 'src/cart/total.ts')
  assert.equal(hot.runs, 2); assert.equal(hot.writes, 4)
  const npm = r.body.commands.find(c => c.command === 'npm test')
  assert.equal(npm.calls, 6); assert.equal(npm.failures, 4)
})

test('the same work recorded by Claude Code and by Codex teaches the same lessons', async () => {
  const { claudeCodeSession, codexRollout, FIX_SCENARIO } = await import('./fixtures/transcripts.mjs')
  const cwd = '/work/quotes-app'
  const files = [
    ['claude-code', 'cc-learn.jsonl', claudeCodeSession(FIX_SCENARIO, { sessionId: '7d0c1e2a-0000-4000-8000-000000000001', cwd, prompt: 'Fix quote rounding' })],
    ['codex', 'rollout-2026-10-01T09-00-00-cx-learn.jsonl', codexRollout(FIX_SCENARIO, { id: '019a0000-0000-7000-8000-00000000c0de', cwd, prompt: 'Fix quote rounding' })],
  ]
  const ids = {}
  for (const [source, name, content] of files) {
    const r = await s.api('POST', '/api/import/file', { source, name, relativePath: name, content })
    assert.ok(r.status < 300, `${source} import: ${JSON.stringify(r.body)}`)
    const list = (await s.api('GET', `/api/threads?source=${source}`)).body
    ids[source] = list.find(t => t.title?.includes('Fix quote rounding'))?.id ?? list[0]?.id
    assert.ok(ids[source], `${source} run found`)
  }
  const L = {}
  for (const [source, id] of Object.entries(ids)) L[source] = (await s.api('GET', `/api/threads/${encodeURIComponent(id)}/learn`)).body
  for (const [source, x] of Object.entries(L)) {
    assert.equal(x.root, cwd, `${source}: the project root comes from the transcript`)
    assert.equal(x.totals.changedFiles, 3, `${source}: three files changed`)
    assert.deepEqual(x.loops.map(l => l.ok), [false, false, true], `${source}: two failed checks then a pass`)
    assert.ok(x.components.some(c => c.id === 'module:src/quotes' && c.writes >= 2), `${source}: src/quotes is where the work happened`)
    assert.ok(x.components.some(c => c.kind === 'toolchain' && /vitest/.test(c.label) && c.failures === 2), `${source}: vitest is the check that failed`)
    const kinds = x.lessons.map(l => l.kind)
    for (const k of ['fix-cycle', 'unverified-tail', 'rereads']) assert.ok(kinds.includes(k), `${source}: lesson ${k} (got ${kinds.join(', ')})`)
    assert.equal(x.files.find(f => f.path === 'web/quotes/QuoteCard.tsx')?.validatedAfterWrite, false, `${source}: the UI change was left unchecked`)
    assert.ok(Object.values(x.marks).flat().some(m => m.kind === 'reread'), `${source}: re-reads are marked for the trajectory`)
  }
  assert.equal(L['claude-code'].shape.split(',')[1], L.codex.shape.split(',')[1], 'both describe the change the same way')
})

test('a release can be compared on behaviour, and the CLI fails a strict check when it got worse', async () => {
  const mk = (id, version, careless) => {
    let seq = 0, n = 0
    const ev = []
    const call = (name, args, out, error = false) => { const callId = `${id}-${++n}`; ev.push({ seq: seq++, ts: 1_700_000_000_000 + seq * 1000, kind: 'tool.call', name, callId, data: { arguments: args } }, { seq: seq++, ts: 1_700_000_000_000 + seq * 1000, kind: 'tool.result', name, callId, status: error ? 'error' : 'ok', data: { output: out } }) }
    call('Read', { file_path: '/r/src/a.ts' }, 'x'.repeat(400))
    call('Edit', { file_path: '/r/src/a.ts', old_string: 'a', new_string: 'b' }, 'ok')
    if (careless) { call('Read', { file_path: '/r/src/a.ts' }, 'x'.repeat(400)); call('Read', { file_path: '/r/src/a.ts' }, 'x'.repeat(400)); call('Bash', { command: 'npm test' }, 'Exit code 1', true); call('Bash', { command: 'npm test' }, 'Exit code 1', true) }
    else call('Bash', { command: 'npm test' }, 'ok')
    return { thread: { id, title: id, harness: 'claude-code', cwd: '/r', meta: { project: 'cmp-agent', version, env: 'eval' } }, events: ev }
  }
  for (let k = 0; k < 4; k++) { await s.api('POST', '/api/ingest', mk(`cmp-a-${k}`, 'v1', false)); await s.api('POST', '/api/ingest', mk(`cmp-b-${k}`, 'v2', true)) }
  const r = (await s.api('GET', '/api/learn/compare?project=cmp-agent&base=v1&head=v2')).body
  assert.equal(r.base.runs, 4); assert.equal(r.head.runs, 4)
  const row = k => r.rows.find(x => x.key === k)
  assert.equal(row('rereadsPerRun').verdict, 'worse'); assert.equal(row('blindRetriesPerRun').verdict, 'worse'); assert.equal(row('unverifiedShare').verdict, 'worse')
  assert.equal(row('validatedShare').verdict, 'same')
  const { cli } = await import('./system.mjs')
  const strict = await cli(s.url, ['learn', 'compare', '--project', 'cmp-agent', '--base', 'v1', '--head', 'v2', '--strict'])
  assert.equal(strict.code, 1, strict.out + strict.err); assert.match(strict.out, /Re-reads per run.*worse/)
  const lax = await cli(s.url, ['learn', 'compare', '--project', 'cmp-agent', '--base', 'v1', '--head', 'v2'])
  assert.equal(lax.code, 0)
  const one = await cli(s.url, ['learn', 'cmp-b-0'])
  assert.equal(one.code, 0, one.err); assert.match(one.out, /Lessons/); assert.match(one.out, /never passed|Changes were never validated|changed after/)
  const across = await cli(s.url, ['learn', '--project', 'cmp-agent'])
  assert.equal(across.code, 0, across.err); assert.match(across.out, /8 runs with tool calls/)
})
