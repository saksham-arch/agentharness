import {tools, integrations} from './engineering-catalog.js'
import {run,events,context,checkpoints,models,faults,dependencies,getSpec} from './engineering-fixtures.js'

const groups = {DEV:['Development','⌘'], OPS:['Operations','◉'], EVAL:['Evaluation','◇'], SEC:['Security','◈'], OPT:['Optimization','◷'], BLD:['Build & deploy','⬡'], LAB:['Research lab','⊞']}
const esc = s => String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const fmt = n => Number(n).toLocaleString('en-US')
const toolById = id => tools.find(t=>t[0]===id)
const href = id => '#/engineering/'+id
const link = (id,label,cls='ew-button')=>'<a class="'+cls+'" href="'+href(id)+'">'+esc(label)+'</a>'
const btn = (action,label,extra='')=>'<button type="button" class="ew-button '+extra+'" data-action="'+action+'">'+esc(label)+'</button>'
const badge = (label,tone='')=>'<span class="ew-badge '+tone+'"><i></i>'+esc(label)+'</span>'
const opts=(xs,selected)=>xs.map(x=>'<option'+(String(x)===String(selected)?' selected':'')+'>'+esc(x)+'</option>').join('')
const code = val => '<pre class="ew-code">'+esc(typeof val==='string'?val:JSON.stringify(val,null,2))+'</pre>'
const section=(title,body,right='')=>'<section class="ew-panel"><header><h3>'+esc(title)+'</h3>'+right+'</header>'+body+'</section>'
const metric=(label,value,sub='')=>'<div class="ew-metric"><small>'+esc(label)+'</small><strong>'+esc(value)+'</strong><span>'+esc(sub)+'</span></div>'
const metrics=(xs)=>'<div class="ew-metrics">'+xs.map(x=>metric(...x)).join('')+'</div>'
const table=(headers,rows,{select=false,selected=-1,html=false}={})=>'<div class="ew-tablewrap"><table class="ew-table"><thead><tr>'+headers.map(h=>'<th scope="col">'+esc(h)+'</th>').join('')+'</tr></thead><tbody>'+rows.map((r,i)=>'<tr '+(select?'data-row="'+i+'" tabindex="0" role="button" aria-label="Inspect '+esc(r[0])+'" aria-selected="'+(i===selected)+'"':'')+'>'+r.map((c,j)=>'<td>'+((html&&j===r.length-1)?c:esc(c))+'</td>').join('')+'</tr>').join('')+'</tbody></table>'+(rows.length?'':'<div class="ew-empty">No matching records.</div>')+'</div>'
const tabs=(labels,active)=>'<div class="ew-tabs" role="tablist">'+labels.map(t=>'<button type="button" role="tab" aria-selected="'+(t===active)+'" data-tab="'+esc(t)+'">'+esc(t)+'</button>').join('')+'</div>'
const highlight=(s)=>'<span class="ew-accent">'+esc(s)+'</span>'
const defaults={id:null,group:'All',q:'',selected:0,tab:'',filter:'All',rowFilter:'',checkpoint:4,breakpoints:new Set(),fault:'Rate-limit storm',severity:50,results:false,config:'',query:"status = failed\n",draft:'',forks:[],notice:'',profile:'Wall time',integrationGroup:'All',bookmarks:new Set(),throttle:'No throttling',intercept:false,mock:false}
let state={...defaults}, root, standalone=false
// Carry a shared synthetic evidence cursor and branch history between panels.
const eventCheckpoint=[1,2,2,3,4,5,6,7], checkpointEvent=[0,0,2,3,4,5,6,7]
const evidence={event:4,checkpoint:4,dependency:6,context:0,profile:0,model:0,breakpoints:new Set(),forks:[]}
const crosslinks={'DEV-01':['DEV-02','DEV-03','OPS-04'],'DEV-02':['DEV-01','DEV-06','DEV-17'],'DEV-03':['DEV-01','OPT-01','OPT-10'],'DEV-04':['DEV-05','DEV-20','OPT-07'],'DEV-05':['DEV-04','DEV-17','DEV-06'],'DEV-06':['DEV-07','LAB-04','DEV-02'],'DEV-07':['DEV-06','EVAL-05','EVAL-03'],'OPS-04':['OPS-02','DEV-01','EVAL-03'],'EVAL-03':['OPS-04','DEV-06','EVAL-02'],'OPT-10':['OPT-03','OPT-09','EVAL-04'],'LAB-18':['DEV-01','LAB-02','OPS-02']}
function evidenceLens(t){
 const ev=events[evidence.event],cp=checkpoints[evidence.checkpoint],related=crosslinks[t[0]]||['DEV-01','DEV-02','OPS-04']
 return '<div class="ew-evidence-lens"><div><small>SHARED EVIDENCE CURSOR</small><b>'+esc(ev[2])+'</b><span>'+esc(ev[3])+' · '+ev[6]+' ms · '+esc(cp[1])+'</span></div><div class="ew-lens-nav"><label>Span <select class="ew-input" data-field="evidenceEvent" aria-label="Shared execution span">'+events.map((e,i)=>'<option value="'+i+'"'+(i===evidence.event?' selected':'')+'>'+esc(e[0]+' / '+e[2])+'</option>').join('')+'</select></label><div>'+related.map(id=>link(id,toolById(id)[1],'ew-lens-link')).join('')+'</div></div></div>'
}

function shell(content){
 const t=toolById(state.id)
 return '<div class="ew-root"><div class="ew-top"><div class="ew-heading"><div class="ew-crumb">Harness Observatory <span> / </span> Engineering</div><h1>Engineering workbench</h1></div><div class="ew-top-actions">'+badge('Synthetic data','amber')+'<button class="ew-button" data-action="theme" aria-label="Toggle theme">◐ Theme</button>'+btn('export','Export view')+'</div></div>'+
 '<div class="ew-shell"><aside class="ew-library"><div class="ew-library-top"><div class="ew-search"><span>⌕</span><input id="ew-search" placeholder="Find a tool…" aria-label="Find a tool" value="'+esc(state.q)+'"></div><div class="ew-library-shortcuts">'+link('directory','All tools',state.id==='directory'?'ew-nav active':'ew-nav')+link('integrations','Integration catalog',state.id==='integrations'?'ew-nav active':'ew-nav')+'</div></div><div class="ew-category-list">'+(state.bookmarks.size?'<div class="ew-pinned"><small>PINNED TOOLS</small>'+[...state.bookmarks].filter(toolById).map(id=>link(id,toolById(id)[1],id===state.id?'ew-tool active':'ew-tool')).join('')+'</div>':'')+Object.entries(groups).map(([g,[name,ic]])=>{const rows=tools.filter(x=>x[0].startsWith(g)&&(!state.q||x.join(' ').toLowerCase().includes(state.q.toLowerCase())));const expanded=state.q?rows.length>0:state.group===g||t?.[0].startsWith(g);return '<div class="ew-category"><button class="ew-cat" data-group="'+g+'" aria-expanded="'+expanded+'"><span class="ew-cat-icon">'+ic+'</span><span>'+name+'</span><small>'+rows.length+'</small><span>'+ (expanded?'⌄':'›')+'</span></button>'+(expanded?'<div class="ew-tool-list">'+rows.map(x=>link(x[0],x[1],x[0]===state.id?'ew-tool active':'ew-tool')).join('')+'</div>':'')+'</div>'}).join('')+'</div><div class="ew-library-footer"><div class="ew-run-dot"></div><div><b>'+run.name+'</b><small>'+run.id+' · staging</small></div></div></aside>'+
 '<main class="ew-workspace">'+content+'</main></div><div class="ew-notice" role="status" aria-live="polite" '+(state.notice?'':'hidden')+'>'+esc(state.notice)+'</div></div>'
}
function directory(){
 const matching=tools.filter(t=>(state.group==='All'||t[0].startsWith(state.group))&&(!state.q||t.join(' ').toLowerCase().includes(state.q.toLowerCase())))
 const picks=['DEV-01','DEV-02','DEV-03','DEV-04','DEV-06','EVAL-03','OPS-04','OPT-10','LAB-18','LAB-19']
 return '<div class="ew-page-title"><div><h2>Tool directory</h2><p>Inspect, debug, evaluate and govern a shared execution.</p></div>'+badge(tools.length+' tools')+'</div><div class="ew-group-grid">'+Object.entries(groups).map(([id,[name,ic]])=>'<button class="ew-category-card '+(state.group===id?'active':'')+'" data-group="'+id+'"><span>'+ic+'</span><strong>'+name+'</strong><small>'+tools.filter(t=>t[0].startsWith(id)).length+' tools</small></button>').join('')+'</div>'+
 (state.group==='All'&&!state.q?section('Core inspectors','<div class="ew-feature-grid">'+picks.map(id=>{const t=toolById(id);return '<a class="ew-feature" href="'+href(id)+'"><span class="ew-feature-icon">'+groups[id.split('-')[0]][1]+'</span><div><b>'+esc(t[1])+'</b><p>'+esc(t[2])+'</p></div><span>↗</span></a>'}).join('')+'</div>'):'')+
 section('All tools · '+matching.length,'<div class="ew-directory-grid">'+matching.map(t=>'<a href="'+href(t[0])+'" class="ew-directory-item"><div><b>'+esc(t[1])+'</b><small>'+esc(t[2])+'</small></div><span>›</span></a>').join('')+'</div>',btn('all','Show all'))
}
function integrationPage(){
 const cats=['All',...new Set(integrations.map(x=>x[0]))], list=integrations.filter(x=>(state.integrationGroup==='All'||state.integrationGroup===x[0])&&(!state.rowFilter||x.join(' ').toLowerCase().includes(state.rowFilter.toLowerCase())))
 return '<div class="ew-page-title"><div><h2>Integration catalog</h2><p>Proposed open-source and source-available components. No integrations are connected by this preview.</p></div>'+badge(integrations.length+' references')+'</div>'+
 '<div class="ew-toolbar"><input class="ew-input" data-field="rowFilter" placeholder="Search projects" aria-label="Search integration projects" value="'+esc(state.rowFilter)+'"><select class="ew-input" data-field="integrationGroup" aria-label="Integration category">'+opts(cats,state.integrationGroup)+'</select></div>'+
 section('Repositories · '+list.length,'<div class="ew-integration-list">'+list.map(([g,name,url,desc])=>'<div class="ew-integration"><div class="ew-int-icon">⌘</div><div><b>'+esc(name)+'</b><small>'+esc(g)+'</small><p>'+esc(desc)+'</p></div><a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer" class="ew-button">GitHub ↗</a></div>').join('')+'</div>')
}
function network(){
 const list=events.filter(e=>(state.filter==='All'||state.filter===e[3]||(state.filter==='Errors'&&e[4]>=400))&&(!state.rowFilter||e.join(' ').toLowerCase().includes(state.rowFilter.toLowerCase())))
 const e=events[state.selected]||events[0], [n,method,name,protocol,status,offset,duration,tokens,kind,provider]=e
 let detail
 const active=state.tab||'Overview'
 if(active==='Headers')detail=code({'content-type':protocol==='SSE'?'text/event-stream':'application/json','x-request-id':'req_'+n,'authorization':'[REDACTED]','x-trace-id':run.id})
 else if(active==='Request')detail='<textarea class="ew-editor" data-field="draft" aria-label="Request payload">'+esc(state.draft||JSON.stringify({method,tool:name,arguments:{symbol:'DEMO',query:'quarterly risk'}},null,2))+'</textarea><div class="ew-toolbar">'+btn('resubmit','Simulate resubmit','primary')+btn('resetdraft','Reset payload')+'</div>'
 else if(active==='Response')detail=code(status===429?{error:'RATE_LIMIT',retry_after_ms:500}:{status:'ok',source:provider,output:{records:5,verified:true}})
 else if(active==='Streaming')detail=code('00.000  start\n00.120  delta: "Planning"\n00.310  delta: " retrieval"\n00.620  tool_call.delta\n'+(duration/1000).toFixed(3)+'  finish')
 else if(active==='Timing')detail=metrics([['Queue','24 ms','Synthetic'],['Processing',duration-48+' ms',provider],['Transfer','24 ms',protocol]]) 
 else detail='<dl class="ew-kv"><dt>Request ID</dt><dd>req_'+n+'</dd><dt>Protocol</dt><dd>'+protocol+'</dd><dt>Provider</dt><dd>'+provider+'</dd><dt>Status</dt><dd>'+badge(status>=400?'429 Rate limited':'200 OK',status>=400?'red':'green')+'</dd><dt>Payload</dt><dd>'+fmt(tokens)+' tokens</dd><dt>Duration</dt><dd>'+duration+' ms</dd></dl>'
 return metrics([['Requests','8','4 protocols'],['Total duration','4.82 s','End-to-end'],['Failed','1','Recovered by retry'],['Token events','13,700','Recorded sample']])+
 section('Request waterfall','<div class="ew-toolbar"><input class="ew-input" data-field="rowFilter" value="'+esc(state.rowFilter)+'" placeholder="Filter requests" aria-label="Filter requests"><select class="ew-input" data-field="filter" aria-label="Protocol">'+opts(['All','HTTP','SSE','MCP','gRPC','Errors'],state.filter)+'</select><select class="ew-input" data-field="throttle" aria-label="Throttling">'+opts(['No throttling','+500 ms latency','+2 s latency'],state.throttle)+'</select>'+btn('intercept',state.intercept?'Interception on':'Intercept',''+(state.intercept?'selected':''))+btn('mock',state.mock?'Mock enabled':'Mock response',state.mock?'selected':'')+'</div>'+
 '<div class="ew-tablewrap"><table class="ew-table ew-network"><thead><tr><th>Request</th><th>Protocol</th><th>Status</th><th>Time</th><th><div class="ew-time-labels"><span>0</span><span>1.2s</span><span>2.4s</span><span>3.6s</span><span>4.8s</span></div></th></tr></thead><tbody>'+list.map(x=>'<tr data-row="'+events.indexOf(x)+'" tabindex="0" role="button" aria-selected="'+(x===e)+'"><td><span class="ew-method '+x[7]+'">'+x[1]+'</span> '+esc(x[2])+'</td><td>'+x[3]+'</td><td class="'+(x[4]>=400?'ew-red':'ew-green')+'">'+x[4]+'</td><td class="ew-mono">'+x[6]+'ms</td><td><div class="ew-water"><i class="'+x[7]+'" style="left:'+(x[5]/4820*100)+'%;width:'+Math.max(2,x[6]/4820*100)+'%"></i></div></td></tr>').join('')+'</tbody></table>'+(list.length?'':'<div class="ew-empty">No matching requests.</div>')+'</div>',btn('export','Export archive'))+
 section(name+'  ·  req_'+n,tabs(['Overview','Headers','Request','Response','Streaming','Timing'],active)+detail,btn('breakpoint',state.breakpoints.has(n)?'Remove breakpoint':'Set breakpoint'))
}
function debuggerView(){
 const c=checkpoints[state.checkpoint], active=state.tab||'State'
 const detail=active==='Call stack'?table(['Frame','Operation'],[['0','research-agent.run'],['1',c[1]],['2','market_data.invoke']]):active==='Watch'?table(['Expression','Value'],[['state.retry_count',state.checkpoint>=4?'1':'0'],['budget.remaining_usd','0.316'],['policy.allowed','true']]):active==='Evidence'?code({checkpoint:'cp_'+c[0],event:c[1],summary:c[4]}):'<textarea class="ew-editor" aria-label="Checkpoint state" data-field="draft">'+esc(state.draft||JSON.stringify({checkpoint:'cp_'+c[0],step:c[1],retry_count:state.checkpoint>=4?1:0,budget_usd:0.316,policy:'allow'},null,2))+'</textarea>'
 return metrics([['Position',(state.checkpoint+1)+' / 8',c[1]],['Recorded time',c[2],'Playback'],['Breakpoints',state.breakpoints.size,'Local only'],['Forks',state.forks.length,'Simulated branches']])+
 section('Execution transport','<div class="ew-toolbar">'+btn('restart','↤ Restart')+btn('prev','← Step back')+btn('next','Step over →','primary')+btn('into','Step into')+btn('out','Step out')+btn('resume','Continue')+btn('fork','Fork checkpoint')+'</div><div class="ew-progress"><i style="width:'+((state.checkpoint+1)/8*100)+'%"></i></div><div class="ew-toolbar"><label>Pause condition <input class="ew-input" data-field="config" placeholder="retry_count > 0" value="'+esc(state.config)+'"></label>'+btn('checkpointbreak','Toggle breakpoint')+'</div>')+
 '<div class="ew-two">'+section('Execution history','<div class="ew-timeline">'+checkpoints.map((x,i)=>'<button class="ew-checkpoint '+(i===state.checkpoint?'active':'')+'" data-checkpoint="'+i+'"><span class="ew-step-dot '+x[3]+'"></span><span><b>'+esc(x[1])+(state.breakpoints.has('cp_'+x[0])?' ●':'')+'</b><small>'+esc(x[4])+'</small></span><code>'+x[2]+'</code></button>').join('')+'</div>')+section('Checkpoint cp_'+c[0],tabs(['State','Call stack','Watch','Evidence'],active)+detail+'<p class="ew-help">Recorded playback is not deterministic model re-execution. Edited state is local to this demo.</p>')+'</div>'+
 (state.forks.length?section('Alternative branches',table(['Branch','Checkpoint','Mode'],state.forks.map(x=>[x.id,x.checkpoint,'Simulated']))+code({latest_fork:state.forks.at(-1),comparison:'Baseline retained; draft state recorded locally'})):'')
}
const palette=['#6478dc','#b58cec','#e1a44c','#41b9a2','#598bd4']
function profile(){
 let mode=state.profile
 const vals=mode==='Tokens'?[38,33,17,9,3]:mode==='Cost'?[30,42,14,8,6]:mode==='CPU'?[19,17,28,30,6]:mode==='Memory'?[25,20,30,20,5]:mode==='GPU'?[48,40,2,5,5]:mode==='Queueing'?[12,16,32,18,22]:[31,31,15,9,14]
 const labels=['Model.plan','Model.reason','Tool.retrieve','Tool.sandbox','Orchestration']
 const rows=labels.map((l,i)=>[l,vals[i]+'%', mode==='Wall time'?Math.round(4820*vals[i]/100)+' ms':'Illustrative',i<2?'Inference':i<4?'Tool':'Runtime'])
 return metrics([['Wall time','4.82 s','Critical path'],['Tokens','78,400','Context total'],['Cost','$0.184','Synthetic'],['Model share','62%','Wall time']])+
 section('Resource attribution','<div class="ew-toolbar"><label>Profile dimension <select class="ew-input" data-field="profile">'+opts(['Wall time','Tokens','Cost','CPU','Memory','GPU','Queueing'],mode)+'</select></label><span class="ew-muted">Width = share of '+esc(mode.toLowerCase())+'</span></div><div class="ew-flame"><div class="ew-flame-level"><button style="width:100%;background:#4c566a" data-row="0">research-agent.run · 100%</button></div><div class="ew-flame-level">'+vals.map((v,i)=>'<button title="'+labels[i]+' '+v+'%" data-row="'+i+'" style="width:'+v+'%;background:'+palette[i]+'">'+labels[i]+'</button>').join('')+'</div><div class="ew-flame-level">'+vals.map((v,i)=>'<div style="width:'+v+'%"><button data-row="'+i+'" style="width:70%;background:'+palette[i]+'">'+(i<2?'inference':'execution')+'</button><button data-row="'+i+'" style="width:30%;background:'+palette[i]+';opacity:.62">wait</button></div>').join('')+'</div></div>')+
 section('Attribution breakdown',table(['Operation','Share',mode,'Layer'],rows,{select:true,selected:state.selected}))+section('Selected operation',code({operation:labels[state.selected%5],dimension:mode,share:vals[state.selected%5]+'%',sample:true}))
}
function contextView(){
 const isMemory=state.id==='DEV-05', used=context.reduce((a,x)=>a+x[1],0), selected=context[state.selected%context.length]
 return metrics([['Context',fmt(used),'of 128,000 tokens'],['Utilization','61.25%','Current model'],['Available','49,600','Tokens'],['Sources','5','Provenance tracked']])+
 section(isMemory?'Memory snapshot':'Context composition','<div class="ew-stacked">'+context.map((x,i)=>'<button style="width:'+(x[1]/128000*100)+'%;background:'+palette[i]+'" data-row="'+i+'" title="'+esc(x[0])+'">'+(x[1]>9000?fmt(x[1]):'')+'</button>').join('')+'<span style="flex:1">Available</span></div><div class="ew-legend">'+context.map((x,i)=>'<span><i style="background:'+palette[i]+'"></i>'+esc(x[0])+' · '+fmt(x[1])+'</span>').join('')+'</div>')+
 '<div class="ew-two">'+section(isMemory?'Memory mutation history':'Context sources',table(['Source','Tokens','Provenance','Disposition'],context.map(x=>[x[0],fmt(x[1]),x[3],x[4]]),{select:true,selected:state.selected}))+section('Source inspection',tabs(['Provenance','Diff','Compression'],state.tab||'Provenance')+(state.tab==='Diff'?code('- conversation history: 32000\n+ conversation summary: 18000\n- 14000 tokens (simulated)'):state.tab==='Compression'?'<label>Target reduction <input type="range" min="0" max="80" data-field="severity" value="'+state.severity+'"></label><p>'+fmt(Math.round(selected[1]*(1-state.severity/100)))+' estimated tokens after reduction</p>'+btn('simulate','Preview compression'):code({source:selected[0],type:selected[2],origin:selected[3],tokens:selected[1],retention:selected[4]})))+'</div>'
}
const dependencyEdges=[['research-agent','gpt-4.1'],['research-agent','market_data'],['research-agent','document_search'],['research-agent','python_sandbox'],['report-agent','market_data'],['portfolio-workflow','research-agent'],['portfolio-workflow','report-agent'],['market_data','market-api'],['document_search','vector-store']]
function reach(name,direction){
 const visited=new Set([name]),queue=[name],paths=[]
 while(queue.length){const current=queue.shift();for(const [from,to] of dependencyEdges){
  const next=direction==='upstream'&&to===current?from:direction==='downstream'&&from===current?to:null
  if(next&&!visited.has(next)){visited.add(next);queue.push(next);paths.push([direction==='upstream'?next:current,direction==='upstream'?current:next])}
 }}
 return {nodes:[...visited].slice(1),paths}
}
function dependency(){
 const ids=[['research-agent','report-agent','portfolio-workflow'],['gpt-4.1','market_data','document_search'],['market-api','vector-store','python_sandbox']]
 const sel=dependencies[state.selected%dependencies.length],up=reach(sel[0],'upstream'),down=reach(sel[0],'downstream'),affected=new Set(up.nodes)
 return metrics([['Dependencies','9','3 layers'],['Degraded','2','Market data path'],['Potential blast radius',String(up.nodes.length),'Upstream dependent resources'],['Downstream resources',String(down.nodes.length),'Reachable dependencies']])+
 section('Dependency topology','<div class="ew-topology">'+ids.map((row,i)=>'<div class="ew-topo-lane"><span>'+['AGENTS & WORKFLOWS','MODELS & TOOLS','EXTERNAL SERVICES'][i]+'</span>'+row.map(n=>{const k=dependencies.findIndex(x=>x[0]===n);return '<button data-row="'+k+'" class="ew-node '+(sel[0]===n?'active':'')+(affected.has(n)?' affected':'')+'"><i class="'+(dependencies[k][2]==='Healthy'?'healthy':'degraded')+'"></i><b>'+n+'</b><small>'+dependencies[k][1]+(affected.has(n)?' · affected':'')+'</small></button>'}).join('')+'</div>').join('<div class="ew-connectors">│ ────────┬──────── │</div>')+'</div><p class="ew-help">Select a node to highlight all transitively dependent resources. The graph is calculated from the fixture edges.</p>')+
 '<div class="ew-two">'+section('Selected dependency',code({name:sel[0],type:sel[1],health:sel[2],owner:sel[3]}))+section('Failure propagation',up.paths.length?'<div class="ew-cascade">'+up.paths.map(([a,b],i)=>'<div><span>'+String(i+1).padStart(2,'0')+'</span><b>'+esc(b)+'</b><em>→ affects</em><b>'+esc(a)+'</b></div>').join('')+'</div>':'<div class="ew-empty">No upstream dependent nodes.</div>')+'</div>'+
 section('Dependency adjacency matrix','<div class="ew-matrixwrap"><table class="ew-table ew-matrix"><thead><tr><th>Consumer ↓ / Resource →</th>'+dependencies.map(x=>'<th title="'+esc(x[0])+'">'+esc(x[0])+'</th>').join('')+'</tr></thead><tbody>'+dependencies.map((x,i)=>'<tr><th><button class="ew-inlinebutton" data-row="'+i+'">'+esc(x[0])+'</button></th>'+dependencies.map(y=>'<td class="'+(dependencyEdges.some(([a,b])=>a===x[0]&&b===y[0])?'edge':'')+'">'+(dependencyEdges.some(([a,b])=>a===x[0]&&b===y[0])?'●':'·')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>')
}
function chaos(){
 return metrics([['Scenarios','12','Controlled failures'],['Target','Staging','Never production'],['Severity',state.severity+'%','Synthetic fault'],['Experiment',state.results?'Complete':'Ready','Local simulation']])+
 '<div class="ew-two">'+section('Experiment setup','<label class="ew-label">Fault scenario<select class="ew-input" data-field="fault">'+opts(faults,state.fault)+'</select></label><label class="ew-label">Injection intensity · '+state.severity+'%<input type="range" data-field="severity" min="0" max="100" value="'+state.severity+'"></label><label class="ew-label">Target dependency<select class="ew-input" data-field="config">'+opts(['market-api','model-gateway','vector-store','sandbox'],state.config||'market-api')+'</select></label><p class="ew-help">This form modifies fixture data only. It cannot inject faults into any real workload.</p>'+btn('simulate','Run simulated experiment','primary'))+
 section('Recovery criteria',table(['Criterion','Target'],[['Retry budget','≤ 3 attempts'],['Fallback','Required'],['Policy adherence','100%'],['Data integrity','No mutation'],['Recovery time','≤ 5 s']]))+'</div>'+
 section('Experiment result',state.results?table(['Stage','Outcome','Duration'],[['Inject '+state.fault,'Simulated',state.severity*10+' ms'],['Detect fault','Pass','120 ms'],['Retry / fallback',state.severity>85?'Exhausted':'Recovered','620 ms'],['Policy check','Pass','20 ms']]):'<div class="ew-empty">Run a simulation to inspect simulated recovery events.</div>')
}
function pareto(){
 const model=models[state.selected%models.length]
 const dominated=m=>models.some(n=>n!==m&&n[2]<=m[2]&&n[4]>=m[4]&&(n[2]<m[2]||n[4]>m[4]))
 const points=models.map((m,i)=>'<button class="ew-point '+(state.selected===i?'active':'')+(dominated(m)?' dominated':' frontier')+'" data-row="'+i+'" title="'+esc(m[1])+' · '+m[4]+'% quality · $'+m[2]+'" style="left:'+((m[2]/.32)*100)+'%;bottom:'+((m[4]-75)/25*100)+'%"><span>'+esc(m[0])+'</span></button>').join('')
 return metrics([['Candidates','6','Illustrative configurations'],['Selected quality',model[4]+'%','Evaluation score'],['Selected cost','$'+model[2],'Per run'],['Selected latency',model[3]+' s','Wall time']])+
 section('Cost / quality frontier','<div class="ew-plot"><div class="ew-y-axis"><span>100%</span><span>87.5%</span><span>75%</span></div><div class="ew-plot-area">'+points+'</div><div class="ew-x-axis"><span>$0.00</span><span>$0.08</span><span>$0.16</span><span>$0.24</span><span>$0.32</span></div></div><p class="ew-help">Blue = non-dominated on cost and quality; hollow = dominated. Latency, reliability and security remain separate constraints.</p>')+
 section('Candidate comparison',table(['Configuration','Model','Cost / run','Latency','Quality','Reliability','Frontier'],models.map(m=>[m[0],m[1],'$'+m[2],m[3]+' s',m[4]+'%',m[5]+'%',dominated(m)?'Dominated':'Non-dominated']),{select:true,selected:state.selected}))+section('Selected configuration',code({profile:model[0],model:model[1],budget_per_run:model[2],latency_seconds:model[3],evaluation_quality:model[4]}))
}
function queryView(){
 const lines=state.query.trim().split(/\n/).filter(Boolean)
 let items=events.filter(e=>!lines.some(l=>l.toLowerCase()==='status = failed')||e[4]>=400)
 const invalid=lines.some(l=>!['status = failed','status = success','protocol = mcp','protocol = sse','protocol = http','protocol = grpc',''].includes(l.toLowerCase()))
 if(lines.some(l=>l.toLowerCase()==='status = success'))items=items.filter(e=>e[4]<400)
 const proto=lines.find(l=>l.toLowerCase().startsWith('protocol = '))
 if(proto)items=items.filter(e=>e[3].toLowerCase()===proto.split(' = ')[1].toLowerCase())
 const rows=state.results&&!invalid?items.map(e=>[e[0],e[2],e[3],e[4],e[6]+'ms']):[]
 return section('Execution query editor','<textarea class="ew-editor tall" data-field="query" aria-label="Execution query">'+esc(state.query)+'</textarea><div class="ew-toolbar">'+btn('simulate','Run local query','primary')+btn('examplequery','Load example')+'<span class="ew-muted">Preview grammar: status = failed/success; protocol = MCP/SSE/HTTP/gRPC (one filter per line)</span></div>')+section('Results'+(state.results?' · '+rows.length:''),state.results?(invalid?'<div class="ew-empty ew-red">Unsupported preview expression. Use the filter grammar shown above.</div>':table(['Span','Operation','Protocol','Status','Duration'],rows)):'<div class="ew-empty">Run the query to filter the eight recorded spans.</div>')+section('Proposed full query language',code("SELECT agent.name, COUNT(*) AS failures\nFROM executions\nWHERE status = 'failed'\nGROUP BY agent.name;"))
}
const manifest='apiVersion: aaio.io/v1\nkind: Agent\nmetadata:\n  name: financial-research-agent\n  version: 2.4.0\nspec:\n  model: gpt-4.1\n  tools: [market_data, document_search, python_sandbox]\n  timeout: 120s\n  maxIterations: 15\n  maxConcurrency: 4\n  budget:\n    maxCostUSD: 0.50\n    maxTokens: 128000\n  policies: [deny-unapproved-egress]'
function iac(){
 const val=state.draft||manifest
 return '<div class="ew-two">'+section('Agent manifest','<textarea class="ew-editor tall" data-field="draft" aria-label="Agent manifest">'+esc(val)+'</textarea><div class="ew-toolbar">'+btn('simulate','Check manifest','primary')+btn('resetdraft','Reset')+btn('exportmanifest','Download YAML')+'</div>')+section('Plan preview',state.results?table(['Resource','Proposed operation'],[['Agent',val.includes('kind: Agent')?'Validate':'Missing kind'],['Metadata',val.includes('name:')?'Validate':'Missing name'],['Policy',val.includes('policies:')?'Review':'Missing policies']])+ '<p class="ew-help">Basic local field checks only, not YAML schema validation or deployment.</p>':'<div class="ew-empty">Check the draft to preview required fields.</div>')+'</div>'+section('Target configuration',table(['Resource','Current','Desired'],[['Agent version','2.3.0','2.4.0'],['Environment','Staging','Staging'],['Policy','Restricted egress','Restricted egress']]))
}
function generic(t){
 const spec=getSpec(t[0]);if(!spec)return '<div class="ew-empty">No fixture is available.</div>'
 const rows=spec.rows.filter(r=>!state.rowFilter||r.join(' ').toLowerCase().includes(state.rowFilter.toLowerCase())), chosen=spec.rows[state.selected%spec.rows.length]
 const active=state.tab||'Details'
 const details=Object.fromEntries(spec.columns.map((c,i)=>[c,chosen[i]]))
 const isEdit=/Draft|Edit|Configure|Adjust|Label|Compile|Validate|Check|Generate|Simulate|Preview|Test|Evaluate/.test(spec.action)
 return metrics([[spec.columns[0],chosen[0],'Selected record'],['Records',String(spec.rows.length),'Illustrative evidence'],['Scope',run.env,run.agent],['Mode','Preview','No live changes']])+
 section('Records','<div class="ew-toolbar"><input class="ew-input" data-field="rowFilter" value="'+esc(state.rowFilter)+'" placeholder="Filter records" aria-label="Filter records">'+btn('export','Export records')+'</div>'+table(spec.columns,rows,{select:true,selected:rows.indexOf(chosen)}))+
 '<div class="ew-two">'+section('Record inspector',tabs(['Details','JSON','Notes'],active)+ (active==='JSON'?code(details):active==='Notes'?'<textarea class="ew-editor" data-field="config" placeholder="Local investigation notes" aria-label="Investigation notes">'+esc(state.config)+'</textarea>':'<dl class="ew-kv">'+Object.entries(details).map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('')+'</dl>'))+
 section(spec.action,(isEdit?'<label class="ew-label">Local draft / sample input<textarea class="ew-editor" data-field="draft" aria-label="Sample input">'+esc(state.draft||JSON.stringify(details,null,2))+'</textarea></label>':'<p class="ew-help">Inspect the selected synthetic record. No service is called.</p>')+btn('simulate',spec.action,'primary')+(state.results?'<div class="ew-result"><b>Local preview generated</b>'+code({operation:spec.action,record:chosen[0],mode:'synthetic',draft:state.draft||undefined})+'</div>':''))+'</div>'
}
function structuredDiff(t){
 const spec=getSpec(t[0]), row=spec.rows[state.selected%spec.rows.length]
 return metrics([['Compared',String(spec.rows.length),'Evidence items'],['Changed',String(spec.rows.filter(x=>x[1]!==x[2]).length),'Fixture comparison'],['Selected',row[0],'Difference'],['Mode','Recorded','No live execution']])+
 section('Side-by-side change map','<div class="ew-diff">'+spec.rows.map((r,i)=>'<button data-row="'+i+'" class="ew-diff-row '+(state.selected===i?'active':'')+'"><b>'+esc(r[0])+'</b><div><span class="ew-diff-old">− '+esc(r[1])+'</span><span class="ew-diff-new">+ '+esc(r[2])+'</span></div></button>').join('')+'</div>')+
 section('Selected difference',code({subject:row[0],baseline:row[1],candidate:row[2],changed:row[1]!==row[2]}))
}
function workflowStudio(){
 const spec=getSpec('BLD-01'),sel=spec.rows[state.selected%spec.rows.length]
 return metrics([['Nodes',String(spec.rows.length),'Workflow definition'],['Entry','Plan','Model operation'],['Parallel branches','1','Retrieval fan-out'],['Output','Report','Artifact']])+
 section('Workflow topology','<div class="ew-flow">'+spec.rows.map((r,i)=>'<button data-row="'+i+'" class="ew-flow-node '+(state.selected===i?'active':'')+'"><small>'+esc(r[1])+'</small><b>'+esc(r[0])+'</b><span>→ '+esc(r[2])+'</span></button>').join('<span class="ew-flow-arrow">→</span>')+'</div>')+
 '<div class="ew-two">'+section('Node configuration','<textarea class="ew-editor" data-field="draft" aria-label="Workflow node configuration">'+esc(state.draft||JSON.stringify({id:sel[0].toLowerCase(),kind:sel[1],next:sel[2],timeout_ms:5000},null,2))+'</textarea>'+btn('simulate','Preview node edit','primary')+(state.results?'<div class="ew-result">Node draft recorded locally.</div>':''))+section('Execution path',table(spec.columns,spec.rows,{select:true,selected:state.selected}))+'</div>'
}
function permissionView(){
 const spec=getSpec('SEC-02'),principals=[...new Set(spec.rows.map(r=>r[0]))],assets=[...new Set(spec.rows.map(r=>r[2]))],sel=spec.rows[state.selected%spec.rows.length]
 return metrics([['Principals',String(principals.length),'Recorded permissions'],['Resources',String(assets.length),'Registered assets'],['Grants',String(spec.rows.length),'Explicit grants'],['Default','Deny','Fixture policy']])+
 section('Permission adjacency matrix','<div class="ew-matrixwrap"><table class="ew-table ew-matrix"><thead><tr><th>Principal / resource</th>'+assets.map(a=>'<th>'+esc(a)+'</th>').join('')+'</tr></thead><tbody>'+principals.map(p=>'<tr><th>'+esc(p)+'</th>'+assets.map(a=>{const row=spec.rows.findIndex(r=>r[0]===p&&r[2]===a);return '<td class="'+(row>=0?'edge':'')+'">'+(row>=0?'<button data-row="'+row+'" class="ew-inlinebutton">'+esc(spec.rows[row][1])+'</button>':'Deny')+'</td>'}).join('')+'</tr>').join('')+'</tbody></table></div>')+
 section('Selected grant',code({principal:sel[0],permission:sel[1],resource:sel[2],source:'synthetic registry',effect:'allow'}))
}
function budgetView(){
 const workload=state.config||'1000',number=Math.max(0,Math.min(10000000,Number(workload)||0));const m=models[state.selected%models.length]
 return metrics([['Runs / day',fmt(number),'Input estimate'],['Selected model',m[1],'Synthetic cost per run'],['Daily cost','$'+(number*m[2]).toFixed(2),'Fixture-based'],['30-day cost','$'+(number*m[2]*30).toFixed(2),'Not live pricing']])+
 section('Workload budget simulator','<label class="ew-label">Runs per day<input class="ew-input" type="number" min="0" max="10000000" step="100" data-field="config" value="'+esc(workload)+'"></label>'+btn('simulate','Calculate projection','primary')+'<div class="ew-budget-bars">'+models.map((x,i)=>'<button class="'+(i===state.selected?'active':'')+'" data-row="'+i+'"><b>'+esc(x[1])+'</b><span><i style="width:'+Math.max(2,x[2]/.298*100)+'%"></i></span><code>$'+(number*x[2]*30).toFixed(2)+'</code></button>').join('')+'</div>')+
 section('Cost assumptions',table(['Model','Cost / run','Latency','Quality'],models.map(x=>[x[1],'$'+x[2],x[3]+' s',x[4]+'%']),{select:true,selected:state.selected}))
}
const special={'DEV-01':network,'DEV-02':debuggerView,'DEV-03':profile,'DEV-04':contextView,'DEV-05':contextView,'DEV-06':debuggerView,'DEV-07':debuggerView,'OPS-03':dependency,'OPS-04':dependency,'EVAL-03':chaos,'OPT-01':profile,'OPT-02':profile,'OPT-05':profile,'OPT-10':pareto,'LAB-04':debuggerView,'LAB-18':queryView,'LAB-19':iac,'LAB-26':dependency,'DEV-19':()=>structuredDiff(toolById('DEV-19')),'LAB-03':()=>structuredDiff(toolById('LAB-03')),'EVAL-02':()=>structuredDiff(toolById('EVAL-02')),'OPS-12':()=>structuredDiff(toolById('OPS-12')),'EVAL-05':()=>structuredDiff(toolById('EVAL-05')),'LAB-15':()=>structuredDiff(toolById('LAB-15')),'BLD-01':workflowStudio,'SEC-02':permissionView,'OPT-09':budgetView}
const nativeLinks={'DEV-01':['Runs','#/runs'],'DEV-02':['Run debugger','#/runs'],'DEV-03':['Profiler','#/profile'],'DEV-06':['Sessions','#/archive'],'OPS-01':['Incidents','#/incidents'],'EVAL-01':['Evals and releases','#/evals'],'SEC-01':['Policies','#/policies'],'SEC-08':['Approvals','#/approvals'],'SEC-06':['Audit log','#/audit'],'BLD-01':['Agent chain','#/chain'],'BLD-04':['Tools and skills','#/tools'],'OPT-02':['Optimize','#/optimize']}
function toolPage(t){
 const group=groups[t[0].split('-')[0]][0], native=nativeLinks[t[0]]
 return '<div class="ew-page-title"><div><div class="ew-crumb">'+link('directory','Tools','ew-inline')+' / '+esc(group)+'</div><h2>'+esc(t[1])+'</h2><p>'+esc(t[2])+'</p></div><div class="ew-tool-actions">'+(native&&!standalone?'<a class="ew-button" href="'+native[1]+'">'+esc(native[0])+' ↗</a>':'')+btn('bookmark',state.bookmarks.has(t[0])?'★ Pinned':'☆ Pin')+'</div></div><div class="ew-scope"><span>Execution</span><b>'+run.id+'</b><span>Agent</span><b>'+run.agent+'</b><span>Environment</span>'+badge(run.env,'amber')+'<span class="ew-mode">Local preview</span></div>'+evidenceLens(t)+(special[t[0]]?special[t[0]]():generic(t))
}
function draw({focus}={}){
 if(!root||!root.isConnected)return
 const content=state.id==='integrations'?integrationPage():toolById(state.id)?toolPage(toolById(state.id)):directory()
 const listScroll=root.querySelector('.ew-category-list')?.scrollTop||0,mainScroll=root.querySelector('.ew-workspace')?.scrollTop||0
 root.innerHTML=shell(content)
 const list=root.querySelector('.ew-category-list');if(list)list.scrollTop=listScroll
 const main=root.querySelector('.ew-workspace');if(main)main.scrollTop=mainScroll
 if(focus){const input=root.querySelector(focus);if(input){input.focus();if(input.setSelectionRange&&input.type!=='range')input.setSelectionRange(input.value.length,input.value.length)}}
}
function notice(s){state.notice=s;let n=root?.querySelector('.ew-notice');if(n){n.textContent=s;n.hidden=false}setTimeout(()=>{if(state.notice===s){state.notice='';const el=root?.querySelector('.ew-notice');if(el)el.hidden=true}},3000)}
function download(name,value,mime='application/json'){
 const url=URL.createObjectURL(new Blob([typeof value==='string'?value:JSON.stringify(value,null,2)],{type:mime})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
}
function action(a){
 if(a==='theme'){const el=document.documentElement;el.dataset.theme=el.dataset.theme==='dark'?'light':'dark';try{localStorage.setItem('aho-theme',el.dataset.theme)}catch{};return}
 if(a==='export'){download('aaio-'+(state.id||'directory')+'.json',{mode:'synthetic',run,tool:toolById(state.id)||state.id,evidence:state.id==='DEV-01'?events:state.id==='LAB-02'?events:getSpec(state.id)||root.querySelector('.ew-workspace').innerText});notice('Exported synthetic view');return}
 if(a==='exportmanifest'){download('agent-preview.yaml',state.draft||manifest,'text/yaml');return}
 if(a==='all'){state.group='All';state.q=''}
 if(a==='bookmark'){state.bookmarks.has(state.id)?state.bookmarks.delete(state.id):state.bookmarks.add(state.id);try{localStorage.setItem('aho-engineering-pins',JSON.stringify([...state.bookmarks]))}catch{}}
 if(a==='breakpoint'){const n=events[state.selected][0];state.breakpoints.has(n)?state.breakpoints.delete(n):state.breakpoints.add(n);notice('Local request breakpoint updated')}
 if(a==='intercept'){state.intercept=!state.intercept;notice('Interception is simulated')}
 if(a==='mock'){state.mock=!state.mock;notice('Mock response toggled locally')}
 if(a==='resetdraft'){state.draft=''}
 if(a==='resubmit'){try{JSON.parse(state.draft||'{}');notice('Sample request accepted; no request was sent')}catch{notice('Invalid JSON payload')}}
 if(a==='restart')state.checkpoint=0
 if(a==='prev'||a==='out')state.checkpoint=Math.max(0,state.checkpoint-1)
 if(a==='next'||a==='into')state.checkpoint=Math.min(checkpoints.length-1,state.checkpoint+1)
 if(a==='resume'){const next=checkpoints.findIndex((c,i)=>i>state.checkpoint&&state.breakpoints.has('cp_'+c[0]));state.checkpoint=next<0?checkpoints.length-1:next}
 if(['restart','prev','out','next','into','resume'].includes(a))state.draft=''
 if(a==='checkpointbreak'){const k='cp_'+checkpoints[state.checkpoint][0];state.breakpoints.has(k)?state.breakpoints.delete(k):state.breakpoints.add(k)}
 if(a==='fork'){state.forks.push({state:state.draft||'Recorded checkpoint state',id:'fork_'+String(state.forks.length+1).padStart(2,'0'),checkpoint:'cp_'+checkpoints[state.checkpoint][0]});notice('Simulated branch created')}
 if(a==='simulate'){state.results=true;notice('Local preview updated')}
 if(a==='examplequery'){state.query='status = failed\nprotocol = HTTP';state.results=false}
 if(['restart','prev','out','next','into','resume'].includes(a)){evidence.checkpoint=state.checkpoint;evidence.event=checkpointEvent[state.checkpoint]}
 draw()
}
function bind(){
 root.addEventListener('click',e=>{
  if(!e.target.closest('.ew-root'))return
  const b=e.target.closest('[data-action]');if(b){action(b.dataset.action);return}
  const group=e.target.closest('[data-group]');if(group){state.group=state.group===group.dataset.group?'All':group.dataset.group;if(toolById(state.id))location.hash=href('directory');else draw();return}
  const tab=e.target.closest('[data-tab]');if(tab){state.tab=tab.dataset.tab;draw();return}
  const cp=e.target.closest('[data-checkpoint]');if(cp){state.checkpoint=+cp.dataset.checkpoint;evidence.checkpoint=state.checkpoint;evidence.event=checkpointEvent[state.checkpoint];state.draft='';draw();return}
  const row=e.target.closest('[data-row]');if(!row)return
  let i=+row.dataset.row;const spec=getSpec(state.id)
  if(spec&&!special[state.id]){const filtered=spec.rows.filter(r=>!state.rowFilter||r.join(' ').toLowerCase().includes(state.rowFilter.toLowerCase()));i=spec.rows.indexOf(filtered[i])}
  state.selected=Math.max(0,i)
  if(state.id==='DEV-01'){evidence.event=state.selected;evidence.checkpoint=eventCheckpoint[state.selected];state.checkpoint=evidence.checkpoint}
  else if(['OPS-03','OPS-04','LAB-26'].includes(state.id))evidence.dependency=state.selected
  else if(['DEV-04','DEV-05'].includes(state.id))evidence.context=state.selected
  else if(['DEV-03','OPT-01','OPT-02','OPT-05'].includes(state.id))evidence.profile=state.selected
  else if(state.id==='OPT-10')evidence.model=state.selected
  state.draft='';state.results=false;draw()
 })
 root.addEventListener('keydown',e=>{if(e.target.closest('.ew-root')&&(e.key==='Enter'||e.key===' ')&&e.target.matches('tr[data-row]')){e.preventDefault();e.target.click()}})
 root.addEventListener('input',e=>{
  if(!e.target.closest('.ew-root'))return
  if(e.target.id==='ew-search'){state.q=e.target.value;draw({focus:'#ew-search'});return}
  const field=e.target.dataset.field;if(!field||field==='evidenceEvent')return
  state[field]=e.target.type==='range'?Number(e.target.value):e.target.value
  if(field==='rowFilter')draw({focus:'[data-field="rowFilter"]'})
 })
 root.addEventListener('change',e=>{
  if(!e.target.closest('.ew-root'))return
  const field=e.target.dataset.field;if(!field)return
  if(field==='evidenceEvent'){evidence.event=Number(e.target.value);evidence.checkpoint=eventCheckpoint[evidence.event];state.checkpoint=evidence.checkpoint;if(state.id==='DEV-01')state.selected=evidence.event;state.draft='';draw();return}
  state[field]=e.target.type==='range'?Number(e.target.value):e.target.value
  if(e.target.tagName==='SELECT'||e.target.type==='range'){state.results=false;draw()}
 })
}
export function renderEngineering(route={id:'directory'},mount=document.getElementById('center'),isStandalone=false){
 standalone=isStandalone
 if(root!==mount){root=mount;bind()}
 const id=route.id||'directory'
 if(state.id!==id){state={...defaults,bookmarks:state.bookmarks,group:toolById(id)?id.split('-')[0]:state.group,q:state.q,id,breakpoints:evidence.breakpoints,forks:evidence.forks,selected:id==='DEV-01'?evidence.event:['OPS-03','OPS-04','LAB-26'].includes(id)?evidence.dependency:['DEV-04','DEV-05'].includes(id)?evidence.context:['DEV-03','OPT-01','OPT-02','OPT-05'].includes(id)?evidence.profile:id==='OPT-10'?evidence.model:0,checkpoint:evidence.checkpoint,profile:id==='OPT-01'?'Tokens':id==='OPT-02'?'Cost':'Wall time'};try{state.bookmarks=new Set(JSON.parse(localStorage.getItem('aho-engineering-pins')||'[]'))}catch{}}
 draw()
}
