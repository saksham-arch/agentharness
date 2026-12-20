// System tests over HTTP against a real demo server: roles, policy, approvals, issues, the chain optimizer,
// ingest and the audit trail. Each test drives the product the way a client or a person would.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startDemo } from './system.mjs'

let s
before(async () => { s = await startDemo() })
after(async () => { await s?.stop() })

const JORDAN = { id: 'p_jordan', name: 'Jordan Ellis', role: 'Support Agent', team: 'Support' }
const RHEA = { id: 'p_rhea', name: 'Rhea Kapoor', role: 'Contractor', team: 'Support' }

test('the demo workspace boots with seeded runs, approvals and a live policy', async () => {
  const h = await s.api('GET', '/api/health')
  assert.equal(h.status, 200)
  assert.equal(h.body.mode, 'demo')
  assert.ok(h.body.threads > 100, `expected seeded runs, got ${h.body.threads}`)
  const fleet = await s.api('GET', '/api/fleet')
  assert.ok(fleet.body.threads.some((t) => t.root?.layer), 'runs carry a diagnosed root-cause layer')
  const pending = await s.api('GET', '/api/approvals?status=pending')
  assert.ok(pending.body.length >= 1)
})

test('roles decide what each member can change', async () => {
  const viewer = await s.api('PUT', '/api/policy', { source: 'policy "x"', note: 'try' }, 'u_omar')
  assert.equal(viewer.status, 403)
  assert.match(viewer.body.error, /policy\.write/)
  const me = await s.api('GET', '/api/me', undefined, 'u_ava')
  assert.equal(me.body.actor.role, 'Auditor')
  assert.equal(me.body.permissions['audit.read'], true)
  assert.equal(me.body.permissions['chain.apply'] ?? false, false)
})

test('identity-aware policy: contractors cannot run shell, large refunds wait for a second person', async () => {
  const shell = await s.api('POST', '/api/policy/check', { tool: 'bash', args: { command: 'ls' }, principal: RHEA, env: 'production', project: 'support-agent' })
  assert.equal(shell.body.decision, 'deny')
  assert.ok(shell.body.matched.some((m) => /Contractors/.test(m.reason)))
  const small = await s.api('POST', '/api/policy/check', { tool: 'issue_refund', args: { order_id: 'LK-1', amount_usd: 40 }, principal: JORDAN, env: 'production', project: 'support-agent' })
  assert.equal(small.body.decision, 'allow')
  const big = await s.api('POST', '/api/policy/check', { tool: 'issue_refund', args: { order_id: 'LK-2', amount_usd: 250 }, principal: JORDAN, env: 'production', project: 'support-agent', record: true, threadId: 'e2e-refund' })
  assert.equal(big.body.decision, 'require_approval')
  assert.deepEqual(big.body.approvers.sort(), ['Admin', 'Security'])
})

test('approvals enforce role and separation of duties, and the decision reaches the run', async () => {
  await s.api('POST', '/api/policy/check', { tool: 'issue_refund', args: { order_id: 'LK-3', amount_usd: 300 }, principal: { ...JORDAN, id: 'u_mei' }, env: 'production', project: 'support-agent', record: true, threadId: 'e2e-sod' })
  const a = (await s.api('GET', '/api/approvals?status=pending')).body.find((x) => x.threadId === 'e2e-sod')
  assert.ok(a, 'the held call created an approval')
  const engineer = await s.api('POST', `/api/approvals/${a.id}/decide`, { decision: 'approve' }, 'u_lucas')
  assert.equal(engineer.status, 403, 'engineers cannot approve')
  const self = await s.api('POST', `/api/approvals/${a.id}/decide`, { decision: 'approve' }, 'u_mei')
  assert.equal(self.status, 403, 'nobody approves a request made on their own behalf')
  assert.match(self.body.error, /own behalf/)
  const ok = await s.api('POST', `/api/approvals/${a.id}/decide`, { decision: 'approve', reason: 'checked the order' }, 'u_daniel')
  assert.equal(ok.status, 200)
  assert.equal(ok.body.status, 'approved')
  const again = await s.api('POST', `/api/approvals/${a.id}/decide`, { decision: 'deny' }, 'u_daniel')
  assert.equal(again.status, 409, 'a decided approval cannot be decided twice')
  const events = (await s.api('GET', '/api/threads/e2e-sod/events')).body
  assert.ok(events.some((e) => e.kind === 'policy.decision' && e.data?.approval === 'approved'))
})

test('strict enforce mode refuses a policy it cannot enforce; valid changes are versioned and roll back', async () => {
  const live = (await s.api('GET', '/api/policy')).body
  const bad = await s.api('PUT', '/api/policy', { source: 'policy "x"\nmode enforce\nmake agents nicer please', note: 'vague' })
  assert.equal(bad.status, 400)
  assert.match(bad.body.error, /cannot be enforced/)
  assert.equal((await s.api('GET', '/api/policy')).body.source, live.source, 'the live policy is unchanged')
  const before = (await s.api('GET', '/api/policy/versions')).body.length
  const next = live.source + '\ndeny tool translate because "Translation goes through the vendor"'
  const put = await s.api('PUT', '/api/policy', { source: next, note: 'block translate' }, 'u_mei')
  assert.equal(put.status, 200)
  const versions = (await s.api('GET', '/api/policy/versions')).body
  assert.equal(versions.length, before + 1)
  const blocked = await s.api('POST', '/api/policy/check', { tool: 'translate', args: {}, principal: JORDAN, env: 'production', project: 'support-agent' })
  assert.equal(blocked.body.decision, 'deny')
  const back = await s.api('POST', `/api/policy/rollback/${versions[1].version}`, {}, 'u_mei')
  assert.equal(back.status, 200)
  const after = await s.api('POST', '/api/policy/check', { tool: 'translate', args: {}, principal: JORDAN, env: 'production', project: 'support-agent' })
  assert.notEqual(after.body.decision, 'deny')
})

test('policy activity reports which live rules fired and on whom', async () => {
  const act = (await s.api('GET', '/api/policy/activity?days=7')).body
  const live = (await s.api('GET', '/api/policy')).body.compiled.rules
  const refunds = act.find((r) => r.reason === 'Refunds over $100 need a second person')
  assert.ok(refunds && refunds.hits > 0)
  assert.ok(live.some((r) => r.id === refunds.id && r.reason === refunds.reason), 'seeded decisions use the live rule ids')
  assert.ok(refunds.principals.includes('Jordan Ellis'))
})

test('issues get an owner and a lifecycle, and every change is audited', async () => {
  const key = 'L5|Tool failures: get_order'
  const viewer = await s.api('POST', '/api/issues/state', { key, action: 'resolve' }, 'u_omar')
  assert.equal(viewer.status, 403)
  await s.api('POST', '/api/issues/state', { key, action: 'assign', assignee: 'Lucas Ferreira' }, 'u_lucas')
  await s.api('POST', '/api/issues/state', { key, action: 'snooze', hours: 1 }, 'u_lucas')
  const state = (await s.api('GET', '/api/issues/state')).body[key]
  assert.equal(state.assignee, 'Lucas Ferreira')
  assert.equal(state.status, 'snoozed')
  assert.ok(state.until > Date.now())
  const audit = (await s.api('GET', '/api/audit')).body
  assert.equal(audit.verification.ok, true, 'the hash chain still verifies')
  assert.ok(audit.entries.some((e) => e.action === 'issue.snooze' && e.target === `issue:${key}`))
})

test('chain optimizer: verify before apply, held-out check, versioned override, revert', async () => {
  const chain = (await s.api('GET', '/api/chain/support-agent')).body
  assert.equal(chain.judge.mode, 'estimate', 'no API key means estimates, labelled as such')
  const f = chain.findings.find((x) => x.target.name === 'get_order' && x.fix?.kind === 'description')
  assert.ok(f, 'get_order has a description finding from its not-found failures')
  assert.match(f.fix.candidate, /exactly as returned/)
  const early = await s.api('POST', '/api/chain/support-agent/apply', { findingId: f.id })
  assert.equal(early.status, 409, 'nothing applies before it is checked')
  const viewer = await s.api('POST', '/api/chain/support-agent/verify', { findingId: f.id }, 'u_omar')
  assert.equal(viewer.status, 403)
  const exp = (await s.api('POST', '/api/chain/support-agent/verify', { findingId: f.id }, 'u_lucas')).body
  assert.equal(exp.mode, 'estimate')
  assert.ok(exp.train.n > 0 && exp.heldout.n > 0, 'decisions split into train and held-out sets')
  assert.ok(exp.heldout.candidate >= exp.heldout.baseline, 'held-out decisions do not get worse')
  assert.equal(exp.canApply, true)
  const applied = (await s.api('POST', '/api/chain/support-agent/apply', { findingId: f.id }, 'u_lucas')).body
  assert.equal(applied.applied.kind, 'description')
  const ov = (await s.api('GET', '/api/overrides/support-agent')).body
  assert.equal(ov.tools.get_order.description, f.fix.candidate)
  const reverted = (await s.api('POST', '/api/chain/support-agent/revert', { version: applied.applied.version }, 'u_lucas')).body
  assert.equal(reverted.tools.get_order.description, undefined)
  const audit = (await s.api('GET', '/api/audit')).body.entries.map((e) => e.action)
  for (const a of ['chain.verified', 'chain.applied', 'chain.reverted']) assert.ok(audit.includes(a), `${a} is audited`)
})

test('removing a tool no recorded run calls is checked as safe and saves tokens', async () => {
  const chain = (await s.api('GET', '/api/chain/support-agent')).body
  const unused = chain.findings.find((x) => x.fix?.kind === 'remove')
  assert.ok(unused, 'an unused tool is flagged')
  const exp = (await s.api('POST', '/api/chain/support-agent/verify', { findingId: unused.id }, 'u_lucas')).body
  assert.equal(exp.mode, 'static')
  assert.equal(exp.canApply, true, 'no recorded run calls it, so removal is safe')
  assert.ok(exp.tokensPerCall < 0)
})

test('ingest: a run sent over the API and over OTLP is stored and diagnosed', async () => {
  await s.api('POST', '/api/threads', { id: 'e2e-ingest', title: 'Ingest check', harness: 'custom-loop', meta: { project: 'support-agent', env: 'staging' } })
  await s.api('POST', '/api/threads/e2e-ingest/events', [
    { kind: 'tool.call', name: 'get_order', callId: 'c1', data: { arguments: { order_id: 'nope' } } },
    { kind: 'tool.result', name: 'get_order', callId: 'c1', status: 'error', data: { output: 'Error: order not found: nope' } },
    { kind: 'thread.end', data: { status: 'failed' } },
  ])
  const dx = (await s.api('GET', '/api/threads/e2e-ingest/diagnose')).body
  assert.ok(dx.findings.some((x) => x.layer === 'L5'), 'the failed tool call is diagnosed in the tool layer')
  const otlp = await s.api('POST', '/v1/traces', { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'otel-agent' } }] }, scopeSpans: [{ spans: [{ traceId: 'e2etrace', spanId: '1', name: 'llm.call', startTimeUnixNano: '1700000000000000000', endTimeUnixNano: '1700000001000000000', attributes: [] }] }] }] })
  assert.equal(otlp.status, 200)
  assert.equal((await s.api('GET', '/api/threads/e2etrace')).status, 200)
})

test('the demo keeps external integrations disconnected and imports turned off', async () => {
  const settings = (await s.api('GET', '/api/settings')).body
  assert.ok(settings.integrations.every((i) => i.status === 'not-connected'))
  const imp = await s.api('POST', '/api/import', { source: 'claude-code' })
  assert.equal(imp.status, 403)
})
