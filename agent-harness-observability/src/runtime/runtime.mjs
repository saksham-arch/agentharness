import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import {spawn,spawnSync} from 'node:child_process'
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {compile} from '../policy/compiler.mjs'
import {decide,newCounters,feed} from '../policy/engine.mjs'
import {profile} from './profile.mjs'
const here=path.dirname(fileURLToPath(import.meta.url))
const fail=(message,status=403)=>Object.assign(new Error(message),{status})
const deniedPath=p=>p.split(path.sep).some(x=>x==='.git'||x==='.ssh'||x==='.aws'||/^\.env(?:\.|$)/.test(x)||/^id_(rsa|ed25519)$/.test(x))
export async function runManaged({project,policyFile,argv,url='http://127.0.0.1:7070',token=process.env.AHO_TOKEN,journalRoot,provider,executablePaths=[]}){
 if(process.platform!=='darwin'||!fs.existsSync('/usr/bin/sandbox-exec'))throw Error('Enforced runtime requires macOS sandbox-exec; refusing unrestricted fallback')
 if(!argv?.length||!project||!policyFile)throw Error('Required: --project, --policy and -- command')
 project=fs.realpathSync(project)
 if(project===os.homedir()||project==='/'||project===path.dirname(os.homedir()))throw Error('Choose a dedicated project directory, not a home or root directory')
 const source=fs.readFileSync(policyFile,'utf8'),ir=compile(source);if(ir.mode==='monitor')throw Error('Managed runtime requires enforce mode')
 const resolved=argv[0].includes('/')?fs.realpathSync(argv[0]):process.env.PATH.split(path.delimiter).map(p=>path.join(p,argv[0])).find(p=>fs.existsSync(p));if(!resolved)throw Error('Executable not found')
 const root=fs.mkdtempSync(path.join(journalRoot||os.tmpdir(),'aho-managed-'));fs.chmodSync(root,0o700)
 if(root===project||root.startsWith(project+path.sep))throw Error('Journal must be outside the agent project')
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'aho-agent-'));fs.chmodSync(home,0o700)
 const journal=path.join(root,'events.jsonl'),fd=fs.openSync(journal,'a',0o600),id='managed-'+randomUUID(),capability=randomBytes(32).toString('hex')
 const thread={id,title:'Managed · '+path.basename(project),harness:path.basename(resolved),source:'managed-runtime',cwd:project,status:'running',meta:{project,env:'local',capture:'broker',enforcement:'macos-seatbelt',policyHash:createHash('sha256').update(source).digest('hex')}}
 fs.writeFileSync(path.join(root,'thread.json'),JSON.stringify(thread),{mode:0o600})
 let seq=0;const queue=[],counters=newCounters();let flushing=false
 const record=e=>{const event={id:randomUUID(),threadId:id,seq:seq++,ts:Date.now(),...e};fs.writeSync(fd,JSON.stringify(event)+'\n');fs.fsyncSync(fd);queue.push(event);feed(counters,event);return event}
 async function flush(){if(flushing||!queue.length)return;flushing=true;const batch=queue.slice(0,100);try{const r=await fetch(url+'/api/ingest',{method:'POST',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:JSON.stringify({thread,events:batch}),signal:AbortSignal.timeout(3000)});if(r.ok)queue.splice(0,batch.length)}catch{}finally{flushing=false}}
 record({kind:'thread.start',data:{policyHash:thread.meta.policyHash,capabilities:['read_file','write_file'],directProjectWrites:false,directNetwork:false}})
 const timer=setInterval(flush,500);timer.unref()
 const cache=new Map();let serial=Promise.resolve()
 function fileTarget(input,write){if(typeof input!=='string'||!input||deniedPath(input))throw fail('Sensitive or invalid path');const target=path.resolve(project,input);if(!target.startsWith(project+path.sep))throw fail('Path outside project');const rel=path.relative(project,target).split(path.sep);let p=project;for(let i=0;i<rel.length;i++){p=path.join(p,rel[i]);try{const st=fs.lstatSync(p);if(st.isSymbolicLink()||(!st.isFile()&&!st.isDirectory())||st.nlink>1&&!st.isDirectory())throw fail('Links and special files are prohibited')}catch(e){if(e.code==='ENOENT'&&write&&i===rel.length-1)break;throw e}}return target}
 const server=http.createServer(async(req,res)=>{
 const send=(status,data)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data))}
 try{
 if(req.headers.authorization!=='Bearer '+capability&&req.headers['x-api-key']!==capability)throw fail('Unauthorized',401)
 if(req.method!=='POST')throw fail('Unsupported method',405)
 let bytes=0,chunks=[];for await(const c of req){bytes+=c.length;if(bytes>1024*1024)throw fail('Request too large',413);chunks.push(c)}const body=JSON.parse(Buffer.concat(chunks))
 if(req.url==='/tools/call'){
 const task=async()=>{
 const {name,arguments:args={},id:requestId}=body;if(typeof requestId!=='string'||requestId.length>128)throw fail('Request id required',400)
 const hash=createHash('sha256').update(JSON.stringify([name,args])).digest('hex');if(cache.has(requestId)){const old=cache.get(requestId);if(old.hash!==hash)throw fail('Request id reused with different arguments',409);return old.result}
 if(cache.size>=10000)throw fail('Run action limit reached',429)
 const callId=randomUUID();record({kind:'tool.call',name,callId,data:{arguments:args}})
 try{
 if(!['read_file','write_file'].includes(name))throw fail('Unregistered tool')
 const target=fileTarget(args.path,name==='write_file');const d=decide(ir,{tool:name,args:{...args,path:target},context:{project,env:'local',principal:{id:'local-managed'}}},counters)
 record({kind:'policy.decision',name,callId,data:{decision:d.decision,matched:d.matched,policyHash:thread.meta.policyHash}})
 if(d.decision!=='allow')throw fail(d.decision==='require_approval'?'Approval required; execution withheld':'Policy denied operation')
 let result;if(name==='read_file'){const f=fs.openSync(target,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(fs.fstatSync(f).size>1024*1024)throw fail('File exceeds read limit',413);result={content:fs.readFileSync(f,'utf8')}}finally{fs.closeSync(f)}}
 else{if(typeof args.content!=='string'||Buffer.byteLength(args.content)>1024*1024)throw fail('Invalid content',400);const f=fs.openSync(target,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);try{if(fs.fstatSync(f).nlink!==1)throw fail('Hard links prohibited');fs.ftruncateSync(f,0);fs.writeFileSync(f,args.content);fs.fsyncSync(f)}finally{fs.closeSync(f)}result={written:args.path}}
 record({kind:'tool.result',name,callId,status:'ok',data:{output:result}});cache.set(requestId,{hash,result});return result
 }catch(e){record({kind:'tool.result',name,callId,status:'error',data:{output:e.message}});throw e}
 };const job=serial.then(task);serial=job.catch(()=>{});return send(200,await job)
 }
 const allowed=provider?.kind==='anthropic'?['/v1/messages','/v1/messages/count_tokens']:provider?.kind==='openai'?['/v1/responses','/v1/chat/completions']:[]
 if(!allowed.includes(req.url))throw fail('Route not permitted')
 const decision=decide(ir,{tool:'model.request',args:{model:body.model},context:{project,env:'local'}},counters);record({kind:'policy.decision',name:'model.request',data:{decision:decision.decision}});if(decision.decision!=='allow')throw fail('Model request denied')
 const callId=randomUUID();record({kind:'llm.request',callId,attrs:{model:body.model},data:body})
 const headers={'content-type':'application/json',...(provider.kind==='anthropic'?{'x-api-key':provider.key,'anthropic-version':String(req.headers['anthropic-version']||'2023-06-01')}:{authorization:'Bearer '+provider.key})}
 const upstream=await fetch(new URL(req.url,provider.origin),{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(120000)})
 res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')||'application/json'});let n=0,parts=[];for await(const chunk of upstream.body){n+=chunk.length;if(n>16*1024*1024)throw fail('Provider response limit',413);parts.push(chunk);res.write(chunk)}res.end();record({kind:'llm.response',callId,status:upstream.ok?'ok':'error',attrs:{model:body.model},data:{text:Buffer.concat(parts).toString('utf8')}})
 }catch(e){if(!res.headersSent)send(e.status||400,{error:e.message});else res.destroy()}
 })
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port
 const executables=[resolved,process.execPath,'/usr/bin/env',...executablePaths].map(p=>fs.realpathSync(p))
 const policy=profile({project,home,port,executables,readPaths:[here,...executables]});const policyPath=path.join(root,'sandbox.sb');fs.writeFileSync(policyPath,policy,{mode:0o600})
 const env={PATH:'/opt/homebrew/bin:/usr/bin:/bin',HOME:home,TMPDIR:home,LANG:'en_US.UTF-8',AHO_BROKER:`http://127.0.0.1:${port}`,AHO_CAPABILITY:capability,ANTHROPIC_BASE_URL:`http://127.0.0.1:${port}`,ANTHROPIC_API_KEY:capability,OPENAI_BASE_URL:`http://127.0.0.1:${port}/v1`,OPENAI_API_KEY:capability,CODEX_HOME:home,CLAUDE_CONFIG_DIR:home}
 const mcp={mcpServers:{harness:{command:process.execPath,args:[path.join(here,'bridge.mjs')],env:{AHO_BROKER:env.AHO_BROKER,AHO_CAPABILITY:capability}}}};fs.writeFileSync(path.join(home,'mcp.json'),JSON.stringify(mcp),{mode:0o600})
 const args=argv.slice(1).map(a=>a==='@mcp'?path.join(home,'mcp.json'):a)
 const child=spawn('/usr/bin/sandbox-exec',['-f',policyPath,resolved,...args],{cwd:project,env,stdio:['inherit','pipe','pipe']})
 console.error(`[aho managed] run=${id} journal=${root}`)
 for(const [stream,dest,name] of [[child.stdout,process.stdout,'stdout'],[child.stderr,process.stderr,'stderr']])stream.on('data',c=>{dest.write(c);record({kind:'log',name,data:{text:c.toString().replaceAll(capability,'[runtime capability]')}})})
 const stop=()=>child.kill('SIGTERM');process.once('SIGINT',stop);process.once('SIGTERM',stop)
 const code=await new Promise(resolve=>{child.on('error',e=>{record({kind:'error',data:{text:e.message}});resolve(1)});child.on('exit',c=>resolve(c??1))});process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop)
 thread.status=code===0?'completed':'failed';record({kind:'thread.end',status:code===0?'ok':'error',data:{exitCode:code}});fs.writeFileSync(path.join(root,'thread.json'),JSON.stringify(thread));clearInterval(timer);for(let i=0;i<5&&queue.length;i++){await flush()};server.closeAllConnections();await new Promise(r=>server.close(r));fs.closeSync(fd)
 return {code,id,journal:root,pendingEvents:queue.length}
}
