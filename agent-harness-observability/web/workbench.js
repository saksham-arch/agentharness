import {landscape} from './landscape.js'
/* Native adapters of Cult UI CollabToolbar, HaloCard, HaloNotification and HaloBadge.
 * MIT © Jordan-Gilliam / Nolly Studio. See web-src/cult-ui/LICENSE.md.
 * Keep section slots, grouped controls, concentric borders, and tabular counts;
 * use stationary surfaces to suit trace analysis. */
import { icon, esc, parseRoute, toast, S } from './lib.js'

const shortcuts = {
 review: [['Runs','#/runs'],['Skills and sources','#/tools?view=work']],
 overview: [['Runs','#/runs'],['Import','#/sources']],
 archive: [['Runs','#/runs'],['Import','#/sources']],
 profile: [['Sessions','#/archive'],['Import','#/sources']],
 studio: [['Review queue','#/archive?mode=queue'],['Releases','#/evals']],
 runs: [['Sessions','#/archive'],['Import','#/sources']],
 incidents: [['Audit log','#/audit'],['Alert settings','#/settings/targets']],
 evals: [['Runs','#/runs'],['Connect SDK','#/sources']],
 chain: [['Tools','#/tools'],['Runs','#/runs']],
 optimize: [['Experiments','#/studio'],['Budgets','#/settings/targets'],['Runs','#/runs']],
 tools: [['Agent chain','#/chain'],['Audit log','#/audit']],
 approvals: [['Policies','#/policies'],['Audit log','#/audit']],
 policies: [['Approvals','#/approvals'],['Audit log','#/audit']],
 audit: [['Policies','#/policies']], sources: [['View runs','#/runs?imported=1']],
 settings: [['Sources','#/sources']]
}
let density='compact'
try { density=localStorage.getItem('aho-density')||density } catch {}
document.documentElement.dataset.density=density

function exportView(root) {
 const tables=[...root.querySelectorAll('table')].map(table=>({
   columns:[...table.querySelectorAll('thead th')].map(c=>c.innerText),
   rows:[...table.querySelectorAll('tbody tr')].map(row=>[...row.cells].map(c=>c.innerText))
 }))
 const sections=[...root.querySelectorAll('h1,h2,h3')].map(h=>h.innerText)
 const value={page:location.hash||'#/',scope:{...S.scope},exportedAt:new Date().toISOString(),sections,tables,visibleText:root.innerText}
 const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}))
 const link=document.createElement('a');link.href=url;link.download=`observatory-${parseRoute().page}.json`;link.click();toast('Exported '+parseRoute().page+' · '+tables.length+' tables and visible text');setTimeout(()=>URL.revokeObjectURL(url),1000)
}
export function enhanceWorkbench(root) {
 // Apply shared Cult adapters to both fleet pages and run inspectors.
 const adapters={
  '.card,.tile,.inspection':'cult-surface',
  '.btn:not(.ghost),.trace-transport .icon-btn':'cult-action',
  'input.field:not([type="checkbox"]):not([type="range"]),textarea.field,select.field':'cult-field',
  '.seg,.views':'cult-tabs',
  '.sev,.outcome,.verdict,.cult-upload-status':'cult-status',
  '.trace-transport':'cult-transport'
 }
 for(const [selector,name] of Object.entries(adapters))for(const node of root.querySelectorAll(selector))node.classList.add(name)
 const route=parseRoute(),page=root.querySelector('.page')
 landscape(root)
 const title=root.querySelector('.page-toolbar h1,.page-head h1,.run-head .crumbs')
 if(S.fleet?.sharedDemo&&title&&!title.parentElement.querySelector('.demo-access')){
  const access=document.createElement('button')
  access.className='demo-access uim fill-well stroke-lit'
  access.textContent='Demo · Open workspace ↗'
  access.title='Sample data. Leave the read-only demo to sign in or create a private workspace.'
  access.onclick=()=>document.querySelector('#actor-btn')?.click()
  title.after(access)
 }
 if(!page||route.page==='run')return
 page.dataset.workbench=route.page
 const head=page.querySelector(':scope > .page-head,:scope > .page-toolbar')
 if(head&&!head.querySelector('.cult-workbar')){
  const bar=document.createElement('div');bar.className='cult-workbar';bar.setAttribute('aria-label','View controls')
  bar.innerHTML=`<div class="cult-toolgroup">${(shortcuts[route.page]||[]).map(([label,href])=>`<a class="btn sm" href="${href}">${esc(label)}</a>`).join('')}</div><div class="cult-toolgroup"><button class="btn sm" data-density aria-pressed="${density==='comfortable'}" title="Switch compact or comfortable spacing">${icon('settings')}<span>${density==='compact'?'Compact':'Comfortable'}</span></button><button class="btn sm" data-view-export>Export view</button></div>`
  head.append(bar)
  bar.querySelector('[data-density]').onclick=e=>{density=density==='compact'?'comfortable':'compact';document.documentElement.dataset.density=density;try{localStorage.setItem('aho-density',density)}catch{};const b=e.currentTarget;b.setAttribute('aria-pressed',String(density==='comfortable'));toast(density==='compact'?'Compact spacing':'Comfortable spacing');b.querySelector('span').textContent=density==='compact'?'Compact':'Comfortable'}
  bar.querySelector('[data-view-export]').onclick=()=>exportView(page)
 }
 for(const row of page.querySelectorAll('tr.click'))if(!row.hasAttribute('tabindex')){
  row.tabIndex=0
  row.addEventListener('keydown',e=>{if(e.target!==row)return;if(e.key==='Enter'){e.preventDefault();row.click()}else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();const rows=[...row.parentElement.querySelectorAll('tr.click')];rows[rows.indexOf(row)+(e.key==='ArrowDown'?1:-1)]?.focus()}})
 }
 for(const table of page.querySelectorAll('table.t')){
  if(table.closest('.table-scroll,.cult-table-scroll,.upload-table'))continue
  const shell=document.createElement('div');shell.className='cult-table-scroll';shell.tabIndex=0;shell.setAttribute('role','region');shell.setAttribute('aria-label',(table.querySelector('th')?.textContent||'Data')+' table');table.before(shell);shell.append(table)
 }
 for(const card of page.querySelectorAll('.card,.tile'))card.classList.add('cult-panel')
}
let queued=false
const root=document.getElementById('center')
new MutationObserver(records=>{
 if(queued||!records.some(r=>[...r.addedNodes].some(n=>n.nodeType===1&&!n.classList?.contains('cult-workbar'))))return
 queued=true;requestAnimationFrame(()=>{queued=false;enhanceWorkbench(root)})
}).observe(root,{childList:true,subtree:true})
