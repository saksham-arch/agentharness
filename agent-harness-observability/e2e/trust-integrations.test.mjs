import test from 'node:test'
import assert from 'node:assert/strict'
import { startDemo,cli } from './system.mjs'
import fs from 'node:fs'
import path from 'node:path'
async function setup(t){
 const s=await startDemo({demo:false})
 t.after(s.stop)
 return s
}
test('release decision requires distinct completed versions with identical graded tasks',async t=>{
 const s=await setup(t)
 const run=async()=>cli(s.url,['eval','gate','--suite','audit','--base','v1','--head','v2'])
 assert.equal((await run()).code,1)
 const add=(task,version,outcome)=>s.api('POST','/api/ingest',{thread:{id:task+version,meta:{suite:'audit',task,version,outcome}},events:[{kind:'thread.end'}]})
 await add('a','v1','pass');await add('b','v1','pass');await add('a','v2','pass')
 assert.equal((await run()).code,1)
 await add('b','v2',undefined);assert.equal((await run()).code,1)
 await add('b','v2','pass');assert.equal((await run()).code,0)
})
test('OTLP isolates traces and deduplicates repeated deliveries across transports',async t=>{
 const s=await setup(t)
 const payload={resourceSpans:[{scopeSpans:[{spans:['a','b'].map(traceId=>({traceId,spanId:'one',parentSpanId:'root',startTimeUnixNano:'100000000',endTimeUnixNano:'150000000',attributes:[{key:'gen_ai.tool.name',value:{stringValue:traceId}}]}))}]}]}
 for(const url of ['/v1/traces','/api/ingest','/api/import/file']){
 const res=await s.api('POST',url,url.endsWith('file')?{name:'otel.json',content:JSON.stringify(payload)}:payload)
 assert.equal(res.status,200)
 for(const id of ['a','b']){
 const events=(await s.api('GET','/api/threads/'+id+'/events')).body
 assert.deepEqual(events.map(e=>e.name),[id,id]);assert.equal(events[0].parentId,'root')
 }
 }
})
test('email masking applies to uploads, file imports and nested live content including attributes',async t=>{
 const s=await setup(t)
 await s.api('PATCH','/api/settings',{redaction:{atIngest:true,emails:true}})
 const email='demo@example.invalid'
 const events=[{kind:'message.user',data:{text:email},attrs:{nested:[email]}}]
 const file=path.join(s.dir,'example.json')
 fs.writeFileSync(file,JSON.stringify(events))
 await s.api('POST','/api/ingest',{thread:{id:'live'},events})
 await s.api('POST','/api/import/file',{name:'test.json',content:JSON.stringify(events)})
 await s.api('POST','/api/import',{target:file,source:'generic'})
 const list=(await s.api('GET','/api/threads')).body
 assert.equal(list.length,3)
 for(const r of list){
 const stored=(await s.api('GET','/api/threads/'+encodeURIComponent(r.id)+'/events')).body
 assert.equal(stored[0].data.text,'[email]');assert.ok(!JSON.stringify(stored).includes(email))
 }
})
test('AgentsView and AgentSight exports feed the archive, search and profile',async t=>{
 const s=await setup(t)
 const upload=async data=>(await s.api('POST','/api/import/file',{name:'demo.json',content:JSON.stringify(data)})).body
 const av=await upload({session:{id:'av1',project:'Book',agent:'codex'},messages:[{session_id:'av1',ordinal:0,role:'user',timestamp:'2026-12-12T01:00:00Z',content:'Find Polaris'}]})
 const sight=await upload({schema_version:1,generated_at:'2026-12-12T01:02:00Z',summary:{start_timestamp_ms:1,end_timestamp_ms:45},process_nodes:[{pid:4,comm:'demo',start_timestamp_ms:1}],resource_samples:[{pid:4,rss_mb:55,cpu_percent:43,timestamp_ms:30}],audit_events:[],tool_calls:[],network_targets:[],token_summary:[]})
 assert.equal(av.source,'agentsview');assert.equal(sight.source,'agentsight')
 const result=(await s.api('GET','/api/archive?q=Polaris')).body
 assert.equal(result.matches[0].id,av.threads[0].id)
 for(const [q,count] of [['polaris find',1],['"find polaris"',1],['"polaris find"',0],['find -polaris',0]]){
  assert.equal((await s.api('GET','/api/archive?role=message.user&q='+encodeURIComponent(q))).body.total,count)
 }
 const profile=(await s.api('GET','/api/profile/'+encodeURIComponent(sight.threads[0].id))).body
 assert.equal(profile.samples[0].rss_mb,55)
 assert.equal(profile.processes[0].comm,'demo')
})
test('review queue masks corrections, rejects concurrent updates, and flags changed inputs',async t=>{
 const s=await setup(t)
 await s.api('PATCH','/api/settings',{redaction:{atIngest:true,emails:true}})
 const send=text=>s.api('POST','/api/ingest',{thread:{id:'pair'},events:[{kind:'message.user',data:{text}},{kind:'message.assistant',data:{text:'Current answer'}}]})
 await send('Question')
 const [row]=(await s.api('POST','/api/reviews',{ids:['pair']})).body
 assert.equal(row.output,'Current answer')
 const next={...row,verdict:'fail',expected:'email me@sample.invalid'}
 const [updated]=(await s.api('POST','/api/reviews',next)).body
 assert.equal(updated.expected,'email [email]')
 assert.equal((await s.api('POST','/api/reviews',next)).status,409)
 await send('Another question')
 assert.equal((await s.api('GET','/api/reviews')).body[0].stale,true)
 await s.api('DELETE','/api/threads/pair')
 assert.deepEqual((await s.api('GET','/api/reviews')).body,[])
})
test('invalid span clocks return 400 and string token counters remain numeric',async t=>{
 const s=await setup(t)
 const bad=await s.api('POST','/v1/traces',{resourceSpans:[{scopeSpans:[{spans:[{traceId:'a',spanId:'b',startTimeUnixNano:'bad'}]}]}]})
 assert.equal(bad.status,400)
 await s.api('POST','/api/ingest',{thread:{id:'usage'},events:[{ts:85,kind:'llm.response',attrs:{tokensIn:'4',costUsd:'0.12'}},{ts:5,kind:'llm.response',attrs:{tokensIn:6,tokensOut:'oops'}}]})
 const r=(await s.api('GET','/api/archive')).body
 assert.equal(r.tokens,10);assert.equal(r.daily[0].input,10);assert.equal(r.matches[0].stats.durationMs,80)
})
