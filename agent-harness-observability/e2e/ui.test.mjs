// UI system tests in a real browser against a real demo server: the flows people actually use.
// Uses the system Chrome through playwright-core; skipped when no Chrome is installed.
import { test as nodeTest, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { startDemo } from './system.mjs'

const CHROME = process.env.CHROME_PATH ?? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => fs.existsSync(p))
const skip = !CHROME && 'no Chrome found (set CHROME_PATH)'
const test = (name, options, fn) => nodeTest(name, { timeout: 60000, ...options }, fn)

let s, browser
before(async () => {
  if (skip) return
  s = await startDemo()
  const { chromium } = await import('playwright-core')
  browser = await chromium.launch({ executablePath: CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
})
afterEach(async () => { for (const context of browser?.contexts() ?? []) await context.close() })
after(async () => { try { await browser?.close() } finally { await s?.stop() } })

/** A fresh page acting as a given workspace member, collecting page errors. */
async function open(hash, actor = 'u_priya') {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (d) => d.accept())
  await page.addInitScript((a) => { try { localStorage.setItem('aho-actor', a) } catch {} }, actor)
  await page.goto(`${s.url}/${hash}`)
  return { page, errors }
}

test('home: the inbox leads with paused agents, j moves the selection, the panel acts on it', { skip }, async () => {
  const { page, errors } = await open('#/')
  await page.waitForSelector('.ib')
  const first = await page.locator('.ib').first().innerText()
  assert.match(first, /Approval/, 'an agent waiting on approval ranks first')
  assert.match(await page.locator('.sumline').innerText(), /Needs your decision\s+\d+/)
  const panel = page.locator('#panel')
  assert.match(await panel.innerText(), /wants to call issue_refund/)
  await page.keyboard.press('j'); await page.keyboard.press('j')
  assert.equal(await page.locator('.ib.on').count(), 1)
  assert.notEqual(await page.locator('.ib.on').innerText(), first, 'j moved the selection down')
  await page.keyboard.press('k'); await page.keyboard.press('k')
  const before = await page.locator('[data-view="mine"] .n').innerText()
  await page.fill('#p-reason', 'Order checked against the carrier record')
  await page.click('#panel [data-do="approve"]')
  await page.waitForFunction((n) => document.querySelector('[data-view="mine"] .n')?.textContent !== n, before)
  assert.equal(Number(await page.locator('[data-view="mine"] .n').innerText()), Number(before) - 1, 'the approval left the queue')
  assert.deepEqual(errors, [])
  await page.close()
})

test('home: an issue can be taken and its next step opens the right place', { skip }, async () => {
  const { page, errors } = await open('#/')
  await page.waitForSelector('.ib')
  await page.click('[data-view="unowned"]')
  await page.click('.ib:has-text("Tool failures: get_order"), .ib:has-text("Tool failures: track_shipment")')
  await page.click('#panel [data-do="take"]')
  await page.waitForSelector('#panel select#p-owner')
  await page.click('[data-view="mine"]')
  assert.ok(await page.locator('.ib:has-text("Tool failures")').count() >= 1, 'the taken issue shows under Needs me')
  await page.click('.ib:has-text("Tool failures")')
  await page.click('#panel .btn.primary')
  await page.waitForURL(/#\/chain\?project=support-agent&tool=/)
  await page.waitForSelector('.ledger tr.on')
  assert.match(await page.locator('.ledger tr.on').innerText(), /get_order|track_shipment/, 'the chain opens on that tool')
  assert.deepEqual(errors, [])
  await page.close()
})

test('agent chain: check on held-out decisions, then apply on estimate', { skip }, async () => {
  const { page, errors } = await open('#/chain?project=support-agent&tool=issue_refund', 'u_lucas')
  await page.waitForSelector('#ch-run-verify')
  assert.match(await page.locator('.chain-detail').innerText(), /Addresses \d+ of \d+ failed calls/)
  await page.click('#ch-run-verify')
  await page.waitForSelector('.verify')
  assert.match(await page.locator('.verify').innerText(), /Estimated/)
  await page.click('#ch-apply')
  // An estimated change asks for confirmation in a dialog before it applies.
  await page.click('[data-confirm="yes"]')
  await page.waitForSelector('.ledger')
  await page.waitForFunction(() => /v1/.test(document.querySelector('.chain-page')?.innerText ?? ''))
  assert.match(await page.locator('.chain-page').innerText(), /Revert/, 'the applied change is in the history and can be reverted')
  assert.deepEqual(errors, [])
  await page.close()
})

test('roles: a Viewer sees the same pages but cannot change anything', { skip }, async () => {
  const { page, errors } = await open('#/chain?project=support-agent', 'u_omar')
  await page.waitForSelector('#ch-run-verify')
  assert.equal(await page.locator('#ch-run-verify').isDisabled(), true)
  assert.match(await page.locator('#ch-run-verify').getAttribute('title'), /Viewer/)
  await page.goto(`${s.url}/#/`)
  await page.waitForSelector('.ib')
  await page.click('[data-view="open"]')
  await page.click('.ib:has-text("Approval")')
  assert.equal(await page.locator('#panel [data-do="approve"]').isDisabled(), true)
  assert.deepEqual(errors, [])
  await page.close()
})

test('⌘K finds pages, agents and runs with typo tolerance', { skip }, async () => {
  const { page, errors } = await open('#/')
  await page.waitForSelector('.ib')
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await page.waitForSelector('#pal-q')
  await page.keyboard.type('polcies')
  assert.match(await page.locator('.pal-item.on').innerText(), /Policies/, 'a one-letter typo still finds Policies')
  await page.keyboard.press('Enter')
  await page.waitForURL(/#\/policies/)
  await page.waitForSelector('table.pact')
  assert.match(await page.locator('.gov-page').innerText(), /Refunds over \$100 need a second person/)
  assert.deepEqual(errors, [])
  await page.close()
})

test('runs: search narrows the list and a row opens the run debugger with the rail folded', { skip }, async () => {
  const { page, errors } = await open('#/runs')
  await page.waitForSelector('.runs-table tbody tr')
  const all = await page.locator('.runs-table tbody tr').count()
  await page.fill('#rv-q', 'LK-56404')
  await page.waitForFunction((n) => document.querySelectorAll('.runs-table tbody tr').length < n, all)
  await page.locator('.runs-table tbody tr').first().click()
  await page.waitForSelector('.run-head')
  assert.match(await page.locator('.run-facts').innerText(), /Awaiting approval|Running|Succeeded|Failed/)
  assert.equal(await page.locator('#frame.rail').count(), 1, 'the sidebar folds so the trace gets the width')
  assert.deepEqual(errors, [])
  await page.close()
})

test('every main page renders without errors', { skip }, async () => {
  const pages = ['#/', '#/archive', '#/profile', '#/studio', '#/review', '#/runs', '#/incidents', '#/evals', '#/chain', '#/optimize', '#/tools', '#/approvals', '#/policies', '#/policies/rules', '#/policies/access', '#/audit', '#/sources', '#/settings']
  const { page, errors } = await open('#/')
  for (const h of pages) {
    await page.goto(`${s.url}/${h}`)
    await page.waitForSelector('#center h1', { timeout: 10000 }).catch(async () => { throw new Error(`${h} never showed a heading; it shows: ${(await page.locator('#center').innerText()).slice(0, 300)}`) })
    await page.waitForSelector('#observatory-sky',{timeout:12000}).catch(e=>{throw Error(h+' missing landscape: '+e.message)})
    assert.doesNotMatch(await page.locator('#center').innerText(), /Something went wrong/, `${h} rendered an error`)
  }
  assert.deepEqual(errors, [])
  await page.close()
})

test('Enter never approves: decisions need a deliberate click', { skip }, async () => {
  const { page } = await open('#/')
  await page.waitForSelector('.ib')
  await page.click('[data-view="open"]')
  await page.click('.ib:has-text("Approval")')
  const before = (await s.api('GET', '/api/approvals?status=pending')).body.length
  await page.keyboard.press('Enter')
  await page.waitForTimeout(500)
  assert.equal((await s.api('GET', '/api/approvals?status=pending')).body.length, before)
  await page.close()
})

test('navigating faster than pages load always ends on the page in the address bar', { skip }, async () => {
  const { page, errors } = await open('#/')
  await page.waitForSelector('.ib')
  for (const h of ['#/optimize', '#/policies', '#/optimize', '#/chain', '#/optimize', '#/evals', '#/approvals']) await page.evaluate((x) => { location.hash = x }, h)
  await page.waitForFunction(() => document.querySelector('#center h1')?.textContent === 'Approvals', null, { timeout: 10000 })
  await page.waitForTimeout(1500)
  assert.equal(await page.locator('#center h1').first().innerText(), 'Approvals', 'a slower earlier page did not paint over it')
  assert.doesNotMatch(await page.locator('#center').innerText(), /Something went wrong/)
  assert.deepEqual(errors, [])
  await page.close()
})

test('work profile reuses charts and opens exact event evidence in the run inspector', { skip }, async () => {
  const { page, errors } = await open('#/tools')
  await page.click('#work-profile-open')
  await page.waitForSelector('#work-profile')
  await page.waitForSelector('#wp-activity svg')
  await page.click('[data-evidence="workflow:failures"]')
  const link = page.locator('#details a[href*="?sel="]').first()
  const target = await link.getAttribute('href')
  assert.match(target, /trajectory\?sel=\d+/)
  await link.click()
  await page.waitForSelector('.run-head')
  assert.ok(await page.locator('tr.rec.sel').count() > 0)
  assert.deepEqual(errors, [])
  await page.goto(`${s.url}/#/tools?view=work&source=does-not-exist`)
  await page.waitForSelector('#work-profile .empty')
  assert.match(await page.locator('#work-profile').innerText(), /No sessions match/)
  assert.deepEqual(errors, [])
})

test('workbench density, exports, navigation and integrated session workflows', {skip,timeout:120000}, async()=>{
 const {page,errors}=await open('#/')
 await page.waitForSelector('.ib')
 const height=()=>page.locator('.ib').first().evaluate(b=>b.getBoundingClientRect().height)
 const original=await height()
 await page.click('.cult-workbar [data-density]')
 assert.ok(await height()>original)
 const download=async selector=>{
   const [file]=await Promise.all([page.waitForEvent('download'),page.click(selector)])
   return JSON.parse(fs.readFileSync(await file.path(),'utf8'))
 }
 assert.match((await download('[data-view-export]')).visibleText,/Overview/)
 await page.click('.cult-workbar a[href="#/runs"]')
 await page.waitForSelector('[data-workbench=runs]')
 await page.goto(s.url+'/#/')
 await page.click('.cult-workbar a[href="#/sources"]')
 await page.waitForSelector('[data-workbench=sources]')
 await page.goto(s.url+'/#/archive')
 await page.waitForSelector('#excerpt')
 const tab=name=>page.getByRole('radio',{name,exact:true}).click({timeout:15000})
 const charts=async (parent,count)=>{
   const groups=page.locator(parent+' [data-tuff="ChartCard"] [role="group"][tabindex="0"]')
   await groups.nth(count-1).waitFor({state:'visible',timeout:16000})
   assert.ok(await groups.count()>=count)
   return groups.first()
 }
 await tab('Activity & cost')
 await page.waitForSelector('.hours')
 const byDay=await charts('#matches',4)
 await byDay.press('ArrowRight')
 await page.waitForSelector('#chart-detail:enabled')
 assert.match(page.url(),/mode=usage/)
 assert.ok((await download('#export-usage')).daily.length)
 await tab('Tool health')
 await charts('#matches',2)
 await page.click('button[data-tool]')
 await page.waitForSelector('#add-review')
 await page.click('#add-review')
 await page.fill('#expected','Corrected response')
 await page.click('[data-grade=fail]')
 await page.waitForSelector('#dataset:enabled',{timeout:4000})
 assert.equal((await download('#dataset'))[0].expected_output,'Corrected response')
 await page.click('a[href="#/studio?queue=1"]')
 await page.waitForSelector('[data-case]')
 assert.equal(await page.locator('[data-key=expected]').first().inputValue(),'Corrected response')
 await page.fill('[data-key=a]','Corrected response')
 await page.fill('[data-key=b]','bad answer')
 await page.click('#snapshot')
 assert.equal((await download('#save-regressions')).length,1)
 await page.click('[data-copy]')
 await page.click('#tune')
 assert.equal(await page.locator('[data-result=Passed]').count(),2)
 await page.click('#undo-case')
 assert.equal(await page.locator('[data-result=Regressed]').count(),2)
 await page.click('#job details:last-child summary')
 await page.fill('[data-prompt=b]','Be brief')
 assert.equal(await page.locator('[data-result=Unscored]').count(),2)
 assert.equal(await page.locator('[data-ok=stale]').count(),2)
 const job=await download('#job-export')
 assert.equal(job.examples[0].expected_output,'Corrected response')
 await tab('History')
 await page.waitForSelector('[data-restore]')
 await charts('#versions',1)
 await tab('Recorded evals')
 await page.waitForSelector('[data-sheet=baseline] tbody tr')
 await charts('#eval-plots',2)
 await page.goto(s.url+'/#/profile')
 await charts('#sample-plots',2)
 await page.click('[data-sample="1"]')
 assert.match(await page.innerText('#sample-label'),/PID/)
 await page.selectOption('#scope-pid','4242')
 assert.equal(await page.locator('[data-sample]:visible').count(),6)
 await tab('Session explorer')
 assert.equal(await page.getByRole('radio',{name:'Session explorer',exact:true}).getAttribute('aria-checked'),'true')
 const frame=page.frameLocator('iframe[title="Recorded sessions"]')
 await frame.getByText('Recorded sessions',{exact:true}).waitFor({timeout:15000}).catch(e=>{throw Error(errors.join(' | ')||e.message)})
 await frame.getByLabel('Selected session').selectOption('')
 await frame.getByText('Sandboxes',{exact:true}).first().waitFor({timeout:15000})
 await page.setInputFiles('#local-capture','web/vendor/companions/sample-snapshot.json')
 await page.waitForSelector('#capture option[value="_local"]',{state:'attached'})
 await charts('#sample-plots',2)
 await page.setViewportSize({width:390,height:830})
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
 assert.deepEqual(errors,[])
})

test('the landscape spans the viewport behind the app without blocking scrolling', {skip,timeout:120000},async()=>{
 const {page,errors}=await open('#/studio')
 await page.waitForSelector('.case-grid')
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:830})
  await page.waitForSelector('#observatory-sky')
  const dimensions=await page.evaluate(async()=>{
   await document.fonts.ready
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
   const root=document.querySelector('#center'),art=document.querySelector('#observatory-sky')
   const el=innerWidth<=700?document.scrollingElement:root
   el.scrollTop=el.scrollHeight
   return {top:el.scrollTop,width:innerWidth,art:art.getBoundingClientRect().width,bar:getComputedStyle(root).scrollbarWidth,overflow:document.documentElement.scrollWidth>innerWidth,events:getComputedStyle(art).pointerEvents}
  })
  assert.ok(Math.abs(dimensions.width-dimensions.art)<=1)
  assert.equal(dimensions.bar,'none')
  assert.equal(dimensions.events,'none')
  assert.ok(dimensions.top>0)
  assert.equal(dimensions.overflow,false)
  async function seek(depth,expected) {
   await page.evaluate(depth=>{
    const el=innerWidth<=700?document.scrollingElement:document.querySelector('#center')
    el.scrollTop=depth*(el.scrollHeight-el.clientHeight)
   },depth)
   await page.waitForFunction(expected=>{
    const reveal=parseFloat(document.querySelector('#observatory-sky').style.getPropertyValue('--reveal'))
    // Only compare endpoint pixels once easing has finished. Midpoint scrollTop can round.
    return expected===0||expected===1 ? reveal===expected : Math.abs(reveal-expected)<.008
   },expected,{timeout:20000}).catch(async e=>{
    const metrics=await page.evaluate(()=>{
     const el=innerWidth<=700?document.scrollingElement:document.querySelector('#center')
     return [innerWidth,el.scrollTop,el.scrollHeight-el.clientHeight,document.querySelector('#observatory-sky').style.getPropertyValue('--reveal')]
    })
    throw Error('Expected sky '+expected+' at '+depth+' with viewport, scroll, range and reveal '+metrics,{cause:e})
   })
   return page.evaluate(()=>{
    const c=document.querySelector('#observatory-sky')
    const px=c.getContext('2d').getImageData(0,0,c.width,c.height).data
    let sum=0,count=0
    for(let i=0;i<px.length;i+=4){
     if(px[i]>249&&px[i+1]>225&&px[i+3]===255){
      sum+=Math.floor(i/4/c.width)
      count++
     }
    }
    return {sunY:count?sum/count:null,sky:px[4*c.width*(c.height-70)]}
   })
  }
  const night=await seek(1,1)
  const noon=await seek(0,0)
  const sunset=await seek(.5,.5)
  assert.equal(night.sunY,null)
  assert.ok(noon.sunY>0&&sunset.sunY>noon.sunY+20)
  assert.notEqual(night.sky,sunset.sky)
  assert.deepEqual(await seek(0,0),noon)
  await page.emulateMedia({reducedMotion:'reduce'})
  assert.deepEqual(await seek(0,.634),await seek(1,.634))
  await page.emulateMedia({reducedMotion:'no-preference'})
 }
 assert.equal(await page.locator('.shore-light,.pixel-foot').count(),0)
 assert.deepEqual(errors,[])
})

test('hosted sample opens directly, charts drill down and private login stays accessible',{skip,timeout:120000},async()=>{
 const {default:handler}=await import('../api/index.js')
 const page=await browser.newPage({viewport:{width:1360,height:882},reducedMotion:'reduce'})
 const errors=[]
 page.on('pageerror',err=>errors.push(err.message))
 let cookie=''
 // Serve the real serverless handler over the test server's static app.
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url())
  const out={status:200,headers:{}}
  const res={setHeader(k,v){if(k==='set-cookie'){
    const demo=[].concat(v).find(x=>x.startsWith('aho_demo='))
    if(demo)cookie=demo.split(';')[0]
   }else out.headers[k]=v},status(n){out.status=n;return this},send(value){out.body=value},end(){}}
  await handler({method:req.method(),url:url.pathname+url.search,headers:{cookie,host:url.host},body:req.postData()},res)
  await route.fulfill(out)
 })
 const snap=async name=>{
   await page.evaluate(()=>document.fonts.ready)
   if(process.env.AHO_LAYOUT_SHOTS)await page.screenshot({path:process.env.AHO_LAYOUT_SHOTS+'/'+name+'.png',animations:'disabled'})
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' overflow')
 }
 await page.goto(s.url+'/#/')
 const tiles=page.locator('.signal-strip button')
 await tiles.nth(3).waitFor()
 await page.waitForSelector('.demo-access')
 await snap('overview')
 await tiles.nth(2).click()
 await page.waitForSelector('#signal-inspect [role=img]')
 await page.locator('.signal-deck').evaluate(el=>el.scrollIntoView({block:'center'}))
 await snap('spend')
 await page.locator('#signal-inspect .signal-head button').click()
 await page.goto(s.url+'/#/run/dev-0-1/harness?sel=1')
 await page.waitForSelector('#selected-call')
 await snap('harness')
 await page.locator('#call-plot [role=group][tabindex="0"]').press('End')
 assert.match(await page.locator('#selected-call').getAttribute('href'),/trajectory\?sel=\d+/)
 await page.goto(s.url+'/#/archive?mode=queue')
 await page.waitForSelector('#dataset:enabled')
 await snap('reviews')
 await page.goto(s.url+'/#/archive?mode=usage')
 await page.waitForSelector('#matches [role=img]')
 await snap('activity')
 await page.setViewportSize({width:390,height:844})
 await snap('activity-phone')
 await page.goto(s.url+'/#/')
 await tiles.nth(3).waitFor()
 await snap('overview-phone')
 await page.locator('.demo-access').click()
 await page.waitForSelector('#workspace-login')
 assert.deepEqual(errors,[])
})

test('Inspect opens a recorded span and preserves the event in debugger links',{skip,timeout:90000},async()=>{
 const {page,errors}=await open('#/run/dev-0-1/inspect')
 const first=page.locator('.call-track').first()
 await first.waitFor()
 const seq=await first.getAttribute('data-inspect-event')
 const shot=async name=>{if(process.env.AHO_LAYOUT_SHOTS)await page.screenshot({path:process.env.AHO_LAYOUT_SHOTS+'/'+name+'.png',animations:'disabled'})}
 assert.match(await page.locator('.call-counts').innerText(),/P50 .*P95/)
 const visibleRows=()=>page.locator('tr[data-inspect-seq]').evaluateAll(rows=>rows.filter(row=>row.getBoundingClientRect().bottom<=innerHeight).length)
 const normal=await visibleRows()
 await shot('inspect')
 await page.locator('#call-scale').selectOption('duration')
 await page.locator('#inspect-focus').click()
 assert.equal(await page.locator('.run-head>.top').isVisible(),false)
 assert.ok(page.url().includes('i_scale=duration'))
 const focused=await visibleRows()
 assert.ok(focused>normal)
 console.log({normal,focused})
 await shot('focus')
 await page.locator('#inspect-focus').click()
 await page.locator('#call-scale').selectOption('elapsed')
 await first.click()
 const debug=page.locator('#inspect-payload a[href*="/debugger?"]')
 await debug.waitFor()
 assert.equal(await debug.getAttribute('href'),'#/run/dev-0-1/debugger?sel='+seq)
 await page.locator('[data-payload-close]').click()
 await page.setViewportSize({width:390,height:844})
 await first.evaluate(el=>el.scrollIntoView({block:'center'}))
 await shot('inspect-phone')
 await page.locator('[data-inspect-pane=performance]').click()
 await page.waitForSelector('.inspect-waterfall')
 assert.deepEqual(errors,[])
})

test('inbox adapts to narrow workspaces and shows approval fields', {skip,timeout:120000},async()=>{
 const {page,errors}=await open('#/')
 await page.waitForSelector('.ib')
 await page.waitForSelector('#panel .request-fields')
 const selected=page.locator('.ib.on')
 assert.match(await selected.locator('.ib-title').innerText(),/Refund.*LK-/)
 assert.match(await selected.locator('.ib-value').innerText(),/\$[0-9]+\.[0-9]{2}/)
 assert.doesNotMatch(await selected.innerText(),/issue_refund|You can decide/)
 await page.evaluate(()=>document.fonts.ready)
 for(const width of [1208,1440,390]){
  await page.setViewportSize({width,height:860})
  await page.locator('.inbox').evaluate(el=>el.scrollIntoView({block:'start'}))
  if(process.env.AHO_LAYOUT_SHOTS)await page.screenshot({path:process.env.AHO_LAYOUT_SHOTS+'/inbox-'+width+'.png',animations:'disabled'})
  const overflow=await page.locator('.ib-col,.ib,.share,.sh,.ib-head,#panel,.request-fields').evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+2).map(n=>n.className))
  assert.deepEqual(overflow,[],width+'px')
 }
 await page.locator('#panel details.request-json summary').click()
 assert.ok(await page.locator('#panel .request-json pre').isVisible())
 assert.deepEqual(errors,[])
})
