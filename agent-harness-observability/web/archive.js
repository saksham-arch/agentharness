import {trialCharts} from './signal-charts.js'
import {modelCharts, sessionCharts, historyChart, activityCharts, toolCharts, resourceCharts, evaluationCharts} from './archive-charts.js'
import { $, esc, enc, fmtN, fmtMs, icon, get, S, toast, tuff, pill, api, currentTheme } from './lib.js'
import {downloadJson} from './workflow-utils.js'
import {formatMoney,moneyFromMicrodollars} from './vendor/companions/money.js'
import {stepSearchMatch,resolveSearchMatch} from './vendor/companions/navigation.js'

const cash=n=>esc(formatMoney(moneyFromMicrodollars(Math.round(n*1e6))))
const safe=v=>esc(String(v??'—'))
function localArchive(id){
 const raw=id.slice(3),i=raw.indexOf(':')
 const file=i===-1?enc(raw):enc(raw.slice(0,i))+'/'+enc(raw.slice(i+1))
 return '<a class="btn" href="http://127.0.0.1:8080/sessions/'+file+'" target="_blank" rel="noreferrer">Local original ↗</a>'
}
const link=(id,seq)=>'#/run/'+enc(id)+'/trajectory'+(seq==null?'':'?sel='+enc(seq))
const options=(values,current)=>values.map(([v,t])=>`<option value="${safe(v)}" ${v===current?'selected':''}>${safe(t)}</option>`).join('')
const panel=(title,body)=>`<section class="card deck"><h2>${safe(title)}</h2>${body}</section>`
const tabs=(items,value,onChange)=>tuff('Segmented',{label:'View',defaultValue:value,size:'sm',options:items.map(([value,label])=>({value,label})),onValueChange:onChange})
const head=(title,sub)=>`<header class="page-toolbar uim fill-panel stroke-lit"><div class="bar-l"><h1>${title}</h1><span class="crumb">${sub}</span></div></header>`
const strip=items=>`<div class="readouts">${items.map(([k,v])=>`<div><small>${k}</small><b>${v}</b></div>`).join('')}</div>`
function table(cols,rows){
 if(!rows.length)return '<p class="sub">No matching evidence recorded.</p>'
 return `<div class="ledger"><table class="t"><thead><tr>${cols.map(x=>'<th>'+safe(x)+'</th>').join('')}</tr></thead><tbody>${rows.map(row=>'<tr>'+row.map(x=>'<td>'+x+'</td>').join('')+'</tr>').join('')}</tbody></table></div>`
}
let generation=0
const tools=`<details class="card deck"><summary>Connection settings and file formats</summary>
<p>Use Sources to import a reviewed JSON file. Imports copy its contents into this workspace. Keep private sessions local and check redaction settings first.</p>
<div class="connect-row"><b>AgentsView</b><span>Export a selected session from the local daemon with <a download href="/bridges/agentsview.mjs">the bridge</a>. Search with <code>node agentsview.mjs --search phrase</code>, then run <code>node agentsview.mjs SESSION_ID</code>. <a href="http://127.0.0.1:8080" target="_blank" rel="noreferrer">Open local archive</a>. Native search, memory, sync and additional agent parsers stay in the <a href="https://github.com/kenn-io/agentsview" target="_blank" rel="noopener">companion</a>.</span></div>
<div class="connect-row"><b>AgentSight</b><span>Import a v1 report from <code>agentsight report export -o snapshot.json</code>. Live kernel data requires a separate Linux collector. <a href="/vendor/companions/sample-snapshot.json" download>Example snapshot</a></span></div>
<div class="connect-row"><b>Opik</b><span>Use <a href="#/studio">Experiments</a> to score responses or prepare a job for the external SDK.</span></div></details>`
export async function renderArchive(route){
 const root=$('#center'), ticket=++generation
 root.innerHTML=`<div class="page wide instruments">${head(...({archive:['Sessions','Search recorded messages, tool calls and edits across the workspace'],profile:['Profiler','Tool timings, process activity and system evidence'],studio:['Experiments','Build cases, compare answers and inspect regressions']})[route.page])}<div id="desk"></div></div>`
 const desk=$('#desk')
 const valid=()=>ticket===generation&&desk.isConnected
 if(route.page==='archive')return search(desk,route.query,valid)
 if(route.page==='profile')return profile(desk,route.id,valid)
 return studio(desk,valid,route.query)
}
async function search(desk,q,valid){
 let offset=0,focus=null,version=0,mode=q.mode||'sessions'
 const unique=k=>[...new Set(S.fleet.threads.map(r=>r[k]).filter(Boolean))].sort().map(v=>[v,v])
 desk.innerHTML=` <div class="instrument-bar archive-nav">${tabs([['sessions','Sessions'],['edits','Recent edits'],['usage','Activity & cost'],['tools','Tool health'],['queue','Review queue']],mode,v=>{mode=v;refresh()})}<span class="sub">UTC · all environments</span></div><form class="archive-form" id="lookup"><div class="search-row"><label class="search wide">${icon('search')}<input name="q" aria-label="Search session content" placeholder="Words, &quot;exact phrase&quot; or -exclude" value="${safe(q.q||'')}"></label>
 <button class="btn primary">Search</button><button type="button" class="btn" id="clear-search">Clear</button><button type="button" class="btn" id="save-search">Save search</button><select class="field" aria-label="Saved searches" id="saved"><option value="">Saved searches</option></select></div>
 <details ${['project','source','from','to','failed','role','tool'].some(k=>q[k])?'open':''}><summary>Filters</summary><div class="instrument-bar"><select class="field" aria-label="Project" name="project">${options([['','All projects'],...unique('project')],q.project)}</select>
 <select class="field" aria-label="Source" name="source">${options([['','All sources'],...unique('source')],q.source)}</select>
 <select class="field" aria-label="Event type" name="role">${options([['','Any event'],['message.user','User'],['message.assistant','Assistant'],['tool.call','Tool input'],['tool.result','Tool output']],q.role)}</select>
 <label>From <input class="field" name="from" type="date" value="${safe(q.from||'')}"></label><label>To <input class="field" name="to" type="date" value="${safe(q.to||'')}"></label><label><input type="checkbox" name="failed" value="1" ${q.failed==='1'?'checked':''}> Failures</label>
 <input type="hidden" name="tool" value="${safe(q.tool||'')}"><span id="tool-tag"></span></div></details></form>
<div id="matches" aria-live="polite"></div>${tools}`
 const form=$('#lookup'),out=$('#matches')
 const saveKey='aho-search:'+S.recentWorkspace+':'+S.me?.actor?.id
 let saved=[]
 try{saved=JSON.parse(localStorage.getItem(saveKey)||'[]')}catch{}
 function menu(){
   $('#saved').innerHTML=options([['','Saved searches'],...saved.map((x,i)=>[String(i),x.name]),...(saved.length?[['clear','Clear saved searches']]:[])])
 }
 menu()
 $('#save-search').onclick=()=>{
   const name=prompt('Save on this browser as',form.elements.q.value||mode)
   if(!name?.trim())return
   const params=new URLSearchParams(new FormData(form));params.set('mode',mode)
   saved=[{name:name.trim(),query:String(params)},...saved.filter(x=>x.name!==name.trim())].slice(0,30)
   localStorage.setItem(saveKey,JSON.stringify(saved));menu();toast('Search saved on this device')
 }
 $('#saved').onchange=e=>{
   const val=e.target.value
   if(val==='clear'){if(confirm('Remove saved searches for this workspace from this browser?')){saved=[];localStorage.removeItem(saveKey)}menu()}
   else if(val)location.hash='#/archive?'+saved[Number(val)].query
 }
 async function refresh(page=0){
   offset=page
   const req=++version
   form.hidden=mode==='queue'
   form.elements.role.disabled=mode==='edits'||!!form.elements.tool.value
   $('#tool-tag').innerHTML=form.elements.tool.value?pill(form.elements.tool.value):''
   const params=new URLSearchParams(new FormData(form))
   params.set('mode',mode)
   for(const [k,v] of [...params])if(!v)params.delete(k)
   history.replaceState(null,'','#/archive?'+params)
   if(mode==='queue'){
     out.innerHTML=''
     try{await review(out,()=>valid()&&req===version,q.pick)}catch(e){out.textContent=e.message}
     return
   }
   params.set('offset',offset)
   out.innerHTML='<p>Searching recorded sessions…</p>'
   let r
   try{r=await get('/api/archive?'+params)}catch(e){if(req===version)out.textContent=e.message;return}
   if(!valid()||req!==version)return
   const stats=strip([['Sessions',fmtN(r.runs)],['Messages',fmtN(r.messages)],['Tokens',fmtN(r.tokens)],['Est. cost',cash(r.cost)]])
   if(!r.total){out.innerHTML=stats+panel('No matches','Try a different phrase or <a href="#/sources">import a session</a>.');return}
   if(mode==='usage')return usage(out,r,form,refresh,stats)
   if(mode==='tools')return toolStats(out,r,stats,form)
   const ordered=r.matches.map((m,ordinal)=>({...m,ordinal,blockKey:m.id,occurrence:m.seq}))
   focus=resolveSearchMatch(ordered,null,null,false)
   out.innerHTML=stats+`<div class="instrument-bar"><b>${offset+1}–${offset+r.matches.length} of ${fmtN(r.total)}</b><span class="sub">↑ ↓ select · Enter opens the trace</span><button class="btn sm" id="previous" ${offset?'':'disabled'}>Previous</button><button class="btn sm" id="more" ${offset+150>=r.total?'disabled':''}>Next</button><button class="btn sm" id="save-page">Export matches</button></div>
   <div class="folio"><div class="index-list" aria-label="Matching sessions">${ordered.map(m=>`<button data-result="${m.ordinal}"><span>${safe(m.title)}</span><small>${safe(m.project)} · ${safe(m.kind)} · ${m.date}</small></button>`).join('')}</div><div class="index-detail" id="excerpt"></div></div>`
   const rows=[...out.querySelectorAll('[data-result]')]
   function select(m,move){
     focus=m
     rows.forEach((b,i)=>{b.setAttribute('aria-pressed',String(i===m.ordinal));b.tabIndex=i===m.ordinal?0:-1})
     if(move)rows[m.ordinal].focus()
     $('#excerpt').innerHTML=`<div class="instrument-bar">${pill(m.agent)} <code>${safe(m.date)}</code></div><h2>${safe(m.title)}</h2><p class="sub">${safe(m.source)} · ${safe(m.project)} ${m.branch?' / '+safe(m.branch):''}</p>
     <pre>${safe(m.excerpt)}</pre><div class="instrument-bar"><a class="btn primary" href="${link(m.id,m.seq)}">Open ${m.seq==null?'trace':'event #'+safe(m.seq)}</a><a class="btn" href="#/profile/${enc(m.id)}">Profile</a><a class="btn" href="#/run/${enc(m.id)}/system">System</a><button class="btn" id="add-review">Review</button><a class="btn" href="#/studio?session=${enc(m.id)}">Test</a>${m.source==='agentsview'&&m.id.startsWith('av:')?localArchive(m.id):''}</div>
     <div class="num-line">${fmtN(m.stats.toolCalls)} calls · ${fmtN(m.stats.toolErrors)} errors · ${fmtMs(m.stats.durationMs)} · ${cash(m.stats.costUsd)}</div>`
     $('#add-review').onclick=async()=>{
       try{await queue({ids:[m.id]});if(valid())location.hash='#/archive?mode=queue&pick='+enc(m.id)}catch(e){toast(e.message,'err')}
     }
   }
   rows.forEach((b,i)=>{b.onclick=()=>select(ordered[i]);b.onkeydown=e=>{
     if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();select(stepSearchMatch(ordered,focus,e.key==='ArrowDown'?1:-1),true)}
     if(e.key==='Enter'){e.preventDefault();location.hash=link(focus.id,focus.seq)}
   }})
   select(focus)
   $('#more').onclick=()=>refresh(offset+150)
   $('#previous').onclick=()=>refresh(Math.max(0,offset-150))
   $('#save-page').onclick=()=>downloadJson('sessions.json',r)
 }
 form.onsubmit=e=>{e.preventDefault();refresh()}
 form.onchange=e=>{if(e.target.name&&e.target.name!=='q')refresh()}
 $('#clear-search').onclick=()=>{for(const el of form.elements)if(el.name){if(el.type==='checkbox')el.checked=false;else el.value=''}refresh()}
 await refresh()
}

let releaseFrame=()=>{}
function renderNative(el,snapshot){
 releaseFrame()
 const frame=document.createElement('iframe')
 frame.title='Recorded sessions'
 const post=e=>{
   if(e.source===frame.contentWindow&&e.origin===location.origin&&e.data?.type==='sight-ready'){
     frame.contentWindow.postMessage({snapshot},location.origin)
     releaseFrame()
   }
 }
 releaseFrame=()=>window.removeEventListener('message',post)
 window.addEventListener('message',post)
 frame.src='/vendor/companions/sight.html?theme='+currentTheme()
 el.replaceChildren(frame)
}
function snapshotFor(p){
 return {schema_version:1,generated_at:p.generated,summary:p.summary,process_nodes:p.processes,audit_events:p.audit,network_targets:p.targets,sessions:p.sessions,sandboxes:p.sandboxes,resource_samples:p.samples,token_summary:p.models,
 tool_calls:p.nativeCalls||p.calls.map(c=>({tool_name:c.tool,session_id:c.session,related_pid:c.pid,timestamp_ms:c.ts,start_timestamp_ms:c.ts,duration_ms:c.ms,status:c.status,input:c.args,output:c.output}))}
}
function fromSnapshot(d){
 return {generated:d.generated_at,summary:d.summary,processes:d.process_nodes||[],audit:d.audit_events||[],targets:d.network_targets||[],sessions:d.sessions||[],sandboxes:d.sandboxes||[],samples:d.resource_samples||[],models:d.token_summary||[],files:[],lessons:[],
   calls:(d.tool_calls||[]).map(c=>({tool:c.tool_name,ms:c.duration_ms,status:c.status,pid:c.related_pid,args:JSON.stringify(c.input),output:JSON.stringify(c.output)}))}
}
async function profile(desk,id,valid,local=null){
 const rows=S.fleet.threads
 const capture=rows.find(t=>t.source==='agentsight')
 const key=local?'_local':id||capture?.id||'_example'
 let sample=!!local||key==='_example', snapshot=local?.data
 if(sample&&!local)snapshot=await get('/vendor/companions/sample-snapshot.json')
 const p=sample?fromSnapshot(snapshot):await get('/api/profile/'+enc(key))
 if(!valid())return
 let tab=p.summary?'scope':'tools'
 const sets=p.summary?[['scope','Instruments'],['process','Processes'],['network','Network'],['audit','Events'],['tools','Tools'],['native','Session explorer']]:[['tools','Tools'],['files','Files & checks']]
 if(local)sets.splice(sets.findIndex(([k])=>k==='native'),1)
 desk.innerHTML=`<div class="instrument-bar"><select id="capture" aria-label="Run or capture" class="field">${options([...(local?[['_local',local.name]]:[]),['_example','Example capture · three sessions'],...rows.map(t=>[t.id,t.title+' · '+t.id])],key)}</select>
 ${local?pill('Local file · private','neutral'):sample?pill('Example data','warning'):`<a href="${link(key)}" class="btn sm">Open trace</a><a class="btn sm" href="#/studio?session=${enc(key)}">Test</a>`}
 <button class="btn sm" id="open-profile" title="Read a v1 JSON capture in this tab without uploading it">Open local capture</button><input hidden type="file" accept=".json" id="local-capture">
 <button class="btn sm" id="profile-save">Save profile</button></div>
 <div class="instrument-bar">${tabs(sets,tab,v=>{tab=v;draw()})}</div><div id="scope-display"></div>${tools}`
 $('#capture').onchange=e=>{
   const next='#/profile/'+enc(e.target.value)
   if(next===location.hash)profile(desk,e.target.value,valid)
   else location.hash=next
 }
 $('#open-profile').onclick=()=>$('#local-capture').click()
 $('#local-capture').onchange=async e=>{
   const file=e.target.files[0]; e.target.value=''
   if(!file)return
   try{
    if(file.size>12000000)throw Error('Choose a capture under 12 MB.')
    const data=JSON.parse(await file.text())
    const arrays=['process_nodes','sessions','network_targets','sandboxes','tool_calls','resource_samples','audit_events','token_summary']
    if(data?.schema_version!==1||!data.summary||typeof data.summary!=='object'||Array.isArray(data.summary)||
       ![data.process_nodes,data.audit_events].some(Array.isArray)||
       arrays.some(k=>data[k]!=null&&(!Array.isArray(data[k])||data[k].length>50000||data[k].some(x=>!x||typeof x!=='object'||Array.isArray(x)))))
       throw Error('Choose a v1 system capture with process or audit records.')
    if(valid())await profile(desk,id,valid,{data,name:file.name})
   }catch(err){if(valid())toast(err.message,'err')}
 }
 $('#profile-save').onclick=()=>downloadJson('profile.json',snapshot??(p.summary?snapshotFor(p):p))
 const area=$('#scope-display')
 const ms=n=>n==null?'—':fmtMs(n)
 const max=(a,f)=>a.reduce((v,x)=>x[f]==null?v:Math.max(v??0,Number(x[f])),null)
 const rowsFor=(a,keys)=>table(keys.map(k=>k.replaceAll('_',' ')),a.map(r=>keys.map(k=>safe(typeof r[k]==='object'&&r[k]?JSON.stringify(r[k]):r[k]))))
 function draw(){
   if(tab==='native'){renderNative(area,snapshot||snapshotFor(p));return}
   if(tab==='scope'){
    const cpu=max(p.samples,'cpu_percent'),mem=max(p.samples,'rss_mb')
    const traces=[['cpu_percent','CPU','%',cpu],['rss_mb','Resident memory',' MB',mem]]
    const pids=[...new Set(p.samples.map(x=>x.pid))]
    area.innerHTML=strip([['Processes',p.processes.length],['Model calls',safe(p.summary.llm_calls)],['Tool calls',p.calls.length],['Destinations',p.targets.length]])+
    `<div class="oscilloscope"><div class="scope-cap"><b>Resource monitor</b><select aria-label="Process samples" id="scope-pid">${options([['','All processes'],...pids.map(id=>[id,p.samples.find(x=>x.pid===id).comm+' · '+id])])}</select><span id="sample-count">${p.samples.length} samples · peak per process</span></div>
    ${traces.map(([k,label,u,peak])=>`<div class="traceband"><div><small>${label}</small><b>${peak==null?'—':peak.toFixed(1)+u}</b></div><div class="traceplot">${p.samples.slice(-240).map((x,i)=>`<button data-sample="${i}" title="PID ${safe(x.pid)} · ${safe(x[k])}${u}" aria-label="${label} sample ${i+1}" style="--v:${Math.min(100,Math.max(1,(Number(x[k])||0)/(peak||1)*100))}%"></button>`).join('')||'No recorded samples'}</div></div>`).join('')}
    <div class="scope-cap"><span id="sample-label">Inspect a bar for the time, process and value</span><span>Last 240 samples</span></div></div>`+
    '<div id="sample-plots">'+resourceCharts(p.samples)+'</div>'+
    panel('Token ledger · recorded groups',rowsFor(p.models,['group','calls','input_tokens','output_tokens','cache_read_tokens','total_tokens']))+
    sessionCharts(p.sessions)+panel('Session records',rowsFor(p.sessions,['id','agent_type','status','model','total_tokens']))
    $('#scope-pid').onchange=e=>{
      const pid=e.target.value, subset=p.samples.slice(-240).filter(s=>!pid||String(s.pid)===pid)
      $('#sample-plots').innerHTML=resourceCharts(subset)
      $('#sample-count').textContent=subset.length+' visible samples · peak'
      $('#sample-label').textContent='Inspect a bar for the time, process and value'
      area.querySelectorAll('.traceband').forEach((band,i)=>{
        const [k,label,u]=traces[i],peak=max(subset,k)
        band.querySelector('b').textContent=peak==null?'—':peak.toFixed(1)+u
        band.querySelectorAll('[data-sample]').forEach(b=>{
          const s=p.samples.slice(-240)[+b.dataset.sample]
          b.hidden=!!pid&&String(s.pid)!==pid
          b.style.setProperty('--v',Math.max(1,(Number(s[k])||0)/(peak||1)*100)+'%')
        })
      })
    }
    area.querySelectorAll('[data-sample]').forEach(b=>b.onfocus=b.onmouseover=b.onclick=()=>{
      const s=p.samples.slice(-240)[+b.dataset.sample]
      $('#sample-label').textContent=[new Date(s.timestamp_ms).toLocaleString(),s.comm,'PID '+s.pid,s.cpu_percent+'% CPU',s.rss_mb+' MB'].join(' · ')
    })
   }else if(tab==='process'){
    area.innerHTML=panel('Process lineage',rowsFor(p.processes,['comm','pid','ppid','root_pid','status','exit_code','command','cwd']))+
      panel('Sandbox identities',rowsFor(p.sandboxes,['name','runtime','image','id']))+panel('Resource samples',rowsFor(p.samples,['timestamp_ms','comm','pid','cpu_percent','rss_mb']))
   }else if(tab==='network'){
    area.innerHTML=panel('Observed destinations',rowsFor(p.targets,['host','path','comm','pid','count','error_count','sandbox_id']))
   }else if(tab==='audit'){
    area.innerHTML=panel('Observation log · '+p.audit.length+' of '+(p.summary.audit_events??p.audit.length),'<input class="field" id="audit-filter" placeholder="Filter recorded events" aria-label="Filter events"><div id="filtered"></div>')
    const filter=$('#audit-filter')
    filter.oninput=()=>$('#filtered').innerHTML=rowsFor(p.audit.filter(e=>JSON.stringify(e).toLowerCase().includes(filter.value.toLowerCase())),['timestamp_ms','audit_type','comm','pid','action','target','status','summary'])
    filter.oninput()
   }else if(tab==='files'){
    area.innerHTML=panel('Recorded file activity',table(['File','Reads','Changes','Subsequent check'],p.files.map(f=>[`<a href="${link(key,f.lastWriteSeq??f.seqs[0])}">${safe(f.path)}</a>`,f.reads,f.writes,f.writes?(f.validatedAfterWrite?'Passed':'Unverified'):'—'])))+panel('Lessons',p.lessons.map(l=>`<p>${safe(l.title)}</p>`).join('')||'No lessons for this run.')
   }else{
    const longest=max(p.calls,'ms')||1
    area.innerHTML=strip([['Tool calls',p.calls.length],['First error',p.first!=null?'#'+safe(p.first):'—'],['Repeated after error',p.retries??'—'],['Retry time',p.retries?ms(p.retryMs):'—']])+
      panel('Tool timings',table(['Action','Elapsed','Duration','Result','Arguments and response'],p.calls.map(c=>[sample?safe(c.tool):`<a href="${link(key,c.result??c.seq)}">${safe(c.tool)}</a>`,`<meter min="0" max="${longest}" value="${Number(c.ms)||0}"></meter>`,ms(c.ms),pill(c.retry?'Retry · '+c.status:c.status||'Unknown',c.status==='error'?'negative':'neutral'),`<details><summary>Inspect</summary><pre>${safe(c.args)}\n${safe(c.output)}</pre></details>`])))
   }
 }
 draw()
}


async function studio(desk,valid,query){
 const suites=await get('/api/evals')
 const sessions=S.fleet.threads,runs=sessions.filter(t=>t.source==='opik')
 if(S.fleet.sharedDemo){
   const history=[.55,.7,.65,.8,.85,.75,.95,.9].map((score,i)=>({score,cost:[.12,.15,.09,.11,.16,.08,.13,.1][i]}))
   runs.push({id:'example-01',title:'Example · Delivery policy',example:{history,initial_score:.55,score:.95,llm_calls:160,llm_cost_total:.94,metric_name:'Exact match',initial_prompt:'Answer delivery questions.',prompt:'Check the delivery policy. Answer Yes or No. If the address is missing, answer No.',details:{synthetic:true,cases:20}}})
 }
 const methods=['MetaPromptOptimizer','GepaOptimizer','EvolutionaryOptimizer','HierarchicalReflectiveOptimizer','FewShotBayesianOptimizer']
 const candidates=suites.flatMap(s=>s.versions.map(v=>({...v,suite:s.suite}))).sort((a,b)=>b.pass/b.runs-a.pass/a.runs)
 const key='aho-experiments:'+S.recentWorkspace+':'+S.me?.actor?.id
 const demo=()=>({name:'Returns policy',metric:'exact',a:'Answer the question briefly.',b:'Classify each request. Reply with only Yes or No.',sample:true,rows:[
 {input:'Is day 12 within a 30-day return window?',expected:'Yes',a:'Yes, it is.',b:'Yes'},
 {input:'Can an order ship without an address?',expected:'No',a:'No',b:'No'},
 {input:'Does a refund require a valid order?',expected:'Yes',a:'Yes',b:'No'},
 {input:'Can a cancelled order be dispatched?',expected:'No',a:'No.',b:'No'},
 {input:'Is day 31 past the 30-day deadline?',expected:'Yes',a:'Yes',b:'Yes'}]})
 const blank=()=>({input:'',expected:'',a:'',b:''})
 let state={draft:demo(),versions:[]}
 try{state=JSON.parse(sessionStorage.getItem(key))||state}catch{}
 let d=state.draft,filter='all',undo=[],job=null
 const persist=()=>{try{sessionStorage.setItem(key,JSON.stringify(state))}catch{toast('Tab storage is full. Export your cases before leaving.','err')}}
 const remember=()=>{undo.push(structuredClone(d));if(undo.length>20)undo.shift()}
 const change=(fn)=>{remember();fn();d.sample=false;filter='all';persist();draw()}
 const pair=async id=>{
  const p=await get('/api/reviews/'+enc(id))
  return {input:p.input,expected:'',a:p.output,b:'',id,seq:p.seq}
 }
 function merge(rows){
   if(!rows.length){toast('No reviewed cases with reference answers yet.','err');return}
   if(d.sample||d.rows.every(x=>!x.input&&!x.a&&!x.b))d={...demo(),name:'Session checks',a:'Recorded response',b:'',rows:[],sample:false}
   for(const r of rows){
     const old=r.id&&d.rows.find(x=>x.id===r.id)
     if(!old)d.rows.push(r)
     else if(r.expected){setCell(old,'input',r.input);old.expected=r.expected;setCell(old,'a',r.a);old.seq=r.seq}
   }
   state.draft=d
 }
 if(query.session||query.queue){
  const rows=query.session?[await pair(query.session)]:(await queue()).filter(r=>!r.stale&&r.input.trim()&&r.expected?.trim()&&['pass','fail'].includes(r.verdict)).map(r=>({input:r.input,expected:r.expected,a:r.output,b:'',id:r.id,seq:r.seq}))
  if(!valid())return
  remember();merge(rows);persist();history.replaceState(null,'','#/studio')
 }
 if(!valid())return
 const metrics=[['exact','Exact match'],['contains','Contains'],['fold','Ignore case'],['json','JSON equality'],['number','Numeric equality'],['words','All reference words']]
 const parseValue=text=>JSON.parse(text,(_,v)=>{
   if(typeof v==='number'&&!Number.isFinite(v))throw Error('Use finite JSON numbers')
   return v
 })
 const canonical=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v)
 function passes(text,ref){
   const a=text.trim(),b=ref.trim()
   if(!a||!b)return null
   if(d.metric==='contains')return a.includes(b)
   if(d.metric==='fold')return a.toLowerCase()===b.toLowerCase()
   if(d.metric==='json'){try{return canonical(parseValue(a))===canonical(parseValue(b))}catch{return false}}
   if(d.metric==='number'){
    const decimal=/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/
    return decimal.test(a)&&decimal.test(b)&&Number.isFinite(+b)&&+a===+b
   }
   if(d.metric==='words')return b.toLowerCase().split(/\s+/).every(w=>a.toLowerCase().split(/\s+/).includes(w))
   return a===b
 }
 // Preserve old answers for inspection but never score them against an edited prompt.
 const stale=(r,k)=>r.stale?.includes(k)
 function invalidate(r,cols){
  r.stale=['a','b'].filter(k=>r[k]&&(cols.includes(k)||stale(r,k))).join('')
 }
 function setCell(r,k,value){
  if(k==='input'&&r.input!==value)invalidate(r,'ab')
  if(k==='a'||k==='b')r.stale=(r.stale||'').replace(k,'')
  r[k]=value
 }
 const score=r=>{
  if(r.stale||!passes(r.expected,r.expected))return 'Unscored'
  const a=passes(r.a,r.expected),b=passes(r.b,r.expected)
  return !r.input.trim()||a==null||b==null?'Unscored':a===b?(a?'Passed':'Failed'):a?'Regressed':'Fixed'
 }
 const rowsBy=f=>d.rows.filter(r=>f==='all'||score(r)===f||(f==='issues'&&['Failed','Regressed','Unscored'].includes(score(r))))
 const exportCases=rows=>rows.map(r=>({input:r.input,expected_output:r.expected}))
 const graded=()=>d.rows.filter(r=>score(r)!=='Unscored')
 desk.innerHTML=`<div class="instrument-bar">${tabs([['job','Workbench'],['versions','History'],['baseline','Recorded evals'],['reports','Imported trials · '+runs.length]],'job',v=>{
   for(const el of desk.querySelectorAll('[data-sheet]'))el.hidden=el.dataset.sheet!==v
   if(v==='versions')historyList()
   if(v==='baseline'&&!$('#eval-plots').childElementCount)$('#eval-plots').innerHTML=evaluationCharts(candidates)
 })}<span class="spacer"></span><small>Drafts stay in this tab</small></div>
 <section data-sheet="job" id="job"></section><section data-sheet="versions" id="versions" hidden></section>
 <div data-sheet="reports" hidden><div class="instrument-bar"><select class="field" id="report" aria-label="Optimization run">${options(runs.map(t=>[t.id,t.title+' · '+t.id]))}</select></div><div id="history"></div></div>
 <div data-sheet="baseline" hidden><div id="eval-plots"></div>${panel('Recorded evaluations · ranked by pass rate',table(['Suite','Version','Passed','Runs','Pass rate'],candidates.map(v=>[safe(v.suite),safe(v.version),v.pass,v.runs,v.runs?(100*v.pass/v.runs).toFixed(1)+'%':'—'])))}
 <a class="btn" href="#/evals">Compare paired cases</a></div>`
 const editor=$('#job')
 function historyList(){
  $('#versions').innerHTML=historyChart(state.versions)+panel('Saved comparisons',table(['Experiment','Metric','Cases','B passed','Saved',''],state.versions.map((v,i)=>[safe(v.name),safe(v.metric),v.rows.length,v.passed,safe(new Date(v.ts).toLocaleString()),`<button class="btn sm" data-restore="${i}">Restore</button>`])))+'<p>Save a version before changing your prompts or cases. Keep the last 20 versions in this tab.</p>'
  $('#versions').querySelectorAll('[data-restore]').forEach(b=>b.onclick=()=>{
   if(job)return toast('Stop the local run before restoring a version.')
   const {ts,passed,paired,baseRate,candidateRate,...rest}=state.versions[+b.dataset.restore]
   state.draft=structuredClone(rest);persist();studio(desk,valid,{})
  })
 }
 function summary(){
   const g=graded(),n=g.length
   const read=col=>n?Math.round(100*g.filter(r=>passes(r[col],r.expected)).length/n)+'%':'—'
   $('#trial-summary').innerHTML=strip([['Paired cases',n+' / '+d.rows.length],['A · baseline',read('a')],['B · candidate',read('b')],['Regressions',rowsBy('Regressed').length]])
   for(const tr of editor.querySelectorAll('[data-case]')){
    const r=d.rows[+tr.dataset.case],label=score(r)
    tr.querySelector('output').textContent=label;tr.dataset.result=label
    for(const k of ['a','b']){
     const cell=tr.querySelector('[data-key="'+k+'"]')
     cell.dataset.ok=stale(r,k)?'stale':String(passes(r[k],r.expected))
     cell.title=stale(r,k)?'Earlier answer. Edit or rerun to score.':''
    }
   }
   $('#undo-case').disabled=!undo.length
   $('#save-regressions').disabled=!rowsBy('Regressed').length
   const old=d.rows.filter(r=>r.stale).length
   $('#case-count').textContent=old?old+' need fresh answers':d.sample?'Example answers':d.rows.length+' cases'
   persist()
 }
 function draw(){
  const visible=rowsBy(filter)
  const cell=(field,r,i,label)=>`<textarea rows="2" class="field" aria-label="${label} ${i+1}" data-key="${field}">${safe(r[field])}</textarea>`
  editor.innerHTML=`<div class="instrument-bar">
    <input id="experiment-name" class="field" value="${safe(d.name)}" aria-label="Experiment name">
    <select class="field" aria-label="Scoring rule" id="score-metric">${options(metrics,d.metric)}</select>
    <span class="spacer"></span><small id="case-count"></small>
    <button class="btn sm" id="undo-case">Undo</button><button class="btn sm" id="new-casebook">New</button><button class="btn primary" id="snapshot">Save version</button>
  </div>
  <div id="trial-summary"></div>
  <div class="prompts">${['a','b'].map((k,i)=>`<label class="card deck"><b>${i?'B   Candidate':'A   Baseline'}</b><textarea class="field" data-prompt="${k}" rows="2" placeholder="System instruction">${safe(d[k])}</textarea></label>`).join('')}</div>
  <div class="instrument-bar"><select class="field" id="case-filter" aria-label="Filter cases">${options([['all','All cases'],['issues','Needs work'],...['Regressed','Fixed','Passed','Failed','Unscored'].map(t=>[t,t])],filter)}</select>
    <button class="btn sm" id="add-case">+ Case</button><button class="btn sm" id="add-reviewed">From queue</button>
    <button class="btn sm" id="open-cases">Import cases</button><input type="file" accept=".json" id="case-file" hidden>
    <span class="spacer"></span><button class="btn sm" id="promote">Copy B to A</button><button class="btn sm" id="tune">Tune formatting</button>
  </div>
  <div class="case-grid"><div class="case-header"><span>Input</span><span>Reference</span><span>A · Answer</span><span>B · Answer</span><span>Change</span></div>
  ${visible.map(r=>{
   const i=d.rows.indexOf(r)
   return `<div data-case="${i}">${cell('input',r,i,'Input')}${cell('expected',r,i,'Reference')}${cell('a',r,i,'Answer A')}${cell('b',r,i,'Answer B')}
     <div class="case-tools"><output></output><div>${r.id?`<a href="${link(r.id,r.seq)}" title="Source trace">↗</a>`:''}<button data-copy title="Duplicate case" aria-label="Duplicate case ${i+1}">＋</button><button data-remove title="Remove case" aria-label="Remove case ${i+1}">×</button></div></div></div>`
  }).join('')||'<p>No cases here. Add a case or change the filter.</p>'}</div>
  <div class="instrument-bar"><small id="lab-status">Paste spreadsheet cells or edit answers to score. Prompt edits need a new model run.</small>
   <span class="spacer"></span><button class="btn sm" id="save-regressions">Export regressions</button><button class="btn sm" id="save-scored">Export comparison</button></div>
  <details class="card deck"><summary>Run prompts on a local model</summary>
   <p>Send each input and the chosen prompt to your local Ollama server on port 11434. Use an installed local model. The browser needs permission to connect to that server.</p>
   <div class="instrument-bar"><input class="field" id="model-name" aria-label="Installed model" placeholder="Installed model name"><select id="model-target" class="field" aria-label="Run target"><option value="b">Candidate only</option><option value="ab">Both prompts</option></select>
   <button class="btn primary" id="run-model">Run all cases</button><button class="btn" id="cancel-run" disabled>Stop</button><output id="progress"></output></div></details>
  <details class="card deck"><summary>Data and optimizer settings</summary><div class="instrument-bar">
    <select class="field" id="seed" aria-label="Session">${options([['','Select a session…'],...sessions.map(t=>[t.id,t.title])])}</select>
    <button class="btn" id="seed-load">Add last exchange</button><button class="btn" id="export-cases">Export cases</button></div>
    <p>Optimize candidate B with the Opik SDK. The runner checks the job offline. Use <code>python optimize.py job.json --run</code> only after configuring your provider. Costs may apply.</p>
    <div class="instrument-bar"><select aria-label="Optimizer" class="field" id="algorithm">${options(methods.map(x=>[x,x.replace('Optimizer','')]))}</select>
    <input id="provider" class="field" aria-label="Provider model" value="openai/gpt-4o-mini"><input class="field" id="limit" type="number" min="1" max="100" aria-label="Trial limit" value="5">
    <button class="btn" id="job-export">Download job</button><a class="btn" download href="/bridges/optimize.py">Python runner</a>
    <a href="#/sources">Import result</a></div></details>`
  summary()
  editor.onpaste=e=>{
    const k=e.target.dataset.key,tsv=e.clipboardData?.getData('text/plain')
    if(!k||!tsv?.includes('\t'))return
    e.preventDefault()
    const start=+e.target.closest('[data-case]').dataset.case
    const keys=['input','expected','a','b'].slice(['input','expected','a','b'].indexOf(k))
    const cells=tsv.replace(/\r/g,'').trimEnd().split('\n').map(line=>line.split('\t'))
    if(cells.length>500||cells.some(row=>row.length>keys.length))return toast('Paste up to 500 rows and four columns starting at Input.','err')
    change(()=>cells.forEach((row,i)=>{
      const r=d.rows[start+i]??=blank()
      row.forEach((value,j)=>setCell(r,keys[j],value))
    }))
  }
  editor.onfocusin=e=>{if(e.target.matches('textarea,#experiment-name'))remember()}
  editor.oninput=e=>{
    const el=e.target
    if(el.dataset.key)setCell(d.rows[+el.closest('[data-case]').dataset.case],el.dataset.key,el.value)
    else if(el.dataset.prompt){
     const k=el.dataset.prompt
     if(d[k]!==el.value)for(const r of d.rows)invalidate(r,k)
     d[k]=el.value
    }
    else if(el.id==='experiment-name')d.name=el.value
    else return
    d.sample=false;summary()
  }
  $('#score-metric').onchange=e=>change(()=>d.metric=e.target.value)
  $('#case-filter').onchange=e=>{filter=e.target.value;draw()}
  $('#add-case').onclick=()=>{change(()=>d.rows.push(blank()));editor.querySelector('[data-case]:last-child textarea')?.focus()}
  $('#new-casebook').onclick=()=>change(()=>{state.draft=d={name:'Untitled',metric:'exact',a:'',b:'',rows:[blank()]}})
  $('#undo-case').onclick=()=>{if(undo.length){state.draft=d=undo.pop();filter='all';draw()}}
  $('#snapshot').onclick=()=>{
    const passed=graded().filter(r=>passes(r.b,r.expected)).length
    const paired=graded().length,baseline=graded().filter(r=>passes(r.a,r.expected)).length
    state.versions.unshift({...structuredClone(d),ts:Date.now(),passed,paired,baseRate:paired?100*baseline/paired:null,candidateRate:paired?100*passed/paired:null})
    state.versions.length=Math.min(20,state.versions.length);persist();toast('Version saved in History')
  }
  for(const row of editor.querySelectorAll('[data-case]')){
    const i=Number(row.dataset.case)
    row.querySelector('[data-remove]').onclick=()=>change(()=>d.rows.splice(i,1))
    row.querySelector('[data-copy]').onclick=()=>change(()=>d.rows.splice(i+1,0,{...d.rows[i]}))
  }
  $('#seed-load').onclick=async()=>{try{
    const id=$('#seed').value
    if(!id)return toast('Choose a session first')
    const row=await pair(id);if(valid())change(()=>merge([row]))
  }catch(e){toast(e.message,'err')}}
  $('#add-reviewed').onclick=async()=>{try{
   const rows=(await queue()).filter(r=>!r.stale&&r.input.trim()&&r.expected?.trim()&&['pass','fail'].includes(r.verdict)).map(r=>({input:r.input,expected:r.expected,a:r.output,b:'',id:r.id,seq:r.seq}))
   if(valid()&&rows.length)change(()=>merge(rows))
   else toast('Review a session and add its expected response first.')
  }catch(e){toast(e.message,'err')}}
  $('#promote').onclick=()=>change(()=>{d.a=d.b;for(const r of d.rows){setCell(r,'a',r.b);if(stale(r,'b'))invalidate(r,'a')}})
  $('#save-scored').onclick=()=>downloadJson('comparison.json',{...d,rows:d.rows.map(r=>({...r,change:score(r)}))})
  $('#save-regressions').onclick=()=>downloadJson('regressions.json',exportCases(rowsBy('Regressed')))
  $('#export-cases').onclick=()=>downloadJson('cases.json',exportCases(d.rows))
  $('#open-cases').onclick=()=>$('#case-file').click()
  $('#case-file').onchange=async e=>{
    try{
     const file=e.target.files[0];if(!file)return
     if(file.size>4000000)throw Error('Choose a case file under 4 MB.')
     const data=JSON.parse(await file.text())
     const rows=data.rows??data.examples??data
     if(!Array.isArray(rows)||!rows.length||rows.length>500||rows.some(x=>typeof x?.input!=='string'))throw Error('Choose 1–500 cases with input and expected_output fields.')
     if(!valid())return
     const restored=Array.isArray(data.rows)&&typeof data.a==='string'&&typeof data.b==='string'&&metrics.some(([k])=>k===data.metric)
     const imported=rows.map(x=>({input:x.input,expected:String(x.expected_output??x.expected??''),a:String(x.a??''),b:String(x.b??''),stale:['a','b'].filter(k=>String(x.stale??'').includes(k)).join('')}))
     if(restored){
      change(()=>{state.draft=d={name:String(data.name??'Imported comparison'),metric:data.metric,a:data.a,b:data.b,rows:imported}})
      toast('Comparison restored. Undo returns to your previous draft.')
     }else change(()=>merge(imported))
    }catch(e){toast(e.message,'err')}
  }
  $('#job-export').onclick=()=>{
    if(!d.b.trim()||!d.rows.length||d.rows.some(r=>!r.input.trim()||!r.expected.trim()))return toast('Complete the candidate prompt, inputs and references.','err')
    if(d.rows.some(r=>!passes(r.expected,r.expected)))return toast('Check the reference format for this scoring rule.','err')
    if(!$('#limit').checkValidity()||!$('#limit').value||!$('#provider').value.trim())return toast('Enter a model and a trial limit of 1–100.','err')
    downloadJson('job.json',{name:d.name,metric:d.metric,system:d.b,algorithm:$('#algorithm').value,model:$('#provider').value,trials:+$('#limit').value,examples:exportCases(d.rows)})
  }

  $('#tune').onclick=()=>{
   const pool=d.rows.filter(r=>r.input.trim()&&r.expected.trim()&&r.a.trim()&&!stale(r,'a')&&passes(r.expected,r.expected))
   if(pool.length<2)return toast('Add at least two cases with reference and baseline answers.','err')
   const transforms=[['Original',s=>s],['Strip punctuation',s=>s.trim().replace(/[.!?,]+$/,'')],['First word',s=>s.trim().split(/[\s,.!?]/)[0]],['First line',s=>s.trim().split('\n')[0]],['Last line',s=>s.trim().split('\n').at(-1)],['Lowercase',s=>s.toLowerCase()],['Uppercase',s=>s.toUpperCase()],['Remove code fence',s=>s.replace(/^```\w*\s*|\s*```$/g,'')]]
   const split=Math.floor(pool.length*.8),training=pool.slice(0,split),test=pool.slice(split)
   const count=(set,f)=>set.filter(r=>passes(f(r.a),r.expected)).length
   const [name,best]=transforms.sort((a,b)=>count(training,b[1])-count(training,a[1]))[0]
   change(()=>{for(const r of pool)setCell(r,'b',best(r.a))})
   $('#lab-status').textContent=name+' applied to A → B · '+count(training,best)+'/'+split+' training · '+count(test,best)+'/'+test.length+' held out · formatting only'
  }
  $('#cancel-run').onclick=()=>job?.abort()
  $('#run-model').onclick=async()=>{
    const model=$('#model-name').value.trim(),target=$('#model-target').value,progress=$('#progress')
    if(!model||/cloud/i.test(model)||!d.rows.length||d.rows.some(r=>!r.input.trim())){progress.textContent='Enter a local model and complete each input.';return}
    const controller=job=new AbortController(),signal=controller.signal
    const controls=[...editor.querySelectorAll('button:not(#cancel-run),input,select,textarea')].filter(el=>!el.disabled)
    remember()
    controls.forEach(el=>el.disabled=true);$('#cancel-run').disabled=false
    let n=0
    const total=d.rows.length*target.length, answers=[]
    try{
     for(const r of d.rows)for(const col of target){
       if(!valid()||signal.aborted)return
       progress.textContent='Running '+(n+1)+' of '+total
       const res=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(120000)]),headers:{'content-type':'application/json'},body:JSON.stringify({model,stream:false,messages:[{role:'system',content:d[col]},{role:'user',content:r.input}]})})
       if(!res.ok)throw Error('Local model returned '+res.status+'. Check the model name.')
       const answer=(await res.json()).message?.content
       if(typeof answer!=='string')throw Error('Local model returned no answer')
       if(!valid())return
       if(signal.aborted)return
       answers.push({r,col,answer});n++
     }
     for(const {r,col,answer} of answers){
       setCell(r,col,answer);d.sample=false
       const el=editor.querySelector(`[data-case="${d.rows.indexOf(r)}"] [data-key="${col}"]`)
       if(el)el.value=answer
     }
     progress.textContent='Completed '+n+' responses'
    }catch(e){progress.textContent=signal.aborted?'Stopped · previous answers kept':e instanceof TypeError?'Cannot reach the local server. Check the server and browser origin permissions.':e.message}
    finally{controls.forEach(el=>el.disabled=false);if(valid()){$('#cancel-run').disabled=true;summary()};job=null}
  }
 }
 draw()

 const report=$('#report'),historyPanel=$('#history')
 report.onchange=async()=>{
   const id=report.value
   if(!id){report.hidden=true;historyPanel.innerHTML=panel('No results yet','Import an optimization result to compare prompts and inspect trials.');return}
   const r=runs.find(t=>t.id===id)?.example??(await get('/api/profile/'+enc(id))).opik
   if(!valid()||report.value!==id)return
   const dump=x=>'<pre>'+safe(JSON.stringify(x,null,2))+'</pre>'
   historyPanel.innerHTML=strip([['Initial score',safe(r.initial_score)],['Best score',safe(r.score)],['Model calls',safe(r.llm_calls)],['Cost',r.llm_cost_total==null?'—':cash(r.llm_cost_total)]])+
    trialCharts(r)+'<div class="studio-layout">'+panel('Initial prompt',dump(r.initial_prompt))+panel('Selected prompt',dump(r.prompt))+'</div>'+
    panel('Trial history · '+r.metric_name,(Array.isArray(r.history)?r.history:[]).map((x,i)=>'<details><summary>Round '+(i+1)+' · '+safe(x.score??x.best_score??'Inspect trials')+'</summary>'+dump(x)+'</details>').join('')||'No trial history reported')+'<details><summary>Run details</summary>'+dump(r.details)+'</details>'
 }
 await report.onchange()
}


// ChartCard sends onSelect on keyboard focus and hover. Navigation requires a click.
function highlight(out,key,open){
 return value=>{
  const action=out.querySelector('#chart-detail')
  action.disabled=false
  action.textContent='Inspect '+value+' →'
  action.onclick=()=>open(value)
  for(const button of out.querySelectorAll('[data-'+key+']')){
    button.closest('tr').classList.toggle('chart-focus',button.dataset[key]===value)
  }
 }
}
const chartDetail='<div class="instrument-bar"><button class="btn sm" id="chart-detail" disabled>Inspect selection →</button><small>Hover or use the arrow keys to choose a value.</small></div>'
function usage(out,r,form,refresh,stats){
 const max=Math.max(1,...Object.values(r.hours))
 const labels=['Mon','Tue','Wed','Thu','Fri','Sat','Sun']
 const matrix=labels.map((label,d)=>`<small>${label}</small>${Array.from({length:24},(_,h)=>{
   const value=r.hours[d*24+h]||0
   return `<i title="${label} ${h}:00 UTC · ${value} sessions" style="--heat:${value?20+80*Math.sqrt(value/max):0}%"></i>`
 }).join('')}`).join('')
 const axis='<small></small>'+Array.from({length:24},(_,h)=>'<small>'+(h%3?'':String(h).padStart(2,'0'))+'</small>').join('')
 const peak=Math.max(...r.daily.map(d=>d.cost),.00001)
 const dayRows=r.daily.slice().reverse().map(d=>[`<button class="btn sm" data-date="${d.date}">${d.date}</button>`,fmtN(d.runs),fmtN(d.input),fmtN(d.output),fmtN(d.cache),fmtN(d.errors),`<span class="cost-bar" style="--value:${d.cost/peak*100}%">${cash(d.cost)}</span>`])
 const openDay=date=>{
   form.elements.from.value=form.elements.to.value=date
   const params=new URLSearchParams(new FormData(form));params.set('mode','sessions')
   location.hash='#/archive?'+params
 }
 out.innerHTML=stats+activityCharts(r.daily,highlight(out,'date',openDay))+chartDetail+'<div class="usage-grid">'+panel('Session starts · UTC',`<div class="hour-wrap"><div class="hours">${axis}${matrix}</div></div><small>Hover for hourly counts · peak ${max} sessions</small>`)+panel('Model spend',`<div class="model-roll">${r.models.map(m=>`<div><span>${safe(m.name)}</span><b>${cash(m.cost)}</b><i style="--value:${Math.min(100,m.cost/Math.max(.00001,r.cost)*100)}%"></i></div>`).join('')||'No model usage recorded'}</div>`)+'</div>'+
  panel('Daily usage · select a date to inspect sessions',table(['Date','Sessions','Input','Output','Cache reads','Tool errors','Est. cost'],dayRows))+
  modelCharts(r.models)+panel('Usage by model',table(['Model or harness','Input','Output','Cache reads','Est. cost'],r.models.map(m=>[safe(m.name),fmtN(m.input),fmtN(m.output),fmtN(m.cache),cash(m.cost)])))+
  '<div class="instrument-bar"><button class="btn sm" id="export-usage">Download usage</button><small>Grouped by session start. Cache reads are shown separately. Costs use recorded values or model estimates.</small></div>'
 out.querySelectorAll('[data-date]').forEach(b=>b.onclick=()=>openDay(b.dataset.date))
 $('#export-usage').onclick=()=>downloadJson('usage.json',{daily:r.daily,models:r.models,hoursUTC:r.hours,tools:r.tools})
}
function toolStats(out,r,stats,form){
 const openTool=name=>{
   const p=new URLSearchParams(new FormData(form))
   p.set('tool',name);p.delete('role');p.delete('q')
   location.hash='#/archive?'+p
 }
 out.innerHTML=stats+toolCharts(r.tools,highlight(out,'tool',openTool))+(r.tools.some(t=>t.results)?chartDetail:'')+panel('Tool reliability · sorted by errors',table(['Tool','Calls','Results','Errors','Error rate','p95','Total time'],r.tools.map(t=>{
  const pct=t.results?t.errors/t.results*100:null
  return [`<button class="btn sm" data-tool="${safe(t.name)}">${safe(t.name)}</button>`,t.calls,t.results,t.errors,pct==null?'—':`<span class="cost-bar error-bar" style="--value:${pct}%">${pct.toFixed(1)}%</span>`,fmtMs(t.p95),fmtMs(t.ms)]
 })))+'<small>Select a tool to find its calls. Error rates use recorded results. Timings exclude results without duration.</small>'
 out.querySelectorAll('[data-tool]').forEach(b=>b.onclick=()=>openTool(b.dataset.tool))

}

const queueKey=()=> 'aho-demo-reviews:'+S.recentWorkspace
async function queue(body){
 if(!S.fleet.sharedDemo)return body?api('POST','/api/reviews',body):get('/api/reviews')
 let rows=JSON.parse(sessionStorage.getItem(queueKey())||'null')
 if(!rows){
   rows=await get('/api/reviews')
   sessionStorage.setItem(queueKey(),JSON.stringify(rows))
 }
 if(!body)return rows
 if(body.ids){
   for(const id of new Set(body.ids)){
     if(rows.some(r=>r.id===id))continue
     const pair=await get('/api/reviews/'+enc(id))
     rows.push({id,title:S.fleet.threads.find(t=>t.id===id)?.title,...pair,verdict:'pending',revision:1})
   }
 }else if(body.remove)rows=rows.filter(r=>r.id!==body.id)
 else rows=rows.map(r=>r.id===body.id?{...r,...body,author:'Demo reviewer',revision:r.revision+1}:r)
 sessionStorage.setItem(queueKey(),JSON.stringify(rows))
 return rows
}
const examplesFrom=rows=>rows.filter(r=>!r.stale&&r.input.trim()&&r.expected?.trim()&&['pass','fail'].includes(r.verdict)).map(r=>({input:r.input,expected_output:r.expected}))
async function review(out,valid,pick){
 let rows=await queue()
 if(!valid())return
 function draw(selected){
  const examples=examplesFrom(rows)
  const pending=rows.filter(x=>x.verdict==='pending'||x.stale)
  const ordered=[...new Set([...pending,...rows])]
  const failures=S.fleet.threads.filter(t=>t.status==='failed'||t.stats?.toolErrors||t.outcome==='fail').filter(t=>!rows.some(x=>x.id===t.id)).slice(0,10)
  out.innerHTML=strip([['In queue',rows.length],['Pending',pending.length],['Reviewed',rows.length-pending.length],['Dataset cases',examples.length]])+
   `<div class="instrument-bar"><button class="btn sm" id="auto-queue" ${failures.length?'':'disabled'}>Add ${failures.length} recent failures</button>
   <button class="btn sm" id="dataset" ${examples.length?'':'disabled'}>Export cases</button>
   <a class="btn sm" href="#/studio?queue=1">Test reviewed cases</a>
   <small>${S.fleet.sharedDemo?'Demo · only in this tab':'Shared workspace · last exchange per session'}</small></div>`+
   (rows.length?`<div class="folio review-folio"><div class="index-list">${ordered.map((r,i)=>`<button data-result="${i}"><span>${safe(r.title)}</span><small>${r.stale?'Changed · review again':safe(r.verdict)} · ${safe(r.author||'Unassigned')}</small></button>`).join('')}</div><section class="index-detail" id="grade"></section></div>`:panel('No sessions queued','Add recent failures or choose Review on a search result.'))
  $('#auto-queue').onclick=async e=>{
    e.target.disabled=true
    try{rows=await queue({ids:failures.map(t=>t.id)});if(valid())draw()}catch(err){toast(err.message,'err');e.target.disabled=false}
  }
  $('#dataset').onclick=()=>downloadJson('reviewed-cases.json',examples)
  if(!rows.length)return
  function select(r){
    const pane=$('#grade')
    for(const b of out.querySelectorAll('[data-result]'))b.setAttribute('aria-pressed',String(ordered[+b.dataset.result]===r))
    pane.innerHTML=`<div class="instrument-bar">${pill(r.stale?'Changed':r.verdict)}<a class="btn sm" href="${link(r.id,r.seq)}">Open trace</a><button class="btn sm" id="dequeue">Remove from queue</button></div>
    <h2>${safe(r.title)}</h2><small>Last user message</small><pre>${safe(r.input||'No message recorded')}</pre><small>Recorded response</small><pre>${safe(r.output||'No response recorded')}</pre>
    <label>Expected response<textarea class="field" id="expected" rows="3" placeholder="Enter the reference answer to include in the dataset">${safe(r.expected||'')}</textarea></label>
    <label>Review note<input id="note" maxlength="4000" class="field" value="${safe(r.note||'')}"></label>
    <div class="instrument-bar"><button class="btn primary" data-grade="pass">Pass</button><button class="btn" data-grade="fail">Fail</button><button class="btn" data-grade="skip">Skip</button><button class="btn" data-grade="pending">Save draft</button></div>`
    const save=async(verdict,remove=false)=>{
      const data={id:r.id,revision:r.revision,fingerprint:r.fingerprint,verdict,remove,note:$('#note').value,expected:$('#expected').value}
      try{
       rows=await queue(data)
       if(valid()){draw(rows.find(x=>x.id!==r.id&&x.verdict==='pending')?.id);toast(remove?'Removed from queue':'Review saved')}
      }catch(e){toast(e.message,'err')}
    }
    pane.querySelectorAll('[data-grade]').forEach(b=>b.onclick=()=>save(b.dataset.grade))
    $('#dequeue').onclick=()=>save('pending',true)
  }
  for(const b of out.querySelectorAll('[data-result]'))b.onclick=()=>select(ordered[+b.dataset.result])
  select(ordered.find(x=>x.id===(selected??pick))||ordered[0])
 }
 draw()
}

