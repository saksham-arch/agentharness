// Download selected AgentsView API v1 sessions into separate private files. No cloud writes.
import { writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
const port=Number(process.env.AGENTSVIEW_PORT||8080)
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid local port')
const args=process.argv.slice(2)
if(!args.length)throw Error('Pass one or more AgentsView session IDs, --list or --search PHRASE')
const get=async (path,collection='sessions')=>{
 const r=await fetch('http://127.0.0.1:'+port+'/api/v1/'+collection+path,{redirect:'error',signal:AbortSignal.timeout(20000),headers:process.env.AGENTSVIEW_TOKEN?{Authorization:'Bearer '+process.env.AGENTSVIEW_TOKEN}:{}})
 if(!r.ok)throw Error('AgentsView returned '+r.status)
 return r.json()
}
if(args[0]==='--search'){
 const q=args.slice(1).join(' ').trim()
 if(!q)throw Error('Supply search text')
 const page=await get('?limit=100&q='+encodeURIComponent(q),'search')
 console.table(page.results.map(({session_id,project,agent,ordinal})=>({session_id,project,agent,ordinal})))
}else if(args[0]==='--list'){
 const page=await get('?limit=100')
 console.table(page.sessions.map(({id,agent,project,started_at})=>({id,agent,project,started_at})))
}else for(const id of args){
 if(id==='.'||id==='..')throw Error('Invalid ID')
 const path='/'+encodeURIComponent(id)
 const session=await get(path)
 const messages=[]
 let from=0
 for(;;){
  const page=await get(path+'/messages?limit=100&direction=asc&from='+from)
  if(!Array.isArray(page.messages))throw Error('Unexpected messages response')
  if(!page.messages.length)break
  for(const m of page.messages){
   if(m.session_id!==session.id||!Number.isInteger(m.ordinal)||m.ordinal<from)throw Error('Inconsistent session or ordering')
   messages.push(m)
   from=m.ordinal+1
  }
  if(messages.length>=session.message_count||messages.length>100000)break
 }
 if(!messages.length||messages.length!==session.message_count)throw Error('Partial transcript. Refresh and retry.')
 const current=await get(path)
 if(current.transcript_revision!==session.transcript_revision)throw Error('Session changed while exporting')
 const file='agentsview-'+createHash('sha256').update(id).digest('hex').slice(0,16)+'-'+Date.now()+'.json'
 await writeFile(file,JSON.stringify({session,messages}),{mode:0o600,flag:'wx'})
 console.log('Review before import:',file,messages.length,'messages')
}
