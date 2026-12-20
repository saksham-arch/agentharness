/* Native adaptation of HaloDropzone and HaloProgress, Cult UI (MIT).
 * Copyright (c) 2023 Jordan-Gilliam.
 * https://github.com/nolly-studio/cult-ui
 * Original source and license are retained under web-src/cult-ui.
 */
const escape=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]))
export function haloProgress(value,max,label='Files processed',failed=false) {
  const fraction=Number.isFinite(value)&&Number.isFinite(max)&&max>0?Math.min(1,Math.max(0,value/max)):0
  const pct=Math.round(fraction*100)
  return `<div class="cult-progress${failed?' has-errors':''}" role="progressbar" aria-label="${escape(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="cult-progress-track"><span class="cult-progress-fill" style="transform:scaleX(${fraction})"></span></div><span class="cult-progress-value">${pct}%</span></div>`
}

function relativeFile(file,relativePath) {
  return {name:file.name,size:file.size,type:file.type,lastModified:file.lastModified,relativePath,
    arrayBuffer:()=>file.arrayBuffer(),text:()=>file.text(),slice:(...args)=>file.slice(...args)}
}

export async function collectDroppedFiles(transfer,{maxFiles=10000,maxDepth=32}={}) {
  const items=Array.from(transfer?.items??[]).filter(item=>item.kind==='file')
  const roots=items.map(item=>item.webkitGetAsEntry?.()??null)
  const loose=items.map(item=>item.getAsFile?.()??null)
  const fallback=Array.from(transfer?.files??[])
  const files=[],errors=[];let stopped=false,visited=0
  const problem=message=>{if(errors.length<5)errors.push(message)}
  const visit=async(entry,prefix='',depth=0)=>{
    if(stopped)return
    if(++visited>50000){stopped=true;problem('Folder scan limit reached. Choose smaller folders.');return}
    if(depth>maxDepth){problem('Folder depth exceeds 32 levels.');return}
    const relativePath=prefix+entry.name
    if(entry.isDirectory&&['node_modules','.git','.venv','__pycache__'].includes(entry.name))return
    if(entry.isFile) {
      if(files.length>=maxFiles){stopped=true;problem(`First ${maxFiles.toLocaleString()} files queued. Add the remaining folders separately.`);return}
      try{const file=await new Promise((resolve,reject)=>entry.file(resolve,reject));files.push(relativeFile(file,relativePath))}catch{problem(`Cannot read ${relativePath}`)}
    } else if(entry.isDirectory) {
      try{const reader=entry.createReader();while(!stopped){const batch=await new Promise((resolve,reject)=>reader.readEntries(resolve,reject));if(!batch.length)break;for(const child of batch)await visit(child,relativePath+'/',depth+1)}}catch{problem(`Cannot read ${relativePath}`)}
    }
  }
  for(let index=0;index<items.length;index++) {
    if(roots[index])await visit(roots[index])
    else {const file=loose[index];if(file&&files.length<maxFiles)files.push(file)}
  }
  if(!items.length)files.push(...fallback.slice(0,maxFiles))
  if((!items.length&&fallback.length>maxFiles)||loose.filter(Boolean).length>maxFiles)problem(`First ${maxFiles.toLocaleString()} files queued. Add the remaining files separately.`)
  if(!files.length&&!errors.length)problem('No files found. Use Choose folder for folder uploads.')
  return {files,errors}
}

export function bindHaloDropzone(element,{chooseFiles,onFiles,onError,onScan=()=>{},disabled=()=>false}) {
  let dragDepth=0,scanning=false
  const unavailable=()=>disabled()||scanning
  element.onclick=()=>{if(!unavailable())chooseFiles()}
  element.ondragenter=event=>{event.preventDefault();event.stopPropagation();if(unavailable())return;dragDepth++;element.classList.add('is-dragging')}
  element.ondragleave=event=>{event.preventDefault();event.stopPropagation();dragDepth=Math.max(0,dragDepth-1);if(!dragDepth)element.classList.remove('is-dragging')}
  element.ondragover=event=>{event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect=unavailable()?'none':'copy'}
  element.ondrop=async event=>{
    event.preventDefault();event.stopPropagation();dragDepth=0;element.classList.remove('is-dragging')
    if(unavailable())return
    scanning=true;element.setAttribute('aria-busy','true');onScan(true)
    try{const result=await collectDroppedFiles(event.dataTransfer);if(result.files.length)onFiles(result.files);if(result.errors.length)onError(result.errors.join(' · '))}
    catch{onError('Folder could not be read. Use Choose folder.')}
    finally{scanning=false;element.removeAttribute('aria-busy');onScan(false)}
  }
}
