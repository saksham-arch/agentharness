export function traceLayout(graph) {
  const lanes = ['Run / input', 'Model', 'Tools', 'Policy', 'Errors', 'State', 'Subagents']
  const lane = n => n.kind === 'thread' || n.kind === 'turn' || n.kind === 'step' || n.kind === 'message.user' || n.kind === 'context.injected' ? 0 : n.kind === 'llm.response' || n.kind === 'message.assistant' ? 1 : n.kind === 'tool.call' ? 2 : n.kind === 'policy.decision' ? 3 : ['error','security.finding'].includes(n.kind) ? 4 : ['subagent','subagent.spawn'].includes(n.kind) ? 6 : 5
  const ordered = [...graph.nodes].sort((a,b)=>(a.seq ?? -1)-(b.seq ?? -1)), width = Math.min(240, Math.max(72, ordered.length * .65))
  const index = new Map(ordered.map((n,i)=>[n.id,i])), depth = new Map(), parent = new Map(graph.links.map(l=>[l.target,l.source]))
  function nesting(id, seen=new Set()) { if(depth.has(id))return depth.get(id);if(seen.has(id))return 0;seen.add(id);const p=parent.get(id),d=p?Math.min(4,1+nesting(p,seen)):0;depth.set(id,d);return d }
  const nodes=ordered.map(n=>({...n,position:[(index.get(n.id)/Math.max(1,ordered.length-1)-.5)*width, (3-lane(n))*9, nesting(n.id)*3],lane:lane(n)}))
  return {nodes,lanes,width}
}
