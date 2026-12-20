
async function studio(desk,valid,query){
 const suites=await get('/api/evals')
 const sessions=S.fleet.threads,runs=sessions.filter(t=>t.source==='opik')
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
     else if(r.expected){old.expected=r.expected;old.a=r.a}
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
 const canonical=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))):v)
 function passes(text,ref){
   const a=text.trim(),b=ref.trim()
   if(!a||!b)return null
   if(d.metric==='contains')return a.includes(b)
   if(d.metric==='fold')return a.toLowerCase()===b.toLowerCase()
   if(d.metric==='json'){try{return canonical(JSON.parse(a))===canonical(JSON.parse(b))}catch{return false}}
   if(d.metric==='number')return Number.isFinite(+b)&&+a===+b
   if(d.metric==='words')return b.toLowerCase().split(/\s+/).every(w=>a.toLowerCase().split(/\s+/).includes(w))
   return a===b
 }
 const score=r=>{
  const a=passes(r.a,r.expected),b=passes(r.b,r.expected)
  return !r.input.trim()||a==null||b==null?'Unscored':a===b?(a?'Passed':'Failed'):a?'Regressed':'Fixed'
 }
 const rowsBy=f=>d.rows.filter(r=>f==='all'||score(r)===f||(f==='issues'&&['Failed','Regressed','Unscored'].includes(score(r))))
 const exportCases=rows=>rows.map(r=>({input:r.input,expected_output:r.expected}))
 const graded=()=>d.rows.filter(r=>score(r)!=='Unscored')
 desk.innerHTML=`<div class="instrument-bar">${tabs([['job','Workbench'],['versions','History'],['baseline','Recorded evals'],['reports','Imported trials · '+runs.length]],'job',v=>{
   for(const el of desk.querySelectorAll('[data-sheet]'))el.hidden=el.dataset.sheet!==v
   if(v==='versions')historyList()
 })}<span class="spacer"></span><small>Drafts stay in this tab</small></div>
 <section data-sheet="job" id="job"></section><section data-sheet="versions" id="versions" hidden></section>
 __REPORTS__`
 const editor=$('#job')
 function historyList(){
  $('#versions').innerHTML=panel('Saved comparisons',table(['Experiment','Metric','Cases','B passed','Saved',''],state.versions.map((v,i)=>[safe(v.name),safe(v.metric),v.rows.length,v.passed,safe(new Date(v.ts).toLocaleString()),`<button class="btn sm" data-restore="${i}">Restore</button>`])))+'<p>Save a version before changing your prompts or cases. Keep the last 20 versions in this tab.</p>'
  $('#versions').querySelectorAll('[data-restore]').forEach(b=>b.onclick=()=>{
   const {ts,passed,...rest}=state.versions[+b.dataset.restore]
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
    for(const k of ['a','b'])tr.querySelector('[data-key="'+k+'"]').dataset.ok=String(passes(r[k],r.expected))
   }
   $('#undo-case').disabled=!undo.length
   $('#save-regressions').disabled=!rowsBy('Regressed').length
   $('#case-count').textContent=d.sample?'Example answers':d.rows.length+' cases'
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
  <div class="instrument-bar"><small id="lab-status">Scores update as you edit answers. Run a model to regenerate them after prompt changes.</small>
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
  editor.onfocusin=e=>{if(e.target.matches('textarea,#experiment-name'))remember()}
  editor.oninput=e=>{
    const el=e.target
    if(el.dataset.key)d.rows[+el.closest('[data-case]').dataset.case][el.dataset.key]=el.value
    else if(el.dataset.prompt)d[el.dataset.prompt]=el.value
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
    state.versions.unshift({...structuredClone(d),ts:Date.now(),passed})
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
  $('#promote').onclick=()=>change(()=>{d.a=d.b;for(const r of d.rows)r.a=r.b})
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
     change(()=>merge(rows.map(x=>({input:x.input,expected:String(x.expected_output??x.expected??''),a:String(x.a??''),b:String(x.b??'')}))))
    }catch(e){toast(e.message,'err')}
  }
  $('#job-export').onclick=()=>{
    if(!d.b.trim()||!d.rows.length||d.rows.some(r=>!r.input.trim()||!r.expected.trim()))return toast('Complete the candidate prompt, inputs and references.','err')
    if(!['contains','exact'].includes(d.metric))return toast('The external runner supports Exact match and Contains.','err')
    if(!$('#limit').checkValidity()||!$('#limit').value||!$('#provider').value.trim())return toast('Enter a model and a trial limit of 1–100.','err')
    downloadJson('job.json',{name:d.name,metric:d.metric,system:d.b,algorithm:$('#algorithm').value,model:$('#provider').value,trials:+$('#limit').value,examples:exportCases(d.rows)})
  }

  $('#tune').onclick=()=>{
   const pool=d.rows.filter(r=>r.input.trim()&&r.expected.trim()&&r.a.trim())
   if(pool.length<2)return toast('Add at least two cases with reference and baseline answers.','err')
   const transforms=[['Original',s=>s],['Strip punctuation',s=>s.trim().replace(/[.!?,]+$/,'')],['First word',s=>s.trim().split(/[\s,.!?]/)[0]],['First line',s=>s.trim().split('\n')[0]],['Last line',s=>s.trim().split('\n').at(-1)],['Lowercase',s=>s.toLowerCase()],['Uppercase',s=>s.toUpperCase()],['Remove code fence',s=>s.replace(/^```\w*\s*|\s*```$/g,'')]]
   const split=Math.floor(pool.length*.8),training=pool.slice(0,split),test=pool.slice(split)
   const count=(set,f)=>set.filter(r=>passes(f(r.a),r.expected)).length
   const [name,best]=transforms.sort((a,b)=>count(training,b[1])-count(training,a[1]))[0]
   change(()=>{for(const r of d.rows)r.b=best(r.a)})
   $('#lab-status').textContent=name+' applied to A → B · '+count(training,best)+'/'+split+' training · '+count(test,best)+'/'+test.length+' held out · formatting only'
  }
  $('#cancel-run').onclick=()=>job?.abort()
  $('#run-model').onclick=async()=>{
    const model=$('#model-name').value.trim(),target=$('#model-target').value,progress=$('#progress')
    if(!model||model.includes('cloud')||!d.rows.length||d.rows.some(r=>!r.input.trim())){progress.textContent='Enter a local model and complete each input.';return}
    const controller=job=new AbortController(),signal=controller.signal
    const controls=[...editor.querySelectorAll('button:not(#cancel-run),input,select,textarea')].filter(el=>!el.disabled)
    remember()
    controls.forEach(el=>el.disabled=true);$('#cancel-run').disabled=false
    let n=0
    const total=d.rows.length*target.length
    try{
     for(const r of d.rows)for(const col of target){
       if(!valid())return
       progress.textContent='Running '+(n+1)+' of '+total
       const res=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.any([signal,AbortSignal.timeout(120000)]),headers:{'content-type':'application/json'},body:JSON.stringify({model,stream:false,messages:[{role:'system',content:d[col]},{role:'user',content:r.input}]})})
       if(!res.ok)throw Error('Local model returned '+res.status+'. Check the model name.')
       const answer=(await res.json()).message?.content
       if(typeof answer!=='string')throw Error('Local model returned no answer')
       if(!valid())return
       r[col]=answer;n++;d.sample=false
       const el=editor.querySelector(`[data-case="${d.rows.indexOf(r)}"] [data-key="${col}"]`)
       if(el)el.value=answer
       summary()
     }
     progress.textContent='Completed '+n+' responses'
    }catch(e){progress.textContent=signal.aborted?'Stopped after '+n:e instanceof TypeError?'Cannot reach the local server. Check the server and browser origin permissions.':e.message}
    finally{controls.forEach(el=>el.disabled=false);if(valid()){$('#cancel-run').disabled=true;summary()};job=null}
  }
 }
 draw()

