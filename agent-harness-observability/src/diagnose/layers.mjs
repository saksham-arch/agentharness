// The eight-layer fault model used to answer "what broke, and in which layer?".
// Lower layers are closer to the metal; a fault low in the stack usually
// cascades upward (a network timeout → tool error → agent loop retries).

export const LAYERS = [
  { id: 'L1', key: 'infra', name: 'Infrastructure & Network', color: '#64748b', desc: 'Sockets, DNS, rate limits, provider 5xx, host resources.' },
  { id: 'L2', key: 'model', name: 'Model & Provider', color: '#8b5cf6', desc: 'Model API behaviour: latency, empty/truncated output, refusals.' },
  { id: 'L3', key: 'context', name: 'Context & Memory', color: '#0ea5e9', desc: 'Context-window pressure, compaction, oversized tool output, lost instructions.' },
  { id: 'L4', key: 'loop', name: 'Agent Loop & Reasoning', color: '#f59e0b', desc: 'Loops, no-progress steps, dangling calls, aborted turns.' },
  { id: 'L5', key: 'tool', name: 'Tool Execution', color: '#ef4444', desc: 'Tool errors, timeouts, bad arguments, slow tools.' },
  { id: 'L6', key: 'orchestration', name: 'Orchestration & Multi-agent', color: '#10b981', desc: 'Subagent failures, delegation depth, fan-out.' },
  { id: 'L7', key: 'policy', name: 'Policy & Security', color: '#e11d48', desc: 'Policy denials, secret leaks, prompt injection, dangerous commands.' },
  { id: 'L8', key: 'state', name: 'State & Durability', color: '#14b8a6', desc: 'Checkpoints, duplicated side effects, log gaps, crash recovery.' },
]

export const LAYER_BY_ID = Object.fromEntries(LAYERS.map((l) => [l.id, l]))
export const SEVERITY_WEIGHT = { critical: 40, high: 20, medium: 8, low: 3, info: 0 }
