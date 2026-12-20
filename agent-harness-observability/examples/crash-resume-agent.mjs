// Example: an agent that crashes mid-run and resumes without repeating
// completed side effects, guarded by the policy engine.
//
//   node bin/aho.mjs serve &              # start the server
//   node examples/crash-resume-agent.mjs  # first run crashes after 2 charges
//   node examples/crash-resume-agent.mjs  # second run resumes; no double charge
//
// Uses only demo values — no real payments happen.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Aho, PolicyDenied } from '../sdk/js/aho-sdk.mjs'

const STATE = path.join(os.tmpdir(), 'aho-crash-demo.json')
const aho = new Aho()
const saved = fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : null
const run = saved ? aho.attach(saved.threadId) : await aho.thread({ title: 'Crash/resume demo: charge renewals', harness: 'example-js', model: 'deepseek-chat', tags: ['example'] })
if (!saved) fs.writeFileSync(STATE, JSON.stringify({ threadId: run.id }))
console.log(saved ? `resuming thread ${run.id}` : `new thread ${run.id}`)

const customers = ['cus_A', 'cus_B', 'cus_C', 'cus_D']
const fakeCharge = async (c) => { await new Promise((r) => setTimeout(r, 150)); return { charge: `ch_demo_${c}`, amount: 4900 } }

await run.turn(saved ? 'resume after crash' : 'Charge the 4 failed renewals')
await run.checkpoint({ state: { customers }, pendingActions: customers.map((c) => ({ key: `charge-${c}`, tool: 'payment' })) })

for (const [i, c] of customers.entries()) {
  await run.llm({ model: 'deepseek-chat', tokensIn: 2000 + i * 300, tokensOut: 120, durationMs: 900 })
  const r = await run.tool('payment', { customer: c, amount_cents: 4900 }, () => fakeCharge(c), { idempotencyKey: `charge-${c}` })
  console.log(`  ${c}: ${JSON.stringify(r)}`)
  if (!saved && i === 1) { console.log('  💥 simulated crash (process exits). Run me again to resume.'); await run.flush(); process.exit(1) }
}

// The policy engine blocks this before it ever executes:
try { await run.tool('bash', { command: 'rm -rf / --no-preserve-root' }, async () => 'never runs') } catch (e) { if (e instanceof PolicyDenied) console.log(`  policy blocked: ${e.message}`); else throw e }

await run.endTurn()
await run.end('completed')
fs.rmSync(STATE)
console.log(`done — open http://127.0.0.1:7070/#/thread/${run.id}/recovery`)
