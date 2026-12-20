import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Core,route} from '../src/core.mjs'
import {buildTape,Replayer,compareRuns} from '../src/replay/replay.mjs'
import {HostedStore} from '../src/hosted-store.mjs'
import {Aho} from '../sdk/js/aho-sdk.mjs'
const setup=t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'debugger-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return new Core({dir,scanOnIngest:false})}

test('evidence links exact events, rejects invented references and detects replaced evidence',t=>{
 const c=setup(t);c.ingest({id:'r'},[{kind:'tool.result',data:{output:'test totals: 3 passed; commit abcdef1234; artifact report.html'},status:'ok'}])
 const add=b=>route(c,'POST','/api/threads/r/evidence',b)
 assert.equal(add({kind:'commit',seq:0,value:'abcdef1234'}).status,200)
 assert.equal(add({kind:'artifact',seq:0,value:'report.html'}).status,200)
 assert.equal(add({kind:'test',seq:0,value:'3 passed'}).status,200)
 assert.equal(add({kind:'commit',seq:0,value:'11111111'}).status,400)
 assert.equal(c.debugger.view('r').evidence[0].status,'recorded')
 c.store.replaceEvents('r',[{kind:'tool.result',data:{output:'different'}}])
 assert.equal(c.debugger.view('r').evidence[0].status,'stale')
 assert.equal(new Core({dir:c.dir}).debugger.view('r').evidence.length,3)
})

test('breakpoints stop side effects until a single step or resume; failures pause the next call',async t=>{
 const c=setup(t);c.ingest({id:'r'},[])
 const aho=new Aho({debuggerEnabled:true,enforce:false,batchMs:1,debugPollMs:5,debugTimeoutMs:1000,failOpen:false})
 aho.req=async(method,url,b)=>{const r=await route(c,method,url,b);if(r.status!==200)throw new Error(r.body.error);return r.body}
 const run=aho.attach('r');let effects=0
 c.debugger.control('r',{action:'pause',breakOnError:true})
 assert.equal(c.debugger.checkpoint('r',{tool:'write',callId:'toString'}).action,'pause')
 const pending=run.tool('read',{},async()=>++effects)
 await new Promise(r=>setTimeout(r,25));assert.equal(effects,0)
 c.debugger.control('r',{action:'step'});assert.equal(await pending,1)
 c.debugger.control('r',{action:'stop'})
 await assert.rejects(run.tool('write',{},async()=>++effects),/stopped/);assert.equal(effects,1)
 c.debugger.control('r',{action:'resume'})
 await assert.rejects(run.tool('bad',{},async()=>{throw Error('bad')}),/bad/);await run.flush()
 assert.equal(c.debugger.view('r').paused,true)
 c.debugger.control('r',{action:'resume',tools:['write']})
 assert.equal(c.debugger.checkpoint('r',{tool:'write',callId:'call-a'}).action,'pause')
 c.debugger.control('r',{action:'resume'})
 assert.equal(c.debugger.checkpoint('r',{tool:'write',callId:'call-a'}).action,'continue')
 assert.equal(c.debugger.checkpoint('r',{tool:'write',callId:'call-b'}).action,'pause')
})

test('canonical attribution preserves original metadata and survives restart',t=>{
 const c=setup(t);c.ingest({id:'r',cwd:'/repo/worktree',meta:{project:'legacy'}},[])
 const project=c.debugger.registry({type:'projects',name:'Product',aliases:['/repo','/repo/worktree']})
 const identity=c.debugger.registry({type:'identities',name:'Author',aliases:['author@example.test']})
 const t1=c.debugger.assign('r',{projectId:project.id,identityId:identity.id})
 assert.equal(t1.meta.project,'Product');assert.equal(t1.meta.principal.id,identity.id);assert.equal(t1.meta.attribution.original.project,'legacy')
 assert.throws(()=>c.debugger.registry({type:'projects',name:'Other',aliases:['/repo']}),/already/)
 assert.throws(()=>c.debugger.assign('r',{identityId:'unknown'}),/Unknown/)
 assert.equal(new Core({dir:c.dir}).store.getThread('r').meta.projectId,project.id)
})

test('safe replay rejects tool and model mismatches and compares changed results',()=>{
 const events=[{seq:0,kind:'tool.call',callId:'x',name:'write',data:{arguments:{a:1}}},{seq:1,kind:'tool.result',callId:'x',data:{output:'saved'}},{seq:2,kind:'llm.response',attrs:{model:'m'},turn:1,step:2,data:{text:'done'}}]
 const tape=buildTape({id:'r'},events),replay=new Replayer(tape)
 assert.throws(()=>replay.tool('write',{a:2}),/divergence/)
 assert.deepEqual(replay.tool('write',{a:1}),{result:'saved',isError:false})
 assert.throws(()=>replay.llm({model:'wrong',turn:1,step:2}),/divergence/)
 assert.equal(replay.llm({model:'m',turn:1,step:2}).text,'done');assert.equal(replay.done,true)
 assert.equal(compareRuns(events,events.map(e=>e.seq===1?{...e,data:{output:'changed'}}:e)).identical,false)
})

function memoryBlob() {
 const files=new Map();let n=0
 return {files,async get(name){const v=files.get(name);return v?{stream:new ReadableStream({start(c){c.enqueue(v.bytes);c.close()}}),blob:{etag:'W/'+v.etag}}:null},async put(name,body,options){const old=files.get(name);if((options.ifMatch&&old?.etag!==options.ifMatch)||(!options.ifMatch&&!options.allowOverwrite&&old)){const e=Error('etag precondition');e.name='BlobPreconditionFailedError';throw e}const v={bytes:Buffer.from(body),etag:String(++n)};files.set(name,v);return {etag:v.etag}},async del(names){for(const name of [].concat(names))files.delete(name)}}
}
test('hosted workspaces persist across instances, isolate data, reject stale writes and assemble uploads',async()=>{
 const blob=memoryBlob(),a=new HostedStore(blob),b=new HostedStore(blob),k1=await a.create(),k2=await a.create()
 await a.transact(k1,true,c=>{c.ingest({id:'private'},[]);return {status:200}})
 assert.equal(await b.transact(k1,false,c=>c.store.threads.size),1)
 assert.equal(await b.transact(k2,false,c=>c.store.threads.size),0)
 await assert.rejects(a.transact('invalid',false,()=>{}),/key/)
 let release;const gate=new Promise(r=>release=r);let entered;const ready=new Promise(r=>entered=r)
 const pending=a.transact(k1,true,async c=>{c.ingest({id:'stale'},[]);entered();await gate;return {status:200}})
 await ready;await b.transact(k1,true,c=>{c.ingest({id:'winner'},[]);return {status:200}});release();await assert.rejects(pending,/changed/)
 assert.equal(await b.transact(k1,false,c=>c.store.getThread('stale')),null)
 const id='a'.repeat(32);await a.uploadPart(k1,{id,part:0,content:'hello'});await a.uploadPart(k1,{id,part:1,content:'world'})
 assert.equal(await b.uploadContent(k1,{id,parts:2}),'helloworld')
 await assert.rejects(b.uploadContent(k2,{id,parts:2}),/Missing/)
 await a.deleteUpload(k1,{id,parts:2});await assert.rejects(b.uploadContent(k1,{id,parts:2}),/Missing/)
})

test('large traces have bounded summaries, full event inspection and paged graphs',t=>{
 const c=setup(t),events=[]
 for(let i=0;i<2000;i++)events.push({kind:'tool.call',callId:String(i),name:'read',data:{arguments:{command:'read '+ 'x'.repeat(4000)}}},{kind:'tool.result',callId:String(i),data:{output:'y'.repeat(8000)}})
 c.ingest({id:'large'},events)
 const page=route(c,'GET','/api/threads/large/events?offset=500&limit=500&summary=1').body
 assert.equal(page.length,500);assert.equal(page[0].seq,500);assert.ok(Buffer.byteLength(JSON.stringify(page))<600000)
 const full=route(c,'GET','/api/threads/large/events?seqs=501').body
 assert.equal(full[0].data.output.length,8000)
 const graph=route(c,'GET','/api/threads/large/graph?offset=400&limit=400').body
 assert.equal(graph.total,2001);assert.ok(graph.nodes.length<=401)
 assert.equal(c.store.stats('large').toolCalls,2000)
 c.ingest({id:'large'},[{kind:'tool.call',name:'new'}]);assert.equal(c.store.stats('large').toolCalls,2001)
})
