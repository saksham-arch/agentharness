// DeepSeek Harness (dsh) session-log adapter.
// Reads ~/.dsh/sessions/<project>/<session-id>/session.jsonl[.zstd] — the same
// canonical log that dsh's session-telemetry coordinator mirrors as `ledger`
// records (see upstream/deepseek-harness/packages/session/session-telemetry).

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'
import { execFileSync } from 'node:child_process'

export const id = 'dsh'
export const label = 'DeepSeek Harness'
export const defaultRoot = () => path.join(os.homedir(), '.dsh', 'sessions')

export function readLog(file) {
  let buf = fs.readFileSync(file)
  if (file.endsWith('.zstd') || file.endsWith('.zst')) {
    // dsh appends one zstd frame per write; the zstd CLI decodes every frame,
    // while zlib.zstdDecompressSync stops after the first, so it is only a fallback.
    try { buf = execFileSync('zstd', ['-dcq', file], { maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] }) }
    catch { buf = decodeFrames(buf) }
  }
  return buf.toString('utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
}

export function discover(root = defaultRoot()) {
  const out = []
  const walk = (dir, depth) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = path.join(dir, e.name)
      if (e.isDirectory() && depth < 4) walk(p, depth + 1)
      else if (/^session(\.v\d+)?\.jsonl(\.zstd)?$/.test(e.name)) out.push(p)
    }
  }
  walk(root, 0)
  // One log per session directory: prefer the highest format version (session.v4 > session).
  const best = new Map()
  const ver = (f) => Number(path.basename(f).match(/\.v(\d+)\./)?.[1] ?? 0)
  for (const f of out) { const d = path.dirname(f); if (!best.has(d) || ver(f) > ver(best.get(d))) best.set(d, f) }
  return [...best.values()]
}

function decodeFrames(buf) {
  if (typeof zlib.zstdDecompressSync !== 'function') throw new Error('zstd CLI not found and this Node has no zstd support')
  // Split on the zstd frame magic (28 B5 2F FD) and decode each frame.
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
  const parts = []
  let i = buf.indexOf(magic)
  while (i >= 0) {
    const next = buf.indexOf(magic, i + 4)
    try { parts.push(zlib.zstdDecompressSync(buf.subarray(i, next < 0 ? undefined : next))) } catch {}
    i = next
  }
  return Buffer.concat(parts)
}

const textOfContent = (content) => (Array.isArray(content) ? content : [])
  .map((c) => c.text ?? (c.type === 'tool-call' ? `[tool-call ${c.name}]` : '')).filter(Boolean).join('\n')

/** Convert one dsh log into { thread, events }. */
export function convert(records, file) {
  const header = records.find((r) => r.type === 'session') ?? {}
  const thread = {
    id: header.id ?? path.basename(path.dirname(file)),
    title: 'dsh session',
    source: 'dsh', harness: 'deepseek-harness',
    parentId: header.parentSession ?? null,
    depth: header.delegationDepth ?? 0,
    cwd: header.cwd ?? null,
    createdAt: header.createdAt ?? Date.now(),
    tags: [header.origin, header.agentPreset].filter(Boolean),
    meta: { file, origin: header.origin, agentPreset: header.agentPreset },
    status: 'unknown',
  }
  const events = [{ kind: 'thread.start', ts: thread.createdAt, data: { header } }]
  const calls = new Map()
  let stepStart = null, firstChunk = null, contextWindow = null, model = null, provider = null, turnOpen = false

  for (const r of records) {
    const d = r.data ?? {}
    const ts = r.time ?? r.time0 ?? thread.createdAt
    const base = { ts, seq: undefined, turn: d.turn ?? null, step: d.step ?? null, rawKind: r.type }
    switch (r.type) {
      case 'subagent/descriptor':
        thread.title = d.label ?? thread.title
        model = d.agentModel ?? model; provider = d.agentProvider ?? provider
        events.push({ ...base, kind: 'subagent.spawn', name: d.label, data: d })
        break
      case 'session/title': if (thread.title === 'dsh session' || d.source?.kind !== 'fallback') thread.title = d.title; break
      case 'turn/start': turnOpen = true; events.push({ ...base, kind: 'turn.start' }); break
      case 'turn/end': {
        turnOpen = false
        const kind = d.reason?.kind ?? 'completed'
        events.push({ ...base, kind: 'turn.end', status: kind === 'error' ? 'error' : 'ok', data: { reason: d.reason } })
        if (kind === 'aborted') thread.status = 'aborted'
        else if (kind === 'error') thread.status = 'failed'
        else thread.status = 'completed'
        break
      }
      case 'step/start': stepStart = ts; firstChunk = null; events.push({ ...base, kind: 'step.start' }); break
      case 'step/end': events.push({ ...base, kind: 'step.end', durationMs: stepStart ? ts - stepStart : null }); break
      case 'assistant/chunk': case 'text-chunks': case 'tool-call-chunks': case 'reasoning-chunks':
        if (firstChunk == null) firstChunk = ts
        break
      case 'request/header': {
        model = d.header?.config?.model ?? model; provider = d.header?.config?.provider ?? provider
        // The header is the harness configuration: system prompt + model-facing tool schemas.
        const tools = (d.header?.tools ?? []).map((t) => ({ name: t.name, description: t.description, parameters: t.parameters ?? t.input_schema ?? t.inputSchema }))
        events.push({ ...base, kind: 'llm.request', name: 'request/header', attrs: { model, provider }, data: { system: String(d.header?.system ?? '').slice(0, 400000), tools, config: d.header?.config } })
        break
      }
      case 'request/context':
        contextWindow = d.contextWindow ?? contextWindow
        model = d.model ?? model; provider = d.provider ?? provider
        break
      case 'user/message':
        events.push({ ...base, kind: 'message.user', data: { text: textOfContent(d.content), source: d.source?.kind } })
        break
      case 'assistant/message': {
        const msg = d.message ?? {}
        const u = msg.usage ?? d.usage ?? {}
        const tokensIn = u.inputTokens ?? u.input_tokens ?? u.promptTokens
        const tokensOut = u.outputTokens ?? u.output_tokens ?? u.completionTokens
        events.push({
          ...base, kind: 'llm.response', name: model,
          durationMs: stepStart ? ts - stepStart : null,
          attrs: { model, provider, contextWindow, tokensIn, tokensOut, ttftMs: firstChunk && stepStart ? firstChunk - stepStart : null },
          data: {
            text: (msg.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n'),
            reasoning: (msg.content ?? []).filter((c) => c.type === 'reasoning').map((c) => c.text).filter(Boolean).join('\n'),
            toolCalls: (msg.content ?? []).filter((c) => c.type === 'tool-call').map((c) => c.name),
            toolCallIds: (msg.content ?? []).filter((c) => c.type === 'tool-call').map((c) => c.id),
          },
        })
        break
      }
      case 'tool/call':
        calls.set(d.callId, ts)
        events.push({ ...base, kind: 'tool.call', name: d.name, callId: d.callId, data: { arguments: safeJson(d.arguments) } })
        break
      case 'tool/result': {
        const block = d.message?.content?.find((c) => c.type === 'tool-result') ?? {}
        const callId = d.message?.source?.callId ?? block.toolCallId
        const started = calls.get(callId)
        events.push({
          ...base, kind: 'tool.result', callId, status: block.isError ? 'error' : 'ok',
          name: events.findLast((e) => e.callId === callId && e.kind === 'tool.call')?.name,
          durationMs: started ? ts - started : null,
          data: { output: textOfContent(block.content).slice(0, 20000), isError: !!block.isError },
        })
        break
      }
      case 'compaction/prune': events.push({ ...base, kind: 'context.compaction', data: d }); break
      case 'todo/write': case 'goal/change': case 'sandbox/mode': case 'approval/policy': case 'permission/preset': case 'agent-preset/selected':
        events.push({ ...base, kind: 'state.transition', name: r.type, data: d }); break
      case 'web/openai-codex-search-llm-request': case 'session/title-llm-request':
        events.push({ ...base, kind: 'llm.request', name: r.type, attrs: { model, provider }, data: d }); break
      // Code mode / PTC: tools called from inside run_code become subtool calls under their parent.
      case 'tool/code-dispatch-start': case 'tool/ptc-dispatch-start':
        calls.set(d.subCallId, ts)
        events.push({ ...base, kind: 'tool.call', name: d.name, callId: d.subCallId, parentId: d.parentCallId, attrs: { subtool: true, mode: r.type.includes('ptc') ? 'ptc' : 'code' }, data: { arguments: d.arguments } })
        break
      case 'tool/code-dispatch': case 'tool/ptc-dispatch': {
        const started = calls.get(d.subCallId)
        if (started == null) events.push({ ...base, kind: 'tool.call', name: d.name, callId: d.subCallId, parentId: d.parentCallId, attrs: { subtool: true, mode: r.type.includes('ptc') ? 'ptc' : 'code' }, data: { arguments: d.arguments } })
        events.push({ ...base, kind: 'tool.result', name: d.name, callId: d.subCallId, parentId: d.parentCallId, status: d.isError ? 'error' : 'ok', durationMs: started != null ? ts - started : null, attrs: { subtool: true }, data: { output: textOfContent(d.content).slice(0, 20000), isError: !!d.isError } })
        break
      }
      case 'command/run': case 'command/done':
        events.push({ ...base, kind: 'log', name: r.type, data: d }); break
      default: break
    }
  }
  // Sessions that never started a turn (opened and closed) carry no signal.
  if (!events.some((e) => e.kind === 'turn.start' || e.kind === 'tool.call' || e.kind === 'message.user')) return null
  thread.model = model; thread.provider = provider
  if (thread.status === 'unknown' && !turnOpen && events.some((e) => e.kind === 'turn.end')) thread.status = 'completed'
  if (turnOpen) thread.status = 'running'
  const lastTs = events.at(-1)?.ts ?? thread.createdAt
  if (!turnOpen && thread.status !== 'unknown') events.push({ kind: 'thread.end', ts: lastTs, status: thread.status === 'failed' ? 'error' : 'ok', attrs: { inferred: true }, data: { status: thread.status } })
  thread.updatedAt = lastTs
  return { thread, events }
}

function safeJson(s) { if (typeof s !== 'string') return s; try { return JSON.parse(s) } catch { return s } }
