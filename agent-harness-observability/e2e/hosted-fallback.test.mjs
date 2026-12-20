// The hosted entry point when workspace storage refuses requests (a suspended or misconfigured Blob store):
// people get a clear message and a working read-only demo instead of an endless "Retry shortly".
import { test } from 'node:test'
import assert from 'node:assert/strict'

test('when storage is refused, create explains it, Try demo opens a read-only shared demo, and logout leaves it', { timeout: 120000 }, async () => {
  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_doesnotexist_00000000000000000000'
  const { default: handler } = await import('../api/index.js')
  let jar = ''
  const call = (method, path, body, query = '') => new Promise((resolve) => {
    const headers = {}
    const res = { headersSent: false, statusCode: 200, setHeader(k, v) { headers[k.toLowerCase()] = v }, status(c) { this.statusCode = c; return this },
      send(b) { this.headersSent = true; for (const c of [].concat(headers['set-cookie'] ?? [])) { const [kv] = c.split(';'); const [k, v] = kv.split('='); jar = jar.split('; ').filter((x) => x && !x.startsWith(k + '=')).concat(v ? [`${k}=${v}`] : []).join('; ') } resolve({ status: this.statusCode, body: JSON.parse(b) }) },
      end() { resolve({ status: this.statusCode }) } }
    handler({ method, url: `/api/index?path=${path}${query}`, headers: { host: 'app.test', cookie: jar }, body }, res)
  })
  const created = await call('POST', '/api/auth/create', {})
  assert.equal(created.status, 503); assert.match(created.body.error, /storage is unavailable[\s\S]*Try the demo/i)
  const demo = await call('POST', '/api/auth/create', { demo: true })
  assert.equal(demo.status, 200); assert.equal(demo.body.sharedDemo, true)
  assert.deepEqual((await call('GET', '/api/auth/session')).body, { hosted: true, authenticated: true, sharedDemo: true })
  const fleet = await call('GET', '/api/fleet')
  assert.equal(fleet.status, 200); assert.equal(fleet.body.sharedDemo, true)
  assert.equal(fleet.body.threads.filter(t=>t.project==='delivery-desk').length,36)
  const reviews=(await call('GET','/api/reviews')).body
  assert.equal(reviews.length,6)
  assert.equal(reviews.filter(r=>r.expected&&r.output&&r.input&&!r.stale).length,4)
  const learn = await call('GET', '/api/learn/compare', undefined, '&suite=coding-tasks&base=v1.8.0&head=v1.9.0-rc1')
  assert.equal(learn.status, 200, JSON.stringify(learn.body)); assert.ok(learn.body.worse.length > 0, 'the demo includes the coding-agent release story')
  assert.equal((await call('POST', '/api/compare', { a: 'eval-dev-v1.8.0-0', b: 'eval-dev-v1.9.0-rc1-0' })).status, 200, 'read-only POSTs still work')
  const write = await call('POST', '/api/threads/eval-dev-v1.8.0-0/annotate', { text: 'hi' })
  assert.equal(write.status, 403); assert.match(write.body.error, /read-only/)
  assert.equal((await call('POST', '/api/auth/logout', {})).body.authenticated, false)
  assert.equal((await call('GET', '/api/auth/session')).body.authenticated, false)
  assert.equal((await call('POST','/api/auth/demo',{})).body.sharedDemo,true)
  assert.equal((await call('GET','/api/fleet')).body.workspaceId,'shared-demo-v2')
})
