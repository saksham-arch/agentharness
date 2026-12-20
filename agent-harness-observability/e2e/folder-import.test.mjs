import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import {Core,route} from '../src/core.mjs'
import {ImportQueue,uploadFile,candidateReason} from '../web/import-queue.js'
import {detectSource,decodeUpload} from '../src/upload-import.mjs'
const core=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aho-folder-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return new Core({dir,scanOnIngest:false})}
const codex=(id,when='2026-01-01T00:00:00Z',text='Request')=>[{type:'session_meta',timestamp:when,payload:{id}},{type:'response_item',timestamp:when,payload:{type:'message',role:'user',content:[{text}]}}]
const post=(c,b)=>route(c,'POST','/api/import/file',{source:'auto',name:'run.jsonl',batch:true,...b})
const file=(name)=>({name,size:12,lastModified:1})

test('folder import detects formats and skips unrelated data without creating runs',t=>{
 const c=core(t)
 assert.equal(post(c,{content:JSON.stringify(codex('c'))}).body.source,'codex')
 assert.equal(post(c,{name:'claude.jsonl',content:JSON.stringify([{type:'user',sessionId:'claude',timestamp:'2026-01-01T00:00:00Z',message:{content:'Fix a bug'}}])}).body.source,'claude-code')
 assert.equal(post(c,{name:'dsh.jsonl',content:JSON.stringify([{type:'session',id:'dsh',createdAt:1},{type:'user/message',time:2,data:{text:'hello'}}])}).body.source,'dsh')
 assert.equal(detectSource([{step_index:0,type:'USER_INPUT',created_at:'2026-01-01T00:00:00Z'}]),'antigravity')
 assert.equal(post(c,{content:'{"dependencies":{"react":"18"}}'}).body.skipped,true)
 assert.equal(post(c,{name:'native.json',content:JSON.stringify({thread:{id:'native-envelope'},events:[{kind:'message.user',data:{text:'hi'}}]})}).body.imported,1)
 assert.equal(c.store.threads.size,4)
 assert.equal(post(c,{content:'not json'}).status,400)
})

test('relative folders isolate fallback IDs; repeated and older native sessions do not overwrite',t=>{
 const c=core(t),content=JSON.stringify([{role:'user',content:'question'}])
 const a=post(c,{relativePath:'folder/a/session.json',content}),b=post(c,{relativePath:'folder/b/session.json',content})
 assert.notEqual(a.body.threads[0].id,b.body.threads[0].id)
 assert.equal(post(c,{relativePath:'folder/a/session.json',content}).body.reason,'Already imported')
 assert.equal(post(c,{relativePath:'../secret.json',content}).status,400)
 const fresh=post(c,{content:JSON.stringify(codex('native','2026-01-02T00:00:00Z','new'))});assert.equal(fresh.body.imported,1)
 assert.equal(post(c,{content:JSON.stringify(codex('native','2026-01-01T00:00:00Z','old'))}).body.reason,'Older duplicate')
 assert.equal(c.store.getThread('native').title,'new')
 c.store.patchThread('native',{notes:'Keep notes',tags:['mine']})
 post(c,{content:JSON.stringify(codex('native','2026-01-03T00:00:00Z','latest'))})
 assert.equal(c.store.getThread('native').notes,'Keep notes');assert.deepEqual(c.store.getThread('native').tags,['mine'])
})

test('gzip and concatenated Zstandard frames decode fully and corrupt compressed files fail',t=>{
 const c=core(t),data=codex('compressed').map(JSON.stringify).join('\n')
 const gz=zlib.gzipSync(data).toString('base64')
 assert.equal(post(c,{name:'run.jsonl.gz',contentBase64:gz}).body.imported,1)
 const a=zlib.zstdCompressSync(data.slice(0,60)),b=zlib.zstdCompressSync(data.slice(60))
 assert.equal(decodeUpload({name:'run.jsonl.zstd',contentBase64:Buffer.concat([a,b]).toString('base64')}),data)
 assert.equal(post(c,{name:'run.jsonl.zstd',contentBase64:Buffer.concat([a,Buffer.from('broken')]).toString('base64')}).status,400)
})

test('batch queue serializes files, pauses between files and retries only failures',async()=>{
 let calls=[],active=0,max=0,fail=true,resolveFirst
 const gate=new Promise(r=>resolveFirst=r)
 const q=new ImportQueue({batchSize:2,upload:async item=>{active++;max=Math.max(max,active);calls.push(item.path);if(item.path==='a.json')await gate;active--;if(item.path==='b.json'&&fail)throw Error('Temporary failure');return{imported:1}}})
 q.add([file('a.json'),file('b.json'),file('c.json'),file('README.md')])
 const running=q.start();q.pause();resolveFirst();await running
 assert.deepEqual(calls,['a.json']);assert.equal(q.snapshot().counts.queued,2)
 await q.start();assert.deepEqual(calls,['a.json','b.json','c.json']);assert.equal(max,1)
 fail=false;await q.retry();assert.deepEqual(calls,['a.json','b.json','c.json','b.json']);assert.equal(q.snapshot().counts.failed,0);assert.equal(q.snapshot().counts.imported,3)
 assert.equal(q.snapshot().counts.skipped,1)
})

test('hosted binary chunking preserves Unicode and relative paths without reading the whole file',async()=>{
 const content='🙂'.repeat(120000),blob=new Blob([content]);Object.defineProperty(blob,'name',{value:'trace.jsonl'});Object.defineProperty(blob,'webkitRelativePath',{value:'folder/deep/trace.jsonl'})
 blob.arrayBuffer=()=>{throw Error('Whole file read')}
 const parts=[];let complete
 await uploadFile({file:blob,path:blob.webkitRelativePath,source:'auto'},{hosted:true,api:async(method,url,body)=>{if(url.endsWith('/part'))parts.push(Buffer.from(body.content,'base64'));else complete=body;return{imported:1}}})
 assert.equal(Buffer.concat(parts).toString('utf8'),content);assert.equal(complete.relativePath,'folder/deep/trace.jsonl');assert.equal(complete.parts,2)
 assert.equal(candidateReason({name:'package.json',size:10}),'Configuration file')
})
