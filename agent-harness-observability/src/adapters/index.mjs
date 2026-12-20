import fs from 'node:fs'
import * as dsh from './dsh.mjs'
import * as claudeCode from './claude-code.mjs'
import * as codex from './codex.mjs'
import * as generic from './generic.mjs'
import * as antigravity from './antigravity.mjs'

export const adapters = { dsh, 'claude-code': claudeCode, codex, antigravity, generic }

/** Guess the adapter for a single file. */
export function detect(file) {
  if (/transcript(?:_full)?\.jsonl$/.test(file) && /antigravity/.test(file)) return antigravity
  if (/session(\.v\d+)?\.jsonl(\.zstd)?$/.test(file) && file.includes('.dsh')) return dsh
  if (file.includes('/.claude/projects/')) return claudeCode
  if (/rollout-.*\.jsonl$/.test(file)) return codex
  if (/session(\.v\d+)?\.jsonl\.zstd$/.test(file)) return dsh
  return generic
}

/**
 * Import threads from an adapter's default root, a directory, or a file.
 * Returns [{thread, events}] — the caller writes them into the Store.
 */
export function collect({ source, target, limit = Infinity, since }) {
  const out = []
  const push = (adapter, file) => {
    if (out.length >= limit) return
    try {
      const st = fs.statSync(file)
      if (since && st.mtimeMs < since) return
      const records=adapter.readLog(file)
      if(adapter===generic && records[0]?.resourceSpans) {
        out.push(...generic.traces(records))
        return
      }
      const res = adapter.convert(records, file)
      if (res?.events?.length) out.push(res)
    } catch (err) {
      out.push({ error: `${file}: ${err.message}` })
    }
  }
  if (target && fs.existsSync(target) && fs.statSync(target).isFile()) {
    push(source ? adapters[source] : detect(target), target)
    return out
  }
  const adapter = adapters[source]
  if (!adapter?.discover) throw new Error(`unknown source "${source}" (use: ${Object.keys(adapters).join(', ')})`)
  const files = adapter.discover(target ?? adapter.defaultRoot())
    .map((f) => ({ f, m: fs.statSync(f).mtimeMs })).sort((a, b) => b.m - a.m).map((x) => x.f)
  for (const f of files) push(adapter, f)
  return out
}
