// Predictive Agent Resource Allocator (feature 30).
// Learns tool/model transition statistics across every recorded thread
// (order-2 Markov chain with order-1 and unigram backoff), then predicts the
// next tools/models a live thread will need and emits a pre-allocation plan:
// sandboxes to warm, connection pools to open, caches to prime.

const RESOURCE_HINTS = [
  { test: /^(bash|Bash|shell|exec|exec_command|terminal|pty_run|local_shell_call)$/, kind: 'sandbox', action: 'Warm a shell sandbox / PTY with the workspace mounted' },
  { test: /fetch|web|http|browser|navigate|curl/i, kind: 'network', action: 'Open a keep-alive HTTP/2 pool and pre-resolve DNS for recent hosts' },
  { test: /search|grep|Grep|glob|Glob|find/i, kind: 'index', action: 'Prime the file-system index / ripgrep page cache' },
  { test: /read|Read|cat|view/i, kind: 'fs-cache', action: 'Prefetch recently touched files into the page cache' },
  { test: /write|Write|Edit|patch|apply/i, kind: 'fs-lock', action: 'Acquire workspace write lease; snapshot files for rollback' },
  { test: /Agent|Task|subagent|delegate|spawn/i, kind: 'worker', action: 'Pre-spawn a subagent worker process and warm its model connection' },
  { test: /mcp__/i, kind: 'mcp', action: 'Start / ping the MCP server process ahead of the call' },
  { test: /code|python|node|eval|workflow/i, kind: 'runtime', action: 'Warm a code-runtime worker thread' },
  { test: /db|sql|query|postgres|mongo/i, kind: 'db-pool', action: 'Pre-open a database connection from the pool and warm prepared statements' },
  { test: /./, kind: 'external-api', action: 'Keep-alive connection + fresh auth token for this tool\'s backend' },
]

export class ResourceModel {
  constructor() { this.uni = new Map(); this.bi = new Map(); this.tri = new Map(); this.lat = new Map(); this.models = new Map(); this.hosts = new Map(); this.threads = 0 }

  static train(threadsWithEvents) {
    const m = new ResourceModel()
    for (const { events } of threadsWithEvents) m.observe(events)
    return m
  }

  observe(events) {
    this.threads++
    const seq = ['^', '^']
    for (const e of events) {
      if (e.kind === 'tool.call') {
        const t = e.name ?? '?'
        inc(this.uni, t)
        inc(this.bi, `${seq.at(-1)}→${t}`)
        inc(this.tri, `${seq.at(-2)}→${seq.at(-1)}→${t}`)
        seq.push(t)
        const url = JSON.stringify(e.data?.arguments ?? '').match(/https?:\/\/([^/"'\s]+)/)
        if (url) inc(this.hosts, url[1])
      }
      if (e.kind === 'tool.result' && e.durationMs != null) push(this.lat, e.name ?? '?', e.durationMs)
      if (e.kind === 'llm.response' && e.attrs?.model) { inc(this.models, e.attrs.model); if (e.durationMs != null) push(this.lat, `llm:${e.attrs.model}`, e.durationMs) }
    }
  }

  /** Probability distribution over the next tool given the last two tools. */
  next(prev2, prev1, k = 5) {
    const cands = new Map()
    const total1 = [...this.uni.values()].reduce((a, b) => a + b, 0) || 1
    const triCtx = sumPrefix(this.tri, `${prev2}→${prev1}→`)
    const biCtx = sumPrefix(this.bi, `${prev1}→`)
    for (const [t, c] of this.uni) {
      const tri = this.tri.get(`${prev2}→${prev1}→${t}`) ?? 0
      const bi = this.bi.get(`${prev1}→${t}`) ?? 0
      // Interpolated backoff.
      const p = (triCtx ? 0.6 * tri / triCtx : 0) + (biCtx ? (triCtx ? 0.3 : 0.75) * bi / biCtx : 0) + (triCtx ? 0.1 : biCtx ? 0.25 : 1) * c / total1
      cands.set(t, p)
    }
    const z = [...cands.values()].reduce((a, b) => a + b, 0) || 1
    return [...cands.entries()].map(([tool, p]) => ({ tool, p: +(p / z).toFixed(4), ...this.latency(tool) })).sort((a, b) => b.p - a.p).slice(0, k)
  }

  latency(key) {
    const xs = (this.lat.get(key) ?? []).slice().sort((a, b) => a - b)
    if (!xs.length) return { p50Ms: null, p95Ms: null, samples: 0 }
    return { p50Ms: xs[Math.floor(xs.length / 2)], p95Ms: xs[Math.floor(xs.length * 0.95)] ?? xs.at(-1), samples: xs.length }
  }

  transitionMatrix(top = 14) {
    const tools = [...this.uni.entries()].sort((a, b) => b[1] - a[1]).slice(0, top).map(([t]) => t)
    const matrix = tools.map((a) => { const row = tools.map((b) => this.bi.get(`${a}→${b}`) ?? 0); const s = row.reduce((x, y) => x + y, 0) || 1; return row.map((v) => +(v / s).toFixed(3)) })
    return { tools, matrix, counts: tools.map((t) => this.uni.get(t)) }
  }
}

/** Predict the next resources for one thread and build a pre-allocation plan. */
export function predictFor(model, events, { horizon = 3 } = {}) {
  const tools = events.filter((e) => e.kind === 'tool.call').map((e) => e.name ?? '?')
  const p2 = tools.at(-2) ?? '^', p1 = tools.at(-1) ?? '^'
  const next = model.next(p2, p1, 6)
  // Roll the chain forward greedily for a multi-step horizon.
  const path = []
  let a = p2, b = p1
  for (let i = 0; i < horizon; i++) { const n = model.next(a, b, 1)[0]; if (!n) break; path.push(n.tool); a = b; b = n.tool }
  const lastModel = events.findLast((e) => e.kind === 'llm.response' && e.attrs?.model)?.attrs?.model
  const llmLat = lastModel ? model.latency(`llm:${lastModel}`) : null
  const plan = []
  const seen = new Set()
  for (const n of next.filter((x) => x.p >= 0.08)) {
    const hint = RESOURCE_HINTS.find((h) => h.test.test(n.tool))
    if (!hint || seen.has(hint.kind + n.tool)) continue
    seen.add(hint.kind + n.tool)
    plan.push({ resource: hint.kind, forTool: n.tool, probability: n.p, action: hint.action, leadTimeMs: n.p50Ms ?? null, priority: n.p > 0.4 ? 'preallocate-now' : n.p > 0.2 ? 'warm' : 'standby' })
  }
  if (lastModel) plan.unshift({ resource: 'model', forTool: `llm:${lastModel}`, probability: 0.95, action: `Keep a warm connection to ${lastModel}; send the stable system+tools prefix with cache_control to keep the prompt cache hot`, leadTimeMs: llmLat?.p50Ms ?? null, priority: 'preallocate-now' })
  const hosts = [...model.hosts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([h]) => h)
  return { after: [p2, p1].filter((x) => x !== '^'), next, path, plan, hosts, model: lastModel ?? null, trainedOn: model.threads, matrix: model.transitionMatrix() }
}

function inc(m, k) { m.set(k, (m.get(k) ?? 0) + 1) }
function push(m, k, v) { const a = m.get(k) ?? []; a.push(v); if (a.length > 2000) a.shift(); m.set(k, a) }
function sumPrefix(m, prefix) { let s = 0; for (const [k, v] of m) if (k.startsWith(prefix)) s += v; return s }
