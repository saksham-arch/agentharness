// OpenAI Codex rollout adapter: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { estimateCost } from '../schema.mjs'

export const id = 'codex'
export const label = 'OpenAI Codex'
export const defaultRoot = () => path.join(os.homedir(), '.codex', 'sessions')

export function readLog(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
}

export function discover(root = defaultRoot()) {
  const out = []
  const walk = (dir, depth) => {
    let es = []
    try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const p = path.join(dir, e.name)
      if (e.isDirectory() && depth < 4) walk(p, depth + 1)
      else if (e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) out.push(p)
    }
  }
  walk(root, 0)
  return out
}

const text = (content) => (Array.isArray(content) ? content : []).map((c) => c.text ?? '').join('\n')

// Tool envelopes carry execution status; words in a successful command's stdout do not.
function resultFailed(output) {
  const blocks = Array.isArray(output) ? output : [output]
  let known = false, failed = false
  for (const block of blocks) {
    let value = typeof block === 'object' && block?.text != null ? block.text : block
    if (typeof value === 'string') {
      try { value = JSON.parse(value) } catch { continue }
    }
    if (!value || typeof value !== 'object') continue
    if (typeof value.exit_code === 'number') { known = true; failed ||= value.exit_code !== 0 }
    if (typeof value.isError === 'boolean') { known = true; failed ||= value.isError }
  }
  if (known) return failed
  const out = typeof output === 'string' ? output : text(output)
  const exit = out.match(/^(?:Process exited with code|Exit code:)\s*(-?\d+)\s*$/mi)
  return exit ? Number(exit[1]) !== 0 : /^Traceback \(most recent call last\):/m.test(out)
}

function promptTitle(value) {
  if (/^\s*# AGENTS\.md/.test(value)) return ''
  // Attached-image tags may precede the actual user request in the same message.
  const clean = value.replace(/<(environment_context|external_codex_apps_open_page|INSTRUCTIONS)>[\s\S]*?<\/\1>/g, '').replace(/<image\b[^>]*>(?:[\s\S]*?<\/image>)?/g, '').trim()
  if (clean.startsWith('<')) return ''
  return clean.split('\n').find((line) => line.trim())?.trim().slice(0, 90) ?? ''
}

export function convert(records, file) {
  const meta = records.find((r) => r.type === 'session_meta')?.payload ?? {}
  const thread = { id: meta.id ?? path.basename(file, '.jsonl'), title: 'Codex session', source: 'codex', harness: 'codex', cwd: meta.cwd, status: 'unknown', meta: { file, originator: meta.originator, cliVersion: meta.cli_version }, tags: [] }
  const events = []
  const calls = new Map()
  let turn = 0, step = 0, model = null, lastTotals = null, contextWindow = null
  for (const r of records) {
    const ts = Date.parse(r.timestamp)
    const p = r.payload ?? {}
    if (!Number.isFinite(ts)) continue
    if (r.type === 'turn_context') model = p.model ?? model
    if (r.type === 'compacted') events.push({ ts, turn, kind: 'context.compaction', data: { source: 'compacted' } })
    if (r.type === 'event_msg') {
      if (p.type === 'task_started') { thread.status = 'running'; turn++; step = 0; contextWindow = p.model_context_window ?? contextWindow; events.push({ ts, turn, kind: 'turn.start', data: { turnId: p.turn_id } }) }
      else if (p.type === 'task_complete') { thread.status = 'completed'; events.push({ ts, turn, kind: 'turn.end', data: { lastMessage: p.last_agent_message?.slice(0, 2000) } }) }
      else if (p.type === 'turn_aborted') { thread.status = 'aborted'; events.push({ ts, turn, kind: 'turn.end', data: { reason: { kind: 'aborted' } } }) }
      else if (p.type === 'thread_settings_applied') { model = p.thread_settings?.model ?? model; events.push({ ts, turn, kind: 'state.transition', name: 'settings', data: p.thread_settings }) }
      else if (p.type === 'token_count' && p.info?.last_token_usage) {
        if (lastTotals && JSON.stringify(lastTotals) === JSON.stringify(p.info.total_token_usage)) continue
        const u = p.info.last_token_usage
        step++
        events.push({ ts, turn, step, kind: 'llm.response', name: model, attrs: { model, provider: 'openai', contextWindow, tokensIn: u.input_tokens, tokensOut: u.output_tokens, cacheRead: u.cached_input_tokens, contextUsed: u.input_tokens, costUsd: estimateCost(model, (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0) * 0.9, u.output_tokens ?? 0), costEstimated: true }, data: {} })
        lastTotals = p.info.total_token_usage
      } else if (p.type === 'error' || p.type === 'stream_error') events.push({ ts, turn, kind: 'error', status: 'error', name: p.type, data: { message: p.message } })
    }
    if (r.type === 'response_item') {
      if (p.type === 'message' && p.role === 'user') {
        const t = text(p.content)
        if (thread.title === 'Codex session') thread.title = promptTitle(t) || thread.title
        events.push({ ts, turn, kind: 'message.user', data: { text: t.slice(0, 20000) } })
      } else if (p.type === 'message' && p.role === 'assistant') events.push({ ts, turn, step, kind: 'message.assistant', data: { text: text(p.content).slice(0, 20000) } })
      else if (p.type === 'function_call' || p.type === 'custom_tool_call' || p.type === 'local_shell_call') {
        calls.set(p.call_id, { ts, name: p.name ?? p.type })
        events.push({ ts, turn, step, kind: 'tool.call', name: p.name ?? p.type, callId: p.call_id, data: { arguments: p.arguments ?? p.input ?? p.action } })
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        const c = calls.get(p.call_id)
        const out = typeof p.output === 'string' ? p.output : text(p.output)
        const isError = resultFailed(p.output)
        events.push({ ts, turn, step, kind: 'tool.result', name: c?.name, callId: p.call_id, status: isError ? 'error' : 'ok', durationMs: c ? ts - c.ts : null, data: { output: out.slice(0, 20000), isError } })
      }
    }
  }
  if (!events.length) return null
  events.unshift({ kind: 'thread.start', ts: events[0].ts })
  if (['completed', 'aborted'].includes(thread.status)) events.push({ kind: 'thread.end', ts: events.at(-1).ts, attrs: { inferred: true }, data: { status: thread.status, totals: lastTotals } })
  thread.model = model; thread.provider = 'openai'
  thread.createdAt = events[0].ts; thread.updatedAt = events.at(-1).ts
  return { thread, events }
}
