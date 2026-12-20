 const recent=threads.slice(0,8)
 const failed=threads.filter(t=>t.status==='failed'||t.outcome==='failed'||t.outcome==='fail').slice(0,8)
 const waiting=threads.filter(t=>t.waiting||t.outcome==='waiting').slice(0,8)
 const sets={Recent:recent,Failed:failed,Waiting:waiting}
 const signature=JSON.stringify([page,...Object.values(sets).flat().map(t=>[t.id,t.status,t.updatedAt])])
 if(current?.dataset.signature===signature)return
 current?.remove()
 const foot=document.createElement('footer'),btn=document.createElement('button'),canvas=document.createElement('canvas')
 foot.className='pixel-foot'
 foot.dataset.signature=signature
 btn.type='button'
 btn.className='shore-art'
 btn.setAttribute('aria-label','Change the landscape')
 canvas.width=208;canvas.height=43
 btn.append(canvas);foot.append(btn);root.append(foot)
 const controls=document.createElement('div'),caption=document.createElement('span')
 controls.className='shore-controls'
 controls.setAttribute('role','group')
 controls.setAttribute('aria-label','Run lights')
 caption.textContent='Run lights'
 controls.append(caption);foot.append(controls)
 const hint=document.createElement('span')
 hint.className='shore-hint'
 controls.append(hint)
 const preview=document.createElement('div'),name=document.createElement('b'),details=document.createElement('span')
 preview.className='shore-preview'
 preview.setAttribute('role','tooltip')
 preview.append(name,details);foot.append(preview)
 const reset=()=>{preview.hidden=true}
 reset()
 const filters=[],lamps=[]
 function renderLights(filter){
  reset()
  for(const f of filters)f.setAttribute('aria-pressed',String(f.textContent===filter))
  for(const l of lamps)l.remove()
  lamps.length=0
  const runs=sets[filter].slice().reverse()
  hint.textContent=runs.length?'Oldest to newest · Select a light to open':'No runs in this workspace'
  for(const [i,t] of runs.entries()){
   const lamp=document.createElement('a')
   const status=t.waiting?'Waiting':t.status
   const stats=t.stats||{}
   const info=[status,fmtMs(stats.durationMs),(stats.toolErrors??0)+' tool error'+(stats.toolErrors===1?'':'s'),fmtCost(stats.costUsd)+' est.'].join(' · ')
   const label=[t.title,t.project,info].filter(Boolean).join(' · ')
   lamp.className='shore-light'
   lamp.href='#/run/'+encodeURIComponent(t.id)+'/trajectory'
   lamp.setAttribute('aria-label','Inspect '+label)
   lamp.style.setProperty('--x',(6+88*(i+.5)/runs.length)+'%')
   lamp.style.setProperty('--delay',(-i*1.71)+'s')
   lamp.style.setProperty('--light',t.waiting?'#ffd260':t.status==='failed'||t.outcome==='failed'||t.outcome==='fail'?'#ff846a':t.status==='running'?'#8bdafe':'#fff3bf')
   const show=()=>{
    name.textContent=t.title;details.textContent=info;preview.hidden=false
    const x=lamp.offsetLeft-preview.offsetWidth/2
    preview.style.left=Math.max(6,Math.min(x,foot.clientWidth-preview.offsetWidth-6))+'px'
   }
   lamp.onfocus=lamp.onpointerenter=show
   lamp.onblur=reset
   lamp.onpointerleave=()=>{if(document.activeElement!==lamp)reset()}
   lamp.onkeydown=e=>{
     if(e.key==='Escape')reset()
     if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
       e.preventDefault();e.stopPropagation()
       lamps[(i+(e.key==='ArrowLeft'?-1:1)+runs.length)%runs.length].focus()
     }
   }
   foot.append(lamp);lamps.push(lamp)
  }
 }
 for(const [key,rows] of Object.entries(sets)){
  const b=document.createElement('button')
  b.type='button';b.textContent=key;b.disabled=!rows.length
  b.onclick=()=>renderLights(key)
  filters.push(b);controls.insertBefore(b,hint)
 }
 renderLights('Recent')
 const meteor=document.createElement('i')
 meteor.className='shore-meteor'
 foot.append(meteor)

