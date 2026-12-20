import {tuff,fmtCost,fmtMs,fmtN,esc,enc} from './lib.js'
import {chartCard,row,shareDonut,hourDots} from './tuff-charts.js'

const sum=(list,get)=>list.reduce((n,v)=>n+get(v),0)
const extent=(list,key)=>Math.max(0,...list.map(k=>k[key]))
const tones=['var(--brand)','#49baa5','#ecac65','#ba91ef']
const plot=(data,title,subtitle,labels,fields,format,type='bar')=>chartCard({
 title,subtitle,labels,format,type:data.length<2?'bar':type,
 series:fields.map(([key,label],i)=>({id:key,label,values:data.map(x=>x[key]),color:tones[i]}))
})

// Never mix sampled estimates with the counts in the drill-down.
export function fleetSignals(runs){
 if(!runs.length)return ''
 const buckets=new Map()
 for(const run of runs){
  const key=new Date(run.createdAt).toISOString().slice(0,10)
  const bucket=buckets.get(key)??{key,n:0,errors:0,calls:0,cost:0,input:0,output:0}
  const m=run.stats
  bucket.n++
  bucket.calls+=m.toolCalls||0
  bucket.errors+=m.toolErrors||0
  bucket.input+=m.tokensIn||0
  bucket.output+=m.tokensOut||0
  bucket.cost+=m.costUsd||0
  buckets.set(key,bucket)
 }
 const days=Array.from(buckets.values()).sort((a,b)=>a.key.localeCompare(b.key))
 const recent=days.slice(-30)
 const names=recent.map(d=>d.key.slice(5))
 const note='Latest '+recent.length+' active UTC '+(recent.length===1?'day':'days')
 const perAgent=new Map()
 for(const t of runs){
  const name=t.project||t.harness||'Unknown'
  const e=perAgent.get(name)??{name,cost:0,errors:0,calls:0}
  e.cost+=t.stats.costUsd||0;e.errors+=t.stats.toolErrors||0;e.calls+=t.stats.toolCalls||0
  perAgent.set(name,e)
 }
 const rank=(key,label,format)=>{
  const best=[...perAgent.values()].sort((a,b)=>b[key]-a[key]).slice(0,8)
  return plot(best,label+' by agent','Selected range',best.map(v=>({'release-orchestrator':'Release','platform-coder':'Coder','support-agent':'Support','code-review-bot':'Review','data-pipeline-agent':'Pipeline','delivery-desk':'Delivery'}[v.name]||v.name)),[[key,label]],format)
 }
 const series=[
  ['volume','Sessions',d=>d.n,fmtN,'Session starts',()=>row(
   plot(recent,'Sessions by day',note,names,[['n','Sessions']],fmtN,'area'),hourDots(runs,{title:'Traffic by hour'}))],
  ['tokens','Tokens',d=>d.input+d.output,fmtN,'Input + output',()=>row(
   plot(recent,'Token volume',note,names,[['input','Input'],['output','Output']],fmtN,'area'),
   shareDonut(runs,{key:r=>r.model||'Unknown',title:'Sessions by model'}))],
  ['cost','Est. cost',d=>d.cost,fmtCost,'Stored sessions',()=>row(
   plot(recent,'Estimated cost',note,names,[['cost','Spend']],fmtCost,'area'),rank('cost','Spend',fmtCost))],
  ['tools','Tool errors',d=>d.errors,fmtN,fmtN(sum(days,d=>d.calls))+' calls',()=>row(
   plot(recent,'Tool errors',note,names,[['errors','Errors']],fmtN),rank('errors','Errors',fmtN))]
 ]
 const data=series.map(([id,label,get,format,hint])=>({id,label,hint,value:format(sum(days,get)),trend:recent.map(get)}))
 const select=stat=>{
  const host=document.getElementById('signal-inspect')
  if(!host)return
  if(host.dataset.active===stat.id){host.replaceChildren();delete host.dataset.active;return}
  const choice=series.find(item=>item[0]===stat.id)
  host.dataset.active=stat.id
  host.innerHTML='<div class="signal-head"><b>'+esc(choice[1])+'</b><span>Stored runs in this scope</span><button class="btn sm">Close</button></div>'+choice[5]()
  host.querySelector('button').onclick=()=>select(stat)
 }
 return '<section class="signal-deck uim fill-well stroke-lit" aria-label="Fleet metrics"><div class="signal-head"><b>Activity</b><span>Stored runs · select a metric to explore</span></div>'+
 tuff('StatGrid',{data,sparklines:true,onSelect:select,className:'max-w-none'},{block:true,cls:'signal-strip'})+
 '<div id="signal-inspect"></div></section>'
}

export function callInspector(R){
 const calls=R.recs.filter(r=>r.type==='model'&&r.attrs?.tokensIn!=null).map(r=>({
  seq:r.seq,input:r.attrs.tokensIn,output:r.attrs.tokensOut??0,cache:r.attrs.cacheRead??0,cost:r.attrs.costUsd??0,ms:r.dur??0
 }))
 if(!calls.length)return ''
 const labels=calls.map((_,i)=>'#'+(i+1))
 const modes=[
  ['tokens','Tokens',[['input','Input'],['output','Output'],['cache','Cache reads']],fmtN],
  ['cost','Cost',[['cost','Est. cost']],fmtCost],['time','Duration',[['ms','Time']],fmtMs]
 ].filter(m=>m[0]==='tokens'||extent(calls,m[2][0][0])>0)
 const show=key=>{
  const [,name,fields,format]=modes.find(m=>m[0]===key)
  const update=i=>{
   const link=document.getElementById('selected-call')
   if(!link||!calls[i])return
   link.href='#/run/'+enc(R.id)+'/trajectory?sel='+enc(calls[i].seq)
   link.textContent='Open call '+(i+1)+' →'
  }
  return chartCard({title:name+' per model call',subtitle:'Select a bar to inspect its event',labels,format,onSelect:update,
   series:fields.map(([id,label],i)=>({id,label,values:calls.map(r=>r[id]),color:tones[i]}))})
 }
 const switcher=tuff('Segmented',{label:'Model call chart',size:'sm',defaultValue:'tokens',options:modes.map(([value,label])=>({value,label})),onValueChange:key=>{
  const graph=document.getElementById('call-plot')
  if(graph)graph.innerHTML=show(key)
 }})
 return '<section class="signal-deck uim fill-well stroke-lit"><div class="signal-head"><b>Model calls</b>'+switcher+
  '<a class="btn sm" id="selected-call" href="#/run/'+enc(R.id)+'/trajectory?sel='+enc(calls[0].seq)+'">Open call 1 →</a></div><div id="call-plot">'+show('tokens')+'</div></section>'
}

export function trialCharts(report){
 const list=(Array.isArray(report.history)?report.history:[]).map((item,i)=>({label:'#'+(i+1),score:item?.score??item?.best_score,cost:item?.cost})).filter(t=>Number.isFinite(t.score))
 if(!list.length)return ''
 let peak=-Infinity
 for(const item of list)item.best=peak=Math.max(peak,item.score)
 const labels=list.map(d=>d.label)
 return row(plot(list,'Score by trial','Running best and recorded score',labels,[['score','Score'],['best','Best']],n=>n.toFixed(3),'line'),
  list.every(t=>Number.isFinite(t.cost))?plot(list,'Trial cost','USD per round',labels,[['cost','Cost']],fmtCost):'')
}
