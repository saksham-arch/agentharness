import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Core,route} from '../src/core.mjs'
import {HostedStore,hashKey,validKey} from '../src/hosted-store.mjs'

function memoryBlob() {
  const files=new Map(),reads=[]; let revision=0
  return {
    files,reads,
    async get(name,options={}) {
      const file=files.get(name)
      if (!file) return null
      const unchanged=options.ifNoneMatch===file.etag
      reads.push({name,unchanged})
      if (unchanged) return {statusCode:304}
      return {statusCode:200,stream:new ReadableStream({start(controller){controller.enqueue(file.bytes);controller.close()}}),blob:{etag:'W/'+file.etag}}
    },
    async put(name,body,options={}) {
      const old=files.get(name)
      if ((options.ifMatch && old?.etag!==options.ifMatch) || (!options.ifMatch && !options.allowOverwrite && old)) {
        throw Object.assign(new Error('etag precondition'),{name:'BlobPreconditionFailedError'})
      }
      const etag=String(++revision)
      files.set(name,{bytes:Buffer.from(body),etag})
      return {etag}
    },
    async del(names) { for (const name of [].concat(names)) files.delete(name) },
  }
}

function hosted(t,blob) {
  const store=new HostedStore(blob)
  t.after(()=>{for(const cached of store.cache.values())fs.rmSync(cached.dir,{recursive:true,force:true});store.cache.clear()})
  return store
}

function unsetDemoFlag(t) {
  const previous=process.env.AHO_DEMO
  delete process.env.AHO_DEMO
  t.after(()=>{if(previous===undefined)delete process.env.AHO_DEMO;else process.env.AHO_DEMO=previous})
}

test('default hosted workspace is empty and demo workspaces have independent persisted data',async t=>{
  unsetDemoFlag(t)
  const blob=memoryBlob(),store=hosted(t,blob),cold=hosted(t,blob)
  const empty=await store.create(),first=await store.create({demo:true}),second=await store.create({demo:true})
  assert.equal(new Set([empty,first,second]).size,3)
  for (const key of [empty,first,second]) {
    assert.ok(validKey(key))
    assert.ok(blob.files.has(`workspaces/${hashKey(key)}.gz`))
  }
  const blank=await cold.transact(empty,false,c=>({count:c.store.threads.size,mode:c.mode,demoData:c.ws.s.workspace.demoData}))
  assert.equal(blank.count,0)
  assert.equal(blank.mode,'live')
  assert.notEqual(blank.demoData,true)
  const seeded=await store.transact(first,false,c=>({count:c.store.threads.size,demoData:c.ws.s.workspace.demoData,thread:c.store.listThreads({limit:1})[0]}))
  assert.ok(seeded.count>0)
  assert.equal(seeded.demoData,true)
  const changed=await store.transact(first,true,c=>route(c,'PATCH',`/api/threads/${seeded.thread.id}`,{title:'Only this workspace'}))
  assert.equal(changed.status,200)
  assert.equal(await cold.transact(first,false,c=>c.store.getThread(seeded.thread.id).title),'Only this workspace')
  assert.notEqual(await cold.transact(second,false,c=>c.store.getThread(seeded.thread.id).title),'Only this workspace')
  assert.equal(await store.transact(empty,false,c=>c.store.threads.size),0)
})

test('hosted demo stays live across warm and cold reads, keeps its owner, and accepts real imports',async t=>{
  unsetDemoFlag(t)
  const blob=memoryBlob(),store=hosted(t,blob),cold=hosted(t,blob),key=await store.create({demo:true})
  const inspect=c=>({
    mode:c.mode,persistedMode:c.ws.s.mode,owner:c.ws.actor(),
    me:route(c,'GET','/api/me',undefined,{'x-aho-actor':'u_omar'}),
    viewer:c.ws.s.members.find(member=>member.id==='u_omar'),
  })
  const warm=await store.transact(key,false,inspect)
  assert.ok(blob.reads.some(read=>read.unchanged),'fixture must exercise the warm 304 cache path')
  assert.equal(warm.mode,'live')
  assert.equal(warm.persistedMode,'live')
  assert.equal(warm.owner.role,'Owner')
  assert.equal(warm.viewer.role,'Viewer')
  assert.notEqual(warm.owner.id,warm.viewer.id)
  assert.equal(warm.me.status,200)
  assert.equal(warm.me.body.actor.id,warm.owner.id,'actor headers cannot impersonate a seeded member')
  assert.equal(warm.me.body.permissions['settings.write'],true)
  const imported=await store.transact(key,true,c=>route(c,'POST','/api/import/file',{
    source:'auto',relativePath:'new-folder/private-session.json',batch:true,
    content:JSON.stringify({thread:{id:'new-upload'},events:[{kind:'message.user',ts:1700000000000,data:{text:'A real uploaded session'}}]}),
  },{'x-aho-actor':'u_omar'}))
  assert.equal(imported.status,200)
  assert.equal(imported.body.imported,1)
  const fresh=await cold.transact(key,false,inspect)
  assert.equal(fresh.mode,warm.mode)
  assert.equal(fresh.persistedMode,warm.persistedMode)
  assert.equal(fresh.owner.id,warm.owner.id)
  assert.equal(fresh.me.body.actor.id,warm.owner.id)
  assert.equal(await cold.transact(key,false,c=>c.store.getEvents('new-upload')[0].data.text),'A real uploaded session')
  const repeated=await cold.transact(key,true,c=>route(c,'POST','/api/demo'))
  assert.equal(repeated.status,403,'live demo-data workspaces cannot reseed via the restricted demo endpoint')
})

test('graph paging around a late event returns its node and complete parent chain',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'graph-page-test-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const core=new Core({dir,scanOnIngest:false}),events=[]
  for(let turn=0;turn<60;turn++) {
    events.push({kind:'turn.start',turn},{kind:'step.start',turn,step:0})
    for(let call=0;call<8;call++)events.push({kind:'tool.call',turn,name:'read',callId:`${turn}-${call}`},{kind:'tool.result',turn,callId:`${turn}-${call}`,status:'ok',data:{output:'done'}})
  }
  core.ingest({id:'large'},events)
  const all=core.graph('large'),target=all.nodes.filter(node=>node.kind==='tool.call').at(-1)
  const response=route(core,'GET',`/api/threads/large/graph?around=${target.seq}&limit=25`)
  assert.equal(response.status,200)
  const page=response.body,ids=new Set(page.nodes.map(node=>node.id))
  assert.ok(page.offset>0)
  assert.equal(page.total,all.nodes.length)
  assert.equal(page.limit,25)
  assert.ok(ids.has(target.id))
  assert.ok(ids.has('thread'))
  assert.ok(page.nodes.length<=28,'page is bounded plus its parent context')
  assert.equal(ids.size,page.nodes.length)
  for(const link of page.links)assert.ok(ids.has(link.source)&&ids.has(link.target),'no dangling links')
  let node=target.id,parents=[]
  while(node!=='thread') {
    const link=page.links.find(link=>link.target===node)
    assert.ok(link,`missing parent for ${node}`)
    parents.push(link.source);node=link.source
  }
  assert.equal(parents.length,3)
  const first=route(core,'GET','/api/threads/large/graph?around=0&offset=300&limit=25').body
  assert.equal(first.offset,0)
  assert.ok(first.nodes.some(node=>node.seq===0))
  const fallback=route(core,'GET','/api/threads/large/graph?around=999999&offset=100&limit=25').body
  assert.equal(fallback.offset,100)
  assert.equal(route(core,'GET','/api/threads/large/graph?limit=9000').body.limit,500)
  assert.equal(route(core,'GET','/api/threads/missing/graph?around=0&limit=25').status,404)
})

test('graph selection also covers messages, state and orphan results', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'graph-selection-test-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const core=new Core({dir,scanOnIngest:false})
  core.ingest({id:'messages'},[
    {kind:'message.user',data:{text:'Inspect the trace'}},
    {kind:'message.assistant',data:{text:'Checking'}},
    {kind:'checkpoint',data:{state:{count:1}}},
    {kind:'tool.result',callId:'missing',status:'error',data:{output:'orphan'}}
  ])
  const events=core.store.getEvents('messages')
  for(const e of events) {
    const page=route(core,'GET',`/api/threads/messages/graph?around=${e.seq}&limit=1`).body
    assert.ok(page.nodes.some(n=>n.seq===e.seq),`graph missing ${e.kind}`)
    assert.ok(page.nodes.some(n=>n.id==='thread'))
  }
})
