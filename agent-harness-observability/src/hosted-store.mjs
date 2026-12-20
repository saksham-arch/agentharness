import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { get, put, del } from '@vercel/blob'
import { Core } from './core.mjs'

export const hashKey = key => createHash('sha256').update(key).digest('hex')
export const validKey = key => typeof key === 'string' && /^aho_[a-f0-9]{64}$/.test(key)
const options = { access: 'private', addRandomSuffix: false, contentType: 'application/octet-stream', cacheControlMaxAge: 60 }
const fail = (status,message) => { throw Object.assign(new Error(message),{status}) }
export class HostedStore {
  constructor(blob = {get,put,del}) { this.blob=blob; this.queues=new Map(); this.cache=new Map() }
  async read(name,etag) {
    const result = await this.blob.get(name,{ access:'private',useCache:false,...(etag?{ifNoneMatch:etag}:{}) })
    if (!result) return null
    if (result.statusCode === 304) return { unchanged:true, etag }
    return { bytes:Buffer.from(await new Response(result.stream).arrayBuffer()),etag:result.blob.etag.replace(/^W\//, '') }
  }
  async registerKey(secret, workspaceKey) { await this.blob.put(`keys/${hashKey(secret)}.json`, JSON.stringify({ workspaceKey }), options) }
  async resolveKey(secret) { if (typeof secret !== 'string' || !/^aho_[a-zA-Z0-9_-]{24}$/.test(secret)) return null; const result = await this.read(`keys/${hashKey(secret)}.json`); return result ? JSON.parse(result.bytes).workspaceKey : null }
  async create({demo = false} = {}) {
    const key=`aho_${randomBytes(32).toString('hex')}`, id=hashKey(key)
    await this.blob.put(`workspaces/${id}.gz`,gzipSync(Buffer.from(JSON.stringify({files:{},createdAt:Date.now()}))),options)
    if (demo || process.env.AHO_DEMO === '1') {
      const {seedEnterprise} = await import('./demo/enterprise.mjs')
      await this.transact(key,true,c=>{
        const owner = { ...c.ws.actor() }
        seedEnterprise(c)
        c.mode = 'live'; c.ws.s.mode = 'live'
        c.ws.s.members = [owner, ...c.ws.s.members.filter(member => member.id !== owner.id)]
        c.ws.s.defaultActor = owner.id
        c.ws.s.workspace.demoData = true
        c.ws.save()
        return {status:200}
      })
    }
    return key
  }
  async exists(key) { return validKey(key) && !!await this.read(`workspaces/${hashKey(key)}.gz`) }
  async rateLimit(ip) {
    const name=`limits/${hashKey(ip+'|'+new Date().toISOString().slice(0,10))}.json`
    const old=await this.read(name), count=old?JSON.parse(old.bytes).count:0
    if (count>=5) fail(429,'Workspace creation limit reached. Open an existing workspace.')
    try { await this.blob.put(name,JSON.stringify({count:count+1}),{...options,...(old?{ifMatch:old.etag}:{})}) } catch { fail(429,'Try again shortly') }
  }
  async transact(key,mutate,fn) {
    if(!validKey(key)) fail(401,'Workspace key required')
    const id=hashKey(key), prior=this.queues.get(id)??Promise.resolve()
    let release; const gate=new Promise(r=>release=r); this.queues.set(id,gate)
    await prior
    let dir, keep = false
    try {
      const name=`workspaces/${id}.gz`, cached=this.cache.get(id), old=await this.read(name,cached?.etag)
      if(!old) fail(401,'Invalid workspace key')
      let data, core
      if (old.unchanged && cached) { dir=cached.dir; core=cached.core; data=cached.data }
      else {
        if(cached) {fs.rmSync(cached.dir,{recursive:true,force:true});this.cache.delete(id)}
        data=JSON.parse(gunzipSync(old.bytes,{maxOutputLength:320*1024*1024}))
        dir=fs.mkdtempSync(path.join(os.tmpdir(),'aho-hosted-'))
        for(const [file,content] of Object.entries(data.files)) {
          if(file.startsWith('/') || file.split('/').includes('..')) fail(500,'Invalid workspace path')
          const dest=path.join(dir,file);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,content)
        }
        core=new Core({dir,mode:'live'})
      }
      core.ws.s.workspace = { ...core.ws.s.workspace, name: core.ws.s.workspace.name === 'Local workspace' ? 'Workspace' : core.ws.s.workspace.name, deployment: 'Vercel', region: 'iad1', plan: 'Private workspace' }
      const out=await fn(core)
      if(mutate && (out?.status??200)<400) {
        const files={}; let bytes=0
        const walk=(folder,prefix='')=> { for(const d of fs.readdirSync(folder,{withFileTypes:true})) { const rel=prefix+d.name, abs=path.join(folder,d.name);if(d.isDirectory())walk(abs,rel+'/');else if(d.isFile()&&!d.name.endsWith('.tmp')){const content=fs.readFileSync(abs,'utf8');bytes+=Buffer.byteLength(content);files[rel]=content} } }
        walk(dir)
        if(bytes>128*1024*1024) fail(413,'Workspace limit: 128 MB')
        try { const saved = await this.blob.put(name,gzipSync(Buffer.from(JSON.stringify({...data,files}))),{...options,ifMatch:old.etag}); old.etag=saved.etag; data={...data,files} }
        catch(e) { if(e.name?.includes('Precondition') || /precondition|etag|modified/i.test(e.message)) fail(409,'Workspace changed. Reload and retry.');throw e }
      }
      if ((out?.status??200)<400) { this.cache.set(id,{dir,core,data,etag:old.etag});keep=true }
      return out
    } finally {
      if(!keep) { this.cache.delete(id); if(dir)fs.rmSync(dir,{recursive:true,force:true}) }
      release();if(this.queues.get(id)===gate)this.queues.delete(id)
      for (const [cachedId,cached] of this.cache) { if(this.cache.size<=2)break; if(cachedId!==id&&!this.queues.has(cachedId)){this.cache.delete(cachedId);fs.rmSync(cached.dir,{recursive:true,force:true})} }
    }
  }
  async uploadPart(key,b) {
    if (!/^[a-f0-9]{32}$/.test(b.id??'') || !Number.isInteger(b.part)||b.part<0||b.part>=192||typeof b.content!=='string'||Buffer.byteLength(b.content)>2*1024*1024) fail(400,'Invalid upload chunk')
    if (b.encoding && b.encoding !== 'base64') fail(400,'Invalid upload encoding')
    if (b.encoding === 'base64' && (b.content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b.content))) fail(400,'Invalid encoded chunk')
    const content = b.encoding === 'base64' ? Buffer.from(b.content,'base64') : b.content
    await this.blob.put(`uploads/${hashKey(key)}/${b.id}/${b.part}`,content,{...options,allowOverwrite:true})
    return {part:b.part}
  }
  async uploadContent(key,b) {
    if(!/^[a-f0-9]{32}$/.test(b.id??'')||!Number.isInteger(b.parts)||b.parts<1||b.parts>192)fail(400,'Invalid upload')
    const chunks=[]; let bytes=0
    for(let i=0;i<b.parts;i++) { const p=await this.read(`uploads/${hashKey(key)}/${b.id}/${i}`);if(!p)fail(400,'Missing upload chunk');bytes+=p.bytes.length;if(bytes>64*1024*1024)fail(413,'File exceeds 64 MB');chunks.push(p.bytes) }
    const content=Buffer.concat(chunks)
    return b.encoding === 'base64' ? content : content.toString('utf8')
  }
  async deleteUpload(key,b) { if(!/^[a-f0-9]{32}$/.test(b.id??'')||!Number.isInteger(b.parts)||b.parts<1||b.parts>192)fail(400,'Invalid upload'); await this.blob.del(Array.from({length:b.parts},(_,i)=>`uploads/${hashKey(key)}/${b.id}/${i}`)) }
}
