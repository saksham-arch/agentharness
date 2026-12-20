import { authorizeHttp } from '../src/http-auth.mjs'
import { route } from '../src/core.mjs'
import { HostedStore, validKey, hashKey } from '../src/hosted-store.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const store = new HostedStore()
// A shared, read-only demo served from memory. It keeps the product usable when workspace storage is unavailable,
// and it never persists anything a visitor does.
const DEMO = 'aho_demo'
let demoCore = null
async function sharedDemo() {
  if (!demoCore) demoCore = (async () => {
    const { Core } = await import('../src/core.mjs'), { ensureDemo } = await import('../src/demo/enterprise.mjs')
    const core = new Core({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'aho-shared-demo-')), mode: 'demo' })
    ensureDemo(core)
    const {seedShowcase}=await import('../src/demo/showcase.mjs')
    seedShowcase(core)
    return core
  })().catch(e => { demoCore = null; throw e })
  return demoCore
}
const READ_ONLY_POST = /^\/api\/(?:compare|policy\/(?:compile|impact|matrix)|optimize\/(?:simulate|tokens))$/
const storageDown = e => /Vercel Blob|blob/i.test(String(e?.message)) && !e?.status
const cookie = key => `aho_workspace=${key}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${key?604800:0}`
const demoCookie = on => `aho_demo=${on?'1':''}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${on?86400:0}`
export default async function handler(req,res) {
  const send=(status,value)=>{res.setHeader('content-type','application/json');res.setHeader('cache-control','no-store');res.setHeader('x-content-type-options','nosniff');res.status(status).send(JSON.stringify(value))}
  const u=new URL(req.url,'https://local'),original=u.searchParams.get('path');u.searchParams.delete('path')
  const url=original?`${original.startsWith('/')?'':'/'}${original}${u.search}`:`${u.pathname}${u.search}`
  const pathname=new URL(url,'https://local').pathname, method=req.method
  let body=req.body
  try {
    if(req.headers.origin && new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Cross-origin request denied'})
    if(typeof body==='string') { try { body=body.trim()?JSON.parse(body):undefined }catch{} }
    const inDemo=/(?:^|;\s*)aho_demo=1(?:;|$)/.test(req.headers.cookie??'')
    if(inDemo&&!/^\/api\/auth\//.test(pathname)) {
      if(!['GET','HEAD'].includes(method)&&!READ_ONLY_POST.test(pathname))return send(403,{error:'The shared demo is read-only. Create a workspace to make changes.'})
      if(pathname==='/api/stream'){res.status(204).end();return}
      const out=await route(await sharedDemo(),method,url,body,req.headers)
      if(pathname==='/api/fleet'&&out.body){out.body.hosted=true;out.body.sharedDemo=true;out.body.workspaceId='shared-demo-v2'}
      return send(out.status,out.body)
    }
    if(pathname==='/api/auth/session'&&method==='GET'&&inDemo)return send(200,{hosted:true,authenticated:true,sharedDemo:true})
    if(pathname==='/api/auth/demo'&&method==='POST'){
      if(/(?:^|;\s*)aho_workspace=aho_[a-f0-9]{64}(?:;|$)/.test(req.headers.cookie??''))return send(409,{error:'A private workspace is already open.'})
      await sharedDemo()
      res.setHeader('set-cookie',demoCookie(true))
      return send(200,{authenticated:true,sharedDemo:true})
    }
    if(pathname==='/api/auth/logout'&&method==='POST'&&inDemo){res.setHeader('set-cookie',[demoCookie(false),cookie('')]);return send(200,{authenticated:false})}
    if(pathname==='/api/auth/session'&&method==='GET'&&!req.headers.authorization&&!/(?:^|;\s*)aho_workspace=/.test(req.headers.cookie??''))return send(200,{hosted:true,authenticated:false})
    if(!process.env.BLOB_READ_WRITE_TOKEN&&!process.env.BLOB_STORE_ID)return send(503,{error:'Workspace storage is unavailable. Try the demo.',storage:false})
    let key=req.headers.authorization?.replace(/^Bearer /i,'')??req.headers.cookie?.match(/(?:^|;\s*)aho_workspace=(aho_[a-f0-9]{64})(?:;|$)/)?.[1]
    if(pathname==='/api/auth/session'&&method==='GET')return send(200,{hosted:true,authenticated:validKey(key)&&await store.exists(key)})
    if(pathname==='/api/auth/create'&&method==='POST') {
      let key
      try { await store.rateLimit(req.headers['x-vercel-forwarded-for']??req.headers['x-real-ip']??'unknown'); key=await store.create({demo:body?.demo===true}) } catch(e) {
        if(!storageDown(e))throw e
        console.error(JSON.stringify({route:pathname,error:String(e.message).slice(0,300)}))
        if(body?.demo===true){await sharedDemo();res.setHeader('set-cookie',[demoCookie(true),cookie('')]);return send(200,{authenticated:true,sharedDemo:true})}
        return send(503,{error:'Workspace storage is unavailable right now, so new workspaces cannot be saved. Try the demo meanwhile.',storage:false})
      }
      res.setHeader('set-cookie',cookie(key));return send(201,{key})
    }
    if(pathname==='/api/auth/login'&&method==='POST') {
      if(!validKey(body?.key)||!await store.exists(body.key))return send(401,{error:'Invalid workspace key'})
      res.setHeader('set-cookie',cookie(body.key));return send(200,{authenticated:true})
    }
    if(pathname==='/api/auth/logout'&&method==='POST') {res.setHeader('set-cookie',cookie(''));return send(200,{authenticated:false})}
    const credential = key
    if (!validKey(key)) key = await store.resolveKey(key)
    const scoped = credential !== key
    if(!validKey(key))return send(401,{error:'Open a workspace first'})
    if (scoped && !/^\/(?:v1\/traces$|api\/ingest$|api\/threads\/[^/]+\/(?:events|checkpoints)$|api\/policy\/check$|api\/ops\/)/.test(pathname)) return send(403,{error:'Ingest key cannot access this endpoint'})
    if(pathname==='/api/import')return send(403,{error:'Use Upload transcript on this host'})
    if(pathname==='/api/stream') {res.status(204).end();return}
    if(pathname==='/api/upload/part'&&method==='POST') {if(!await store.exists(key))return send(401,{error:'Invalid workspace key'});return send(200,await store.uploadPart(key,body))}
    if(pathname==='/api/upload/cancel'&&method==='POST') {if(!await store.exists(key))return send(401,{error:'Invalid workspace key'});await store.deleteUpload(key,body);return send(200,{cancelled:true})}
    let content
    if(pathname==='/api/upload/complete'&&method==='POST') {if(!await store.exists(key))return send(401,{error:'Invalid workspace key'});content=await store.uploadContent(key,body)}
    const out=await store.transact(key,!['GET','HEAD'].includes(method),async c=> {
      if (scoped) { const denied = authorizeHttp({method:req.method,headers:req.headers,url}, c, {token:key,hosted:true}); if(denied)return {status:denied.status,body:{error:denied.error}} }
      const response=await route(c,method,content!==undefined?'/api/import/file':url,content!==undefined?{source:body.source,name:body.name,relativePath:body.relativePath,batch:body.batch,fileModifiedAt:body.fileModifiedAt,...(Buffer.isBuffer(content)?{contentBase64:content.toString('base64')}:{content})}:body,req.headers)
      if(pathname==='/api/fleet'&&response.body) {response.body.hosted=true;response.body.workspaceId=hashKey(key)}
      return response
    })
    if (pathname === '/api/keys' && method === 'POST' && out.status < 400 && out.body?.secret) await store.registerKey(out.body.secret,key)
    if(content!==undefined)await store.deleteUpload(key,body)
    send(out.status,out.body)
  }catch(e){if(storageDown(e)&&!res.headersSent){console.error(JSON.stringify({route:pathname,error:String(e.message).slice(0,300)}));return send(503,{error:'Workspace storage is unavailable right now. Try the demo meanwhile.',storage:false})}if(!e.status)console.error(JSON.stringify({route:pathname,method,error:String(e?.message??e).replace(/aho_[a-f0-9]{64}/g,'aho_[redacted]').slice(0,500),name:e?.name,code:e?.code}));send(e.status??500,{error:e.status?e.message:'Request failed. Retry shortly.'})}
}
