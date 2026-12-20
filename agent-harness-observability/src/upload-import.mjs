import {identify,convertCompanion} from './adapters/companions.mjs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import zlib from 'node:zlib'
import { adapters } from './adapters/index.mjs'
import { EVENT_KINDS } from './schema.mjs'

export const MAX_FILE_BYTES = 64 * 1024 * 1024
const bad = message => { throw Object.assign(new Error(message), {status:400}) }
export function safeRelativePath(value = 'transcript.jsonl') {
  const p = String(value).replaceAll('\\','/')
  if (!p || p.length > 1500 || p.startsWith('/') || /^[a-z]:/i.test(p) || p.split('/').some(x => !x || x === '.' || x === '..') || /[\u0000-\u001f]/.test(p)) bad('Invalid relative file path')
  return p
}
export function decodeUpload(body = {}) {
  let raw
  if (typeof body.contentBase64 === 'string') {
    if (body.contentBase64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 || (body.contentBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body.contentBase64))) bad('Invalid encoded file')
    raw = Buffer.from(body.contentBase64,'base64')
  } else if (typeof body.content === 'string') raw = Buffer.from(body.content)
  else bad('Choose a transcript file')
  if (raw.length > MAX_FILE_BYTES) bad('File exceeds 64 MB')
  const name = body.relativePath ?? body.name ?? ''
  try {
    if (/\.gz$/i.test(name)) raw = zlib.gunzipSync(raw,{maxOutputLength:MAX_FILE_BYTES})
    else if (/\.(zstd|zst)$/i.test(name)) {
      if (!zlib.zstdDecompressSync) bad('Zstandard requires Node 22.15 or newer')
      const chunks=[];let offset=0,total=0
      while(offset < raw.length) {
        const decoded=zlib.zstdDecompressSync(raw.subarray(offset),{info:true,maxOutputLength:MAX_FILE_BYTES-total})
        if (!decoded.engine.bytesWritten) bad('Invalid Zstandard frame')
        offset += decoded.engine.bytesWritten; total += decoded.buffer.length; chunks.push(decoded.buffer)
        if (total >= MAX_FILE_BYTES && offset < raw.length) bad('Decompressed file exceeds 64 MB')
      }
      raw=Buffer.concat(chunks)
    }
  } catch(e) { bad(e.status ? e.message : 'Compressed file is invalid or exceeds 64 MB when expanded') }
  try { return new TextDecoder('utf-8',{fatal:true}).decode(raw) } catch { bad('File is not valid UTF-8 text') }
}
export function parseRecords(content) {
  try { const doc=JSON.parse(content);return Array.isArray(doc)?doc:[doc] }
  catch { try { return content.split('\n').filter(x=>x.trim()).map(x=>JSON.parse(x)) }catch {bad('Invalid JSON/JSONL: no data was imported')} }
}
export function detectSource(records) {
  const rs=records.filter(r=>r&&typeof r==='object')
  if(rs.some(r=>Number.isInteger(r.step_index)&&typeof r.type==='string'&&r.created_at))return 'antigravity'
  if(rs.some(r=>r.type==='session_meta'&&r.payload)||rs.some(r=>['response_item','event_msg','turn_context'].includes(r.type)&&r.payload))return 'codex'
  if(rs.some(r=>['user','assistant'].includes(r.type)&&r.message&&r.timestamp))return 'claude-code'
  if(rs.some(r=>r.type==='session'&&(r.id||r.cwd||r.createdAt)))return 'dsh'
  if(rs.some(r=>r.resourceSpans||EVENT_KINDS.includes(r.kind)||['user','assistant','system','tool'].includes(r.role)))return 'generic'
  return null
}
export function importUpload(core,body,actor) {
  const relativePath=safeRelativePath(body?.relativePath ?? body?.name ?? 'transcript.jsonl')
  let records=parseRecords(decodeUpload(body))
  if(records[0]?.resourceSpans) {
    const results=[].concat(core.ingestTraces(records))
    const threads=results.map(({thread,appended})=>({id:thread.id,title:thread.title,events:appended}))
    core.ws.audit.append(actor,'source.uploaded','otel',{traces:threads.length})
    return {imported:threads.filter(t=>t.events).length,skipped:threads.every(t=>!t.events),threads,source:'generic',errors:[]}
  }
  const integration=records.length===1 && identify(records[0])
  if(!integration && records.length===1 && Array.isArray(records[0]?.events) && records[0]?.thread)records=[{thread:records[0].thread},...records[0].events]
  else if(!integration && records.length===1 && Array.isArray(records[0]?.messages))records=records[0].messages
  const detected=integration||detectSource(records), source=integration||(body.source==='auto'||!body.source?detected:body.source)
  if(!source || !detected) return {imported:0,skipped:true,reason:'Not a supported transcript',threads:[],errors:[]}
  const adapter=adapters[source];if(!integration&&!adapter)bad('Unsupported source')
  const file=path.posix.join('/uploads',relativePath), converted=integration?convertCompanion(records[0],source):adapter.convert(records,file)
  if(!converted?.events?.length)bad('No supported conversation events found')
  // Native identifiers win. Fallback IDs include the relative path so equal filenames in different folders never collide.
  const nativeId=source==='codex'?records.some(r=>r.type==='session_meta'&&r.payload?.id):source==='claude-code'?records.some(r=>r.sessionId):source==='dsh'?records.some(r=>r.type==='session'&&r.id):source==='antigravity'?true:records.some(r=>r.thread?.id||r.threadId||r.resourceSpans)
  if(!nativeId && !integration)converted.thread.id=`upload:${source}:${createHash('sha256').update(relativePath).digest('hex').slice(0,24)}`
  const previous=core.store.getThread(String(converted.thread.id)), fingerprint=createHash('sha256').update(JSON.stringify(records)).digest('hex')
  if(previous?.meta?.uploadFingerprint===fingerprint && !core.ws.s.redaction?.atIngest)return {imported:0,skipped:true,reason:'Already imported',threads:[{id:previous.id,title:previous.title}],errors:[]}
  const sourceTime=Number(converted.thread.updatedAt ?? 0), previousTime=Number(previous?.meta?.sourceUpdatedAt) || (previous ? core.store.getEvents(previous.id).reduce((max,e)=>Math.max(max,Number(e.ts)||0),0) : 0)
  if(body.batch && previous && sourceTime && previousTime && (sourceTime<previousTime || (sourceTime===previousTime&&converted.events.length<core.store.getEvents(previous.id).length)))return {imported:0,skipped:true,reason:'Older duplicate',threads:[{id:previous.id,title:previous.title}],errors:[]}
  const meta={...converted.thread.meta,uploaded:true,uploadPath:relativePath,uploadFingerprint:fingerprint,sourceUpdatedAt:sourceTime,...(previous?.meta?.attribution?{projectId:previous.meta.projectId,identityId:previous.meta.identityId,attribution:previous.meta.attribution}:{})}
  const thread=core.store.upsertThread(core.debugger.resolve(core.cleanThread({...converted.thread,tags:previous?.tags??converted.thread.tags??[],notes:previous?.notes,meta})))
  core.store.replaceEvents(thread.id,core.prepare(converted.events,true))
  core.ws.audit.append(actor,'source.uploaded',`run:${thread.id}`,{source,path:core.scrub(relativePath),events:converted.events.length})
  return {imported:1,source,threads:[{id:thread.id,title:thread.title,events:converted.events.length}],errors:[]}
}
