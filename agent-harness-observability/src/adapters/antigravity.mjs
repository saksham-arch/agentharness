// Antigravity plaintext trajectory journals. Opaque .pb stores are not transcripts.
// Locations: https://antigravity.google/docs/hooks
// Format checked against warden's captured agy v1.0.16 transcript fixture:
// https://github.com/srjn45/warden/tree/main/internal/agentbackend/backends/testdata/antigravity
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'

export const id = 'antigravity'
export const label = 'Google Antigravity'
export const defaultRoot = () => path.join(os.homedir(), '.gemini')

export function discover(root = defaultRoot()) {
  const out = []
  const walk = (dir, depth) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    const compact = entries.find(e => e.isFile() && e.name === 'transcript.jsonl')
    const full = entries.find(e => e.isFile() && e.name === 'transcript_full.jsonl')
    if (compact || full) {
      const chosen = full && (!compact || fs.statSync(path.join(dir, full.name)).mtimeMs >= fs.statSync(path.join(dir, compact.name)).mtimeMs) ? full : compact
      out.push(path.join(dir, chosen.name))
    }
    if (depth < 5) for (const e of entries) if (e.isDirectory()) walk(path.join(dir, e.name), depth + 1)
  }
  if (path.resolve(root) === path.resolve(defaultRoot())) {
    for (const name of ['antigravity', 'antigravity-cli', 'antigravity-ide', 'antigravity2']) walk(path.join(root, name, 'brain'), 0)
  } else walk(root, 0)
  return out
}

export function readLog(file) {
  if (!file.endsWith('.jsonl')) throw new Error('Antigravity needs a plaintext transcript.jsonl or transcript_full.jsonl, not a .pb/database file')
  return fs.readFileSync(file, 'utf8').split('\n').filter(line => line.trim()).map((line, i) => {
    try { return JSON.parse(line) } catch { throw new Error(`Invalid Antigravity JSON on line ${i + 1}; export a complete transcript`) }
  })
}

const decode = (value) => { if (typeof value !== 'string') return value; try { return JSON.parse(value) } catch { return value } }
const contentOf = (value) => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value)
const resultTools = {
  RUN_COMMAND: ['run_command'],
  CODE_ACTION: ['write_to_file', 'replace_file_content', 'multi_replace_file_content'],
}

export function convert(records, file) {
  if (!records.length) return null
  if (!records.some(r => Number.isInteger(r.step_index) && r.type)) throw new Error('Unsupported Antigravity transcript schema: expected step_index and type')
  const folderId = file.split(path.sep).reverse()[3]
  const nativeLayout = path.basename(path.dirname(file)) === 'logs' && path.basename(path.dirname(path.dirname(file))) === '.system_generated'
  const originalId = records.find(r => r.conversation_id)?.conversation_id ?? (nativeLayout ? folderId : createHash('sha256').update(path.resolve(file)).digest('hex').slice(0, 20))
  const thread = { id: `antigravity:${originalId}`, source: id, harness: id, title: 'Antigravity session', status: 'unknown', cwd: null, model: null, tags: [], meta: { file, originalId, timing: 'recorded', usageAvailable: false, completionAvailable: false } }
  const steps = new Map()
  // Journals may append a newer revision of a step; do not count both as work.
  for (const r of records) if (Number.isInteger(r.step_index)) steps.set(r.step_index, r)
  const events = [], pending = []
  let turn = 0
  for (const r of [...steps.values()].sort((a, b) => a.step_index - b.step_index)) {
    const ts = Date.parse(r.created_at)
    if (!Number.isFinite(ts)) throw new Error(`Antigravity step ${r.step_index} has no valid created_at timestamp`)
    const status = /^(ERROR|FAILED|CANCELLED|CANCELED)$/i.test(r.status ?? '') ? 'error' : r.status === 'DONE' ? 'ok' : 'unknown'
    const attrs = { sourceStep: r.step_index, sourceStatus: r.status, truncated: r.truncated_fields?.length ? true : undefined }
    const base = { ts, turn, step: r.step_index, rawKind: r.type, status, attrs }
    const content = contentOf(r.content)
    if (r.type === 'USER_INPUT' && r.source === 'USER_EXPLICIT') {
      turn++
      const prompt = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1]?.trim() ?? content
      if (thread.title === 'Antigravity session' && prompt) thread.title = prompt.split('\n')[0].slice(0, 90)
      events.push({ ...base, turn, kind: 'turn.start' }, { ...base, turn, kind: 'message.user', data: { text: prompt } })
    } else if (r.type === 'PLANNER_RESPONSE') {
      if (content) events.push({ ...base, kind: 'message.assistant', data: { text: content } })
      for (const [i, call] of (r.tool_calls ?? []).entries()) {
        const callId = call.id ?? `${originalId}:${r.step_index}:${i}`
        const args = Object.fromEntries(Object.entries(call.args ?? {}).map(([k, v]) => [k, decode(v)]))
        if (!thread.cwd && typeof args.Cwd === 'string') thread.cwd = args.Cwd
        events.push({ ...base, kind: 'tool.call', name: call.name, callId, attrs: { ...attrs, subagent: call.name === 'invoke_subagent' || undefined }, data: { arguments: args } })
        pending.push({ callId, name: call.name, ts })
      }
    } else if (resultTools[r.type]) {
      const candidates = pending.filter(p => resultTools[r.type].includes(p.name))
      // Only link an execution record when there is one unambiguous matching call.
      const call = candidates.length === 1 ? candidates[0] : null
      if (call) pending.splice(pending.indexOf(call), 1)
      events.push({ ...base, kind: call ? 'tool.result' : 'log', callId: call?.callId, name: call?.name ?? r.type, durationMs: call ? Math.max(0, ts - call.ts) : null, attrs: { ...attrs, correlationInferred: !!call }, data: { output: content, isError: status === 'error' } })
    } else if (r.type === 'CHECKPOINT') {
      // This is a context summary, not a durable side-effect checkpoint.
      events.push({ ...base, kind: 'context.compaction', data: { text: content } })
    } else events.push({ ...base, kind: status === 'error' ? 'error' : 'log', name: r.type, data: { text: content } })
  }
  if (!events.length) return null
  thread.createdAt = Math.min(...events.map(e => e.ts))
  thread.updatedAt = Math.max(...events.map(e => e.ts))
  events.unshift({ kind: 'thread.start', ts: thread.createdAt, attrs: { inferred: true } })
  // DONE describes an individual step. It is not proof the conversation finished.
  return { thread, events }
}
