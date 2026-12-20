import fs from 'node:fs'
import path from 'node:path'
import {textOf,hashOf} from '../schema.mjs'

function file(c){return path.join(c.dir,'review-queue.json')}
function read(c){
  if(!fs.existsSync(file(c)))return new Map()
  return new Map(JSON.parse(fs.readFileSync(file(c),'utf8')).map(x=>[x.id,x]))
}
function write(c,queue){
  const tmp=file(c)+'.tmp'
  fs.writeFileSync(tmp,JSON.stringify([...queue.values()]),{mode:0o600})
  fs.renameSync(tmp,file(c))
}
export function removeReview(c,id){
  const queue=read(c)
  if(queue.delete(id))write(c,queue)
}
export function promptPair(c,id){
  const events=c.store.getEvents(id)
  const user=events.findLast(e=>e.kind==='message.user')
  const assistant=events.findLast(e=>e.kind==='message.assistant'&&(!user||e.seq>user.seq))
  const text=e=>textOf(e?.data?.text??e?.data,16000)
  const input=text(user),output=text(assistant)
  return {input,output,seq:assistant?.seq??user?.seq,fingerprint:hashOf([input,output])}
}
export function listReviews(c){
  return [...read(c).values()].filter(x=>c.store.getThread(x.id)).map(x=>{
    const p=promptPair(c,x.id)
    return {...x,...p,title:c.store.getThread(x.id).title,stale:p.fingerprint!==x.fingerprint}
  })
}
export function saveReview(c,body,actor){
  const queue=read(c)
  const error=(message,status=400)=>{throw Object.assign(new Error(message),{status})}
  const ids=body?.ids??[body?.id]
  if(!Array.isArray(ids)||!ids.length||ids.length>150||ids.some(id=>typeof id!=='string'||!c.store.getThread(id)))error('Select 1–150 recorded sessions')
  for(const id of new Set(ids)){
    const previous=queue.get(id)
    if(body.ids&&previous)continue
    const pair=promptPair(c,id)
    if(!body.ids && (body.revision!==previous?.revision || body.fingerprint!==pair.fingerprint))
      error('This session or its review changed. Refresh the queue.',409)
    if(body.remove===true&&!body.ids){queue.delete(id);continue}
    const verdict=body.ids?'pending':body.verdict
    if(!['pending','pass','fail','skip'].includes(verdict))error('Invalid verdict')
    const note=body.ids?'':body.note??'',expected=body.ids?'':body.expected??''
    if(typeof note!=='string'||typeof expected!=='string'||note.length>4000||expected.length>16000)error('Check note and correction length')
    queue.set(id,{id,fingerprint:pair.fingerprint,verdict,...c.scrub({note,expected}),
      author:actor.name,revision:(previous?.revision??0)+1,updatedAt:Date.now()})
  }
  write(c,queue)
  c.ws.audit.append(actor,body.ids?'review.queued':body.remove?'review.removed':'review.graded','review',{ids,verdict:body.ids?'pending':body.verdict})
  return listReviews(c)
}
