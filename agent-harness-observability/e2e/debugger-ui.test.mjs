import {test} from 'node:test'
import assert from 'node:assert/strict'
import {startDemo} from './system.mjs'
import {chromium} from 'playwright-core'

test('large trace pages, raw inspector, debugger controls and evidence work in the browser',{timeout:60000},async t=>{
 const s=await startDemo({demo:false});t.after(s.stop)
 const events=[];for(let i=0;i<900;i++)events.push({kind:'tool.call',name:'read',callId:String(i),data:{arguments:{command:'read '+i}}},{kind:'tool.result',name:'read',callId:String(i),data:{output:i===0?'begin '+ 'x'.repeat(4000)+' FULL_PAYLOAD_END':'ok'}})
 await s.api('POST','/api/ingest',{thread:{id:'large-ui',title:'Large trace'},events})
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});t.after(()=>browser.close())
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));const requests=[];page.on('request',r=>requests.push(r.url()))
 const start=Date.now();await page.goto(s.url+'/#/run/large-ui/trajectory',{waitUntil:'domcontentloaded'});await page.waitForSelector('#lrows tr.rec')
 assert.ok(await page.locator('#lrows tr').count()<=150)
 await page.locator('#lrows tr.rec').first().click();await page.click('[data-it="result"]');{const more=page.locator('#insp-body [data-evidence-action="more"]:visible');if(await more.count())await more.click()}await page.waitForFunction(()=>document.querySelector('#insp-body')?.textContent.includes('FULL_PAYLOAD_END'))
 await page.click('#ledger-pager [data-page="next"]');assert.match(await page.locator('#ledger-pager').innerText(),/151–300/)
 const before=requests.filter(u=>u.includes('/events?offset')).length
 await page.goto(s.url+'/#/run/large-ui/chat',{waitUntil:'domcontentloaded'});await page.waitForSelector('[data-chat-page]')
 assert.equal(requests.filter(u=>u.includes('/events?offset')).length,before)
 await s.api('POST','/api/threads/large-ui/debugger/checkpoint',{tool:'read',callId:'sdk-1'}) // an instrumented SDK reports in, which enables live controls
 await page.goto(s.url+'/#/run/large-ui/debugger',{waitUntil:'domcontentloaded'});await page.waitForSelector('#break-errors')
 await page.check('#break-errors');await page.click('#break-save');await page.waitForFunction(()=>document.querySelector('#break-errors')?.checked)
 await page.click('[data-debug="pause"]');await page.waitForFunction(()=>document.querySelector('#debug-live-state')?.textContent==='Paused')
 await page.selectOption('#evidence-form [name=kind]','artifact');await page.fill('#evidence-form [name=seq]','1');await page.fill('#evidence-form [name=value]','FULL_PAYLOAD_END');await page.click('#evidence-form button');await page.waitForFunction(()=>document.querySelector('.debug-workspace table')?.textContent.includes('FULL_PAYLOAD_END'))
 // The call list loads with the run; First shows call 1 (whose result holds the full payload), Next moves one call on.
 assert.equal(await page.locator('#dbg-list .dbg-row').count(),900)
 await page.click('#replay-start');await page.waitForFunction(()=>document.querySelector('#replay-output')?.textContent.includes('FULL_PAYLOAD_END'))
 await page.click('#replay-step');await page.waitForFunction(()=>document.querySelector('#replay-position')?.textContent==='2 / 900')
 await page.keyboard.press('ArrowDown');await page.waitForFunction(()=>document.querySelector('#replay-position')?.textContent==='3 / 900')
 assert.equal(await page.locator('#dbg-list .dbg-row[aria-selected="true"] .dbg-n').innerText(),'3')
 assert.deepEqual(errors,[]);console.log('Large trace browser workflow ms:',Date.now()-start)
})
