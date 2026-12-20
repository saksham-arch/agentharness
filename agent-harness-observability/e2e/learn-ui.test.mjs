// UI system tests for run learning in a real browser against a real demo server: every place the analysis shows up.
import { test as nodeTest, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startDemo } from './system.mjs'

const CHROME = process.env.CHROME_PATH ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p))
const skip = !CHROME && 'no Chrome found (set CHROME_PATH)'
const test = (name, options, fn) => nodeTest(name, { timeout: 60000, ...options }, fn)
const RC = 'eval-dev-v1.9.0-rc1-1', BASE = 'eval-dev-v1.8.0-1'

let s, browser
before(async () => {
  if (skip) return
  s = await startDemo()
  const { chromium } = await import('playwright-core')
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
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

test('System tab: shape, work strip, map with a clickable part, loops, recovery and lessons that link to events', { skip }, async () => {
  const { page, errors } = await open(`#/run/${RC}/system`)
  await page.waitForSelector('.sys-sentence')
  assert.match(await page.locator('.sys-sentence').first().innerText(), /changed \d+ files? in \d+ modules?/)
  assert.ok(await page.locator('.sys-strip rect').count() > 10, 'one cell per call')
  assert.ok(await page.locator('.sys-strip path').count() >= 2, 'check markers on the strip')
  const lessons = await page.locator('.sys-lessons').first().innerText()
  for (const t of [/re-read/i, /retried with identical arguments/i, /Wrote outside the project/]) assert.match(lessons, t)
  await page.locator('.sys-node', { hasText: 'web/tracking' }).first().click()
  const detail = await page.locator('#sys-detail').innerText()
  assert.match(detail, /web\/tracking\/TrackingPage\.tsx/, 'the selected part lists its files')
  assert.match(detail, /Led to/)
  assert.ok(await page.locator('.sys-edges path.hot').count() > 0, 'its interactions are highlighted')
  assert.match(await page.locator('section.card', { has: page.locator('h2', { hasText: 'Edit → validate loops' }) }).innerText(), /Failed/)
  await page.locator('.sys-lessons .sys-refs a').first().click()
  await page.waitForFunction(() => location.hash.includes('/trajectory?sel='))
  assert.deepEqual(errors, [])
})

test('Trajectory rows carry the markers the analysis found', { skip }, async () => {
  const { page, errors } = await open(`#/run/${RC}/trajectory`)
  await page.waitForSelector('.lmark')
  const marks = await page.locator('.lmark').allInnerTexts()
  for (const m of ['First change', 'Re-read', 'Retried unchanged', 'Outside project']) assert.ok(marks.includes(m), `marker ${m} in ${marks.join(', ')}`)
  assert.ok(marks.some(m => /Check failed/.test(m)) && marks.includes('Check passed'))
  assert.deepEqual(errors, [])
})

test('Compare runs explains how the two runs worked differently', { skip }, async () => {
  const { page, errors } = await open(`#/compare/${BASE}/${RC}`)
  await page.waitForSelector('#cmp-learn')
  const text = await page.locator('#cmp-learn').innerText()
  assert.match(text, /How they worked/)
  assert.match(text, /Re-reads/); assert.match(text, /Identical retries/)
  assert.match(text, /Only in the second run[\s\S]*re-read/i)
  assert.equal(await page.locator('#cmp-learn .sys-strip.mini').count(), 2)
  assert.deepEqual(errors, [])
})

test('Evals: the release candidate is flagged for working worse, separately from the gate', { skip }, async () => {
  const { page, errors } = await open('#/evals/coding-tasks?base=v1.8.0&head=v1.9.0-rc1')
  await page.waitForSelector('#ev-behaviour')
  const text = await page.locator('#ev-behaviour').innerText()
  assert.match(text, /How v1\.9\.0-rc1 works/)
  assert.match(text, /works differently/)
  assert.match(text, /Re-reads per run[\s\S]*Worse/)
  assert.match(text, /does not change the release gate/)
  assert.deepEqual(errors, [])
})

test('Guard shows what the run reached and flags the write outside the project', { skip }, async () => {
  const { page, errors } = await open(`#/run/${RC}/guard`)
  await page.waitForSelector('#guard-reach')
  assert.match(await page.locator('#guard-reach').innerText(), /\/srv\/agents[\s\S]*Wrote outside the project/)
  const deps = await open('#/run/eval-dev-v1.9.0-rc1-7/guard')
  await deps.page.waitForSelector('#guard-reach')
  assert.match(await deps.page.locator('#guard-reach').innerText(), /registry\.npmjs\.org[\s\S]*(On an allowlist|Not on any allowlist)/)
  assert.deepEqual([...errors, ...deps.errors], [])
})

test('Optimize and Work profile show learning across runs, and the System tab holds up on a phone', { skip }, async () => {
  const { page, errors } = await open('#/optimize')
  await page.waitForSelector('#opt-waste')
  assert.match(await page.locator('#opt-waste').innerText(), /Tokens spent re-reading and retrying[\s\S]*Claude Code/)
  await page.locator('#opt-waste tr.click').first().click()
  await page.waitForFunction(() => /#\/run\/[^/]+\/system/.test(location.hash))
  const wp = await open('#/tools?view=work')
  await wp.page.waitForSelector('#learn-across')
  const text = await wp.page.locator('#learn-across').innerText()
  assert.match(text, /What the runs teach/); assert.match(text, /Claude Code/); assert.match(text, /Recurring lessons/)
  const phone = await open(`#/run/${RC}/system`, { width: 390, height: 844 })
  await phone.page.waitForSelector('.sys-sentence')
  const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  assert.ok(overflow <= 1, `no horizontal page scroll on a phone (${overflow}px)`)
  assert.deepEqual([...errors, ...wp.errors, ...phone.errors], [])
})
