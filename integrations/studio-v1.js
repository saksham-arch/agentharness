async function studio(desk,valid,query){
 const suites=await get('/api/evals')
 if(!valid())return
 const sessions=S.fleet.threads
 const runs=sessions.filter(t=>t.source==='opik')
 const methods=['MetaPromptOptimizer','GepaOptimizer','EvolutionaryOptimizer','HierarchicalReflectiveOptimizer','FewShotBayesianOptimizer']
 const reviewed=query.queue?examplesFrom(await queue()):null
 if(!valid())return
 const examples=reviewed??[{input:'Is the return window open on day 12 of a 30 day policy?',expected_output:'Yes'},{input:'Can an order ship without a delivery address?',expected_output:'No'}]
 const candidates=suites.flatMap(s=>s.versions.map(v=>({...v,suite:s.suite}))).sort((a,b)=>b.pass/b.runs-a.pass/a.runs)
 desk.innerHTML=`<div class="instrument-bar">${tabs([['job','New optimization'],['reports','Results · '+runs.length],['test','Score outputs'],['baseline','Recorded evals']],'job',v=>{for(const el of desk.querySelectorAll('[data-sheet]'))el.hidden=el.dataset.sheet!==v})}<a class="btn sm" href="#/sources">Import result</a></div>
 <form id="job" data-sheet="job" class="studio-layout">
 ${panel('01   Prompt & search',`<div class="job-fields">
 <label>Dataset name<input class="field" name="name" required value="support-policy"></label>
 <label>Optimizer<select class="field" name="algorithm">${options(methods.map(m=>[m,m.replace('Optimizer','')]))}</select></label>
 <label>Model<input class="field" name="model" required value="openai/gpt-4o-mini"></label>
 <label>Metric<select class="field" name="metric"><option value="exact">Exact match</option><option value="contains">Contains</option></select></label>
 <label>Trial limit<input class="field" type="number" min="1" max="100" value="5" name="trials" required></label></div>
 <label>System prompt<textarea class="field" name="system" required rows="4">Answer the policy question with only Yes or No.</textarea></label>
 <p>User message · <code>{input}</code></p>`)}
 ${panel('02   Evaluation examples',`<div class="instrument-bar"><select class="field" id="seed" aria-label="Copy user prompts from session">${options([['','Copy prompts from a session…'],...sessions.map(t=>[t.id,t.title])])}</select><button type="button" class="btn sm" id="seed-load">Append</button></div>
 <label>JSON array · input and expected_output<textarea rows="12" class="field" name="data" required spellcheck="false">${safe(JSON.stringify(examples,null,2))}</textarea></label>
 <div class="instrument-bar"><button class="btn primary">Download job</button><a class="btn" download href="/bridges/optimize.py">Get Python runner</a></div><output id="job-status">${reviewed?reviewed.length+' reviewed cases loaded':'Example dataset · replace before running'}</output>`)}
 <section class="deck card" style="grid-column:1/-1"><h2>03   Run locally</h2><p>Install <code>opik-optimizer==3.2.0</code> and configure Opik and your model provider locally. Check the job with <code>python optimize.py job.json</code>. Add <code>--run</code> to send the examples to your configured services. Model charges may apply.</p><p>Review the resulting JSON before you <a href="#/sources">import it into the workspace</a>.</p></section>
 </form>
 <div data-sheet="test" hidden>
 ${panel('Compare saved outputs',`<p>Use the examples and metric from New optimization. Paste each candidate’s responses as a JSON array of strings in example order. Scoring runs in this browser.</p>
 <div class="studio-layout"><label>Candidate A<textarea id="answer-a" class="field" rows="5" placeholder='["Yes", "No"]'></textarea></label>
 <label>Candidate B<textarea id="answer-b" class="field" rows="5" placeholder='["Yes", "Yes"]'></textarea></label></div>
 <div class="instrument-bar"><button class="btn primary" id="grade-outputs">Score both</button><small id="score-status"></small></div>`)}
 <div id="comparison"></div></div>
 <div data-sheet="reports" hidden><div class="instrument-bar"><select class="field" id="report" aria-label="Optimization run">${options(runs.map(t=>[t.id,t.title+' · '+t.id]))}</select></div><div id="history"></div></div>
 <div data-sheet="baseline" hidden>${panel('Recorded evaluations · ranked by pass rate',table(['Suite','Version','Passed','Runs','Pass rate'],candidates.map(v=>[safe(v.suite),safe(v.version),v.pass,v.runs,v.runs?(100*v.pass/v.runs).toFixed(1)+'%':'—'])))}
 <a class="btn" href="#/evals">Compare paired cases</a></div>`
 const form=$('#job'),status=$('#job-status')
 const read=()=>{
   const examples=JSON.parse(form.elements.data.value)
   if(!Array.isArray(examples))throw Error('Enter a JSON array of examples')
   return examples
 }
 $('#grade-outputs').onclick=()=>{
   const area=$('#comparison')
   area.innerHTML=''
   try{
    const examples=read(),metric=form.elements.metric.value
    if(!examples.length||examples.some(x=>typeof x?.expected_output!=='string'||!x.expected_output.trim()||typeof x?.input!=='string'||!x.input.trim()))throw Error('Check inputs and expected outputs in New optimization.')
    const candidates=['#answer-a','#answer-b'].map(selector=>JSON.parse($(selector).value))
    if(candidates.some(c=>!Array.isArray(c)||c.length!==examples.length||c.some(v=>typeof v!=='string')))throw Error('Each candidate must have exactly '+examples.length+' text responses.')
    const rows=examples.map(({input,expected_output},i)=>{
     const [a,b]=candidates.map(c=>c[i])
     const pass=v=>metric==='contains'?v.trim().includes(expected_output.trim()):v.trim()===expected_output.trim()
     return {input,expected_output,a,b,passedA:pass(a),passedB:pass(b),change:pass(a)===pass(b)?(pass(a)?'Both passed':'Both failed'):pass(a)?'Regressed':'Fixed'}
    })
    const regressions=rows.filter(x=>x.change==='Regressed')
    $('#score-status').textContent=examples.length+' paired examples · '+metric
    area.innerHTML=strip([['A passed',rows.filter(x=>x.passedA).length],['B passed',rows.filter(x=>x.passedB).length],['Regressions',regressions.length],['Fixed',rows.filter(x=>x.change==='Fixed').length]])+
      panel('Paired results',table(['Input','Expected','A','B','Change'],rows.map(x=>[safe(x.input),safe(x.expected_output),safe(x.a),safe(x.b),pill(x.change,x.change==='Regressed'?'negative':x.passedB?'positive':'neutral')])))+
      '<div class="instrument-bar"><button class="btn" id="save-scored">Export comparison</button><button class="btn" id="save-regressions" '+(regressions.length?'':'disabled')+'>Export regressions</button></div>'
    $('#save-scored').onclick=()=>downloadJson('comparison.json',{metric,rows})
    $('#save-regressions').onclick=()=>downloadJson('regressions.json',regressions.map(({input,expected_output})=>({input,expected_output})))
   }catch(e){$('#score-status').textContent=e.message}
 }
 for(const el of [form,$('#answer-a'),$('#answer-b')])el.addEventListener('input',()=>{$('#comparison').innerHTML='';$('#score-status').textContent=''})
 $('#seed-load').onclick=async()=>{
  const id=$('#seed').value
  if(!id){status.textContent='Select a session first.';return}
  try{
   const messages=[]
   for(let i=0;i<5000;i+=500){
    const events=await get('/api/threads/'+enc(id)+'/events?limit=500&offset='+i)
    for(const e of events)if(e.kind==='message.user'&&e.data?.text)messages.push({input:e.data.text,expected_output:''})
    if(events.length<500)break
   }
   form.elements.data.value=JSON.stringify([...read(),...messages],null,2);form.dispatchEvent(new Event('input'))
   status.textContent=messages.length+' prompts added from the first 5,000 events. Fill in expected outputs.'
  }catch(e){status.textContent=e.message}
 }
 form.onsubmit=e=>{
   e.preventDefault()
   try{
    const {data,trials,...config}=Object.fromEntries(new FormData(form))
    const examples=read()
    if(!examples.length||!examples.every(x=>['input','expected_output'].every(k=>typeof x?.[k]==='string'&&x[k].trim())))throw Error('Every example needs input and expected_output text.')
    downloadJson('job.json',{...config,trials:+trials,examples})
    status.textContent=examples.length+' examples exported · no API calls made'
   }catch(err){status.textContent=err.message}
 }
 const report=$('#report'),historyPanel=$('#history')
 report.onchange=async()=>{
   const id=report.value
   if(!id){report.hidden=true;historyPanel.innerHTML=panel('No results yet','Import an Opik optimization result to compare prompts and inspect trials.');return}
   const {opik:r}=await get('/api/profile/'+enc(id))
   if(!valid()||report.value!==id)return
   const dump=x=>'<pre>'+safe(JSON.stringify(x,null,2))+'</pre>'
   historyPanel.innerHTML=strip([['Initial score',safe(r.initial_score)],['Best score',safe(r.score)],['Model calls',safe(r.llm_calls)],['Cost',r.llm_cost_total==null?'—':cash(r.llm_cost_total)]])+
    '<div class="studio-layout">'+panel('Initial prompt',dump(r.initial_prompt))+panel('Selected prompt',dump(r.prompt))+'</div>'+
    panel('Trial history · '+r.metric_name,(Array.isArray(r.history)?r.history:[]).map((x,i)=>'<details><summary>Round '+(i+1)+' · '+safe(x.score??x.best_score??'Inspect trials')+'</summary>'+dump(x)+'</details>').join('')||'No trial history reported')+panel('Run details',dump(r.details))
 }
 await report.onchange()
}


