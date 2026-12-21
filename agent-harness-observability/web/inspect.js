import { copyLink, downloadJson } from './workflow-utils.js'
import { analyticsChart, bindAnalytics } from './cult-analytics.js'
import { evidencePanel, bindEvidencePanels } from './evidence-panels.js'
import { $, $$, esc, enc, get, fmtMs, fmtN, fmtCost, icon } from './lib.js'

let release = null
export function disposeInspection() { release?.(); release = null }
const panes = [['network','Network'],['performance','Profile'],['context','Context']]
// Native adaptation of Cult UI Halo Search / Halo Segmented. Motion is omitted.
const segmentedBindings = new WeakSet()
export function bindSegmentedControls(root) {
  $$('.cult-segmented',root).forEach(group=>{
    const sync=()=>$$('button',group).forEach(button=>{const selected=button.classList.contains('on');button.setAttribute('aria-pressed',String(selected));button.dataset.state=selected?'on':'off';button.tabIndex=selected?0:-1})
    sync();if(segmentedBindings.has(group))return;segmentedBindings.add(group)
    group.addEventListener('click',sync)
    group.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return
      const buttons=$$('button:not(:disabled)',group),index=buttons.indexOf(event.target.closest('button'));if(index<0)return
      event.preventDefault();event.stopPropagation()
      const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length
      buttons[next].click()
      const current=group.isConnected?group:root.querySelector(`[data-segment="${group.dataset.segment}"]`)
      if(current)$$('button:not(:disabled)',current)[next]?.focus()
    })
  })
}

const number = value => Number.isFinite(value) ? value : null
const metric = (label,value) => `<div class="inspect-metric uim fill-well"><span class="small faint">${label}</span><b class="mono">${value}</b></div>`
const eventButton = (seq,label=`#${seq}`) => seq == null ? '–' : `<button class="btn ghost" data-inspect-event="${Number(seq)}">${esc(label)}</button>`
const statusLabel = value => ({ok:'OK',completed:'OK',success:'OK',error:'Error',failed:'Error',open:'No response',unknown:'Unknown'}[value]??value??'Recorded')
const cost = row => number(row.costUsd) == null ? '–' : `${fmtCost(row.costUsd)}${row.costEstimated?' est.':''}`
const tokens = row => number(row.tokensIn) == null && number(row.tokensOut) == null ? '–' : `${fmtN(row.tokensIn??0)} / ${fmtN(row.tokensOut??0)}`
const eventPair = row => `${eventButton(row.seq)}${row.endSeq!=null&&row.endSeq!==row.seq?` → ${eventButton(row.endSeq)}`:''}`
const empty = (text='No recorded data') => `<div class="empty small">${text}</div>`
function coverage(data) {
  const notes = data.coverage?.notes ?? []
  return notes.length ? `<details class="inspect-coverage"><summary class="small faint">Coverage</summary><ul class="small faint">${notes.map(note=>`<li>${esc(note)}</li>`).join('')}</ul></details>` : ''
}
function page(data) {
  return `<div class="toolbar"><button class="btn" data-inspect-page="prev" ${data.offset===0?'disabled':''}>Previous</button><span class="mono small">${data.total?data.offset+1:0}–${Math.min(data.offset+data.rows.length,data.total)} / ${fmtN(data.total)}</span><button class="btn" data-inspect-page="next" ${!data.hasMore?'disabled':''}>Next</button>${data.totalRecorded!=null&&data.totalRecorded!==data.total?`<span class="small faint">${fmtN(data.totalRecorded)} recorded</span>`:''}</div>`
}
// Keep the comparison scale local to the rows being shown.
function callPlot(rows,mode){
  const timed=rows.filter(r=>Number.isFinite(r.start)&&Number.isFinite(r.durationMs))
  const start=timed.length?Math.min(...timed.map(r=>r.start)):0
  const scales=[
    ['elapsed','Timeline',r=>Number.isFinite(r.start)?r.durationMs:null,fmtMs],
    ['duration','Duration',r=>r.durationMs,fmtMs],
    ['tokens','Tokens',r=>r.tokensIn==null&&r.tokensOut==null?null:(r.tokensIn??0)+(r.tokensOut??0),fmtN],
    ['cost','Cost',r=>r.costUsd,fmtCost],
    ['cache','Cache reads',r=>r.cacheRead,fmtN]
  ].filter(([, ,get])=>rows.some(r=>Number.isFinite(get(r))))
  if(!scales.length)return {head:'',cell:()=>''}
  const [key,,get,format]=scales.find(([k])=>k===mode)??scales[0]
  const offset=r=>key==='elapsed'?r.start-start:0
  const peak=Math.max(0,...rows.filter(r=>Number.isFinite(get(r))).map(r=>offset(r)+get(r)))
  const pct=v=>peak?100*v/peak:0
  return {
    head:`<th class="call-axis"><select id="call-scale" aria-label="Compare visible calls by">${scales.map(([k,label])=>`<option value="${k}" ${k===key?'selected':''}>${label}</option>`).join('')}</select><span title="Maximum on this page">${format(peak)}</span></th>`,
    cell:r=>{
      const value=get(r)
      if(!Number.isFinite(value))return '<td class="call-axis">–</td>'
      const label=`#${r.seq} · ${key==='elapsed'?'+'+fmtMs(offset(r))+' · ':''}${format(value)}${key==='cost'&&r.costEstimated?' est.':''}`
      return `<td class="call-axis"><button class="call-track" data-inspect-event="${r.seq}" title="${esc(label)}" aria-label="${esc(label)}"><i class="${['error','failed'].includes(r.status)?'failed':r.kind==='model'?'model':''}" style="left:${Math.min(99,pct(offset(r)))}%;width:${pct(value)}%;min-width:${value>0?2:0}px"></i></button></td>`
    }
  }
}
export function networkMarkup(data,view={}) {
  const rows=data.rows??[],axis=callPlot(rows,view.scale)
  const matched=data.matched??data.summary??{}
  const counts=[fmtN(data.total)+(data.total!==data.totalRecorded?' of '+fmtN(data.totalRecorded):'')+' calls',
    matched.errors&&fmtN(matched.errors)+' errors',matched.open&&fmtN(matched.open)+' unanswered',
    matched.unknownTiming&&fmtN(matched.unknownTiming)+' untimed',
    matched.p50!=null&&'P50 '+fmtMs(matched.p50),matched.p95!=null&&'P95 '+fmtMs(matched.p95)].filter(Boolean)
  const latency=rows.length>1?analyticsChart([...rows].sort((a,b)=>a.seq-b.seq).map(r=>({seq:r.seq,label:r.name??r.kind,value:r.durationMs,error:r.status==='error'})),{title:'Call latency',unit:'duration',format:fmtMs,note:'Current page'}):''
  return `<div class="call-counts small">${counts.join(' · ')}</div>${rows.length?`<div class="table-scroll"><table class="t inspect-table"><thead><tr><th>Call</th><th>Status</th>${axis.head}<th class="r">Duration</th><th class="r">Tokens in / out</th><th class="r">Cost</th><th>Event</th></tr></thead>
    <tbody>${rows.map(row=>`<tr data-inspect-seq="${row.seq}" data-inspect-end="${row.endSeq??row.seq}">
      <td><button class="call-name" data-inspect-event="${row.seq}">${esc(row.name??row.model??'Call')}</button>
        <span class="small faint">${esc(row.kind)}</span>${row.endpoint?`<div class="small faint">${esc(row.method??'')} ${esc(row.endpoint)}</div>`:''}</td>
      <td class="${['error','failed'].includes(row.status)?'bad':''}">${esc(statusLabel(row.status))}</td>${axis.cell(row)}
      <td class="r mono" title="${esc(row.timingBasis??'Timing unavailable')}">${fmtMs(row.durationMs)}</td>
      <td class="r mono">${tokens(row)}</td><td class="r mono">${cost(row)}</td><td>${eventPair(row)}</td></tr>`).join('')}</tbody>
    </table></div>`:empty('No calls match')}${data.hasMore||data.offset?page(data):''}${coverage(data)}${latency}`
}

function relatedCalls(run,seq){
  const record=run.recs.find(r=>r.type!=='turn'&&r.events.some(event=>event.seq===seq))
  const base='#/run/'+enc(run.id)+'/'
  const open=(tab,title,id=seq)=>`<a class="btn sm" href="${base}${tab}?sel=${id}">${esc(title)}</a>`
  const links=[]
  if(record?.parent!=null)links.push(open('trajectory','Parent #'+run.recs[record.parent].seq,run.recs[record.parent].seq))
  for(const i of record?.children??[]){
    const child=run.recs[i]
    links.push(open('trajectory','#'+child.seq+' '+(child.name||child.type),child.seq))
  }
  return `<div class="toolbar">${open('trajectory','Trajectory')}${open('debugger','Debugger')}${open('harness','Harness')}
    ${links.length?`<details><summary>Related calls (${links.length})</summary><div class="toolbar">${links.join('')}</div></details>`:''}</div>`
}
export function profileMarkup(data,state={}) {
  const summary=data.summary??{},rows=data.rows??[],timed=rows.filter(row=>number(row.durationMs)!=null)
  const started=number(summary.startedAt)??timed.reduce((min,row)=>Math.min(min,row.start??Infinity),Infinity)
  const ended=number(summary.endedAt)??timed.reduce((max,row)=>Math.max(max,row.end??-Infinity),-Infinity)
  const elapsed=Math.max(1,ended-started),maxDuration=Math.max(1,...timed.map(row=>row.durationMs)),maxCost=Math.max(.000001,...rows.map(row=>Number(row.costUsd)||0))
  const duration=state.scale==='duration',costMode=state.scale==='cost'
  const layout=row=>{
    if(costMode)return {left:0,width:Math.max(0,Math.min(100,(row.costUsd??0)/maxCost*100))}
    if(duration)return {left:0,width:Math.max(0,Math.min(100,(row.durationMs??0)/maxDuration*100))}
    const left=Math.max(0,Math.min(100,((row.start??started)-started)/elapsed*100))
    return {left,width:Math.max(0,Math.min(100-left,(row.durationMs??0)/elapsed*100))}
  }
  const metrics=metric('Recorded elapsed',fmtMs(summary.recordedElapsedMs))+metric('Active union',summary.timedSpans?fmtMs(summary.activeMs):'Not recorded')+metric('Uncovered time',summary.timedSpans?fmtMs(summary.uncoveredMs):'Not recorded')+metric('Concurrent peak',summary.timedSpans?fmtN(summary.maxConcurrency):'Not recorded')+metric('Untimed calls',fmtN(summary.unknownTiming))
  const attribution=summary.attribution??[]
  let subtotal=0
  const spending=analyticsChart([...rows].sort((a,b)=>a.seq-b.seq).filter(r=>Number.isFinite(r.costUsd)).map(r=>({seq:r.seq,label:r.name??r.kind,value:(subtotal+=r.costUsd)})),{title:'Cumulative recorded cost',unit:'USD',tone:'cost',format:v=>'$'+v.toFixed(4),note:'Current page · estimated costs included'})
  return `<div class="inspect-metrics">${metrics}</div>${spending}<div class="toolbar"><div class="seg cult-segmented" data-segment="inspect-scale" role="group" aria-label="Profile scale">${[['elapsed','Timeline'],['duration','Duration'],['cost','Cost']].map(([value,label])=>`<button data-inspect-scale="${value}" class="${(state.scale??'elapsed')===value?'on':''}">${label}</button>`).join('')}</div><span class="small faint">${costMode?'Recorded cost':duration?'Recorded duration':'Recorded spans · overlap can include nested calls'}</span></div>
    ${rows.length?`<div class="inspect-waterfall" role="list" aria-label="Recorded call profile">${rows.map(row=>{const geometry=layout(row),available=costMode?number(row.costUsd)!=null:number(row.durationMs)!=null;return `<div class="inspect-waterfall-row" data-inspect-seq="${row.seq}" data-inspect-end="${row.endSeq??row.seq}" role="listitem"><div class="inspect-waterfall-label">${eventButton(row.seq,row.name??row.model??row.kind)}<span class="small faint">${esc(row.kind)}${row.lane!=null?` · lane ${esc(row.lane)}`:''}</span></div><div class="inspect-waterfall-track">${available?`<button class="inspect-waterfall-span ${['error','failed'].includes(row.status)?'error':''}" data-inspect-event="${row.seq}" style="left:${Math.min(99.5,geometry.left)}%;width:${geometry.width}%" aria-label="${esc(`${row.name??row.kind}: ${costMode?cost(row):fmtMs(row.durationMs)}, event ${row.seq}`)}" title="${esc(`${row.name??row.kind} · ${row.timingBasis??'Recorded'}${row.overlapCount?` · overlaps ${row.overlapCount} calls`:''}`)}"></button>`:'<span class="small faint">Not recorded</span>'}</div><span class="mono small">${costMode?cost(row):fmtMs(row.durationMs)}</span></div>`}).join('')}</div>`:empty('No profiled calls')}${page(data)}
    ${attribution.length?`<details class="inspect-attribution"><summary>By tool and model</summary><div class="table-scroll"><table class="t"><thead><tr><th>Name</th><th class="r">Calls</th><th class="r">Errors</th><th class="r">Summed duration</th><th class="r">Tokens in / out</th><th class="r">Cost</th></tr></thead><tbody>${attribution.slice(0,100).map(row=>`<tr><td class="mono">${esc(row.name??row.kind)}</td><td class="r mono">${fmtN(row.calls)}</td><td class="r mono">${fmtN(row.errors)}</td><td class="r mono">${fmtMs(row.durationMs)}</td><td class="r mono">${tokens(row)}</td><td class="r mono">${cost(row)}</td></tr>`).join('')}</tbody></table></div></details>`:''}${coverage(data)}`
}
export function contextMarkup(data) {
  const summary=data.summary??{},rows=data.rows??[]
  const sizeChart=analyticsChart(rows.map(r=>({seq:r.seq,label:`${r.role??r.kind} · ${r.source}`,value:r.chars})),{title:'Context size by source',unit:'characters',kind:'bar',tone:'context',format:fmtN,note:'Current page'})
  const metrics=metric('Components',fmtN(summary.components))+metric('Characters',fmtN(summary.chars))+metric('Repeated components',fmtN(summary.duplicateComponents))+metric('Truncations recorded',fmtN(summary.recordedTruncations))+metric('Compactions',fmtN(summary.compactions))
  return `<div class="inspect-metrics">${metrics}</div>${sizeChart}<div class="toolbar small faint"><span>Model usage: ${fmtN(summary.inputTokens)} input · ${fmtN(summary.outputTokens)} output tokens</span></div>${rows.length?`<div class="table-scroll"><table class="t inspect-table"><thead><tr><th>Source</th><th>Role</th><th class="r">Characters</th><th class="r">Tokens</th><th>Reuse</th><th>Event</th></tr></thead><tbody>${rows.map(row=>`<tr data-inspect-seq="${row.seq}"><td><details><summary>${esc(row.source??row.kind)}${row.path?` <span class="mono small faint">${esc(row.path)}</span>`:''}</summary><pre class="code inspect-preview">${esc(row.preview??'')}</pre></details>${row.recordedTruncation===true?'<span class="small bad">Truncated</span>':''}</td><td>${esc(row.role??'–')}</td><td class="r mono">${fmtN(row.chars)}</td><td class="r mono">${number(row.tokens)==null?'–':fmtN(row.tokens)}</td><td>${row.duplicateOf?eventButton(row.duplicateOf.seq,`Same as #${row.duplicateOf.seq}`):row.duplicateCount>1?`${fmtN(row.duplicateCount)} copies`:'–'}</td><td>${eventButton(row.seq)}</td></tr>`).join('')}</tbody></table></div>`:empty('No context components match')}${page(data)}${coverage(data)}`
}
export async function renderInspection(el,run,{onSelect}={}) {
  disposeInspection()
  let alive=true,request=0,timer=null,lastData=null
  const state=run.inspection??={pane:'network',network:{},performance:{scale:'elapsed'},context:{}}
  const query=new URLSearchParams(location.hash.split('?')[1]??'')
  if(run.inspectionLink!==location.hash&&query.has('iv')){
    state.pane=panes.find(([key])=>key===query.get('iv'))?.[0]??'network';const target=state[state.pane]??={}
    for(const key of ['q','kind','status','sort','scale'])if(query.has('i_'+key))target[key]=query.get('i_'+key)
    target.offset=Math.max(0,Number(query.get('i_offset'))||0);target.duplicates=query.get('i_duplicates')==='1'
  }
  if(!panes.some(([key])=>key===state.pane))state.pane='network'
  const pane=state.pane,view=state[pane]??={},isContext=pane==='context'
  const sortOptions=[['order','Order'],['duration','Duration'],['cost','Cost']]
  el.innerHTML=`<section class="inspection uim fill-panel stroke-lit"><div class="toolbar"><div class="seg cult-segmented" data-segment="inspect-pane" role="group" aria-label="Inspection view">${panes.map(([key,label])=>`<button data-inspect-pane="${key}" class="${pane===key?'on':''}" aria-pressed="${pane===key}">${label}</button>`).join('')}</div><span class="spacer"></span><button class="btn" id="inspect-focus" aria-pressed="${!!state.focus}">${state.focus?'Show header':'Focus'}</button><button class="btn" id="inspect-link">Copy link</button><button class="btn" id="inspect-export" disabled>Export page</button><button class="btn" id="inspect-refresh">Refresh</button></div><div class="toolbar"><label class="search cult-search">${icon('search')}<input class="cult-input" id="inspect-query" aria-label="Search ${pane}" placeholder="Search" value="${esc(view.q??'')}" autocomplete="off"><button type="button" id="inspect-clear" aria-label="Clear search" ${!view.q?'hidden':''}>${icon('x')}</button></label>${!isContext?`<select class="field compact" id="inspect-kind" aria-label="Call kind">${[['all','All calls'],['model','Model'],['tool','Tool'],['mcp','MCP'],['http','HTTP']].map(([value,label])=>`<option value="${value}" ${(view.kind??'all')===value?'selected':''}>${label}</option>`).join('')}</select><select class="field compact" id="inspect-status" aria-label="Call status">${[['all','Any status'],['error','Errors'],['open','No response'],['ok','OK']].map(([value,label])=>`<option value="${value}" ${(view.status??'all')===value?'selected':''}>${label}</option>`).join('')}</select><select class="field compact" id="inspect-sort" aria-label="Sort calls">${sortOptions.map(([value,label])=>`<option value="${value}" ${(view.sort??'order')===value?'selected':''}>${label}</option>`).join('')}</select>`:`<label class="small"><input type="checkbox" id="inspect-duplicates" ${view.duplicates?'checked':''}> Repeated only</label>`}<select class="field compact" aria-label="Investigate" id="inspect-preset"><option value="">Investigate…</option><option value="errors">Failed calls</option><option value="slow">Slowest calls</option><option value="cost">Highest cost</option><option value="duplicates">Repeated context</option></select></div><section id="inspect-payload" hidden></section><div id="inspect-body" aria-live="polite"></div></section>`
  const body=$('#inspect-body',el)
  const focus=$('#inspect-focus',el)
  el.classList.toggle('focus-calls',!!state.focus)
  focus.onclick=()=>{
    state.focus=!state.focus
    el.classList.toggle('focus-calls',state.focus)
    focus.setAttribute('aria-pressed',String(state.focus))
    focus.textContent=state.focus?'Show header':'Focus'
  }
  const selected=()=>$$('[data-inspect-seq]',el).forEach(row=>row.classList.toggle('sel',run.sel!=null&&(Number(row.dataset.inspectSeq)===run.sel||Number(row.dataset.inspectEnd)===run.sel)))
  const draw=data=>{lastData=data;$('#inspect-export',el).disabled=false;body.innerHTML=pane==='network'?networkMarkup(data,view):pane==='performance'?profileMarkup(data,view):contextMarkup(data);bindSegmentedControls(body);bindAnalytics(body);selected()}
  const syncLink=()=>{
    const query=new URLSearchParams(location.hash.split('?')[1]??'');query.set('iv',pane)
    for(const key of ['q','kind','status','sort','scale','offset','duplicates']){const value=view[key];if(value!=null&&value!==''&&value!==false)query.set('i_'+key,value===true?'1':String(value));else query.delete('i_'+key)}
    run.inspectionLink=location.hash.split('?')[0]+'?'+query;history.replaceState(null,'',run.inspectionLink)
  }
  $('#inspect-link',el).onclick=()=>{syncLink();copyLink()}
  const load=async()=>{
    syncLink()
    payload.hidden=true;payloadRequest++;lastData=null;$('#inspect-export',el).disabled=true
    clearTimeout(timer);timer=null
    const token=++request
    const query=new URLSearchParams({view:pane,offset:String(view.offset??0),limit:'100'})
    for(const key of ['q','kind','status','sort'])if(view[key])query.set(key,view[key])
    if(view.duplicates)query.set('duplicates','1')
    body.innerHTML='<div class="empty small">Loading…</div>'
    try{const data=await get(`/api/threads/${enc(run.id)}/inspection?${query}`);if(alive&&token===request&&el.isConnected)draw(data)}catch(error){if(alive&&token===request)body.innerHTML=`<div class="empty small">${esc(error.message)} <button class="btn" data-inspect-retry>Retry</button></div>`}
  }
  const choose=e=>{if(e.detail?.threadId===run.id)selected()}
  addEventListener('aho:select-event',choose)
  release=()=>{el.classList.remove('focus-calls');alive=false;clearTimeout(timer);removeEventListener('aho:select-event',choose)}
  $$('[data-inspect-pane]',el).forEach(button=>button.onclick=()=>{run.inspectionLink=location.hash;state.pane=button.dataset.inspectPane;renderInspection(el,run,{onSelect})})
  $('#inspect-preset',el).onchange=e=>{
    const target=e.target.value, next=target==='duplicates'?'context':target==='errors'?'network':'performance'
    state.pane=next;state[next]=target==='duplicates'?{duplicates:true}:target==='errors'?{status:'error'}:target==='slow'?{sort:'duration',scale:'duration'}:{sort:'cost',scale:'cost'}
    run.inspectionLink=location.hash;renderInspection(el,run,{onSelect})
  }
  $('#inspect-refresh',el).onclick=load
  $('#inspect-export',el).onclick=()=>{
    if(!lastData)return
    const blob=new Blob([JSON.stringify({threadId:run.id,view:pane,filters:view,...lastData},null,2)],{type:'application/json'})
    const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`inspection-${pane}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  const payload=$('#inspect-payload',el)
  let payloadRequest=0
  const inspectPayload=async (seq,reveal=false)=>{
    const token=++payloadRequest,row=lastData?.rows.find(r=>r.seq===seq||r.endSeq===seq)
    onSelect?.(seq)
    if(!row)return
    payload.hidden=false;payload.innerHTML='<div class="empty small">Loading payload…</div>'
    try {
      const seqs=[row.seq,row.endSeq].filter(x=>x!=null)
      const result=await get(`/api/threads/${enc(run.id)}/events?seqs=${seqs.join(',')}`)
      if(!alive||token!==payloadRequest)return
      const events=Array.isArray(result)?result:result.events??[]
      payload.innerHTML=`<div class="toolbar"><strong>${esc(row.name??row.source??'Recorded payload')}</strong><span class="spacer"></span><button class="btn" data-payload-export>Export evidence</button><button class="btn" data-payload-close>Close</button></div>${relatedCalls(run,seq)}${events.map(event=>evidencePanel(JSON.stringify(event.data??event,null,2),{label:`#${event.seq} · ${event.kind}`})).join('')}`
      payload.querySelector('[data-payload-export]').onclick=()=>downloadJson('investigation-evidence.json',{threadId:run.id,link:location.href,view:pane,filters:{...view},call:row,events})
      bindEvidencePanels(payload)
      if(reveal)payload.scrollIntoView({block:'start'})
      payload.querySelector('[data-payload-close]').onclick=()=>{payload.hidden=true;payloadRequest++;body.querySelector('.sel .call-name')?.focus()}
    } catch(error){if(alive&&token===payloadRequest)payload.textContent=error.message}
  }
  $('#inspect-query',el).oninput=e=>{request++;view.q=e.target.value;$('#inspect-clear',el).hidden=!view.q;view.offset=0;clearTimeout(timer);timer=setTimeout(load,180)}
  $('#inspect-clear',el).onclick=()=>{const input=$('#inspect-query',el);input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus()}
  for(const key of ['kind','status','sort']){const control=$(`#inspect-${key}`,el);if(control)control.onchange=e=>{view[key]=e.target.value;view.offset=0;load()}}
  const repeated=$('#inspect-duplicates',el);if(repeated)repeated.onchange=()=>{view.duplicates=repeated.checked;view.offset=0;load()}
  body.onchange=e=>{
    if(e.target.id!=='call-scale'||!lastData)return
    view.scale=e.target.value
    syncLink()
    draw(lastData)
    $('#call-scale',body)?.focus({preventScroll:true})
  }
  body.onclick=e=>{
    const target=e.target.closest('[data-inspect-event]');if(target){inspectPayload(Number(target.dataset.inspectEvent),true);return}
    const next=e.target.closest('[data-inspect-page]');if(next){view.offset=Math.max(0,(view.offset??0)+(next.dataset.inspectPage==='next'?100:-100));load();return}
    const scale=e.target.closest('[data-inspect-scale]');if(scale){view.scale=scale.dataset.inspectScale;syncLink();if(lastData)draw(lastData);return}
    if(e.target.closest('[data-inspect-retry]'))load()
  }
  bindSegmentedControls(el)
  await load()
  if(run.sel!=null&&lastData?.rows.some(r=>r.seq===run.sel||r.endSeq===run.sel))await inspectPayload(run.sel)
}
