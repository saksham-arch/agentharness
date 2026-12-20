// Shared pointer/focus-following tab plate. Chart labels remain unaffected.
const selector='.tabs-line,.seg,.insp-tabs',mounted=new WeakMap(),positions=new Map(),live=new Set()
function mount(nav,index){
 if(mounted.has(nav))return
 nav.classList.add('spring-tabs')
 const scope=location.hash.split('?')[0].split('/').slice(0,3).join('/'),key=scope+':'+(nav.dataset.segment||nav.getAttribute('aria-label')||index)
 const plate=document.createElement('span');plate.className='run-tab-plate';plate.setAttribute('aria-hidden','true');nav.prepend(plate)
 let animation=null,initialized=false,hover=null
 const selected=()=>nav.querySelector(':scope > .on,:scope > [aria-selected="true"],:scope > [aria-pressed="true"]')
 const move=(target,instant=false)=>{
  if(!nav.isConnected)return
  if(!target){plate.hidden=true;return}plate.hidden=false
  const bounds=nav.getBoundingClientRect(),rect=target.getBoundingClientRect(),x=rect.left-bounds.left-nav.clientLeft+nav.scrollLeft,y=rect.top-bounds.top-nav.clientTop+nav.scrollTop,w=rect.width,h=rect.height
  const current=plate.getBoundingClientRect(),prior=positions.get(key),from=initialized?current.left-bounds.left-nav.clientLeft+nav.scrollLeft:prior?.x??x,fromY=initialized?current.top-bounds.top-nav.clientTop+nav.scrollTop:prior?.y??y,fromW=initialized?current.width:prior?.w??w
  animation?.cancel();plate.style.transform=`translate(${x}px,${y}px)`;plate.style.width=`${w}px`;plate.style.height=`${h}px`
  if(!instant&&!matchMedia('(prefers-reduced-motion: reduce)').matches&&(Math.abs(x-from)>1||Math.abs(y-fromY)>1)){
   const direction=Math.sign(x-from),over=Math.min(12,Math.abs(x-from)*.12)
   animation=plate.animate([{transform:`translate(${from}px,${fromY}px)`,width:`${fromW}px`,offset:0},{transform:`translate(${x+direction*over}px,${y}px)`,width:`${w}px`,offset:.68},{transform:`translate(${x-direction*over*.3}px,${y}px)`,width:`${w}px`,offset:.86},{transform:`translate(${x}px,${y}px)`,width:`${w}px`,offset:1}],{duration:430,easing:'cubic-bezier(.2,.75,.3,1)'})
  }
  initialized=true;positions.set(key,{x,y,w});if(positions.size>100)positions.delete(positions.keys().next().value)
 }
 const control=e=>{const a=e.target.closest('a,button');return a?.parentElement===nav&&!a.disabled?a:null}
 nav.addEventListener('pointerover',e=>{const a=control(e);if(a&&a!==hover){hover=a;move(a)}})
 nav.addEventListener('pointerleave',()=>{hover=null;move(selected())})
 nav.addEventListener('focusin',e=>{const a=control(e);if(a)move(a)})
 nav.addEventListener('focusout',e=>{if(!nav.contains(e.relatedTarget))move(selected())})
 nav.addEventListener('click',()=>queueMicrotask(()=>{if(nav.isConnected)move(hover||selected())}))
 const resize=new ResizeObserver(()=>move(hover||selected(),true));resize.observe(nav)
 mounted.set(nav,{refresh:()=>move(hover||selected()),destroy:()=>{resize.disconnect();animation?.cancel()}});live.add(nav)
 move(selected(),!positions.has(key))
}
const root=document.getElementById('frame');let queued=false
new MutationObserver(records=>{
 for(const r of records)if(r.type==='attributes'&&r.target.matches('a,button'))mounted.get(r.target.parentElement)?.refresh()
 if(queued||!records.some(r=>r.type==='childList'))return;queued=true
 requestAnimationFrame(()=>{queued=false;for(const nav of live)if(!nav.isConnected){mounted.get(nav)?.destroy();live.delete(nav)}root.querySelectorAll(selector).forEach(mount)})
}).observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:['class','aria-selected','aria-pressed']})
