import {createHash} from 'node:crypto'

const cache=new WeakMap()
const finite=value=>typeof value==='number'&&Number.isFinite(value)?value:null
const nonnegative=value=>finite(value)!=null&&value>=0?value:null
const clipped=(value,length=240)=>value==null?null:String(value).slice(0,length)
const serialized=value=>typeof value==='string'?value:JSON.stringify(value)??''
const correlation=e=>e.callId??e.attrs?.requestId??e.data?.requestId??null
const lowerBound=(values,value)=>{let low=0,high=values.length;while(low<high){const mid=(low+high)>>>1;if(values[mid]<value)low=mid+1;else high=mid}return low}
const upperBound=(values,value)=>{let low=0,high=values.length;while(low<high){const mid=(low+high)>>>1;if(values[mid]<=value)low=mid+1;else high=mid}return low}

function endpointOf(event) {
  let args=event?.data?.arguments
  if(typeof args==='string'&&args.length<2*1024*1024){try{args=JSON.parse(args)}catch{args=null}}
  const candidates=[['attrs.url',event?.attrs?.url],['data.request.url',event?.data?.request?.url],['data.url',event?.data?.url],['data.arguments.url',args?.url],['data.arguments.uri',args?.uri]]
  for(const [source,value] of candidates) {
    if(typeof value!=='string')continue
    try{const url=new URL(value);if(!['http:','https:'].includes(url.protocol))continue;return{endpoint:clipped(url.origin+url.pathname,500),endpointSource:source,method:clipped(event.attrs?.httpMethod??event.data?.request?.method??args?.method,20)}}catch{}
  }
  return {endpoint:null,endpointSource:null,method:null}
}

function pairEvents(events) {
  const pairs=[],tools=new Map(),requests=[]
  for(const event of events) {
    if(event.kind==='tool.call') {
      const pair={request:event,response:null,type:'tool'};pairs.push(pair)
      if(event.callId){const pending=tools.get(event.callId)??[];pending.push(pair);tools.set(event.callId,pending)}
    } else if(event.kind==='tool.result') {
      const pending=tools.get(event.callId),pair=pending?.shift()
      if(pair){pair.response=event;pair.pairingBasis='callId'}else pairs.push({request:null,response:event,type:'tool',pairingBasis:null})
    } else if(event.kind==='llm.request'&&event.name!=='request/header') {
      const pair={request:event,response:null,type:'model'};requests.push(pair);pairs.push(pair)
    } else if(event.kind==='llm.response') {
      const key=correlation(event)
      let index=key==null?-1:requests.findIndex(pair=>correlation(pair.request)===key)
      let basis=index>=0?'requestId':null
      if(index<0&&key==null&&event.turn!=null&&event.step!=null) {
        const candidates=requests.map((pair,index)=>({pair,index})).filter(({pair})=>correlation(pair.request)==null&&pair.request.turn===event.turn&&pair.request.step===event.step&&(!event.attrs?.model||!pair.request.attrs?.model||event.attrs.model===pair.request.attrs.model))
        if(candidates.length===1){index=candidates[0].index;basis='turn-step'}
      }
      if(index>=0){const pair=requests.splice(index,1)[0];pair.response=event;pair.pairingBasis=basis}else pairs.push({request:null,response:event,type:'model',pairingBasis:null})
    }
  }
  return pairs
}

function spanOf({request,response,type,pairingBasis}) {
  const event=request??response,endEvent=response??request
  const model=type==='model'?clipped(response?.attrs?.model??request?.attrs?.model??response?.name):null
  const endpoint=endpointOf(request??response)
  const name=clipped(type==='model'?model??event.name??'Model':request?.name??response?.name??'Tool')
  const kind=type==='model'?'model':/^mcp__/.test(name)?'mcp':endpoint.endpoint?'http':'tool'
  const stated=nonnegative(response?.durationMs??request?.durationMs)
  let start=request?finite(request.ts):null,end=response?finite(response.ts):null,durationMs=null,timingBasis=null
  const requestAt=start,responseAt=end,timestampDurationMs=start!=null&&end!=null&&end>=start?end-start:null
  if(stated!=null&&end!=null){start=end-stated;durationMs=stated;timingBasis='recorded duration'}
  else if(timestampDurationMs!=null){durationMs=timestampDurationMs;timingBasis='paired timestamps'}
  else if(stated!=null&&start!=null){end=start+stated;durationMs=stated;timingBasis='recorded duration'}
  const usage=field=>nonnegative(response?.attrs?.[field]??request?.attrs?.[field])
  const costUsd=usage('costUsd')
  return {
    id:event.id,seq:event.seq,endSeq:response?.seq??null,kind,name,model,
    provider:clipped(response?.attrs?.provider??request?.attrs?.provider,100),
    status:response?.status==='error'?'error':response?response.status??'ok':request?.status==='error'?'error':'open',
    start,end,durationMs,timingBasis,recordedDurationMs:stated,requestAt,responseAt,timestampDurationMs,timingConflict:stated!=null&&timestampDurationMs!=null&&Math.abs(stated-timestampDurationMs)>1,
    parentId:event.parentId??endEvent.parentId??null,callId:event.callId??endEvent.callId??null,
    pairingBasis:pairingBasis??null,correlationInferred:!!(request?.attrs?.correlationInferred||response?.attrs?.correlationInferred),
    requestSeq:request?.seq??null,responseSeq:response?.seq??null,
    ...endpoint,tokensIn:usage('tokensIn'),tokensOut:usage('tokensOut'),cacheRead:usage('cacheRead'),costUsd,
    costEstimated:costUsd==null?null:typeof (response?.attrs?.costEstimated??request?.attrs?.costEstimated)==='boolean'?(response?.attrs?.costEstimated??request?.attrs?.costEstimated):null,
    lane:kind==='model'?'Models':kind==='mcp'?'MCP':kind==='http'?'HTTP tools':'Tools',
  }
}

function timingSummary(events,spans) {
  const times=events.map(event=>finite(event.ts)).filter(value=>value!=null)
  const recordedStartedAt=times.length?times.reduce((a,b)=>Math.min(a,b)):null,recordedEndedAt=times.length?times.reduce((a,b)=>Math.max(a,b)):null
  const timed=spans.filter(span=>span.durationMs!=null&&span.start!=null&&span.end!=null)
  const intervals=timed.filter(span=>span.end>span.start).sort((a,b)=>a.start-b.start||a.end-b.end)
  const starts=intervals.map(span=>span.start),ends=intervals.map(span=>span.end).sort((a,b)=>a-b)
  const startedAt=timed.reduce((min,span)=>min==null?span.start:Math.min(min,span.start),recordedStartedAt),endedAt=timed.reduce((max,span)=>max==null?span.end:Math.max(max,span.end),recordedEndedAt)
  let activeMs=0,summedMs=0,coveredMs=0,unionStart=null,unionEnd=null,maxConcurrency=0
  for(const span of intervals) {
    summedMs+=span.end-span.start
    span.overlapCount=lowerBound(starts,span.end)-upperBound(ends,span.start)-1
    maxConcurrency=Math.max(maxConcurrency,upperBound(starts,span.start)-upperBound(ends,span.start))
    if(unionEnd==null){unionStart=span.start;unionEnd=span.end}
    else if(span.start<=unionEnd)unionEnd=Math.max(unionEnd,span.end)
    else {activeMs+=unionEnd-unionStart;coveredMs+=Math.max(0,Math.min(unionEnd,recordedEndedAt)-Math.max(unionStart,recordedStartedAt));unionStart=span.start;unionEnd=span.end}
  }
  if(unionEnd!=null){activeMs+=unionEnd-unionStart;coveredMs+=Math.max(0,Math.min(unionEnd,recordedEndedAt)-Math.max(unionStart,recordedStartedAt))}
  const recordedElapsedMs=recordedStartedAt!=null&&recordedEndedAt!=null?recordedEndedAt-recordedStartedAt:null
  return {summary:{startedAt,endedAt,recordedElapsedMs,activeMs,summedMs,overlapMs:Math.max(0,summedMs-activeMs),uncoveredMs:recordedElapsedMs==null?null:Math.max(0,recordedElapsedMs-coveredMs),maxConcurrency,spanCount:spans.length,timedSpans:timed.length,unknownTiming:spans.length-timed.length},timed:intervals}
}

function attributionOf(spans) {
  const groups=new Map()
  for(const span of spans) {
    const key=JSON.stringify([span.kind,span.name])
    let group=groups.get(key)
    if(!group){group={kind:span.kind,name:span.name,calls:0,errors:0,durationMs:null,tokensIn:null,tokensOut:null,cacheRead:null,costUsd:null,costEstimated:null,costEstimationUnknown:false};groups.set(key,group)}
    group.calls++;if(span.status==='error')group.errors++
    for(const field of ['durationMs','tokensIn','tokensOut','cacheRead','costUsd'])if(span[field]!=null)group[field]=(group[field]??0)+span[field]
    if(span.costUsd!=null){group.costEstimationUnknown ||= span.costEstimated==null;if(span.costEstimated===true)group.costEstimated=true;else if(span.costEstimated===false&&group.costEstimated!==true)group.costEstimated=false}
  }
  for(const group of groups.values())if(group.costEstimationUnknown&&group.costEstimated!==true)group.costEstimated=null
  return [...groups.values()].sort((a,b)=>(b.costUsd??-1)-(a.costUsd??-1)||(b.durationMs??-1)-(a.durationMs??-1)||a.name.localeCompare(b.name))
}

function contextOf(events) {
  const rows=[],groups=new Map();let requestsWithContext=0,compactions=0
  const add=(event,kind,role,source,path,value,metadata={})=>{
    if(value==null||value==='')return
    const text=serialized(value),chars=text.length
    if(!chars)return
    const digest=createHash('sha256').update(role??kind).update('\0').update(text).digest('hex')
    const group=groups.get(digest)??[]
    const explicitTruncation=metadata.truncated??event.attrs?.truncated??event.data?.truncated
    const row={id:`${event.id}:${path}`,seq:event.seq,kind,role,source:clipped(source,120),path,chars,preview:text.slice(0,240),tokens:nonnegative(metadata.tokens??metadata.token_count),duplicateOf:group.length?{seq:group[0].seq,path:group[0].path}:null,duplicateCount:1,recordedTruncation:typeof explicitTruncation==='boolean'?explicitTruncation:null}
    rows.push(row);group.push(row);groups.set(digest,group)
  }
  for(const event of events) {
    if(event.kind==='llm.request') {
      const before=rows.length,data=event.data??{}
      for(const field of ['system','instructions','context'])add(event,'request',field==='system'?'system':field,`llm.request.${field}`,`data.${field}`,data[field])
      for(const [index,tool] of (Array.isArray(data.tools)?data.tools:[]).entries())add(event,'tool-schema','tool',`llm.request.tools`,`data.tools[${index}]`,tool,tool)
      const messages=Array.isArray(data.messages)?data.messages:Array.isArray(data.input)?data.input:null
      if(messages)for(const [index,message] of messages.entries())add(event,'message',message?.role??'unknown',`llm.request.${Array.isArray(data.messages)?'messages':'input'}`,`data.${Array.isArray(data.messages)?'messages':'input'}[${index}]`,message?.content??message?.text??message,message??{})
      else if(data.input!=null)add(event,'request','input','llm.request.input','data.input',data.input)
      if(rows.length>before)requestsWithContext++
    } else if(['context.injected','context.injection'].includes(event.kind)||['context.injected','context.injection'].includes(event.rawKind))add(event,'injection','context',event.rawKind??event.kind,'data',event.data?.text??event.data?.content??event.data,event.data??{})
    else if(event.kind==='message.system')add(event,'system','system','message.system','data.text',event.data?.text??event.data?.content,event.data??{})
    else if(event.kind==='message.user') {
      const text=event.data?.text??event.data?.content,source=event.data?.source
      if(source&&!['user','human'].includes(source)||typeof text==='string'&&/^\s*<(system-reminder|context|environment|runtime)(?:[\s>])/i.test(text))add(event,'injection','context',source??'recorded context tag','data.text',text,event.data??{})
    } else if(event.kind==='context.compaction') {compactions++;add(event,'compaction','context','context.compaction','data',event.data??{})}
  }
  for(const group of groups.values())for(const row of group)row.duplicateCount=group.length
  const sumUsage=field=>{let value=null;for(const event of events)if(event.kind==='llm.response'&&nonnegative(event.attrs?.[field])!=null)value=(value??0)+event.attrs[field];return value}
  return {rows,summary:{components:rows.length,chars:rows.reduce((sum,row)=>sum+row.chars,0),duplicateComponents:rows.filter(row=>row.duplicateOf).length,duplicateChars:rows.reduce((sum,row)=>sum+(row.duplicateOf?row.chars:0),0),recordedTruncations:rows.filter(row=>row.recordedTruncation===true).length,requestsWithContext,compactions,inputTokens:sumUsage('tokensIn'),outputTokens:sumUsage('tokensOut')}}
}

function build(events) {
  const spans=pairEvents(events).map(spanOf).sort((a,b)=>a.seq-b.seq)
  const byId=new Map(),byCall=new Map()
  for(const span of spans){byId.set(span.id,span);if(span.callId)byCall.set(span.callId,span)}
  for(const span of spans){const parent=byId.get(span.parentId)??byCall.get(span.parentId);span.recordedParentId=span.parentId;span.parentId=parent&&parent.id!==span.id?parent.id:null}
  const timing=timingSummary(events,spans),attribution=attributionOf(spans)
  const summary={...timing.summary,errors:spans.filter(span=>span.status==='error').length,open:spans.filter(span=>span.status==='open').length,attribution:attribution.slice(0,50),attributionTotal:attribution.length}
  return {spans,timed:timing.timed,summary,context:null,length:events.length,last:events.at(-1)?.id}
}

export function recordedInspection(thread,events,query={}) {
  const view=['network','performance','context'].includes(query.view)?query.view:'network'
  const limit=Math.max(1,Math.min(200,Math.floor(Number(query.limit)||100)))
  const offset=Number.isFinite(Number(query.offset))?Math.max(0,Math.floor(Number(query.offset))):0
  let data=cache.get(events)
  if(!data||data.length!==events.length||data.last!==events.at(-1)?.id){data=build(events);cache.set(events,data)}
  if(view==='context'&&!data.context)data.context=contextOf(events)
  let rows=view==='context'?data.context.rows:data.spans
  const totalRecorded=rows.length,search=String(query.q??'').toLowerCase().slice(0,200)
  if(view==='context') {
    if(query.duplicates==='1')rows=rows.filter(row=>row.duplicateCount>1)
    if(search)rows=rows.filter(row=>`${row.source} ${row.path} ${row.preview}`.toLowerCase().includes(search))
  } else {
    if(query.kind&&query.kind!=='all')rows=rows.filter(row=>row.kind===query.kind)
    if(query.status&&query.status!=='all')rows=rows.filter(row=>row.status===query.status)
    if(search)rows=rows.filter(row=>`${row.name} ${row.model} ${row.provider} ${row.endpoint} ${row.method} ${row.kind} ${row.status}`.toLowerCase().includes(search))
    if(query.sort==='duration'||query.sort==='cost'){const field=query.sort==='duration'?'durationMs':'costUsd';rows=[...rows].sort((a,b)=>(b[field]??-1)-(a[field]??-1)||a.seq-b.seq)}
  }
  // Summarize the complete filtered set before slicing the requested page.
  const total=rows.length
  let matched
  if(view==='network'){
    const times=rows.map(r=>r.durationMs).filter(Number.isFinite).sort((a,b)=>a-b)
    const percentile=p=>times[Math.ceil(times.length*p)-1]??null
    matched={errors:rows.filter(r=>r.status==='error').length,open:rows.filter(r=>r.status==='open').length,
      unknownTiming:total-times.length,p50:percentile(.5),p95:percentile(.95)}
  }
  rows=rows.slice(offset,offset+limit).map(row=>{
    if(view!=='performance')return row
    const overlapIds=[]
    if(row.durationMs>0)for(const other of data.timed){if(other.id!==row.id&&other.start<row.end&&other.end>row.start)overlapIds.push(other.id);if(overlapIds.length===8)break}
    return {...row,overlapCount:row.overlapCount??0,overlapIds}
  })
  return {
    threadId:thread.id,view,offset,limit,total,totalRecorded,matched,hasMore:offset+rows.length<total,rows,
    summary:view==='context'?data.context.summary:data.summary,
    coverage:{recordedOnly:true,rawEventsPath:`/api/threads/${encodeURIComponent(thread.id)}/events?seqs=`,httpEndpointsRecorded:data.spans.some(span=>span.endpoint!=null),requestContextCaptured:events.some(event=>event.kind==='llm.request'),exactCriticalPathAvailable:false,notes:view==='context'?['Repeated content means exact matches in recorded components, including reuse across requests.','Missing request messages or truncation flags remain unknown.']:['Calls and durations come from recorded events. HTTP headers and transport phases are unavailable unless present in the raw event.','Overlaps include nested work. Uncovered time is uninstrumented, not proven idle.','Cost estimates are not billing totals; absent cost and token fields stay unknown.']},
  }
}
