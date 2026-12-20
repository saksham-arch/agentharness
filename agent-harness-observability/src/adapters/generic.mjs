// Generic adapters so ANY harness / CLI can be brought in:
//  - native AHO JSONL (lines with `kind`)
//  - OpenAI-style chat transcripts ({role, content, tool_calls}) as JSON array or JSONL
//  - OpenTelemetry JSON exports (resourceSpans / gen_ai.* semantic conventions)

import { hashOf } from '../schema.mjs'
import fs from 'node:fs'
import path from 'node:path'

export const id = 'generic'
export const label = 'Generic (AHO / OpenAI messages / OTel)'

export function readLog(file) {
  const raw = fs.readFileSync(file, 'utf8').trim()
  if (raw.startsWith('[') || (raw.startsWith('{') && !raw.includes('\n{'))) {
    try { const v = JSON.parse(raw); return Array.isArray(v) ? v : [v] } catch {}
  }
  return raw.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
}

export function convert(records, file, { threadId } = {}) {
  const base = threadId ?? path.basename(file ?? 'stdin').replace(/\.(jsonl?|json)$/, '')
  if (records[0]?.resourceSpans) return fromOtel(records, base)
  if (records.some((r) => r.kind)) return fromNative(records, base)
  if (records.some((r) => r.role)) return fromMessages(records, base)
  return fromNative(records.map((r) => ({ kind: 'log', data: r })), base)
}

function fromNative(records, base) {
  const head = records.find((r) => r.thread) ?.thread ?? {}
  const thread = { id: head.id ?? records[0]?.threadId ?? base, title: head.title ?? base, source: head.source ?? 'import', harness: head.harness ?? 'custom', ...head }
  const events = records.filter(r => r.kind)
  const times = events.map(e => Number(e.ts)).filter(Number.isFinite)
  if (times.length) {
    thread.createdAt ??= times.reduce((a,b)=>Math.min(a,b))
    thread.updatedAt ??= times.reduce((a,b)=>Math.max(a,b))
  }
  const end = events.findLast(e => e.kind === 'thread.end')
  if (end) thread.status = end.status === 'error' ? 'failed' : end.data?.status ?? 'completed'
  else thread.status ??= 'unknown'
  return { thread, events }
}

function fromMessages(msgs, base) {
  const t0 = Date.now() - msgs.length * 1000
  const events = [{ kind: 'thread.start', ts: t0 }]
  let turn = 0, i = 0
  for (const m of msgs) {
    const ts = m.ts ?? t0 + ++i * 1000
    const content = typeof m.content === 'string' ? m.content : (m.content ?? []).map((c) => c.text ?? '').join('\n')
    if (m.role === 'user') { turn++; events.push({ ts, turn, kind: 'turn.start' }, { ts, turn, kind: 'message.user', data: { text: content } }) }
    else if (m.role === 'assistant') {
      events.push({ ts, turn, kind: 'llm.response', attrs: { model: m.model, tokensIn: m.usage?.prompt_tokens, tokensOut: m.usage?.completion_tokens } })
      if (content) events.push({ ts, turn, kind: 'message.assistant', data: { text: content } })
      for (const tc of m.tool_calls ?? []) events.push({ ts, turn, kind: 'tool.call', name: tc.function?.name, callId: tc.id, data: { arguments: tc.function?.arguments } })
    } else if (m.role === 'tool') events.push({ ts, turn, kind: 'tool.result', callId: m.tool_call_id, status: /error/i.test(content.slice(0, 200)) ? 'error' : 'ok', data: { output: content } })
    else if (m.role === 'system') events.push({ ts, kind: 'message.system', data: { text: content } })
  }
  events.push({ kind: 'thread.end', ts: events.at(-1).ts })
  return { thread: { id: base, title: base, source: 'import', harness: 'openai-messages' }, events }
}

export function traces(records) {
  const grouped = new Map()
  for (const doc of records) for (const rs of doc.resourceSpans ?? []) for (const ss of rs.scopeSpans ?? []) for (const sp of ss.spans ?? []) {
    if (!sp.traceId || !sp.spanId || typeof sp.traceId !== 'string' || typeof sp.spanId !== 'string')
      throw Object.assign(new Error('OTLP spans need traceId and spanId'), {status:400})
    if (!grouped.has(sp.traceId)) grouped.set(sp.traceId, [])
    const events = grouped.get(sp.traceId)
    const start = events.length
    const a = Object.fromEntries((sp.attributes ?? []).map((x) => [x.key, Object.values(x.value ?? {})[0]]))
    const nano=value=>{
      if(!/^\d{1,20}$/.test(String(value)))throw Object.assign(new Error('Invalid OTLP timestamp'),{status:400})
      return BigInt(value)
    }
    const begin=nano(sp.startTimeUnixNano??0),end=nano(sp.endTimeUnixNano??sp.startTimeUnixNano??0)
    if(end<begin)throw Object.assign(new Error('OTLP end precedes start'),{status:400})
    const ts=Number(begin/1000000n),dur=Number((end-begin)/1000000n)
    const isTool = a['gen_ai.operation.name'] === 'execute_tool' || a['gen_ai.tool.name']
    const status = sp.status?.code === 2 || sp.status?.code === 'STATUS_CODE_ERROR' ? 'error' : 'ok'
    if (isTool) {
      events.push({ ts, kind: 'tool.call', name: a['gen_ai.tool.name'] ?? sp.name, callId: sp.spanId, data: { arguments: a['gen_ai.tool.call.arguments'] } })
      events.push({ ts: ts + dur, kind: 'tool.result', name: a['gen_ai.tool.name'] ?? sp.name, callId: sp.spanId, status, durationMs: dur, data: { output: a['gen_ai.tool.call.result'] } })
    } else if (a['gen_ai.request.model'] || a['gen_ai.system'] || a['gen_ai.provider.name']) {
      events.push({ ts: ts + dur, kind: 'llm.response', name: a['gen_ai.request.model'], status, durationMs: dur, attrs: { model: a['gen_ai.request.model'], provider: a['gen_ai.provider.name'] ?? a['gen_ai.system'], tokensIn: Number(a['gen_ai.usage.input_tokens'] ?? 0), tokensOut: Number(a['gen_ai.usage.output_tokens'] ?? 0) } })
    } else events.push({ ts, kind: status === 'error' ? 'error' : 'log', name: sp.name, status, durationMs: dur, data: a })
    for (let i=start; i<events.length; i++) {
      const e=events[i]
      e.id='otel:'+hashOf([sp.traceId,sp.spanId,e.kind])
      e.parentId=sp.parentSpanId || null
      e.attrs={...e.attrs,spanId:sp.spanId,traceId:sp.traceId}
    }
  }
  if(!grouped.size)throw Object.assign(new Error('Empty OTLP batch'),{status:400})
  return [...grouped].map(([id,events])=>{
    events.sort((a,b)=>a.ts-b.ts)
    return {thread:{id,title:'OTel trace '+id.slice(0,8),source:'otel',harness:'otel',status:'unknown',createdAt:events[0].ts,updatedAt:events.at(-1).ts},events}
  })
}
function fromOtel(records) {
  const runs=traces(records)
  if(runs.length!==1)throw new Error('Multiple trace IDs require batch import')
  return runs[0]
}
