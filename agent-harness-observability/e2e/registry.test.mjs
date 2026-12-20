// System tests for the tool and skill registry over HTTP against a real demo server: draft, static checks against
// recorded calls, tests next to production, eval, review with separation of duties, production, rollback, the bundle
// agents load, version-stamped ingest and per-version comparison, what-if, and the audit trail.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { startDemo } from './system.mjs'

let s
before(async () => { s = await startDemo() })
after(async () => { await s?.stop() })
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body }

test('the demo registry has the support tools, a reviewed v2 of get_order and per-version numbers', async () => {
  const assets = ok(await s.api('GET', '/api/registry/assets?project=support-agent'))
  const order = assets.find((a) => a.name === 'get_order')
  assert.equal(order.channels.production, 2)
  assert.equal(order.latest.status, 'draft')
  const cmp = ok(await s.api('GET', `/api/registry/assets/${order.id}/compare`))
  const [v1, v2] = [cmp.rows.find((r) => r.version === 1), cmp.rows.find((r) => r.version === 2)]
  assert.ok(v1.calls > 0 && v2.calls > 0, 'both versions have stamped calls')
  assert.ok(v2.failRate < v1.failRate, 'v2 fails less than v1 in the demo')
  const v3 = ok(await s.api('GET', `/api/registry/assets/${order.id}/versions/3/check`))
  assert.match(v3.checks.find((c) => c.id === 'compat').title, /would be rejected/)
  assert.ok(v3.checks.find((c) => c.id === 'compat').refs[0].title, 'references name the run')
})

test('a new tool goes draft → checks → tests → eval → review by someone else → production → rollback', async () => {
  const created = await s.api('POST', '/api/registry/assets', { kind: 'tool', name: 'lookup_shipment', project: 'support-agent', def: { description: 'x', parameters: { type: 'object', properties: { id: { type: 'number' } }, required: ['nope'] } } }, 'u_lucas')
  const a = ok(created)
  assert.equal((await s.api('POST', '/api/registry/assets', { kind: 'tool', name: 'lookup_shipment', project: 'support-agent' }, 'u_lucas')).status, 409, 'names are unique per agent')
  assert.equal((await s.api('POST', '/api/registry/assets', { kind: 'tool', name: 'x2' }, 'u_omar')).status, 403, 'viewers cannot create')
  const c1 = ok(await s.api('GET', `/api/registry/assets/${a.id}/versions/1/check`))
  assert.equal(c1.level, 'fail')
  assert.match(c1.checks.find((c) => c.id === 'schema').detail, /nope is not defined/)
  assert.equal((await s.api('POST', `/api/registry/assets/${a.id}/channels`, { channel: 'eval', version: 1 }, 'u_lucas')).status, 409, 'failing checks cannot ship')
  const v2 = ok(await s.api('POST', `/api/registry/assets/${a.id}/versions`, { note: 'Real schema', def: { description: 'Look up a shipment by tracking number, exactly as the carrier wrote it. Returns status and ETA.', parameters: { type: 'object', properties: { tracking: { type: 'string', description: 'Carrier tracking number' } }, required: ['tracking'] } } }, 'u_lucas'))
  assert.equal(v2.version, 2); assert.notEqual(v2.checks.level, 'fail')
  assert.equal((await s.api('POST', `/api/registry/assets/${a.id}/versions`, { def: { description: v2.def.description, parameters: v2.def.parameters } }, 'u_lucas')).status, 409, 'unchanged versions are refused')
  ok(await s.api('POST', `/api/registry/assets/${a.id}/tests`, { title: 'Customer pastes a tracking number', prompt: 'Where is 1Z999?', expect: { tool: 'lookup_shipment', args: { tracking: '1Z999' } } }, 'u_lucas'))
  const run = ok(await s.api('POST', `/api/registry/assets/${a.id}/versions/2/test`, {}, 'u_lucas'))
  assert.ok(['static', 'estimate'].includes(run.mode), 'without a model key the result says it is not a model run')
  assert.equal(run.results[0].candidate.status, 'unknown', 'a case that needs a model is never reported as a pass')
  ok(await s.api('POST', `/api/registry/assets/${a.id}/channels`, { channel: 'eval', version: 2 }, 'u_lucas'))
  assert.equal((await s.api('POST', `/api/registry/assets/${a.id}/channels`, { channel: 'production', version: 2 }, 'u_lucas')).status, 403, 'engineers cannot release to production')
  assert.equal((await s.api('POST', `/api/registry/assets/${a.id}/channels`, { channel: 'production', version: 2 }, 'u_daniel')).status, 409, 'production needs a review')
  ok(await s.api('POST', `/api/registry/assets/${a.id}/versions/2/review`, { note: 'please' }, 'u_lucas'))
  assert.equal((await s.api('POST', `/api/registry/assets/${a.id}/versions/2/decide`, { decision: 'approve' }, 'u_lucas')).status, 403, 'authors cannot approve')
  ok(await s.api('POST', `/api/registry/assets/${a.id}/versions/2/decide`, { decision: 'approve', reason: 'ok' }, 'u_daniel'))
  const live = ok(await s.api('POST', `/api/registry/assets/${a.id}/channels`, { channel: 'production', version: 2 }, 'u_daniel'))
  assert.equal(live.channels.production, 2)
  const bundle = ok(await s.api('GET', '/api/registry/bundle?project=support-agent&channel=production'))
  assert.equal(bundle.tools.lookup_shipment.version, 2)
  assert.equal(bundle.tools.lookup_shipment.parameters.required[0], 'tracking')
  // An agent that loaded the bundle stamps its calls; Compare reads them back per version.
  ok(await s.api('POST', '/api/ingest', { thread: { id: 'ship-1', title: 'Shipment question', meta: { project: 'support-agent', env: 'production' } }, events: [
    { kind: 'tool.call', name: 'lookup_shipment', callId: 'a', data: { arguments: { tracking: '1Z999' } }, attrs: { assetVersions: { lookup_shipment: 2 } } },
    { kind: 'tool.result', name: 'lookup_shipment', callId: 'a', status: 'ok', durationMs: 120, data: { output: 'In transit' } },
  ] }))
  const cmp = ok(await s.api('GET', `/api/registry/assets/${a.id}/compare`))
  assert.equal(cmp.rows.find((r) => r.version === 2).calls, 1)
  assert.equal((await s.api('POST', `/api/registry/assets/${a.id}/channels`, { channel: 'eval', rollback: true }, 'u_lucas')).status, 409, 'nothing earlier to roll back to')
  ok(await s.api('POST', `/api/registry/assets/${a.id}/versions`, { note: 'Mention carriers', def: { ...v2.def, description: v2.def.description + ' Works for UPS, DHL and Royal Mail.' } }, 'u_lucas'))
  ok(await s.api('POST', `/api/registry/assets/${a.id}/channels`, { channel: 'eval', version: 3 }, 'u_lucas'))
  const back = ok(await s.api('POST', `/api/registry/assets/${a.id}/channels`, { channel: 'eval', rollback: true }, 'u_lucas'))
  assert.equal(back.channels.eval, 2, 'eval rolled back to v2')
  const audit = ok(await s.api('GET', '/api/audit?limit=200'))
  assert.equal(audit.verification.ok, true, 'the audit chain still verifies')
  for (const action of ['registry.created', 'registry.version', 'registry.tested', 'registry.released', 'registry.review.requested', 'registry.review.approved']) assert.ok(audit.entries.some((e) => e.action === action && e.target.includes('lookup_shipment')), `${action} is audited`)
})

test('a recorded call becomes a test case, and what-if answers without a model key', async () => {
  const order = ok(await s.api('GET', '/api/registry/assets?project=support-agent')).find((a) => a.name === 'get_order')
  const calls = ok(await s.api('GET', `/api/registry/assets/${order.id}/calls?limit=5`))
  const c = calls[0]
  const tc = ok(await s.api('POST', `/api/registry/assets/${order.id}/tests`, { fromRecording: { runId: c.runId, seq: c.seq } }, 'u_lucas'))
  assert.equal(tc.source.type, 'recorded')
  assert.ok(tc.prompt.length > 0)
  const w = ok(await s.api('POST', `/api/threads/${encodeURIComponent(c.runId)}/whatif`, { seq: c.seq, assetId: order.id, version: 3 }))
  assert.equal(w.mode, 'static')
  assert.equal(w.recordedArgsFit, false, 'v3 renames the parameter, so the recorded call no longer fits')
  assert.match(w.note, /ANTHROPIC_API_KEY/)
})
