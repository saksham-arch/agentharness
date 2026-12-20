/** Pure trace navigation shared by playback, keyboard and timeline selection. */
export function navigationTarget(records, selectedIndex, direction, isError = () => false) {
  if (!records.length) return null
  const position = records.findIndex(record => record.i === selectedIndex)
  if (direction === 'first') return records[0]
  if (direction === 'last') return records.at(-1)
  if (direction === 'next') return position < records.length - 1 ? records[position + 1] : null
  if (direction === 'prev') return position > 0 ? records[position - 1] : position < 0 ? records.at(-1) : null
  if (direction === 'next-flag') return records.slice(position + 1).find(isError) ?? null
  if (direction === 'prev-flag') return records.slice(0, position < 0 ? records.length : position).reverse().find(isError) ?? null
  return null
}
export function pageOffset(records, selectedIndex, pageSize) {
  const index = records.findIndex(record => record.i === selectedIndex)
  return index < 0 ? 0 : Math.floor(index / pageSize) * pageSize
}
export function timelineDomain(records, mode = 'steps', zoom = null) {
  const shown = records.filter(r => r.type !== 'turn' && (!zoom || (r.i >= zoom[0] && r.i <= zoom[1])))
  const lo = mode === 'clock' ? shown.reduce((min,r)=>Math.min(min,Number(r.start ?? r.ts)||0),Infinity) : shown[0]?.i ?? 0
  const hi = mode === 'clock' ? shown.reduce((max,r)=>Math.max(max,Number(r.end ?? r.ts)||0),-Infinity) : shown.at(-1)?.i ?? 0
  const min = Number.isFinite(lo) ? lo : 0, max = Number.isFinite(hi) ? Math.max(hi,min+1) : 1
  const percent = value => Math.max(0, Math.min(100, (value-min)/(max-min)*100))
  return { records:shown,min,max,percent,at:fraction => min+Math.max(0,Math.min(1,fraction))*(max-min),value:r=>mode==='clock'?Number(r.start??r.ts)||0:r.i,end:r=>mode==='clock'?Number(r.end??r.ts)||0:r.i }
}
export function rangeMatches(record, focus) {
  if (!focus) return true
  if (focus.mode === 'steps') return record.i >= focus.from && record.i <= focus.to
  return (record.end ?? record.ts) >= focus.from && (record.start ?? record.ts) <= focus.to
}
export function zoomRange(count, current, factor, anchor) {
  if (count < 2) return null
  const [from,to] = current ?? [0,count-1], span=to-from+1
  const size=Math.max(2,Math.min(count,Math.round(span*factor)))
  if(size===count)return null
  const center=Math.max(from,Math.min(to,anchor??(from+to)/2)), ratio=span>1?(center-from)/(span-1):.5
  const left=Math.max(0,Math.min(count-size,Math.round(center-ratio*(size-1))))
  return [left,left+size-1]
}
export function panRange(count, current, delta) {
  if(!current)return null
  const size=current[1]-current[0]+1
  const left=Math.max(0,Math.min(Math.max(0,count-size),Math.round(current[0]+delta)))
  return [left,left+size-1]
}
export function timelineGroups(domain, laneOf, isError, bins = 240) {
  const groups = new Map()
  for (const record of domain.records) {
    const lane = laneOf(record), bucket = Math.min(bins-1,Math.floor(domain.percent(domain.value(record))/100*bins)), key=`${lane}:${bucket}`
    let group=groups.get(key)
    if(!group){group={lane,first:record.i,last:record.i,record,count:0,error:false,left:domain.percent(domain.value(record)),right:domain.percent(domain.end(record))};groups.set(key,group)}
    group.first=Math.min(group.first,record.i);group.last=Math.max(group.last,record.i);group.count++;group.left=Math.min(group.left,domain.percent(domain.value(record)));group.right=Math.max(group.right,domain.percent(domain.end(record)))
    if(isError(record)){group.error=true;group.record=record}
  }
  return [...groups.values()]
}
