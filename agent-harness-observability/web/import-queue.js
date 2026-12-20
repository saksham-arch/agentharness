export const MAX_FILE_BYTES=64*1024*1024
const supported=/\.(jsonl|json)(\.(gz|zstd|zst))?$/i
export function filePath(file){return file.webkitRelativePath||file.relativePath||file.name}
export function candidateReason(file){
 const p=filePath(file).replaceAll('\\','/')
 if(/(?:^|\/)(node_modules|\.git|\.venv|__pycache__)(?:\/|$)/.test(p))return 'Dependency or repository metadata'
 if(!supported.test(p))return 'Unsupported file type'
 if(file.size>MAX_FILE_BYTES)return 'File exceeds 64 MB'
 if(!file.size)return 'Empty file'
 if(/(?:^|\/)(package(?:-lock)?|tsconfig|jsconfig|composer|manifest|settings|config)\.json$/i.test(p))return 'Configuration file'
 return null
}
export class ImportQueue {
 constructor({upload,batchSize=10,onChange=()=>{},onBatch=async()=>{}}={}) {this.upload=upload;this.batchSize=batchSize;this.onChange=onChange;this.onBatch=onBatch;this.items=[];this.running=false;this.paused=false;this.cancelled=false;this.active=null;this.nextId=0}
 add(files,source='auto'){
  const existing=new Set(this.items.map(x=>`${x.path}|${x.file.size}|${x.file.lastModified}`))
  for(const file of [...files].sort((a,b)=>(b.lastModified??0)-(a.lastModified??0)||filePath(a).localeCompare(filePath(b)))) {
   const path=filePath(file),key=`${path}|${file.size}|${file.lastModified}`
   if(existing.has(key))continue
   existing.add(key);const reason=candidateReason(file)
   this.items.push({id:++this.nextId,file,path,source,state:reason?'skipped':'queued',message:reason??'',progress:0})
  }
  this.cancelled=false;this.emit();return this.items
 }
 emit(){this.onChange(this.snapshot())}
 snapshot(){const counts={queued:0,uploading:0,imported:0,skipped:0,failed:0};for(const item of this.items)counts[item.state]++;return{running:this.running,paused:this.paused,cancelled:this.cancelled,active:this.active,total:this.items.length,counts,items:this.items}}
 pause(){this.paused=true;this.emit()}
 cancel(){this.cancelled=true;this.paused=false;this.emit()}
 retry(){for(const i of this.items)if(i.state==='failed'){i.state='queued';i.message='';i.progress=0}this.cancelled=false;this.emit();return this.start()}
 clear(){if(this.running)return false;this.items=[];this.emit();return true}
 async start(){
  this.paused=false;this.cancelled=false;if(this.running){this.emit();return}
  this.running=true;this.emit();let inBatch=0
  try {
   for(const item of this.items){
    if(this.paused||this.cancelled)break
    if(item.state!=='queued')continue
    this.active=item.id;item.state='uploading';this.emit()
    try{const result=await this.upload(item,p=>{item.progress=p;this.emit()});item.state=result.skipped?'skipped':'imported';item.message=result.reason??`${result.imported} run${result.imported===1?'':'s'}`;item.threadId=result.threads?.[0]?.id;item.progress=1}
    catch(e){item.state='failed';item.message=e.message||String(e);if(/Workspace limit|Workspace storage|401|sign in|open a workspace/i.test(item.message))this.paused=true}
    this.active=null;this.emit();inBatch++
    if(inBatch>=this.batchSize){inBatch=0;try{await this.onBatch()}catch{};await new Promise(resolve=>setTimeout(resolve,0))}
   }
  } finally {this.running=false;this.active=null;this.emit();try{await this.onBatch()}catch{}}
 }
}
export function bytesToBase64(bytes){let binary='';for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(binary)}
export async function uploadFile(item,{hosted,api,onProgress=()=>{}}){
 const file=item.file,metadata={source:item.source,name:file.name,relativePath:item.path,batch:true,fileModifiedAt:file.lastModified}
 if(!hosted){const compressed=/\.(gz|zstd|zst)$/i.test(file.name);const body=compressed?{contentBase64:bytesToBase64(new Uint8Array(await file.arrayBuffer()))}:{content:await file.text()};onProgress(.5);return api('POST','/api/import/file',{...metadata,...body})}
 const id=crypto.randomUUID().replaceAll('-',''),size=384*1024,parts=Math.max(1,Math.ceil(file.size/size))
 try {
  for(let part=0;part<parts;part++){const bytes=new Uint8Array(await file.slice(part*size,(part+1)*size).arrayBuffer());await api('POST','/api/upload/part',{id,part,encoding:'base64',content:bytesToBase64(bytes)});onProgress((part+1)/parts*.9)}
  onProgress(.95)
  return await api('POST','/api/upload/complete',{id,parts,encoding:'base64',...metadata})
 } catch(error) { try { await api('POST','/api/upload/cancel',{id,parts}) } catch {} throw error }
}
