export function reconcileRecent(ids, threads) {
  if (!Array.isArray(ids)) return []
  const current = new Map(threads.map(t => [t.id, t]))
  return [...new Set(ids.filter(id => typeof id === 'string'))].filter(id => current.has(id)).slice(0, 6).map(id => {
    const run = current.get(id)
    return { id, title: run.title, status: run.status }
  })
}
