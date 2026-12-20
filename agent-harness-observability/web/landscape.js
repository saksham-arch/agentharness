// One continuous valley across routes. Each row is a time of day, from high sky to water.
const colors = [
  ['#102233','#214664','#527f98','#80b8bf','#ffdea3','#fff4cb','#507989','#315664','#203e4b','#10232e'],
  ['#202137','#473d62','#a6616c','#fb9264','#ffcb80','#fff2ae','#885364','#593c54','#362d46','#1d192b'],
  ['#191d3c','#393565','#825084','#d06177','#ffa174','#ffcf8e','#634669','#413556','#27253f','#14162a'],
  ['#0c152a','#202957','#434272','#85577d','#e48480','#ffe2b5','#423d66','#2c2c50','#1c2039','#0e1224']
].map(row=>row.map(hex=>hex.slice(1).match(/../g).map(channel=>parseInt(channel,16))))

const clamp = t=>Math.max(0,Math.min(1,t))
function smooth(t) {
  t=clamp(t)
  return t*t*(3-2*t)
}
function palette(t) {
  const stops=[0,.5,.77,1]
  const i=t<stops[1]?0:t<stops[2]?1:2
  const f=smooth((t-stops[i])/(stops[i+1]-stops[i]))
  return colors[i].map((rgb,j)=>'rgb('+rgb.map((v,k)=>Math.round(v+(colors[i+1][j][k]-v)*f)).join(',')+')')
}

// Build fixed pixel silhouettes and scatter points only when the viewport changes.
function valley(w,h) {
  let seed=632
  const rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)
  const scatter=(count,make)=>Array.from({length:Math.ceil(count)},make)
  const stars=scatter(w*h/330,()=>[Math.floor(rand()*w),Math.floor(rand()*h),rand()])
  seed=247
  const clouds=scatter(w/11,()=>[Math.floor(rand()*w)-14,Math.floor(rand()*38)-23,3+Math.floor(rand()*19),rand()])
  const ripples=scatter(w*.8,()=>[Math.floor(rand()*w),30+Math.floor(rand()*18),1+Math.floor(rand()*8),rand()])
  const glints=scatter(35,()=>[rand()-.5,30+Math.floor(rand()*17),1+Math.floor(rand()*6),rand()])
  const ridges=scatter(3,(_,i)=>{
    const path=new Path2D()
    let noise=0
    for(let x=0;x<w;x++){
      noise=noise*.92+rand()*2-1
      const u=x/w
      const peak=5+i*8+noise+Math.sin(u*31+i)*4+Math.sin(x*.18+i)*2+Math.sin(x*.39)
      const pass=17+i*5-Math.abs(u-.74)*(95-i*14)
      const y=Math.min(29,Math.round(Math.max(pass,peak)))
      path.rect(x,y,1,30-y)
    }
    return path
  })
  const shore=new Path2D()
  function pine(x,y,height) {
    shore.rect(x,y-height,1,height)
    for(let k=2;k<height-1;k++){
      const half=Math.floor((k+rand()*3)/5)
      shore.rect(x-half,y-height+k,half*2+1,1)
    }
  }
  for(let x=0;x<w;x++){
    const y=Math.round(53-Math.abs(x/w-.54)*42+Math.sin(x/10)*2+rand())
    if(y<48)shore.rect(x,y,1,48-y)
    if(y<43&&rand()<.26)pine(x,y+1,Math.floor(5+rand()*16))
  }
  pine(10,35,25)
  pine(w-12,36,23)
  return {stars,clouds,ripples,glints,ridges,shore}
}

function paint(ctx,scene,t) {
  const {width:w,height:h}=ctx.canvas
  const horizon=h-48, p=palette(t)
  const x=w*(.62+.14*t), y=-27+53*t
  const dusk=smooth((t-.46)/.54), light=1-smooth((t-.72)/.28)
  ctx.setTransform(1,0,0,1,0,horizon)
  ctx.clearRect(0,-horizon,w,h)
  const sky=ctx.createLinearGradient(0,-Math.max(45,horizon),0,30)
  for(const [pos,c] of [[0,'transparent'],[.48,p[0]],[.74,p[1]],[.88,p[2]],[.94,p[3]],[1,p[4]]])sky.addColorStop(pos,c)
  ctx.fillStyle=sky
  ctx.fillRect(0,-horizon,w,h-18)
  ctx.fillStyle='#fff5d9'
  for(const [sx,sy,a] of scene.stars){
    ctx.globalAlpha=(.08+.87*dusk)*a*smooth(sy/h)*smooth((h-36-sy)/32)
    ctx.fillRect(sx,sy-horizon,1,1)
  }
  const glow=ctx.createRadialGradient(x,y,5,x,y,48)
  glow.addColorStop(0,p[5])
  glow.addColorStop(1,'transparent')
  ctx.fillStyle=glow
  ctx.globalAlpha=.13+.5*light
  ctx.fillRect(x-48,y-48,96,96)
  ctx.globalAlpha=1
  ctx.fillStyle=p[5]
  for(let i=-7;i<=7;i++){
    const r=Math.round(Math.sqrt(52-i*i))
    ctx.fillRect(Math.round(x)-r,Math.round(y)+i,2*r+1,1)
  }
  for(const [cx,cy,len,a] of scene.clouds){
    ctx.fillStyle=p[a<.6?3:4]
    ctx.globalAlpha=.17+.36*a
    ctx.fillRect(Math.round(cx+t*(9+18*a)),cy,len,1)
  }
  ctx.globalAlpha=1
  scene.ridges.forEach((path,i)=>{
    ctx.fillStyle=p[6+i]
    ctx.fill(path)
  })
  const lake=ctx.createLinearGradient(0,30,0,48)
  lake.addColorStop(0,p[6])
  lake.addColorStop(1,p[8])
  ctx.fillStyle=lake
  ctx.fillRect(0,30,w,18)
  ctx.globalAlpha=.55
  for(const [rx,ry,len,a] of scene.ripples){
    ctx.fillStyle=p[a<.55?7:8]
    ctx.fillRect(rx,ry,len,1)
  }
  for(const [offset,ry,len,a] of scene.glints){
    ctx.globalAlpha=(.08+.92*light)*(.4+.6*a)
    ctx.fillStyle=p[a<.6?4:5]
    ctx.fillRect(Math.round(x+offset*(18+ry-30)-len/2),ry,len,1)
  }
  ctx.globalAlpha=1
  ctx.fillStyle=p[9]
  ctx.fill(scene.shore)
  ctx.canvas.style.setProperty('--reveal',String(smooth(t)))
}

// Leave time for the sun to set in the open space below the last card,
// even when the main page is many screens long.
function scrollTime(el) {
  const range=el.scrollHeight-el.clientHeight
  if(range<=1)return .59
  // scrollTop is fractional at browser zoom, while scrollHeight and clientHeight are rounded.
  if(range-el.scrollTop<=1)return 1
  const depth=clamp(el.scrollTop/range)
  if(depth<=.5)return depth
  const remaining=range*(1-depth)
  const end=smooth(1-remaining/(innerWidth<=700?150:220))
  const weight=.48*smooth((range-440)/840)
  const u=2*depth-1
  return depth-.5*weight*u*u*(1-end)
}

export function landscape(root) {
  if(document.getElementById('observatory-sky'))return
  const canvas=document.createElement('canvas')
  canvas.id='observatory-sky'
  canvas.setAttribute('aria-hidden','true')
  document.body.prepend(canvas)
  const ctx=canvas.getContext('2d')
  if(!ctx)return
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let scene,position,frame,lastTime
  function draw(now) {
    frame=0
    const unit=canvas.clientWidth<=700?2:3
    const w=Math.max(1,Math.round(canvas.clientWidth/unit)),h=Math.max(1,Math.round(canvas.clientHeight/unit))
    const resized=!scene||canvas.width!==w||canvas.height!==h
    if(resized){
      canvas.width=w
      canvas.height=h
      scene=valley(w,h)
    }
    const el=innerWidth<=700?document.scrollingElement:root
    const target=reduced.matches ? .59 : scrollTime(el)
    if(!resized&&target===position)return
    const elapsed=lastTime==null ? 16 : now-lastTime
    lastTime=now
    if(position==null||reduced.matches)position=target
    else position+=(target-position)*(1-Math.exp(-elapsed/115))
    if(Math.abs(position-target)<.001)position=target
    paint(ctx,scene,position)
    if(position!==target)schedule()
    else lastTime=undefined
  }
  function schedule(){
    if(!frame)frame=requestAnimationFrame(draw)
  }
  root.addEventListener('scroll',schedule,{passive:true})
  window.addEventListener('scroll',schedule,{passive:true})
  reduced.addEventListener('change',schedule)
  const sizes=new ResizeObserver(schedule)
  function observe(){
    sizes.disconnect()
    for(const el of [canvas,root,...root.children])sizes.observe(el)
    schedule()
  }
  new MutationObserver(observe).observe(root,{childList:true})
  observe()
}
