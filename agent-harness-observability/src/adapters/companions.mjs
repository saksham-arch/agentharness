import { hashOf } from '../schema.mjs'

const invalid = message => { throw Object.assign(new Error(message),{status:400}) }
const timestamp = t => typeof t === 'number' ? t : Date.parse(t)
const list = v => Array.isArray(v) ? v : []
const parse = v => {try {return JSON.parse(v)} catch {return v}}
export function identify(doc) {
  if(doc?.schema_version != null && doc.summary && (doc.process_nodes || doc.audit_events))return 'agentsight'
  if(Array.isArray(doc?.messages) && (doc.session?.id || doc.messages[0]?.session_id))return 'agentsview'
  if(doc?.optimizer && doc.prompt && typeof doc.score==='number')return 'opik'
  return null
}
export function convertCompanion(doc,source) {
  if(source==='agentsight')return sight(doc)
  if(source==='agentsview')return view(doc)
  if(source==='opik')return optimization(doc)
  invalid('Unsupported integration')
}
function view({session={},messages}) {
  const key=session.id??messages[0].session_id
  if(!messages.length || messages.some(m=>m.session_id && m.session_id!==key))invalid('Expected messages for one AgentsView session')
  const start=timestamp(session.started_at??messages[0].timestamp)
  if(!Number.isFinite(start))invalid('Missing AgentsView timestamp')
  const events=[]
  for(const [i,m] of messages.entries()){
    const ts=timestamp(m.timestamp)||start+i
    const attrs={ordinal:m.ordinal,model:m.model,sourceId:m.source_uuid}
    if(m.is_compact_boundary)events.push({kind:'context.compaction',ts})
    const role=m.is_system?'system':m.role
    if(m.content)events.push({kind:['assistant','user','system'].includes(role)?'message.'+role:'log',ts,attrs,data:{text:m.content,role}})
    const usage=m.token_usage
    if(usage || m.has_output_tokens)events.push({kind:'llm.response',ts,name:m.model,attrs:{...attrs,tokensIn:Number(usage?.input_tokens)||0,tokensOut:Number(usage?.output_tokens??m.output_tokens)||0,cacheRead:usage?.cache_read_input_tokens,cacheWrite:usage?.cache_creation_input_tokens}})
    for(const [j,tool] of list(m.tool_calls).entries()){
      const common={ts,name:tool.tool_name,callId:tool.tool_use_id||i+'-'+j,attrs:{...attrs,category:tool.category,child:tool.subagent_session_id}}
      events.push({...common,kind:'tool.call',data:{arguments:parse(tool.input_json)}})
      if(tool.result_content!=null)events.push({...common,kind:'tool.result',status:tool.is_error||tool.result_events?.some?.(x=>x.is_error)?'error':'ok',data:{output:tool.result_content}})
    }
  }
  const status=['completed','failed','aborted'].includes(session.outcome)?session.outcome:'unknown'
  return {thread:{id:'av:'+key,source:'agentsview',harness:session.agent||'AgentsView',title:session.display_name||session.first_message||messages[0].content?.slice(0,120)||'AgentsView session',
    parentId:session.parent_session_id?'av:'+session.parent_session_id:null,model:messages.find(m=>m.model)?.model,cwd:session.cwd,status,createdAt:start,updatedAt:timestamp(session.ended_at)||events.at(-1)?.ts||start,
    meta:{project:session.project||session.agent||'AgentsView',branch:session.git_branch,agentsviewId:key,health:session.health_grade,revision:session.transcript_revision}},events}
}
const categories={
  process_nodes:['process','start_timestamp_ms'],network_targets:['network','first_timestamp_ms'],
  sandboxes:['sandbox','first_seen_ms'],audit_events:['audit','timestamp_ms'],
  resource_samples:['sample','timestamp_ms'],sessions:['session','start_timestamp_ms'],token_summary:['model','timestamp_ms']
}
function sight(doc) {
  if(doc.schema_version!==1)invalid('Only AgentSight snapshot schema v1 is supported')
  const start=doc.summary.start_timestamp_ms??timestamp(doc.generated_at)
  if(!Number.isFinite(start))invalid('Missing AgentSight snapshot time')
  const end=doc.summary.end_timestamp_ms??start
  const events=[{ts:start,kind:'metric',name:'agentsight.summary',data:doc.summary,
    attrs:{tokensIn:Number(doc.summary.input_tokens)||0,tokensOut:Number(doc.summary.output_tokens)||0}}]
  for(const [field,[name,time]] of Object.entries(categories)){
    for(const data of list(doc[field]))events.push({kind:name==='sample'?'metric':'log',name:'agentsight.'+name,ts:data[time]??start,data})
  }
  for(const [i,x] of list(doc.tool_calls).entries()){
    const callId=String(x.tool_call_id||x.id||i)
    const ts=x.start_timestamp_ms??x.timestamp_ms??start
    const common={name:x.tool_name||'tool',callId,attrs:{pid:x.related_pid,session:x.session_id}}
    events.push({...common,ts,kind:'tool.call',data:{arguments:x.input,nativeCall:x}})
    if(x.end_timestamp_ms!=null || x.output!=null || x.duration_ms!=null)events.push({...common,ts:x.end_timestamp_ms??ts+(x.duration_ms||0),durationMs:x.duration_ms,kind:'tool.result',status:/error|fail|timeout/i.test(x.status)?'error':'ok',data:{output:x.output}})
  }
  events.push({kind:'metric',name:'agentsight.end',ts:end})
  events.sort((a,b)=>a.ts-b.ts)
  return {thread:{id:'sight:'+hashOf(doc),source:'agentsight',harness:'AgentSight',status:'unknown',title:'System capture · '+(doc.generated_at??start),createdAt:start,updatedAt:end,meta:{project:'AgentSight',generatedAt:doc.generated_at}},events}
}
function optimization(doc){
  const ts=Date.now()
  const id='opik:'+hashOf(doc)
  return {thread:{id,source:'opik',harness:'Opik',status:'completed',createdAt:ts,updatedAt:ts,title:String(doc.optimizer)+' · '+String(doc.metric_name||'score'),meta:{project:'Opik',optimizationId:doc.optimization_id}},
    events:[{kind:'metric',name:'opik.result',ts,data:doc}]}
}
