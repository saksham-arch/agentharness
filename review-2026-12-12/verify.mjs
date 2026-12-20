import {startDemo,cli} from '../agent-harness-observability/e2e/system.mjs'
import {writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
const s=await startDemo({demo:false})
const report={node:process.version,scope:"Temporary empty local server, synthetic records only"}
try {
const put=async(path,body)=>{const r=await s.api('POST',path,body);if(r.status!==200)throw Error(JSON.stringify(r));return r.body}
const gate=async suite=>{
 const x=await cli(s.url,['eval','gate','--suite',suite,'--base','v1','--head','v2'])
 const result=(await s.api('GET','/api/evals/compare?suite='+suite+'&base=v1&head=v2')).body
 return {exit:x.code,stdout:x.out,verdict:result.verdict,tasks:result.tasks.map(t=>[t.task,t.change])}
}
report.empty=await gate('empty')
for(const [suite,rows] of [['incomplete',[['v1','A','pass'],['v1','B','pass'],['v2','A','pass']]],['control',[['v1','A','pass'],['v2','A','fail']]]]){
 for(const [version,task,outcome] of rows) await put('/api/ingest',{thread:{id:suite+version+task,status:'completed',meta:{env:'eval',project:'sample',suite,version,task,outcome}},events:[{kind:'thread.end'}]})
 report[suite]=await gate(suite)
}
const spans=['a','b'].map(c=>({traceId:c.repeat(32),spanId:c.repeat(16),name:'sample-'+c,startTimeUnixNano:'1750000000000000000',endTimeUnixNano:'1750000000010000000',attributes:[{key:'gen_ai.tool.name',value:{stringValue:'sample-'+c}}]}))
const payload={resourceSpans:[{scopeSpans:[{spans}]}]}
report.otlp={input:spans,deliveries:[]}
for(let i=0;i<2;i++){
 await put('/v1/traces',payload)
 const rows={}
 for(const {traceId} of spans){const r=await s.api('GET','/api/threads/'+traceId+'/events');rows[traceId]={status:r.status,events:Array.isArray(r.body)?r.body.map(e=>e.name+' '+e.kind):[]}}
 report.otlp.deliveries.push(rows)
}
const patch=await s.api('PATCH','/api/settings',{redaction:{atIngest:true,emails:true}})
if(patch.status!==200)throw Error(JSON.stringify(patch))
const ev={kind:'message.user',data:{text:'demo@example.invalid'}}
await put('/api/ingest',{thread:{id:'live'},events:[ev]})
const upload=await put('/api/import/file',{name:'demo.json',content:JSON.stringify([ev])})
report.redaction={requested:{atIngest:true,emails:true},syntheticInput:ev.data.text}
for(const [key,id] of [['ingest','live'],['upload',upload.threads[0].id]]){
 const result=await s.api('GET','/api/threads/'+encodeURIComponent(id)+'/events')
 report.redaction[key]=result.body[0].data.text
}
report.sha256=createHash('sha256').update(JSON.stringify(report)).digest('hex')
writeFileSync(new URL('./checks.json',import.meta.url),JSON.stringify(report,null,2))
console.log(report,JSON.stringify(report.otlp.deliveries))
}finally{await s.stop()}
