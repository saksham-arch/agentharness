// A keyboard- and pointer-operated split pane for the recorded event inspector.
const details=document.getElementById('details')
let width=360
try { width=Number(localStorage.getItem('aho-inspector-width'))||width } catch {}
function setWidth(value,handle){
 width=Math.round(Math.max(280,Math.min(640,innerWidth-500,value)))
 document.documentElement.style.setProperty('--inspector-width',width+'px')
 handle?.setAttribute('aria-valuenow',String(width))
 try{localStorage.setItem('aho-inspector-width',String(width))}catch{}
}
setWidth(width)
function mount(){
 if(details.querySelector('.inspector-resizer'))return
 const handle=document.createElement('div');handle.className='inspector-resizer';handle.tabIndex=0
 handle.setAttribute('role','separator');handle.setAttribute('aria-label','Inspector width');handle.setAttribute('aria-orientation','vertical');handle.setAttribute('aria-valuemin','280');handle.setAttribute('aria-valuemax','640');handle.setAttribute('aria-valuenow',String(width));details.prepend(handle)
 handle.onkeydown=e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();setWidth(e.key==='Home'?280:e.key==='End'?640:width+(e.key==='ArrowLeft'?24:-24),handle)}
 handle.onpointerdown=e=>{e.preventDefault();handle.setPointerCapture(e.pointerId);handle.dataset.dragging='true'}
 handle.onpointermove=e=>{if(handle.hasPointerCapture(e.pointerId))setWidth(innerWidth-e.clientX,handle)}
 handle.onpointerup=e=>{if(handle.hasPointerCapture(e.pointerId))handle.releasePointerCapture(e.pointerId);delete handle.dataset.dragging}
 handle.onlostpointercapture=()=>delete handle.dataset.dragging
}
new MutationObserver(mount).observe(details,{childList:true});mount()
