import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startDemo } from './system.mjs'
import { startServer } from '../src/server.mjs'
const token = 'test-only-access-token'
const transcript = [
 {timestamp:'2026-01-01T00:00:00Z',type:'session_meta',payload:{id:'browser-import',cwd:'/example'}},
 {timestamp:'2026-01-01T00:00:01Z',type:'event_msg',payload:{type:'task_started'}},
 {timestamp:'2026-01-01T00:00:02Z',type:'response_item',payload:{type:'message',role:'user',content:[{text:'Fix the import test'}]}},
 {timestamp:'2026-01-01T00:00:03Z',type:'event_msg',payload:{type:'task_complete'}},
].map(x=>JSON.stringify(x)).join('\n')

test('real mode is empty by default; auth protects reads, writes, stream and scopes without actor spoofing', {timeout:30000}, async t=>{
 assert.throws(()=>startServer({host:'0.0.0.0',token:''}),/AHO_TOKEN/)
 const s=await startDemo({demo:false,env:{AHO_TOKEN:token}});t.after(s.stop)
 for(const endpoint of ['/api/fleet','/api/stream','/api/settings','/']) {
  const r=await fetch(s.url+endpoint);assert.equal(r.status,401);assert.match(r.headers.get('www-authenticate'),/Basic/)
 }
 const auth={authorization:'Basic '+Buffer.from('aho:'+token).toString('base64')}
 assert.equal((await fetch(s.url+'/api/health',{headers:auth})).status,200)
 assert.equal((await fetch(s.url+'/api/fleet',{headers:{authorization:'Bearer bad'}})).status,401)
 const me=await s.api('GET','/api/me',undefined,'invented-admin');assert.equal(me.body.actor.id,'owner')
 const health=(await s.api('GET','/api/health')).body;assert.equal(health.mode,'live');assert.equal(health.threads,0)
 assert.equal((await s.api('POST','/api/demo')).status,403)
 const cross=await fetch(s.url+'/api/import',{method:'POST',headers:{...auth,origin:'https://untrusted.example','content-type':'application/json'},body:'{}'});assert.equal(cross.status,403)
 const wrong=(await s.api('POST','/api/keys',{name:'wrong-scope',scopes:['read']})).body.secret
 assert.equal((await fetch(s.url+'/api/ingest',{method:'POST',headers:{authorization:'Bearer '+wrong,'content-type':'application/json'},body:'{}'})).status,401)
 const key=(await s.api('POST','/api/keys',{name:'ingest',scopes:['ingest']})).body
 assert.equal((await fetch(s.url+'/api/ingest',{method:'POST',headers:{authorization:'Bearer '+key.secret,'content-type':'application/json'},body:JSON.stringify({thread:{id:'sdk'},events:[]})})).status,200)
 assert.equal((await fetch(s.url+'/api/settings',{headers:{authorization:'Bearer '+key.secret}})).status,401)
 await s.api('DELETE','/api/keys/'+key.id)
 assert.equal((await fetch(s.url+'/api/ingest',{method:'POST',headers:{authorization:'Bearer '+key.secret,'content-type':'application/json'},body:'{}'})).status,401)
 const upload=await s.api('POST','/api/import/file',{source:'codex',name:'rollout-test.jsonl',content:transcript});assert.equal(upload.body.imported,1)
 assert.equal((await s.api('POST','/api/import/file',{source:'codex',name:'bad.jsonl',content:'broken json'})).status,400)
 assert.equal((await s.api('GET','/api/threads/browser-import')).body.title,'Fix the import test')
})

test('real website Import and Upload buttons work behind browser authentication', {timeout:60000}, async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'aho-browser-home-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}))
 const logs=path.join(home,'.codex','sessions','2026');fs.mkdirSync(logs,{recursive:true});fs.writeFileSync(path.join(logs,'rollout-test.jsonl'),transcript)
 const s=await startDemo({demo:false,env:{AHO_TOKEN:token,HOME:home}});t.after(s.stop)
 const {chromium}=await import('playwright-core')
 const browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});t.after(()=>browser.close())
 const page=await browser.newPage({httpCredentials:{username:'aho',password:token}})
 const errors=[];page.on('pageerror',e=>errors.push(e.message))
 await page.goto(s.url+'/#/sources');await page.waitForSelector('[data-imp="codex"]')
 await page.click('[data-imp="codex"]');await page.waitForFunction(()=>document.querySelector('#imp-res')?.textContent.includes('Imported 1 run'))
 assert.equal((await s.api('GET','/api/health')).body.threads,1)
 await page.selectOption('#upload-source','codex')
 await page.setInputFiles('#upload-file',{name:'rollout-upload.jsonl',mimeType:'application/json',buffer:Buffer.from(transcript.replaceAll('browser-import','browser-upload'))})
 await page.click('#upload-import');await page.waitForFunction(()=>document.querySelector('#imp-res')?.textContent.includes('Imported 1 run') && !document.querySelector('#upload-import').disabled)
 assert.equal((await s.api('GET','/api/health')).body.threads,2)
 await page.click('#actor-btn');assert.equal(await page.locator('[data-actor]').count(),0)
 await page.goto(s.url+'/#/tools?view=work');await page.waitForSelector('#work-profile');assert.match(await page.locator('#work-profile .stats').innerText(),/2/)
 assert.deepEqual(errors,[])
})
