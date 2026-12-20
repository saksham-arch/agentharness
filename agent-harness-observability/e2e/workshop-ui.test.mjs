// Browser tests for the Tools and skills workshop and the debugger's registry hooks, against a real demo server.
import { test as nodeTest, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startDemo } from './system.mjs'

const CHROME = process.env.CHROME_PATH ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p))
const skip = !CHROME && 'no Chrome found (set CHROME_PATH)'
const test = (name, options, fn) => nodeTest(name, { timeout: 90000, ...options }, fn)

let s, browser
before(async () => {
  if (skip) return
  s = await startDemo()
  const { chromium } = await import('playwright-core')
  browser = await chromium.launch({ executablePath: CHROME })
})
afterEach(async () => { for (const context of browser?.contexts() ?? []) await context.close() })
after(async () => { try { await browser?.close() } finally { await s?.stop() } })

async function open(hash, viewport = { width: 1440, height: 900 }) {
  const page = await browser.newPage({ viewport })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${s.url}/${hash}`)
  return { page, errors }
}

test('create a tool, see checks while editing, save a version and add a test case', { skip }, async () => {
  const { page, errors } = await open('#/tools')
  await page.waitForSelector('.ws-table')
  assert.match(await page.locator('.ws-table').innerText(), /get_order/)
  await page.click('#ws-new-tool')
  await page.fill('#ws-new-form [name=name]', 'track_parcel')
  await page.fill('#ws-new-form [name=description]', 'Find where a parcel is from its carrier tracking number. Returns status and ETA.')
  await page.click('#ws-new-form button.primary')
  await page.waitForFunction(() => location.hash.includes('/definition'))
  await page.waitForSelector('.ws-checks')
  // Break the schema: the checks say so before saving.
  await page.fill('#ws-def-form [name=parameters]', '{"type":"object","properties":{"tracking":{"type":"strng"}}}')
  await page.waitForFunction(() => document.querySelector('#ws-checks')?.textContent.includes('Parameter schema has problems'))
  await page.fill('#ws-def-form [name=parameters]', '{"type":"object","properties":{"tracking":{"type":"string","description":"Carrier tracking number"}},"required":["tracking"]}')
  await page.waitForFunction(() => document.querySelector('#ws-checks')?.textContent.includes('Parameter schema is valid'))
  assert.match(await page.locator('#ws-diff').innerText(), /\+ .*tracking/)
  await page.fill('#ws-def-form [name=note]', 'Add the tracking parameter')
  await page.click('#ws-def-form button.primary')
  await page.waitForFunction(() => location.hash.includes('/tests'))
  await page.fill('#ws-case [name=title]', 'Customer pastes a number')
  await page.fill('#ws-case [name=prompt]', 'Where is 1Z999AA10123456784?')
  await page.fill('#ws-case [name=args]', '{"tracking":"1Z999AA10123456784"}')
  await page.click('#ws-case button')
  await page.waitForSelector('.ws-cases li')
  await page.click('#ws-run')
  await page.waitForSelector('.ws-run-sum')
  assert.match(await page.locator('.ws-results').innerText(), /Not run/, 'a case that needs a model says so')
  assert.deepEqual(errors, [])
})

test('get_order: compare versions, run tests against production, release a draft to eval', { skip }, async () => {
  const { page, errors } = await open('#/tools')
  await page.waitForSelector('.ws-table')
  await page.click('.ws-table a:has-text("get_order")')
  await page.waitForSelector('.ws-pipe')
  const table = await page.locator('.ws-table').innerText()
  assert.match(table, /v1/); assert.match(table, /v2/)
  await page.click('a[role=tab]:has-text("Tests")')
  await page.waitForSelector('[data-from]')
  const before = await page.locator('.ws-cases li').count()
  await page.locator('[data-from]').first().click()
  await page.waitForFunction((n) => document.querySelectorAll('.ws-cases li').length === n + 1, before)
  await page.click('#ws-run')
  await page.waitForSelector('.ws-results tbody tr')
  assert.match(await page.locator('.ws-run-sum').innerText(), /v3/)
  await page.click('a[role=tab]:has-text("Versions")')
  await page.waitForSelector('.ws-versions')
  await page.locator('.ws-versions li').first().locator('[data-act=eval]').click()
  await page.waitForFunction(() => /Eval\s*v3/.test(document.querySelector('.ws-channels')?.textContent ?? ''))
  assert.deepEqual(errors, [])
  const phone = await open('#/tools/' + page.url().split('#/tools/')[1].split('/')[0] + '/overview', { width: 390, height: 844 })
  await phone.page.waitForSelector('.ws-pipe')
  const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  assert.ok(overflow <= 1, `no horizontal page scroll on a phone (${overflow}px)`)
})

test('the debugger shows what the agent knew and asks what-if with a registered version', { skip }, async () => {
  const assets = (await s.api('GET', '/api/registry/assets?project=support-agent')).body
  const order = assets.find((a) => a.name === 'get_order')
  const call = (await s.api('GET', `/api/registry/assets/${order.id}/calls?limit=1`)).body[0]
  const { page, errors } = await open(`#/run/${encodeURIComponent(call.runId)}/debugger?sel=${call.seq}`)
  await page.waitForFunction(() => document.querySelector('#dbg-state')?.textContent.includes('Tokens so far'))
  await page.waitForSelector('#dbg-wi-run')
  await page.selectOption('#dbg-wi-v', '3')
  await page.click('#dbg-wi-run')
  await page.waitForFunction(() => /Recorded arguments (fit|would be rejected)/.test(document.querySelector('#dbg-wi-out')?.textContent ?? ''))
  assert.match(await page.locator('#dbg-wi-out').innerText(), /would be rejected/)
  assert.deepEqual(errors, [])
})
