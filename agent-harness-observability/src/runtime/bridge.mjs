import readline from 'node:readline'
const tools=[{name:'read_file',description:'Read a project file',inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path'],additionalProperties:false}},{name:'write_file',description:'Write a project file through the enforced policy',inputSchema:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content'],additionalProperties:false}}]
for await(const line of readline.createInterface({input:process.stdin})){
 let m;try{m=JSON.parse(line)}catch{continue}if(m.id==null)continue
 let result
 try{
 if(m.method==='initialize')result={protocolVersion:m.params?.protocolVersion||'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'harness-managed',version:'1.0'}}
 else if(m.method==='tools/list')result={tools}
 else if(m.method==='ping')result={}
 else if(m.method==='tools/call'){
 const r=await fetch(process.env.AHO_BROKER+'/tools/call',{method:'POST',headers:{authorization:'Bearer '+process.env.AHO_CAPABILITY,'content-type':'application/json'},body:JSON.stringify({name:m.params.name,arguments:m.params.arguments,id:String(m.id)}),signal:AbortSignal.timeout(30000)});const b=await r.json();result={content:[{type:'text',text:JSON.stringify(b)}],isError:!r.ok}
 }else throw Error('Unsupported method')
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\n')
 }catch(e){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32000,message:e.message}})+'\n')}
}
