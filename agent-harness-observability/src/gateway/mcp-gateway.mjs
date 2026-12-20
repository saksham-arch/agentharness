// MCP gateway: a stdio proxy that sits between an agent and any MCP server.
//
//   agent ⇄ (stdin/stdout JSON-RPC) ⇄ aho mcp-gateway ⇄ (child stdio) ⇄ upstream MCP server
//
// tools/list   → applies registry definitions for the agent's channel, then verified overrides from the chain optimizer (descriptions, schemas,
//                renames with aliases, removals) and hides tools this employee may never call.
// tools/call   → evaluated against the policy locally (cached bundle, no network per call);
//                denied calls are answered by the gateway and never reach the upstream server;
//                calls that need approval wait for a decision in the approvals inbox.
// everything   → recorded as a run so it shows up in Trajectory, Diagnosis and Guard.
//
// Trade-off: the gateway only sees traffic routed through it. Calls an agent makes outside MCP
// need the SDK guard or a pre-tool hook. In enforce mode the gateway fails closed: if it cannot
// load a policy it refuses tool calls rather than letting them through unchecked.

import { spawn } from 'node:child_process'
import readline from 'node:readline'
import fs from 'node:fs'
import { compile } from '../policy/compiler.mjs'
import { decide, newCounters, feed, accessMatrix } from '../policy/engine.mjs'

export async function runGateway({ argv, agent, env = 'production', channel = env === 'production' ? 'production' : 'eval', principal = null, url = process.env.AHO_URL ?? 'http://127.0.0.1:7070', token = process.env.AHO_TOKEN, policyFile, failMode = 'closed', approvalTimeoutMs = 300000, log = (...a) => process.stderr.write(`[aho-gateway] ${a.join(' ')}\n`) }) {
  const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
  const api = async (method, path, body) => { const r = await fetch(url + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error(`${method} ${path}: ${r.status}`); return r.json() }

  // Policy: server bundle first, then a local file. Without either, fail according to failMode.
  let ir = null, policySource = 'none'
  try { const b = await api('GET', '/api/policy/bundle'); ir = compile(b.source); policySource = `server ${b.name} v${b.version} (${b.hash})` }
  catch (e) { if (policyFile && fs.existsSync(policyFile)) { ir = compile(fs.readFileSync(policyFile, 'utf8')); policySource = `file ${policyFile}` } else log(`no policy available (${e.message}); failing ${failMode}`) }
  let overrides = { tools: {} }
  try { overrides = await api('GET', `/api/overrides/${encodeURIComponent(agent)}`) } catch {}
  // Registry definitions for this agent's channel win over chain overrides. Each call is stamped with the version used.
  let bundle = { tools: {} }
  try { bundle = await api('GET', `/api/registry/bundle?project=${encodeURIComponent(agent)}&channel=${encodeURIComponent(channel)}`) } catch {}
  for (const [name, t] of Object.entries(bundle.tools ?? {})) overrides.tools = { ...overrides.tools, [name]: { ...(overrides.tools?.[name] ?? {}), description: t.description, parameters: t.parameters, registryVersion: t.version } }
  const versionOf = (tool) => overrides.tools?.[tool]?.registryVersion
  const threadId = `mcp-${agent}-${Date.now().toString(36)}`
  let online = true
  try { await api('POST', '/api/threads', { id: threadId, title: `MCP session · ${agent}`, harness: 'mcp-gateway', source: 'gateway', status: 'running', meta: { project: agent, env, principal, gateway: { policy: policySource } } }) } catch { online = false }
  log(`agent=${agent} env=${env} principal=${principal?.name ?? 'unknown'} policy=${policySource} recording=${online ? threadId : 'off'}`)

  const queue = []
  let flushing = null
  const record = (e) => { if (!online) return; queue.push({ ts: Date.now(), ...e }); flushing ??= setTimeout(async () => { flushing = null; const batch = queue.splice(0); try { await api('POST', `/api/threads/${threadId}/events`, batch) } catch {} }, 200) }
  const counters = newCounters()
  const context = { principal, env, project: agent }
  const renamedTo = new Map(Object.entries(overrides.tools ?? {}).filter(([, t]) => t.rename).map(([orig, t]) => [t.rename, orig]))

  const child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] })
  const pending = new Map() // id → { method, tool, started, callId }
  const toClient = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
  const toServer = (msg) => child.stdin.write(JSON.stringify(msg) + '\n')

  const blocked = (id, text) => toClient({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: true } })

  async function onClient(msg) {
    if (msg.method === 'tools/list') { pending.set(msg.id, { method: 'tools/list' }); return toServer(msg) }
    if (msg.method !== 'tools/call') return toServer(msg)
    const asked = msg.params?.name
    const tool = renamedTo.get(asked) ?? asked
    const args = msg.params?.arguments ?? {}
    const callId = `mcp_${msg.id}`
    const ev = { kind: 'tool.call', name: tool, callId, data: { arguments: args }, ...(versionOf(tool) ? { attrs: { assetVersions: { [tool]: versionOf(tool) }, channel } } : {}) }
    record(ev); feed(counters, ev)
    if (!ir) {
      if (failMode === 'closed') { record({ kind: 'policy.decision', name: tool, status: 'error', data: { decision: 'deny', matched: [{ reason: 'No policy could be loaded; the gateway fails closed' }] } }); return blocked(msg.id, 'Blocked: the policy gateway could not load a policy, so tool calls are refused') }
    } else {
      const d = decide(ir, { tool, args, context }, counters)
      if (d.decision !== 'allow') record({ kind: 'policy.decision', name: tool, status: d.decision === 'deny' ? 'error' : 'ok', data: { decision: d.decision, wouldBe: d.wouldBe, matched: d.matched, approvers: d.approvers, principal, via: 'mcp-gateway' } })
      if (d.decision === 'deny') { record({ kind: 'tool.result', name: tool, callId, status: 'error', data: { output: 'Blocked by policy', isError: true } }); return blocked(msg.id, `Blocked by policy “${ir.name}”: ${d.matched.filter((m) => !m.waived).map((m) => m.reason).join('; ')}`) }
      if (d.decision === 'require_approval') {
        let approved = false
        try {
          const chk = await api('POST', '/api/policy/check', { threadId, tool, args, principal, env, project: agent, record: true })
          const deadline = Date.now() + approvalTimeoutMs
          while (chk.approvalId && Date.now() < deadline) {
            const a = await api('GET', `/api/approvals/${chk.approvalId}`)
            if (a.status === 'approved') { approved = true; break }
            if (a.status !== 'pending') break
            await new Promise((r) => setTimeout(r, 1000))
          }
        } catch (e) { log(`approval check failed: ${e.message}`) }
        if (!approved) { record({ kind: 'tool.result', name: tool, callId, status: 'error', data: { output: 'Approval not granted', isError: true } }); return blocked(msg.id, `Not run: ${tool} needs approval from ${d.approvers.join(' or ') || 'an approver'} and it was not granted`) }
      }
    }
    pending.set(msg.id, { method: 'tools/call', tool, started: Date.now(), callId })
    toServer({ ...msg, params: { ...msg.params, name: tool } })
  }

  function onServer(msg) {
    const p = msg.id != null ? pending.get(msg.id) : null
    if (p) pending.delete(msg.id)
    if (p?.method === 'tools/list' && Array.isArray(msg.result?.tools)) {
      const role = principal?.role
      const m = ir && role ? accessMatrix(ir, msg.result.tools.map((t) => t.name), [{ role, team: principal.team }], { env }) : null
      msg.result.tools = msg.result.tools
        .filter((t) => !overrides.tools?.[t.name]?.removed)
        .filter((t) => !m || m.cells[t.name]?.[role]?.decision !== 'deny')
        .map((t) => { const o = overrides.tools?.[t.name]; return o ? { ...t, name: o.rename ?? t.name, description: o.description ?? t.description, inputSchema: o.parameters ?? t.inputSchema } : t })
    }
    if (p?.method === 'tools/call') {
      const isError = !!msg.result?.isError || !!msg.error
      const text = msg.error ? msg.error.message : (msg.result?.content ?? []).map((c) => c.text ?? '').join('\n')
      const ev = { kind: 'tool.result', name: p.tool, callId: p.callId, status: isError ? 'error' : 'ok', durationMs: Date.now() - p.started, data: { output: String(text).slice(0, 20000), isError } }
      record(ev); feed(counters, ev)
    }
    toClient(msg)
  }

  readline.createInterface({ input: process.stdin }).on('line', (line) => { if (!line.trim()) return; let m; try { m = JSON.parse(line) } catch { return log('ignored a non-JSON line from the client') } onClient(m).catch((e) => log(e.message)) })
  readline.createInterface({ input: child.stdout }).on('line', (line) => { if (!line.trim()) return; let m; try { m = JSON.parse(line) } catch { return process.stderr.write(line + '\n') } onServer(m) })
  process.stdin.on('end', () => child.stdin.end())
  return new Promise((resolve) => child.on('close', async (code) => {
    record({ kind: 'thread.end', data: { status: code ? 'failed' : 'completed' } })
    await new Promise((r) => setTimeout(r, 300))
    try { if (online) await api('PATCH', `/api/threads/${threadId}`, { status: code ? 'failed' : 'completed' }) } catch {}
    resolve(code ?? 0)
  }))
}
