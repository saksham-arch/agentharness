/* AnalyticsLineChart geometry and tooltip presentation adapted from Cult UI.
 * MIT © Nolly Studio / Jordan-Gilliam. Source and license: web-src/cult-ui.
 * Static rendering, zero-delay labels, recorded values only. */
import { esc } from './lib.js'
let chartId=0
const bound=new WeakSet()
export function analyticsChart(rows,{title,unit,format=String,kind='line',tone='latency',note=''}) {
 const data=rows.filter(r=>typeof r.value==='number'&&Number.isFinite(r.value)&&r.value>=0).slice(0,100)
 if(!data.length)return ''
 const id=`cult-chart-${++chartId}`,W=600,H=190,pad={t:20,r:20,b:30,l:64},iw=W-pad.l-pad.r,ih=H-pad.t-pad.b
 const max=Math.max(...data.map(d=>d.value),Number.EPSILON)
 const points=data.map((d,i)=>({...d,x:pad.l+(kind==='bar'?(i+.5)/data.length:data.length===1?.5:i/(data.length-1))*iw,y:pad.t+ih-(d.value/max)*ih}))
 const path=points.map((p,i)=>`${i?'L':'M'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')
 const bw=Math.min(36,iw/Math.max(1,data.length)*.65)
 return `<figure class="cult-analytics" data-tone="${tone}" aria-label="${esc(title)}"><figcaption><strong>${esc(title)}</strong><span>${data.length} measured · ${esc(unit)}</span></figcaption><div class="cult-chart-plot"><svg viewBox="0 0 ${W} ${H}" role="group" aria-label="${esc(title)}; select a point to inspect its event">
 <defs><linearGradient id="${id}" x1="0%" x2="100%" y1="0%" y2="0%"><stop offset="0%" stop-color="var(--chart-start)"/><stop offset="100%" stop-color="var(--chart-end)"/></linearGradient></defs>
 ${[0,.5,1].map(f=>{const y=pad.t+ih-f*ih;return `<line x1="${pad.l}" x2="${W-pad.r}" y1="${y}" y2="${y}" class="cult-chart-grid"/><text x="${pad.l-10}" y="${y+4}" text-anchor="end">${esc(format(max*f))}</text>`}).join('')}
 ${kind==='line'&&points.length>1?`<path d="${path}" fill="none" stroke="url(#${id})" stroke-width="2" stroke-linejoin="round"/>`:''}
 ${points.map((p,i)=>`<g role="button" tabindex="${i===0?'0':'-1'}" data-chart-point data-inspect-event="${p.seq}" data-chart-label="${esc(`${p.label} · ${format(p.value)} · event #${p.seq}`)}" aria-label="${esc(`${p.label}, ${format(p.value)}, event ${p.seq}`)}">${kind==='bar'?`<rect x="${p.x-bw/2}" y="${p.y}" width="${bw}" height="${Math.max(1,pad.t+ih-p.y)}" rx="2" fill="${p.error?'var(--err)':`url(#${id})`}"/>`:`<circle cx="${p.x}" cy="${p.y}" r="3.5" fill="${p.error?'var(--err)':'var(--chart-end)'}"/>`}<circle cx="${p.x}" cy="${p.y}" r="12" fill="transparent"/></g>`).join('')}
 <text x="${pad.l}" y="${H-7}">#${points[0].seq}</text>${points.length>1?`<text x="${W-pad.r}" y="${H-7}" text-anchor="end">#${points.at(-1).seq}</text>`:''}</svg><div class="cult-chart-tooltip" role="status" hidden></div></div><div class="cult-chart-note">${esc(note||'Current page · select a point to inspect')}</div></figure>`
}
export function bindAnalytics(root) {
 if(bound.has(root))return;bound.add(root)
 const show=point=>{const chart=point?.closest('.cult-analytics');if(!chart)return;const tip=chart.querySelector('.cult-chart-tooltip');tip.textContent=point.dataset.chartLabel;tip.hidden=false}
 root.addEventListener('pointerover',e=>show(e.target.closest('[data-chart-point]')))
 root.addEventListener('pointerout',e=>{const chart=e.target.closest('.cult-analytics');if(chart&&!chart.contains(e.relatedTarget))chart.querySelector('.cult-chart-tooltip').hidden=true})
 root.addEventListener('focusin',e=>show(e.target.closest('[data-chart-point]')))
 root.addEventListener('focusout',e=>{const chart=e.target.closest('.cult-analytics');if(chart&&!chart.contains(e.relatedTarget))chart.querySelector('.cult-chart-tooltip').hidden=true})
 root.addEventListener('keydown',e=>{const point=e.target.closest('[data-chart-point]');if(!point)return
  if(e.key==='Enter'||e.key===' '){e.preventDefault();point.dispatchEvent(new MouseEvent('click',{bubbles:true}));return}
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return
  e.preventDefault();const points=[...point.closest('svg').querySelectorAll('[data-chart-point]')],index=points.indexOf(point),next=e.key==='Home'?0:e.key==='End'?points.length-1:Math.max(0,Math.min(points.length-1,index+(e.key==='ArrowRight'?1:-1)))
  point.tabIndex=-1;points[next].tabIndex=0;points[next].focus()
 })
}
