import { emptyState } from './lib.js'
// System tab: the software a run touched, how its parts interacted, the edit → validate loops, how failures were
// recovered, and the lessons the recording supports. Every mark links back to the event behind it.
import { esc, enc, get, fmtN, harnessName } from './lib.js'

const CAT = {
  read: ['Read', 'var(--accent)'], search: ['Search', 'color-mix(in srgb, var(--accent) 55%, transparent)'], write: ['Change', 'var(--lane-tool)'],
  validate: ['Validate', 'var(--ok)'], exec: ['Run', 'var(--text-3)'], vcs: ['Git', 'var(--lane-model)'], browser: ['Browser', 'var(--lane-user)'],
  web: ['Web', 'color-mix(in srgb, var(--lane-user) 50%, transparent)'], delegate: ['Delegate', 'var(--warn)'], plan: ['Plan', 'var(--line-3)'], skill: ['Skill', 'var(--line-3)'], other: ['Other', 'var(--line-2)'],
}
const COLS = [
  ['Agents and skills', k => k === 'agent' || k === 'skill' || k === 'mcp'],
  ['Code', k => k === 'module' || k === 'outside'],
  ['Toolchain', k => k === 'toolchain'],
  ['Services', k => k === 'service' || k === 'external'],
]
const TONE = { bad: 'var(--err)', warn: 'var(--warn)', info: 'var(--text-3)' }
const pct = x => x == null ? '–' : `${Math.round(x * 100)}%`

export async function renderSystem(el, R) {
  const project = R.t?.meta?.project
  const [L, assets] = await Promise.all([get(`/api/threads/${enc(R.id)}/learn`), get(`/api/registry/assets${project ? `?project=${enc(project)}` : ''}`).catch(() => [])])
  const toolLink = name => { const a = assets.find(x => x.kind === 'tool' && x.name === name); return a ? `<a class="mono" href="#/tools/${enc(a.id)}" title="Open ${esc(name)} in Tools and skills">${esc(name)}</a>` : `<span class="mono">${esc(name)}</span>` }
  const link = seq => seq == null ? '' : `<a class="mono" href="#/run/${enc(R.id)}/trajectory?sel=${seq}">#${seq}</a>`
  if (!L.totals.calls) { el.innerHTML = emptyState('No tool calls were recorded in this run, so there is no system to map.', '', { ic: 'Tray' }); return }
  const t = L.totals
  const head = (title, count, sub) => `<div class="card-head sys-head"><div><h2>${title}${count != null ? ` <span class="small faint">${count}</span>` : ''}</h2>${sub ? `<p class="sub">${sub}</p>` : ''}</div></div>`
  const TONE_WORD = { bad: 'Problem', warn: 'Worth a look', info: 'Note' }
  el.innerHTML = `<div class="system-tab">
    <section class="card sys-shape"><p class="sys-sentence">${esc(L.shape)}</p>
      <div class="sys-facts small faint">${L.root ? `<span>Project <span class="mono">${esc(L.root)}</span></span>` : ''}<span>${fmtN(t.calls)} tool calls</span><span>${t.failures ? `${t.recovered} of ${t.failures} failures recovered` : 'no failed calls'}</span>${t.explorationShare != null ? `<span>${pct(t.explorationShare)} of calls came before the first change</span>` : ''}</div>
      <div class="sys-strip-wrap"><div class="sys-strip-cap small faint"><span>Every tool call, in order. Click one to open it.</span><span class="sys-strip-key"><i class="ok"></i>check passed <i class="bad"></i>check failed</span></div>
      ${strip(L, R)}
      <div class="sys-axis small faint mono"><span>#${L.strip[0]?.seq ?? ''}</span><span>#${L.strip.at(-1)?.seq ?? ''}</span></div></div>
      <div class="sys-legend">${Object.entries(L.mix).filter(([, n]) => n).sort((a, b) => b[1] - a[1]).map(([k, n]) => `<span><i style="background:${CAT[k][1]}"></i>${CAT[k][0]} <span class="faint">${n}</span></span>`).join('')}</div>
    </section>
    ${L.lessons.length ? `<section class="card flush">${head('What this run teaches', L.lessons.length, 'Habits in how the agent worked. Each one links to the calls behind it.')}<ul class="sys-lessons sys-lessons-grid">${L.lessons.map(l => `<li class="tone-${esc(l.tone ?? 'info')}"><i style="background:${TONE[l.tone] ?? TONE.info}"></i><div><div class="sys-lesson-top"><b>${esc(l.title)}</b><span class="sys-tone small">${TONE_WORD[l.tone] ?? 'Note'}</span></div><div class="small">${esc(l.detail)}</div>${l.seqs.length ? `<div class="sys-refs">${l.seqs.filter(s => s != null).slice(0, 10).map(link).join('')}</div>` : ''}</div></li>`).join('')}</ul></section>` : ''}
    <section class="card flush"><div class="card-head sys-head sys-head-row"><div><h2>Where the work happened</h2><p class="sub">One lane per part of the system the agent touched, one mark per call in order. Taller marks changed something; red ones failed. Select a lane for its files and hand-offs.</p></div>
        <div class="seg sys-view" role="tablist"><button role="tab" data-sysview="lanes" class="on" aria-selected="true">Timeline</button><button role="tab" data-sysview="map" aria-selected="false">Map</button></div></div>
      <div class="sys-map-wrap"><div id="sys-map"><div id="sys-lanes">${lanes(L, R)}</div><div id="sys-graph" hidden>${map(L)}</div></div><div id="sys-detail" class="sys-detail small faint">Select a lane or a part of the map to see its files, commands and hand-offs.</div></div></section>
    <section class="card flush">${head('Edit → validate loops', `${t.validations} checks · ${t.validationFailures} failed`, 'Each test, type check, lint or build the agent ran, and what it had changed since the previous passing check.')}
      ${L.loops.length ? `<table class="t sys-table"><thead><tr><th>Event</th><th>Check</th><th>Result</th><th>Changed since last pass</th></tr></thead><tbody>${L.loops.slice(0, 80).map(l => `<tr><td>${link(l.seq)}</td><td class="mono">${esc(l.command)}</td><td class="nowrap">${l.ok === false ? `<span class="bad">Failed${l.failStreak > 1 ? ` · ${l.failStreak} in a row` : ''}</span>` : l.ok ? '<span class="ok-text">Passed</span>' : '<span class="faint">No result</span>'}</td><td class="small mono">${l.changedCount ? l.changed.slice(0, 3).map(esc).join('<br>') + (l.changedCount > 3 ? ` <span class="faint">+${l.changedCount - 3}</span>` : '') : '<span class="faint">nothing</span>'}</td></tr>`).join('')}</tbody></table>` : `<p class="sys-empty small faint">${t.changedFiles ? 'Files changed, but no test, type check, lint or build ran.' : 'No checks ran.'}</p>`}</section>
    <section class="card flush">${head('Failure recovery', `${t.recovered} of ${t.failures} recovered`, 'What the agent did right after each failed call, and whether a later call of the same kind succeeded.')}
      ${L.recovery.length ? `<table class="t sys-table"><thead><tr><th>Event</th><th>Tool</th><th>Next move</th><th>Outcome</th></tr></thead><tbody>${L.recovery.slice(0, 80).map(r => `<tr title="${esc(r.error)}"><td>${link(r.seq)}</td><td>${toolLink(r.tool)}</td><td>${r.policy ? `Policy: ${esc(r.policy)}` : esc(r.how)}</td><td class="nowrap">${r.recovered ? `<span class="ok-text">Recovered</span> ${link(r.recoveredAtSeq)}` : '<span class="bad">Not recovered</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="sys-empty small faint">No failed calls.</p>'}</section>
    <section class="card flush">${head('Files', `${t.changedFiles} changed · ${L.files.length} touched`, 'Re-reads of an unchanged file usually mean its content fell out of context.')}
      ${L.files.length ? `<table class="t sys-table"><thead><tr><th>File</th><th>Module</th><th class="r">Reads</th><th class="r">Re-reads</th><th class="r">Changes</th><th>Checked after last change</th></tr></thead><tbody>${L.files.slice(0, 120).map(f => `<tr><td class="mono small">${esc(f.path)}</td><td class="small faint">${esc(f.module)}</td><td class="r">${f.reads}</td><td class="r ${f.rereads >= 2 ? 'warn-text' : ''}">${f.rereads}</td><td class="r">${f.writes}</td><td class="nowrap">${!f.writes ? '<span class="faint">–</span>' : f.validatedAfterWrite ? '<span class="ok-text">Yes</span>' : '<span class="warn-text">No</span>'} ${f.lastWriteSeq != null ? link(f.lastWriteSeq) : ''}</td></tr>`).join('')}</tbody></table>` : '<p class="sys-empty small faint">No files were read or changed.</p>'}</section>
    <p class="small faint sys-note">${esc(L.note)}</p>
  </div>`
  bindMap(el, L, link)
  el.querySelectorAll('[data-sysview]').forEach(b => b.onclick = () => {
    const lanesOn = b.dataset.sysview === 'lanes'
    el.querySelector('#sys-lanes').hidden = !lanesOn; el.querySelector('#sys-graph').hidden = lanesOn
    el.querySelectorAll('[data-sysview]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', String(x === b)) })
  })
}

// Swimlanes: lanes are the parts of the system (modules, toolchain, services, skills), x is call order.
function lanes(L, R) {
  const calls = L.timeline ?? []
  if (!calls.length) return '<p class="small faint" style="margin:0">No calls to place.</p>'
  const byId = new Map(L.components.map(c => [c.id, c]))
  const count = new Map()
  for (const c of calls) for (const k of (c.comps.length ? c.comps : [`tool:${c.tool}`])) count.set(k, (count.get(k) ?? 0) + 1)
  const ids = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k)
  const shown = ids.slice(0, 12), other = ids.length > 12
  const laneOf = k => shown.includes(k) ? shown.indexOf(k) : shown.length
  const n = calls.length, labelW = 190, W = 1000, rowH = 30, top = 8
  const H = top + (shown.length + (other ? 1 : 0)) * rowH + 22
  const cw = (W - labelW - 10) / n, mw = Math.max(1.5, Math.min(10, cw - 1))
  const label = k => { const c = byId.get(k); return c ? c.label.replace(/^outside · /, '↗ ') : k.replace(/^tool:/, '') }
  const kindOf = k => byId.get(k)?.kind ?? 'tool'
  const rows = [...shown, ...(other ? ['__other'] : [])].map((k, i) => {
    const y = top + i * rowH
    const isComp = byId.has(k)
    return `<g class="sys-lane"><rect x="0" y="${y}" width="${W}" height="${rowH}" class="sys-lane-bg ${i % 2 ? 'odd' : ''}"/>
      ${isComp ? `<g class="sys-node" data-id="${esc(k)}" tabindex="0" role="button" aria-label="${esc(label(k))}"><rect x="0" y="${y + 3}" width="${labelW - 8}" height="${rowH - 6}" rx="5" class="bg"/><text x="8" y="${y + rowH / 2 + 4}" class="lbl">${esc(trim(label(k), 22))}</text><text x="${labelW - 14}" y="${y + rowH / 2 + 4}" class="num" text-anchor="end">${count.get(k)}</text></g>`
        : `<text x="8" y="${y + rowH / 2 + 4}" class="sys-lane-lbl">${k === '__other' ? `${ids.length - 12} more parts` : esc(trim(label(k), 22))}</text><text x="${labelW - 14}" y="${y + rowH / 2 + 4}" class="num" text-anchor="end">${k === '__other' ? '' : count.get(k)}</text>`}
      <title>${esc(label(k))} · ${esc(kindOf(k))}</title></g>`
  }).join('')
  const marks = calls.map((c, i) => {
    const x = labelW + i * cw + (cw - mw) / 2
    return (c.comps.length ? c.comps : [`tool:${c.tool}`]).map(k => {
      const y = top + laneOf(k) * rowH, tall = c.cat === 'write' || c.cat === 'validate'
      const h = tall ? rowH - 8 : rowH - 16
      return `<a href="#/run/${enc(R.id)}/trajectory?sel=${c.seq}"><rect x="${x.toFixed(1)}" y="${(y + (rowH - h) / 2).toFixed(1)}" width="${mw.toFixed(1)}" height="${h}" rx="1.5" fill="${c.ok === false ? 'var(--err)' : CAT[c.cat]?.[1] ?? 'var(--line-3)'}" class="sys-mark"><title>#${c.seq} ${esc(c.tool)} · ${CAT[c.cat]?.[0] ?? c.cat}${c.ok === false ? ' · failed' : ''}</title></rect></a>`
    }).join('')
  }).join('')
  const axis = `<text x="${labelW}" y="${H - 6}" class="sys-col">#${calls[0].seq}</text><text x="${W - 4}" y="${H - 6}" class="sys-col" text-anchor="end">#${calls.at(-1).seq}</text><text x="${(labelW + W) / 2}" y="${H - 6}" class="sys-col" text-anchor="middle">call order →</text>`
  return `<svg viewBox="0 0 ${W} ${H}" class="sys-map sys-lanes-svg" role="img" aria-label="Calls by part of the system, in order">${rows}${marks}${axis}</svg>`
}

function strip(L, R) {
  const n = L.strip.length, w = 1000, h = 36, cw = w / n
  const marks = L.loops.map(l => { const i = L.strip.findIndex(s => s.seq >= l.seq); return i < 0 ? '' : `<path d="M${(i + 0.5) * cw} ${h + 2} l-4 7 h8z" fill="${l.ok === false ? 'var(--err)' : 'var(--ok)'}"><title>#${l.seq} ${esc(l.command)}: ${l.ok === false ? 'failed' : 'passed'}</title></path>` }).join('')
  return `<svg class="sys-strip" viewBox="0 0 ${w} ${h + 12}" preserveAspectRatio="none" role="img" aria-label="Each call in order, coloured by what it did">
    ${L.strip.map((s, i) => `<a href="#/run/${enc(R.id)}/trajectory?sel=${s.seq}"><rect x="${i * cw}" y="0" width="${Math.max(cw - (cw > 3 ? 0.6 : 0), 0.5)}" height="${s.ok === false ? h - 6 : h}" fill="${CAT[s.cat][1]}"><title>#${s.seq} ${CAT[s.cat][0]}${s.ok === false ? ' · failed' : ''}</title></rect>${s.ok === false ? `<rect x="${i * cw}" y="${h - 4}" width="${Math.max(cw, 1.5)}" height="4" fill="var(--err)"/>` : ''}</a>`).join('')}
    ${marks}</svg>${L.stripStep > 1 ? `<div class="small faint">One cell per ${L.stripStep} calls</div>` : ''}`
}

function map(L) {
  const cols = COLS.map(([title, test]) => ({ title, nodes: L.components.filter(c => test(c.kind)).slice(0, 12) })).filter(c => c.nodes.length)
  const W = 1000, k = Math.max(cols.length, 2), colW = Math.min(260, (W - 60 * (k - 1)) / k), gap = k > 1 ? (W - colW * k) / (k - 1) : 0, rowH = 40, top = 32
  const H = top + Math.max(4, ...cols.map(c => c.nodes.length)) * rowH + 10
  const pos = new Map()
  const max = Math.max(1, ...L.components.map(c => c.calls))
  cols.forEach((c, ci) => c.nodes.forEach((n, ri) => pos.set(n.id, { x: ci * (colW + gap), y: top + ri * rowH, n, ci })))
  const edges = L.interactions.filter(e => pos.has(e.from) && pos.has(e.to) && pos.get(e.from).ci !== pos.get(e.to).ci).slice(0, 60)
  const emax = Math.max(1, ...edges.map(e => e.count))
  const path = e => { const a = pos.get(e.from), b = pos.get(e.to); const lr = a.x < b.x; const x1 = lr ? a.x + colW : a.x, x2 = lr ? b.x : b.x + colW, y1 = a.y + 15, y2 = b.y + 15, mx = (x1 + x2) / 2; return `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}` }
  return `<svg viewBox="0 0 ${W} ${H}" class="sys-map" role="img" aria-label="System map">
    ${cols.map((c, ci) => `<text x="${ci * (colW + gap)}" y="14" class="sys-col">${c.title}</text>`).join('')}
    <g class="sys-edges">${edges.map(e => `<path d="${path(e)}" data-from="${esc(e.from)}" data-to="${esc(e.to)}" stroke-width="${(1 + 5 * Math.sqrt(e.count / emax)).toFixed(1)}"><title>${esc(label(e.from))} → ${esc(label(e.to))}: ${e.count} hand-offs (${esc(Object.entries(e.relations).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k} ${v}`).join(', '))})</title></path>`).join('')}</g>
    ${[...pos.values()].map(({ x, y, n }) => { const bw = (colW - 8) * (n.calls / max); const rw = n.reads + n.writes ? bw * n.writes / (n.reads + n.writes) : 0; return `<g class="sys-node" data-id="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc(n.label)}">
      <rect x="${x}" y="${y}" width="${colW}" height="30" rx="6" class="bg"/>
      <rect x="${x + 4}" y="${y + 25}" width="${Math.max(bw, 2)}" height="2.5" fill="var(--accent)" opacity=".55"/>${rw ? `<rect x="${x + 4}" y="${y + 25}" width="${rw}" height="2.5" fill="var(--lane-tool)"/>` : ''}
      <text x="${x + 10}" y="${y + 17}" class="lbl">${esc(trim(n.label.replace(/^outside · /, '↗ '), Math.floor(colW / 8.5)))}</text>
      <text x="${x + colW - 10}" y="${y + 17}" class="num" text-anchor="end">${n.failures ? `<tspan fill="var(--err)">${n.failures}✕ </tspan>` : ''}${n.calls}</text></g>` }).join('')}
  </svg>`
}

const label = id => id.replace(/^[a-z]+:/, '')
const trim = (s, n) => s.length > n ? s.slice(0, n - 1) + '…' : s

function bindMap(el, L, link) {
  const detail = el.querySelector('#sys-detail')
  const byId = new Map(L.components.map(c => [c.id, c]))
  const show = id => {
    const c = byId.get(id); if (!c) return
    el.querySelectorAll('.sys-node').forEach(n => n.classList.toggle('on', n.dataset.id === id))
    el.querySelectorAll('.sys-edges path').forEach(p => p.classList.toggle('hot', p.dataset.from === id || p.dataset.to === id))
    const out = L.interactions.filter(e => e.from === id).slice(0, 6), inc = L.interactions.filter(e => e.to === id).slice(0, 6)
    const files = L.files.filter(f => f.module === c.label).slice(0, 30)
    detail.classList.remove('faint')
    detail.innerHTML = `<div class="sys-detail-head"><b>${esc(c.label)}</b> <span class="faint">${esc(c.kind)} · ${c.calls} calls${c.reads ? ` · ${c.reads} reads` : ''}${c.writes ? ` · ${c.writes} changes` : ''}${c.failures ? ` · <span class="bad">${c.failures} failed</span>` : ''} · first ${link(c.firstSeq)} last ${link(c.lastSeq)}</span></div>
      <div class="kv"><span>Came from</span><span>${inc.map(e => `${esc(label(e.from))} <span class="faint">×${e.count}</span>`).join(' · ') || '<span class="faint">–</span>'}</span><span>Led to</span><span>${out.map(e => `${esc(label(e.to))} <span class="faint">×${e.count}</span>`).join(' · ') || '<span class="faint">–</span>'}</span>
      ${files.length ? `<span>Files</span><span class="mono">${files.map(f => `${esc(f.path)}${f.writes ? ` <span class="faint">✎${f.writes}</span>` : ''}`).join('<br>')}</span>` : ''}</div>`
  }
  el.querySelectorAll('.sys-node').forEach(n => { n.onclick = () => show(n.dataset.id); n.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); show(n.dataset.id) } } })
}

/** Cross-run section for the Tools and skills page. */
export async function learnAcrossHtml(filters = '') {
  const A = await get(`/api/learn${filters ? '?' + filters : ''}`)
  if (!A.runs) return ''
  const run = (x) => `<a href="#/run/${enc(x.id)}/system${x.seq != null ? `?sel=${x.seq}` : ''}" class="small">${esc(trim(x.title ?? x.id, 40))}</a>`
  return `<section class="card" style="margin-top:24px;overflow-x:auto" id="learn-across"><h2>What the runs teach <span class="small faint">${A.runs} runs with tool calls</span></h2>
    <table class="t"><thead><tr><th>Harness</th><th class="r">Runs</th><th class="r">Changed files</th><th class="r">Checked</th><th class="r">Ended unverified</th><th class="r">Opened UI</th><th class="r">Failures recovered</th><th class="r">Median exploration</th></tr></thead><tbody>${A.harnesses.map(h => `<tr><td class="nowrap">${esc(harnessName(h.harness))}</td><td class="r">${h.runs}</td><td class="r">${h.changedRuns}</td><td class="r">${h.changedRuns ? pct(h.validatedRuns / h.changedRuns) : '–'}</td><td class="r ${h.changedRuns && h.unverifiedRuns / h.changedRuns > 0.3 ? 'warn-text' : ''}">${h.changedRuns ? pct(h.unverifiedRuns / h.changedRuns) : '–'}</td><td class="r">${h.changedRuns ? pct(h.browserRuns / h.changedRuns) : '–'}</td><td class="r">${h.failures ? pct(h.recovered / h.failures) : '–'}</td><td class="r">${pct(h.explorationMedian)}</td></tr>`).join('')}</tbody></table>
    <h3 class="sys-h3">Recurring lessons</h3><ul class="sys-lessons">${A.lessons.slice(0, 12).map(l => `<li><i style="background:${TONE[l.tone] ?? TONE.info}"></i><div><b>${esc(l.kind.replace(/-/g, ' '))}</b> <span class="faint small">in ${l.runs} run${l.runs === 1 ? '' : 's'}</span><div class="sys-refs">${l.examples.slice(0, 4).map(run).join(' · ')}</div></div></li>`).join('')}</ul>
    <div class="cols halves" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,380px),1fr));margin-top:8px">
      <div><h3 class="sys-h3">Files changed across runs</h3><table class="t"><thead><tr><th>File</th><th class="r">Runs</th><th class="r">Changes</th><th class="r">Re-reads</th></tr></thead><tbody>${A.hotFiles.slice(0, 15).map(f => `<tr><td class="mono small" title="${esc(f.project)}">${esc(trim(f.path, 60))}</td><td class="r">${f.runs}</td><td class="r">${f.writes}</td><td class="r">${f.rereads}</td></tr>`).join('') || '<tr><td colspan="4" class="faint">No file changed in more than one run</td></tr>'}</tbody></table></div>
      <div><h3 class="sys-h3">Commands by failures</h3><table class="t"><thead><tr><th>Command</th><th class="r">Runs</th><th class="r">Calls</th><th class="r">Failed</th></tr></thead><tbody>${A.commands.slice(0, 15).map(c => `<tr><td class="mono small">${esc(c.command)}</td><td class="r">${c.runs}</td><td class="r">${c.calls}</td><td class="r ${c.failures ? 'bad' : ''}">${c.failures} <span class="faint">${c.calls ? pct(c.failures / c.calls) : ''}</span></td></tr>`).join('')}</tbody></table></div>
    </div></section>`
}

// ------------------------------------------------------------------ compare runs: how two runs worked
const sharePct = x => x == null ? '–' : `${Math.round(x * 100)}%`
export async function compareRunsLearnHtml(a, b) {
  const [A, B] = await Promise.all([get(`/api/threads/${enc(a)}/learn`), get(`/api/threads/${enc(b)}/learn`)])
  if (!A.totals.calls && !B.totals.calls) return ''
  const rows = [
    ['Tool calls', A.totals.calls, B.totals.calls, 'down'],
    ['Calls before the first change', A.totals.explorationShare, B.totals.explorationShare, 'down', true],
    ['Files changed', A.totals.changedFiles, B.totals.changedFiles, null],
    ['Checks run', A.totals.validations, B.totals.validations, null],
    ['Checks failed', A.totals.validationFailures, B.totals.validationFailures, 'down'],
    ['Changed after the last passing check', A.totals.unverified, B.totals.unverified, 'down'],
    ['Re-reads', A.waste?.rereadCalls ?? 0, B.waste?.rereadCalls ?? 0, 'down'],
    ['Identical retries', A.waste?.retryCalls ?? 0, B.waste?.retryCalls ?? 0, 'down'],
    ['Failures recovered', A.totals.failures ? A.totals.recovered / A.totals.failures : null, B.totals.failures ? B.totals.recovered / B.totals.failures : null, 'up', true],
    ['Browser checks', A.totals.browserChecks, B.totals.browserChecks, null],
  ]
  const cell = (x, share) => x == null ? '<span class="faint">–</span>' : share ? sharePct(x) : fmtN(x)
  const tone = (x, y, dir) => x == null || y == null || x === y || !dir ? '' : (dir === 'down' ? y < x : y > x) ? 'ok-text' : 'bad'
  const mods = L => new Set(L.components.filter(c => c.kind === 'module' && c.writes).map(c => c.label))
  const ma = mods(A), mb = mods(B)
  const onlyA = [...ma].filter(m => !mb.has(m)), onlyB = [...mb].filter(m => !ma.has(m))
  const lessonsOnly = (X, Y) => X.lessons.filter(l => !Y.lessons.some(m => m.kind === l.kind))
  const la = lessonsOnly(A, B), lb = lessonsOnly(B, A)
  return `<section class="card" style="margin-top:16px" id="cmp-learn"><h2>How they worked</h2>
    <div class="cols halves" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,360px),1fr))"><p class="sys-sentence small">${esc(A.shape)}</p><p class="sys-sentence small">${esc(B.shape)}</p></div>
    <div class="cmp-strips">${miniStrip(A, a)}${miniStrip(B, b)}</div>
    <table class="t"><thead><tr><th>Behaviour</th><th class="r">First run</th><th class="r">Second run</th></tr></thead><tbody>${rows.map(([l, x, y, dir, share]) => `<tr><td>${l}</td><td class="r">${cell(x, share)}</td><td class="r ${tone(x, y, dir)}">${cell(y, share)}</td></tr>`).join('')}</tbody></table>
    ${onlyA.length || onlyB.length ? `<div class="kv" style="margin-top:12px"><span>Changed only in the first</span><span class="mono small">${esc(onlyA.join(', ') || '–')}</span><span>Changed only in the second</span><span class="mono small">${esc(onlyB.join(', ') || '–')}</span></div>` : ''}
    ${la.length || lb.length ? `<div class="cols halves" style="margin-top:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr))"><div><h3 class="sys-h3">Only in the first run</h3>${lessonList(la, a)}</div><div><h3 class="sys-h3">Only in the second run</h3>${lessonList(lb, b)}</div></div>` : ''}
  </section>`
}
function miniStrip(L, id) {
  if (!L.strip.length) return '<div class="small faint">No tool calls</div>'
  const w = 1000, h = 14, cw = w / L.strip.length
  return `<svg class="sys-strip mini" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Calls in order">${L.strip.map((s, i) => `<a href="#/run/${enc(id)}/trajectory?sel=${s.seq}"><rect x="${i * cw}" width="${Math.max(cw - 0.5, 0.5)}" height="${h}" fill="${s.ok === false ? 'var(--err)' : CAT[s.cat][1]}"><title>#${s.seq} ${CAT[s.cat][0]}</title></rect></a>`).join('')}</svg>`
}
function lessonList(list, id) {
  return list.length ? `<ul class="sys-lessons">${list.map(l => `<li><i style="background:${TONE[l.tone] ?? TONE.info}"></i><div><b>${esc(l.title)}</b><div class="small">${esc(l.detail)}</div>${l.seqs[0] != null ? `<div class="sys-refs"><a class="mono" href="#/run/${enc(id)}/trajectory?sel=${l.seqs[0]}">#${l.seqs[0]}</a></div>` : ''}</div></li>`).join('')}</ul>` : '<p class="small faint">None</p>'
}

// ------------------------------------------------------------------ release: behaviour of head against base
export async function releaseBehaviourHtml({ suite, base, head }) {
  const q = new URLSearchParams({ base, head, ...(suite ? { suite } : {}) })
  const r = await get(`/api/learn/compare?${q}`)
  if (!r.base.runs || !r.head.runs) return ''
  const v = (x, share) => x == null ? '–' : share ? sharePct(x) : x >= 100 ? fmtN(Math.round(x)) : (Math.round(x * 10) / 10).toString()
  const word = { worse: '<span class="bad">Worse</span>', better: '<span class="ok-text">Better</span>', same: '<span class="faint">No shift</span>', unknown: '<span class="faint">Not measured</span>' }
  return `<section class="card flush" style="margin-top:16px" id="ev-behaviour"><div class="card-head"><h2>How ${esc(head)} works</h2><span class="small faint">${r.head.runs} runs against ${r.base.runs} on ${esc(base)}</span></div>
    ${r.worse.length ? `<div class="banner warn" style="margin:0 20px 12px">${esc(head)} works differently: ${esc(r.worse.slice(0, 3).join(', ').toLowerCase())}${r.worse.length > 3 ? ` and ${r.worse.length - 3} more` : ''}. Pass rate alone does not show this.</div>` : ''}
    <table class="t"><thead><tr><th>Behaviour</th><th class="r">${esc(base)}</th><th class="r">${esc(head)}</th><th>Shift</th></tr></thead><tbody>${r.rows.map(x => `<tr><td>${esc(x.label)}</td><td class="r mono">${v(x.base, x.share)}</td><td class="r mono">${v(x.head, x.share)}</td><td>${word[x.verdict]}</td></tr>`).join('')}</tbody></table>
    <p class="small faint" style="padding:8px 20px 0">${esc(r.note)}</p></section>`
}

// ------------------------------------------------------------------ guard: what the run reached
export async function reachHtml(id, policy) {
  const L = await get(`/api/threads/${enc(id)}/learn`)
  if (!L.reach?.length) return ''
  const lists = Object.values(policy?.compiled?.allowlists ?? {}).flat()
  const allowed = host => lists.some(a => host === a || host.endsWith('.' + a))
  const status = x => x.kind === 'outside' ? (x.writes ? '<span class="bad">Wrote outside the project</span>' : '<span class="faint">Read outside the project</span>') : x.local ? '<span class="faint">Local</span>' : x.kind === 'mcp' ? '<span class="faint">MCP server</span>' : allowed(x.target) ? '<span class="ok-text">On an allowlist</span>' : '<span class="warn-text">Not on any allowlist</span>'
  return `<section class="card flush" style="margin-top:16px" id="guard-reach"><div class="card-head"><h2>What this run reached</h2><span class="small faint">Services, hosts and places outside the project, from the System tab</span></div>
    <table class="t"><thead><tr><th>Target</th><th>Kind</th><th class="r">Calls</th><th class="r">Writes</th><th>Policy</th><th>First</th></tr></thead><tbody>${L.reach.map(x => `<tr><td class="mono small">${esc(x.target)}</td><td class="small faint">${esc({ outside: 'filesystem', external: 'host', service: 'service', mcp: 'MCP' }[x.kind] ?? x.kind)}</td><td class="r">${x.calls}</td><td class="r">${x.writes || ''}</td><td>${status(x)}</td><td><a class="mono" href="#/run/${enc(id)}/trajectory?sel=${x.firstSeq}">#${x.firstSeq}</a></td></tr>`).join('')}</tbody></table></section>`
}

// ------------------------------------------------------------------ optimize: tokens spent re-reading and retrying
export async function wasteHtml() {
  const A = await get('/api/learn?env=production')
  if (!A.waste?.tokens) return ''
  const max = Math.max(1, ...A.harnesses.map(h => h.wasteTokens))
  return `<section class="card" style="margin-top:16px" id="opt-waste"><h2>Tokens spent re-reading and retrying</h2>
    <p class="small faint">Result text the agents read again without changing the file, plus identical retries of failed calls, in production runs. About ${fmtN(A.waste.tokens)} tokens in all. Each run below opens on its System tab.</p>
    <div class="waste-bars">${A.harnesses.filter(h => h.wasteTokens).map(h => `<div class="waste-row"><span>${esc(harnessName(h.harness))}</span><span class="waste-bar"><i style="width:${(100 * h.wasteTokens / max).toFixed(1)}%"></i></span><span class="mono small">${fmtN(h.wasteTokens)}</span><span class="small faint">${h.rereads} re-reads · ${h.blindRetries} retries</span></div>`).join('')}</div>
    <table class="t" style="margin-top:12px"><thead><tr><th>Run</th><th>Agent</th><th class="r">Re-reads</th><th class="r">Retries</th><th class="r">Tokens</th></tr></thead><tbody>${A.waste.runs.slice(0, 10).map(w => `<tr class="click" onclick="location.hash='#/run/${enc(w.id)}/system'"><td>${esc(trim(w.title ?? w.id, 56))}</td><td class="small faint">${esc(w.project ?? harnessName(w.harness))}</td><td class="r">${w.rereads}</td><td class="r">${w.retries}</td><td class="r mono">${fmtN(w.tokens)}</td></tr>`).join('')}</tbody></table></section>`
}
