// Claude Code transcript adapter: ~/.claude/projects/<project>/<session>.jsonl

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { estimateCost } from '../schema.mjs'

export const id = 'claude-code'
export const label = 'Claude Code'
export const defaultRoot = () => path.join(os.homedir(), '.claude', 'projects')

export function readLog(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
}

export function discover(root = defaultRoot()) {
  const out = []
  let dirs = []
  try { dirs = fs.readdirSync(root, { withFileTypes: true }) } catch { return out }
  for (const d of dirs) {
    if (!d.isDirectory()) continue
    for (const f of fs.readdirSync(path.join(root, d.name))) if (f.endsWith('.jsonl')) out.push(path.join(root, d.name, f))
  }
  return out
}

const blocks = (content) => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [])

export function convert(records, file) {
  const first = records.find((r) => r.sessionId) ?? {}
  const context = records.find((r) => r.cwd) ?? first
  const thread = {
    id: first.sessionId ?? path.basename(file, '.jsonl'),
    title: 'Claude Code session', source: 'claude-code', harness: 'claude-code',
    cwd: context.cwd ?? null, status: 'unknown', meta: { file, version: context.version ?? first.version, gitBranch: context.gitBranch ?? first.gitBranch }, tags: [],
  }
  const events = []
  const calls = new Map()
  const seenMsg = new Set()
  let turn = 0, step = 0, model = null, lastLlm = null
  for (const r of records) {
    const ts = r.timestamp ? Date.parse(r.timestamp) : null
    if (!ts) continue
    if (r.type === 'custom-title' && r.customTitle) thread.title = cleanTitle(r.customTitle)
    if (r.type === 'summary' && r.summary && thread.title === 'Claude Code session') thread.title = r.summary
    if (r.type === 'user' && r.message) {
      thread.status = 'running'
      const bs = blocks(r.message.content)
      const results = bs.filter((b) => b.type === 'tool_result')
      for (const b of results) {
        const started = calls.get(b.tool_use_id)
        const out = blocks(b.content).map((x) => x.text ?? '').join('\n')
        events.push({ ts, turn, step, kind: 'tool.result', callId: b.tool_use_id, name: started?.name, status: b.is_error ? 'error' : 'ok', durationMs: started ? ts - started.ts : null, data: { output: out.slice(0, 20000), isError: !!b.is_error } })
      }
      const text = bs.filter((b) => b.type === 'text').map((b) => b.text).join('\n')
      if (!results.length && text && !r.isMeta) {
        if (turn > 0) events.push({ ts, turn, kind: 'turn.end' })
        turn++; step = 0
        if (thread.title === 'Claude Code session' && !text.trimStart().startsWith('<')) thread.title = cleanTitle(text)
        events.push({ ts, turn, kind: 'turn.start' })
        events.push({ ts, turn, kind: 'message.user', data: { text: text.slice(0, 20000) } })
      }
    } else if (r.type === 'assistant' && r.message) {
      const m = r.message
      thread.status = ['end_turn', 'stop_sequence'].includes(m.stop_reason) ? 'completed' : 'running'
      model = m.model ?? model
      const newMsg = m.id && !seenMsg.has(m.id)
      if (newMsg) {
        seenMsg.add(m.id); step++
        const u = m.usage ?? {}
        const tokensIn = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
        // Cache reads bill at ~10% and cache writes at ~125% of the input rate.
        const billableIn = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) * 0.1 + (u.cache_creation_input_tokens ?? 0) * 1.25
        // The transcript does not declare a model context limit; do not invent one.
        lastLlm = { ts, turn, step, kind: 'llm.response', name: model, attrs: { model, provider: 'anthropic', tokensIn, tokensOut: u.output_tokens ?? 0, cacheRead: u.cache_read_input_tokens, contextUsed: tokensIn, costUsd: estimateCost(model, billableIn, u.output_tokens ?? 0), costEstimated: true }, data: { stopReason: m.stop_reason, reasoning: '', toolCalls: [], toolCallIds: [] } }
        events.push(lastLlm)
      }
      for (const b of blocks(m.content)) {
        if (b.type === 'text' && b.text) events.push({ ts, turn, step, kind: 'message.assistant', data: { text: b.text.slice(0, 20000) } })
        if (b.type === 'thinking' && b.thinking && lastLlm) lastLlm.data.reasoning += (lastLlm.data.reasoning ? '\n' : '') + b.thinking
        if (b.type === 'tool_use') {
          calls.set(b.id, { ts, name: b.name })
          if (lastLlm) { lastLlm.data.toolCalls.push(b.name); lastLlm.data.toolCallIds.push(b.id) }
          events.push({ ts, turn, step, kind: 'tool.call', name: b.name, callId: b.id, attrs: b.name === 'Agent' || b.name === 'Task' ? { subagent: true } : {}, data: { arguments: b.input } })
        }
      }
    } else if (r.type === 'system' && r.content) {
      events.push({ ts, turn, kind: r.level === 'error' ? 'error' : 'log', name: r.subtype ?? 'system', status: r.level === 'error' ? 'error' : 'ok', data: { text: String(r.content).slice(0, 4000) } })
    }
  }
  if (!events.length) return null
  events.unshift({ kind: 'thread.start', ts: events[0].ts })
  if (thread.status === 'completed') {
    if (turn > 0) events.push({ ts: events.at(-1).ts, turn, kind: 'turn.end', attrs: { inferred: true } })
    events.push({ kind: 'thread.end', ts: events.at(-1).ts, attrs: { inferred: true }, data: { status: thread.status } })
  }
  thread.model = model; thread.provider = 'anthropic'
  thread.createdAt = events[0].ts; thread.updatedAt = events.at(-1).ts
  return { thread, events }
}

function cleanTitle(t) {
  const line = String(t).split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l && !l.startsWith('<')) ?? 'Claude Code session'
  return line.length > 90 ? line.slice(0, 88) + '…' : line
}
