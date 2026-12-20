// Native transcript builders for system tests. One scenario (a list of steps) is written as a real Claude Code
// session JSONL and as a real Codex rollout JSONL, so tests exercise the importers and run learning together and
// check that the same work is understood the same way whichever harness recorded it.
//
// Steps: { read: path } · { search: pattern } · { edit: path } · { shell: command, fail?, output? } · { browse: url }

const T0 = Date.parse('2026-10-01T09:00:00Z')
const at = (k) => new Date(T0 + k * 4000).toISOString()

export function claudeCodeSession(steps, { sessionId, cwd, prompt = 'Fix it' }) {
  const lines = []
  let k = 0, n = 0
  const base = () => ({ sessionId, cwd, timestamp: at(k++), uuid: `${sessionId}-${k}`, version: '2.1.0', gitBranch: 'main' })
  lines.push({ ...base(), type: 'user', message: { role: 'user', content: prompt } })
  for (const s of steps) {
    const id = `toolu_${sessionId.slice(0, 6)}_${++n}`
    const [name, input, output, error] =
      s.read ? ['Read', { file_path: `${cwd}/${s.read}` }, `1\t// ${s.read}\n2\texport {}`, false]
      : s.search ? ['Grep', { pattern: s.search, path: cwd }, 'src/a.ts:1', false]
      : s.edit ? ['Edit', { file_path: `${cwd}/${s.edit}`, old_string: 'a', new_string: 'b' }, 'The file has been updated.', false]
      : s.shell ? ['Bash', { command: s.shell }, s.output ?? (s.fail ? 'Exit code 1\nTests 1 failed' : 'Tests 12 passed'), !!s.fail]
      : s.browse ? ['mcp__playwright__browser_navigate', { url: s.browse }, 'Navigated', false]
      : (() => { throw new Error(`unknown step ${JSON.stringify(s)}`) })()
    lines.push({ ...base(), type: 'assistant', message: { id: `msg_${n}`, role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }], usage: { input_tokens: 1000 + n * 200, output_tokens: 80 } } })
    lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output, is_error: error }] } })
  }
  lines.push({ ...base(), type: 'assistant', message: { id: 'msg_end', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 4000, output_tokens: 40 } } })
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
}

export function codexRollout(steps, { id, cwd, prompt = 'Fix it' }) {
  const lines = []
  let k = 0, n = 0
  const rec = (type, payload) => lines.push({ timestamp: at(k++), type, payload })
  rec('session_meta', { id, cwd, originator: 'codex_cli_rs', cli_version: '0.80.0', timestamp: at(0) })
  rec('event_msg', { type: 'task_started' })
  rec('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] })
  for (const s of steps) {
    const call_id = `call_${++n}`
    if (s.edit) {
      rec('response_item', { type: 'custom_tool_call', call_id, name: 'apply_patch', input: `*** Begin Patch\n*** Update File: ${cwd}/${s.edit}\n@@\n-a\n+b\n*** End Patch` })
      rec('response_item', { type: 'custom_tool_call_output', call_id, output: JSON.stringify({ output: 'Success. Updated the following files:\nM ' + s.edit, metadata: { exit_code: 0 } }) })
      continue
    }
    if (s.browse) continue // Codex has no browser tool in these fixtures.
    const cmd = s.read ? `sed -n '1,200p' ${s.read}` : s.search ? `rg -n "${s.search}" .` : s.shell
    const fail = !!s.fail
    rec('response_item', { type: 'function_call', call_id, name: 'exec_command', arguments: JSON.stringify({ cmd, workdir: cwd }) })
    rec('response_item', { type: 'function_call_output', call_id, output: JSON.stringify({ output: s.output ?? (fail ? 'Tests 1 failed' : s.read ? `// ${s.read}` : 'Tests 12 passed'), metadata: { exit_code: fail ? 1 : 0 } }) })
  }
  rec('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 9000 }, last_token_usage: { input_tokens: 9000, output_tokens: 300 } } })
  rec('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] })
  rec('event_msg', { type: 'task_complete' })
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
}

/** A realistic fix: explore, change, a failing check, a blind retry, re-reads, a fix, a pass, then an unchecked UI change. */
export const FIX_SCENARIO = [
  { search: 'quoteTotal' }, { read: 'src/quotes/price.ts' }, { read: 'src/money/round.ts' },
  { edit: 'src/quotes/price.ts' },
  { shell: 'pnpm vitest run src/quotes', fail: true },
  { shell: 'pnpm vitest run src/quotes', fail: true },
  { read: 'src/quotes/price.ts' }, { read: 'src/quotes/price.ts' }, { read: 'src/quotes/price.ts' },
  { edit: 'src/quotes/price.ts' }, { edit: 'src/quotes/price.test.ts' },
  { shell: 'pnpm vitest run src/quotes' },
  { edit: 'web/quotes/QuoteCard.tsx' },
  { shell: 'git add -A && git commit -m "Round quotes half-even"' },
]
