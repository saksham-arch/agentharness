import { textOf,stableStringify } from '../schema.mjs'
import {learnRun} from './learn.mjs'

// Only return short excerpts. The full payload stays on the existing event endpoint.
export function archive(core,query){
 const q=String(query.q??'').trim().toLowerCase().slice(0,256)
 const terms=[],omit=[]
 for(const m of q.matchAll(/(-?)"([^"]+)"|(-?)([^\s"]+)/g)){
   const word=m[2]??m[4]
   if(word)(m[1]||m[3]?omit:terms).push(word)
 }
 const offset=Math.max(0,Number(query.offset)||0)
 const matches=[],days=new Map(),models=new Map(),tools=new Map(),hours=new Map()
 let total=0, runs=0, messages=0, cost=0, tokens=0
 const start=Date.parse(query.from),end=Date.parse(query.to)+86400000
 const rows=core.store.listThreads({limit:Infinity})
 for(const t of rows){
  const project=t.meta?.project||t.harness
  if((query.project && project!==query.project)||(query.source && query.source!==t.source)||t.createdAt<start||t.createdAt>=end)continue
  const events=core.store.getEvents(t.id)
  if(query.tool && !events.some(e=>e.kind==='tool.call' && e.name===query.tool))continue
  if(query.failed==='1' && !(t.stats.toolErrors||t.status==='failed'||t.meta?.outcome==='fail'))continue
  const found=[]
  const match=(e,value)=>{
    const body=textOf(value,1_000_000)
    const text=q?body.toLowerCase():''
    if(omit.some(word=>text.includes(word)))return
    let i=0
    for(const [index,word] of terms.entries()){
      const at=text.indexOf(word)
      if(at<0)return
      i=index?Math.min(at,i):at
    }
    if(i>=0)found.push({seq:e?.seq??null,kind:e?.kind||'session',excerpt:body.slice(Math.max(0,i-58),i+134)})
  }
  if(query.mode==='edits'){
    for(const f of learnRun(events,t).files)if(f.writes)match({seq:f.lastWriteSeq,kind:'edit'},f.path)
  }else{
    if(!query.role&&!query.tool)match(null,[t.title,t.id,project,...(t.tags??[])].join(' · '))
    if(q||query.role||query.tool)for(const e of events){
      if(query.tool && (e.kind!=='tool.call'||e.name!==query.tool))continue
      if(query.role && !e.kind.startsWith(query.role))continue
      match(e,[e.name,textOf(e.data?.text??e.data,1_000_000)].filter(Boolean).join(' '))
    }
  }
  if(!found.length)continue
  runs++
  cost+=t.stats.costUsd
  tokens+=t.stats.tokensIn+t.stats.tokensOut
  const date=new Date(t.createdAt).toISOString().slice(0,10)
  const day=days.get(date)??{date,runs:0,input:0,output:0,cost:0,cache:0,errors:0}
  day.runs++;day.input+=t.stats.tokensIn;day.output+=t.stats.tokensOut;day.cost+=t.stats.costUsd;day.errors+=t.stats.toolErrors
  days.set(date,day)
  const stamp=new Date(t.createdAt)
  const hour=((stamp.getUTCDay()+6)%7)*24+stamp.getUTCHours()
  hours.set(hour,1+(hours.get(hour)||0))
  for(const e of events){
    if(e.kind.startsWith('message.'))messages++
    if(e.kind==='tool.call'||e.kind==='tool.result'){
      const name=String(e.name||'Unnamed')
      const tool=tools.get(name)??{name,calls:0,results:0,errors:0,times:[]}
      if(e.kind==='tool.call')tool.calls++
      else{
        tool.results++
        if(e.status==='error')tool.errors++
        if(Number.isFinite(e.durationMs))tool.times.push(e.durationMs)
      }
      tools.set(name,tool)
    }
    if(e.attrs?.tokensIn||e.attrs?.tokensOut||e.attrs?.costUsd||e.attrs?.cacheRead){
      const key=e.attrs.model||t.model||t.harness||'Unknown'
      const m=models.get(key)||{name:key,input:0,output:0,cost:0,cache:0}
      m.input+=Number(e.attrs.tokensIn)||0;m.output+=Number(e.attrs.tokensOut)||0;m.cost+=Number(e.attrs.costUsd)||0
      const read=Number(e.attrs.cacheRead)||0
      m.cache+=read;day.cache+=read
      models.set(key,m)
    }
  }
  for(const f of found){
    if(total++<offset||matches.length>=150)continue
    matches.push({...f,id:t.id,title:String(t.title).slice(0,160),project,source:t.source,agent:t.harness,date,stats:t.stats,branch:t.meta?.branch})
  }
 }
 return {matches,total,offset,runs,messages,cost,tokens,daily:[...days.values()].sort((a,b)=>a.date.localeCompare(b.date)),hours:Object.fromEntries(hours),
   tools:[...tools.values()].map(({times,...tool})=>{
     times.sort((a,b)=>a-b)
     return {...tool,p95:times[Math.ceil(times.length*.95)-1]??null,ms:times.length?times.reduce((a,b)=>a+b,0):null}
   }).sort((a,b)=>b.errors-a.errors||b.calls-a.calls),models:[...models.values()].sort((a,b)=>b.input+b.output-a.input-a.output)}
}

export function profile(core,thread){
 const events=core.store.getEvents(thread.id)
 const get=k=>events.filter(e=>e.name==='agentsight.'+k).map(e=>e.data)
 const byId=new Map(),calls=[]
 for(const e of events){
   if(e.kind==='tool.call'){
     const c={tool:e.name,ts:e.ts,seq:e.seq,args:e.data?.arguments,pid:e.attrs?.pid,session:e.attrs?.session,status:'pending'}
     byId.set(e.callId,c);calls.push(c)
   }
   if(e.kind==='tool.result' && byId.has(e.callId)){
     const c=byId.get(e.callId)
     Object.assign(c,{result:e.seq,ms:e.durationMs??Math.max(0,e.ts-c.ts),status:e.status,output:e.data?.output})
   }
 }
 let retryMs=0,retries=0
 for(let i=1;i<calls.length;i++){
   const c=calls[i],prev=calls[i-1]
   if(c.session===prev.session && prev.status==='error' && prev.tool===c.tool && c.args!=null && stableStringify(prev.args)===stableStringify(c.args)){
     c.retry=true;retries++;retryMs+=c.ms||0
   }
 }
 const first=calls.filter(c=>c.status==='error').sort((a,b)=>a.result-b.result)[0]
 const learning=learnRun(events,thread)
 const native=events.filter(e=>e.kind==='tool.call').map(e=>e.data?.nativeCall)
 return {nativeCalls:thread.source==='agentsight'&&native.every(Boolean)?native:undefined,summary:get('summary')[0],generated:thread.meta?.generatedAt,models:get('model'),samples:get('sample'),processes:get('process'),targets:get('network'),audit:get('audit'),sandboxes:get('sandbox'),sessions:get('session'),
   calls:calls.map(c=>({...c,args:textOf(c.args,512),output:textOf(c.output,512)})),first:first?.result,retryMs,retries,
   files:learning.files,recovery:learning.recovery,lessons:learning.lessons,
   opik:thread.source==='opik'?events.find(e=>e.name==='opik.result')?.data:undefined}
}
