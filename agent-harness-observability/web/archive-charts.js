import {chartCard, row} from './tuff-charts.js'
import {fmtN,fmtMs,fmtCost} from './lib.js'

// Keep the chart and the matching table on the same filtered data.
function card(rows,title,subtitle,label,fields,format=fmtN,onSelect,type='bar'){
 if(!rows.length)return ''
 return chartCard({title,subtitle,labels:rows.map(label),format,onSelect,type,
  series:fields.map(([id,label,color])=>({id,label,color,values:rows.map(r=>r[id])}))})
}
export function activityCharts(daily,openDay){
 const days=daily.slice(-30), date=d=>d.date.slice(5),select=i=>openDay(days[i].date)
 const note='Latest '+days.length+' active UTC days · select a day'
 return row(card(days,'Tokens by day',note,date,[['input','Input'],['output','Output','#1a9e8c']],fmtN,select),
  card(days,'Estimated spend',note,date,[['cost','USD','#bb86e5']],fmtCost,select,days.length>1?'area':'bar'))
}
export function toolCharts(tools,openTool){
 const timed=tools.filter(t=>t.p95!=null).sort((a,b)=>b.p95-a.p95).slice(0,8)
 const busy=tools.filter(t=>t.results>0).sort((a,b)=>b.results-a.results).slice(0,8)
 const label=t=>String(t.name)
 return row(card(busy,'Tool results','Most results · select a tool',label,[['results','Results'],['errors','Errors','#fa766c']],fmtN,i=>openTool(busy[i].name)),
  card(timed,'Slowest tools','95th percentile · select a tool',label,[['p95','Duration','#e6a23b']],fmtMs,i=>openTool(timed[i].name)))
}
export function resourceCharts(samples){
 const data=samples.slice(-240), time=s=>new Date(s.timestamp_ms).toISOString().slice(11,19)
 const plot=(key,title,label,color,unit)=>{
  const rows=data.filter(s=>Number.isFinite(s[key])&&s[key]>=0&&Number.isFinite(new Date(s.timestamp_ms).getTime()))
  return card(rows,title,'Individual samples · UTC',s=>time(s)+' · PID '+s.pid,[[key,label,color]],v=>v.toFixed(1)+unit,undefined,
    rows.length>1&&new Set(rows.map(s=>s.pid)).size===1?'line':'bar')
 }
 return row(plot('cpu_percent','CPU use','CPU','#50bca8','%'),plot('rss_mb','Resident memory','Memory','#88aef9',' MB'))
}
export function evaluationCharts(versions){
 const data=versions.filter(v=>v.runs>0).slice(0,12).map(v=>({...v,rate:100*v.pass/v.runs}))
 const version=v=>v.suite+' / '+v.version
 return row(card(data,'Pass rate','Top 12 versions by pass rate',version,[['rate','Passed','#50bca8']],x=>x.toFixed(1)+'%'),
  card(data,'Evaluation volume','Same versions · recorded runs',version,[['runs','Runs'],['pass','Passed','#50bca8']]))
}
export function modelCharts(models){
 const top=models.slice(0,8),label=m=>String(m.name)
 return row(card(top,'Model tokens','Top models by token volume',label,[['input','Input'],['output','Output','#1a9e8c']]),
  card(top,'Cache reads','Same models · reported tokens',label,[['cache','Cached','#b58bec']]))
}
export function sessionCharts(sessions){
 const top=sessions.filter(s=>Number.isFinite(s.total_tokens)).sort((a,b)=>b.total_tokens-a.total_tokens).slice(0,10)
 return card(top,'Tokens per session','Largest recorded sessions',s=>String(s.id),[['total_tokens','Tokens','#50bca8']])
}
export function historyChart(versions){
 const entries=versions.slice().reverse().filter(v=>v.paired>0)
 return card(entries,'Saved comparisons','Paired pass rates · oldest first',v=>v.name+' · '+new Date(v.ts).toLocaleTimeString(),[['baseRate','Baseline'],['candidateRate','Candidate','#1a9e8c']],v=>v.toFixed(1)+'%')
}
