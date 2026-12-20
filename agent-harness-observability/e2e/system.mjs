// Shared system-test harness: every suite talks to a real `aho serve` process, never to modules directly.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const BIN = path.join(ROOT, 'bin', 'aho.mjs')

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })

/** Start `aho serve --demo` against a fresh data dir and wait until it answers. */
export async function startDemo({ env = {}, demo = true } = {}) {
  const port = await freePort()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aho-e2e-'))
  const proc = spawn(process.execPath, [BIN, 'serve', ...(demo ? ['--demo'] : []), '--port', String(port)], { env: { ...process.env, AHO_DEMO_DIR: dir, AHO_DATA_DIR: dir, AHO_DEMO: demo ? '1' : '0', ANTHROPIC_API_KEY: '', NO_COLOR: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  let log = ''
  proc.stdout.on('data', (d) => { log += d }); proc.stderr.on('data', (d) => { log += d })
  const url = `http://127.0.0.1:${port}`
  let ready = false
  const stop = async () => {
    if (proc.exitCode == null && proc.signalCode == null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => proc.kill('SIGKILL'), 3000)
        proc.once('exit', () => { clearTimeout(timer); resolve() })
        proc.kill()
      })
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }
  // Seeding the demo writes hundreds of files; on a busy machine it can outlast the default wait.
  // AHO_E2E_BOOT_MS widens the wait without changing what the tests check.
  const bootUntil = Date.now() + Number(process.env.AHO_E2E_BOOT_MS ?? 20000)
  for (let i = 0; Date.now() < bootUntil || i < 200; i++) {
    if (i >= 200 && Date.now() >= bootUntil) break
    try { const r = await fetch(`${url}/api/health`, { headers: env.AHO_TOKEN ? { authorization: `Bearer ${env.AHO_TOKEN}` } : {}, signal: AbortSignal.timeout(1000) }); if (r.ok) { ready = true; break } } catch {}
    if (proc.exitCode != null) throw new Error(`server exited early:\n${log}`)
    await new Promise((r) => setTimeout(r, 100))
  }
  if (!ready) { await stop(); throw new Error(`server did not become ready:\n${log}`) }
  const api = async (method, p, body, actor = 'u_priya') => {
    const r = await fetch(url + p, { method, headers: { 'content-type': 'application/json', 'x-aho-actor': actor, ...(env.AHO_TOKEN ? { authorization: `Bearer ${env.AHO_TOKEN}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) })
    const text = await r.text()
    let json = null; try { json = JSON.parse(text) } catch {}
    return { status: r.status, body: json ?? text }
  }
  return { url, port, dir, api, stop, log: () => log }
}

/** Run the CLI against a server and collect its exit code and output. */
export function cli(url, args, { input, env = {} } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, AHO_URL: url, NO_COLOR: '1', ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    p.stdout.on('data', (d) => { out += d }); p.stderr.on('data', (d) => { err += d })
    if (input != null) p.stdin.end(input); else p.stdin.end()
    p.on('exit', (code) => resolve({ code, out, err }))
  })
}
