#!/usr/bin/env node
// Dashboard load cost, page by page, in real Chrome against a running server.
//   node bin/perf.mjs [http://localhost:7070]
// For each page: time until its heading and every TUFFUI island in view are painted, bytes fetched,
// script compile and long tasks, and the number of islands mounted. A fresh browser context per page,
// so nothing is served from a warm cache unless the server allows it.
import fs from 'node:fs'
import { chromium } from 'playwright-core'

const BASE = process.argv[2] ?? 'http://localhost:7070'
const CHROME = process.env.CHROME_PATH ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p))
const PAGES = process.env.PAGES ? process.env.PAGES.split(',') : ['#/', '#/runs', '#/incidents', '#/evals', '#/optimize', '#/tools', '#/approvals', '#/policies', '#/audit', '#/sources', '#/settings', '#/run/sup-now-900/charts', '#/run/sup-now-900/chat']

const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
const rows = []
// Warm-up: the browser's first page pays process start-up; it is not counted.
{ const c = await browser.newContext(); const p = await c.newPage(); await p.goto(BASE + '/', { waitUntil: 'commit' }); await p.waitForSelector('#center h1', { timeout: 20000 }).catch(() => {}); await c.close() }
for (const hash of PAGES) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await ctx.addInitScript(() => {
    try { localStorage.setItem('aho-scope', JSON.stringify({ env: 'all', range: 'all', project: '' })) } catch {}
    window.__long = 0
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long += e.duration }).observe({ type: 'longtask', buffered: true }) } catch {}
  })
  const page = await ctx.newPage()
  // Bytes on the wire (after compression), from the DevTools protocol.
  let bytes = 0
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('Network.enable')
  cdp.on('Network.loadingFinished', (e) => { bytes += e.encodedDataLength })
  const t0 = Date.now()
  await page.goto(BASE + '/' + hash, { waitUntil: 'commit' })
  await page.waitForSelector('#center h1, #center .run-head', { timeout: 20000 })
  // Ready: every island inside the first screen has rendered something.
  await page.waitForFunction(() => {
    const vis = [...document.querySelectorAll('#center [data-tuff]')].filter((e) => { const r = (e.firstElementChild ?? e).getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0 })
    return vis.every((e) => e.childElementCount > 0)
  }, null, { timeout: 20000, polling: 50 }).catch(() => {})
  const ready = Date.now() - t0
  const stuck = await page.evaluate(() => [...document.querySelectorAll('#center [data-tuff]')].filter((e) => { const r = (e.firstElementChild ?? e).getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0 && !e.childElementCount }).map((e) => `${e.dataset.tuff}${e.hasAttribute('data-tuff-mounted') ? '' : ' (not mounted)'}`))
  if (stuck.length) console.error(hash, 'islands with nothing rendered:', [...new Set(stuck)].join(', '))
  await page.waitForTimeout(600)
  const m = await page.evaluate(() => ({ islands: document.querySelectorAll('[data-tuff-mounted]').length, hosts: document.querySelectorAll('[data-tuff]').length, long: Math.round(window.__long), heap: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6), nodes: document.getElementsByTagName('*').length }))
  rows.push({ page: hash, readyMs: ready, kb: Math.round(bytes / 1024), longTaskMs: m.long, mounted: `${m.islands}/${m.hosts}`, domNodes: m.nodes, heapMb: m.heap })
  await ctx.close()
}
await browser.close()
console.table(rows)
const sum = (k) => rows.reduce((n, r) => n + r[k], 0)
console.log(`total ready ${sum('readyMs')} ms · fetched ${sum('kb')} KB · long tasks ${sum('longTaskMs')} ms`)
