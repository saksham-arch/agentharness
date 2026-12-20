import { emptyState } from './lib.js'
import { tuff } from './lib.js'
// Debugger tab: step through the recorded calls of a run one at a time.
// Left: every model and tool call in order, with failures and detected patterns marked. Right: the selected call's
// input and recorded result. Live control and breakpoints only act on an instrumented SDK run; evidence and
// attribution are secondary and sit below.
import { evidencePanel, bindEvidencePanels } from './evidence-panels.js'
import { $, esc, enc, api, get, toast, fmtMs, fmtN, isTyping, can } from './lib.js'

let poll = null
let keyHandler = null
const LIVE_MS = 30000
const isLive = d => !!d.connectedAt && Date.now() - d.connectedAt < LIVE_MS
const liveWord = d => !isLive(d) ? 'Not connected' : d.stopped ? 'Stopped' : d.paused ? 'Paused' : 'Running'
const plural = (n, w) => `${fmtN(n)} ${w}${n === 1 ? '' : 's'}`

// Patterns reference call or result seqs; attach each group to the calls it names.
function flagsByEntry(entries, groups) {
  const out = new Map()
  const bySeq = new Map()
  for (const e of entries) { bySeq.set(e.seq, e); if (e.callSeq != null) bySeq.set(e.callSeq, e) }
  const near = s => bySeq.get(s) ?? entries.find(e => e.seq >= s)
  for (const g of groups) {
    const text = g.kind === 'repeated' ? `Same call ×${g.count}` : g.kind === 'failures' ? `Failure streak ×${g.count}` : g.kind === 'gap' ? 'Long gap' : g.title
    for (const s of g.seqs) { const e = near(s); if (!e) continue; const list = out.get(e.i) ?? []; if (!list.some(f => f.text === text)) list.push({ text, detail: g.detail, kind: g.kind }); out.set(e.i, list) }
  }
  return out
}

export async function renderDebugger(el, run) {
  clearInterval(poll)
  const base = `/api/threads/${enc(run.id)}`
  const project = run.t.meta?.project
  const [d, registry, patterns, index, assets] = await Promise.all([get(`${base}/debugger`), get('/api/attribution'), get(`${base}/patterns`), get(`${base}/tape?index=1`), get(`/api/registry/assets${project ? `?project=${enc(project)}` : ''}`).catch(() => [])])
  const assetFor = tool => assets.find(a => a.kind === 'tool' && a.name === tool)
  const entries = index.entries
  const flags = flagsByEntry(entries, patterns.groups)
  const failed = entries.filter(e => e.isError)
  const st = run.dbg ??= { filter: 'all', cursor: null }
  if (st.cursor == null || st.cursor >= entries.length || (run.sel != null && run.sel !== st.sel)) {
    st.sel = run.sel
    const fromSel = run.sel != null ? entries.find(e => e.seq === run.sel || e.callSeq === run.sel) ?? entries.find(e => e.seq >= run.sel) : null
    st.cursor = fromSel ? fromSel.i : 0
  }
  const live = isLive(d)
  const options = (list, id) => `<option value="">Unassigned</option>${list.map(p => `<option value="${esc(p.id)}" ${p.id === id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}`
  const counts = { all: entries.length, failed: failed.length, flagged: flags.size }

  el.innerHTML = `<div class="debug-workspace dbg">
    <section class="card dbg-bar">
      <div class="dbg-bar-text" title="Steps through results saved in the recording. Nothing is re-executed."><b>Recorded replay</b><span class="faint">${plural(entries.length, 'call')} · ${failed.length ? `<span class="bad">${failed.length} failed</span>` : 'none failed'} · ${plural(patterns.total, 'pattern')}</span></div>
      <div class="dbg-live" title="${live ? 'An instrumented SDK checked in during the last 30 seconds' : 'Live control needs an SDK run with debuggerEnabled: true'}">
        <span class="dbg-dot ${live ? (d.paused || d.stopped ? 'warn' : 'live') : 'off'}"></span><span class="faint">Live agent</span><b id="debug-live-state">${liveWord(d)}</b>
        ${['pause', 'resume', 'step', 'stop'].map(a => `<button class="btn sm" data-debug="${a}" ${live ? '' : 'disabled'}>${a[0].toUpperCase() + a.slice(1)}</button>`).join('')}
      </div>
      ${d.hit ? `<div class="dbg-hit small">Stopped at ${esc(d.hit.reason)}${d.hit.tool ? ` in <span class="mono">${esc(d.hit.tool)}</span>` : ''}${d.hit.seq != null ? ` · <a class="mono" href="#/run/${enc(run.id)}/trajectory?sel=${d.hit.seq}">#${d.hit.seq}</a>` : ''}</div>` : ''}
    </section>

    ${entries.length ? `<div class="dbg-main">
      <section class="card flush dbg-calls" aria-label="Recorded calls">
        <div class="card-head"><h2>Calls</h2><div class="seg dbg-filter" role="tablist">${[['all', 'All'], ['failed', 'Failed'], ['flagged', 'Flagged']].map(([k, l]) => `<button role="tab" data-filter="${k}" class="${st.filter === k ? 'on' : ''}" aria-selected="${st.filter === k}" ${counts[k] || k === 'all' ? '' : 'disabled'}>${l} <span class="n">${counts[k]}</span></button>`).join('')}</div></div>
        <div class="dbg-list" id="dbg-list" role="listbox" aria-label="Calls in recorded order" tabindex="0"></div>
        <div class="dbg-keys small faint"><kbd>↑</kbd><kbd>↓</kbd> step · <kbd>E</kbd> next failure</div>
      </section>
      <section class="card flush dbg-step" aria-live="polite">
        <div class="card-head dbg-transport">
          <button class="btn sm" id="replay-start" title="First call">First</button>
          <button class="btn sm" id="replay-prev">Previous</button>
          <button class="btn sm" id="replay-step">Next</button>
          <button class="btn sm" id="replay-error" ${failed.length ? '' : 'disabled'}>Next failure</button>
          <span id="replay-position" class="mono small faint"></span>
        </div>
        <div id="replay-output" class="dbg-step-body"></div>
      </section>
    </div>` : `<section class="card"><p class="faint" style="margin:0">This run has no recorded model or tool calls to step through.</p></section>`}

    <div class="dbg-side">
      <section class="card" id="dbg-breaks"><h2>Breakpoints</h2>
        <p class="sub">Used the next time an instrumented SDK runs this agent. They do not change this recording.</p>
        <div class="dbg-form">
          <label class="dbg-check"><input type="checkbox" id="break-errors" ${d.breakOnError ? 'checked' : ''}> Pause when a call fails</label>
          <label class="dbg-field"><span>Pause before these tools</span><input class="field" id="break-tools" value="${esc(d.tools.join(', '))}" placeholder="Bash, Write"></label>
          <div><button class="btn" id="break-save">Save breakpoints</button></div>
        </div>
      </section>
      <section class="card" id="dbg-evidence"><h2>Evidence <span class="small faint">${d.evidence.length}</span></h2>
        <p class="sub">Pin a test result, commit hash or artifact to the event that recorded it. Checked against the transcript only.</p>
        ${d.evidence.length ? `<table class="t"><thead><tr><th>Type</th><th>Reference</th><th>Event</th><th>Status</th></tr></thead><tbody>${d.evidence.map(e => `<tr><td>${esc(e.kind)}</td><td class="mono">${esc(e.value)}</td><td><a class="mono" href="#/run/${enc(run.id)}/trajectory?sel=${e.seq}">#${e.seq}</a></td><td class="${e.status === 'stale' ? 'warn-text' : ''}">${e.status === 'stale' ? 'Event changed' : 'Matches'}</td></tr>`).join('')}</tbody></table>` : ''}
        <form id="evidence-form" class="dbg-evidence-form"><select class="field" name="kind" aria-label="Evidence type"><option value="test">Test</option><option value="commit">Commit</option><option value="artifact">Artifact</option></select><input class="field" name="seq" type="number" min="0" placeholder="Event #" aria-label="Evidence event" required><input class="field" name="value" placeholder="Exact text from that event" aria-label="Evidence reference" required><button class="btn">Link</button></form>
      </section>
    </div>

    <details class="workflow-disclosure" id="dbg-attribution"><summary>Project and identity</summary><div>
      <p class="sub">Which project and person this run counts toward, across reports.</p>
      <form id="attribute-form" class="dbg-inline"><label>Project <select class="field" name="projectId">${options(registry.projects, run.t.meta?.projectId)}</select></label><label>Identity <select class="field" name="identityId">${options(registry.identities, run.t.meta?.identityId)}</select></label><button class="btn">Assign</button></form>
      <form id="register-form" class="dbg-register"><select class="field" name="type" aria-label="Kind"><option value="projects">Project</option><option value="identities">Identity</option></select><input class="field" name="name" placeholder="Canonical name" aria-label="Canonical name" required><input class="field" name="aliases" placeholder="Aliases, comma separated" aria-label="Aliases"><button class="btn">Create</button></form>
      <button class="btn" id="apply-aliases">Apply aliases to all runs</button>
    </div></details>
    <div role="status" id="debug-status" class="small bad"></div>
  </div>`

  // ---------------------------------------------------------------- call list and stepping
  const list = $('#dbg-list', el)
  const visible = () => st.filter === 'failed' ? failed : st.filter === 'flagged' ? entries.filter(e => flags.has(e.i)) : entries
  const row = e => {
    const f = flags.get(e.i) ?? []
    return `<button class="dbg-row ${e.isError ? 'err' : ''} ${e.type}" role="option" data-i="${e.i}" aria-selected="${e.i === st.cursor}">
      <span class="dbg-n mono">${e.i + 1}</span>
      <span class="dbg-mark" aria-hidden="true"></span>
      <span class="dbg-what"><span class="dbg-label">${esc(e.label)}${e.isError ? ' <span class="bad">failed</span>' : ''}</span>${e.preview ? `<span class="dbg-preview mono">${esc(e.preview)}</span>` : ''}${f.length ? `<span class="dbg-flags">${f.map(x => `<span class="lmark warn" title="${esc(x.detail)}">${esc(x.text)}</span>`).join('')}</span>` : ''}</span>
      <span class="dbg-dur mono">${e.durationMs != null ? fmtMs(e.durationMs) : e.type === 'llm' && e.tokensOut != null ? `${fmtN(e.tokensOut)} out` : ''}</span>
    </button>`
  }
  const drawList = () => { if (!list) return; const v = visible(); list.innerHTML = v.map(row).join('') || emptyState('Nothing here', '', { ic: 'Tray' }) }
  const mark = () => {
    if (!list) return
    list.querySelectorAll('.dbg-row').forEach(b => b.setAttribute('aria-selected', String(Number(b.dataset.i) === st.cursor)))
    const cur = list.querySelector(`.dbg-row[data-i="${st.cursor}"]`)
    if (cur) { const lr = list.getBoundingClientRect(), r = cur.getBoundingClientRect(); if (r.top < lr.top || r.bottom > lr.bottom) cur.scrollIntoView({ block: 'nearest' }) }
  }

  let token = 0
  const show = async i => {
    if (!entries.length) return
    st.cursor = Math.max(0, Math.min(entries.length - 1, i))
    const me = ++token
    mark()
    $('#replay-position', el).textContent = `${st.cursor + 1} / ${entries.length}`
    $('#replay-prev', el).disabled = st.cursor <= 0
    $('#replay-step', el).disabled = st.cursor >= entries.length - 1
    $('#replay-error', el).disabled = !failed.some(e => e.i > st.cursor)
    const seqField = $('#evidence-form [name=seq]', el); if (seqField && !seqField.matches(':focus')) seqField.value = entries[st.cursor].seq
    let full
    try { full = (await get(`${base}/tape?offset=${st.cursor}&limit=1`)).entries[0] } catch (e) { toast(e.message, 'err'); return }
    if (me !== token || !full) return
    const meta = entries[st.cursor], f = flags.get(st.cursor) ?? []
    const isTool = full.type === 'tool'
    const result = isTool ? full.result : full.response?.text || (full.response?.toolCalls?.length ? JSON.stringify(full.response.toolCalls, null, 2) : '')
    const asText = v => typeof v === 'string' ? v : JSON.stringify(v ?? {}, null, 2)
    $('#replay-output', el).innerHTML = `
      <div class="dbg-step-head">
        <div class="dbg-step-title"><b>${esc(isTool ? full.tool : full.model ?? 'Model response')}</b>${isTool ? (full.isError ? '<span class="outcome failed">Failed</span>' : '<span class="outcome succeeded">Returned</span>') : '<span class="faint small">Model response</span>'}</div>
        <div class="small faint">Call ${st.cursor + 1} of ${entries.length} · <a class="mono" href="#/run/${enc(run.id)}/trajectory?sel=${full.seq}">event #${full.seq}</a>${full.durationMs != null ? ` · ${fmtMs(full.durationMs)}` : ''}${!isTool && full.usage?.in != null ? ` · ${fmtN(full.usage.in)} in / ${fmtN(full.usage.out ?? 0)} out tokens` : ''}</div>
        ${f.length ? `<ul class="dbg-step-flags">${f.map(x => `<li><span class="lmark warn">${esc(x.text)}</span> <span class="small faint">${esc(x.detail)}</span></li>`).join('')}</ul>` : ''}
      </div>
      ${isTool ? (full.args != null ? evidencePanel(asText(full.args), { label: 'Input' }) : '<p class="small faint">No recorded input.</p>') : ''}
      ${evidencePanel(asText(result), { label: isTool ? (full.isError ? 'Recorded error' : 'Recorded result') : full.response?.text ? 'Response' : 'Requested tool calls' })}
      <div class="dbg-step-actions">
        <a class="btn sm" href="#/run/${enc(run.id)}/trajectory?sel=${full.seq}">Open in trajectory</a>
        ${isTool ? `<button class="btn sm" data-break-tool="${esc(full.tool)}" ${d.tools.includes(full.tool) ? 'disabled' : ''}>${d.tools.includes(full.tool) ? `Pausing before ${esc(full.tool)}` : `Pause before ${esc(full.tool)} next run`}</button>` : ''}
        <details class="dbg-raw"><summary class="small">Raw record</summary>${tuff('JsonViewer', { data: full, title: 'Raw record', defaultDepth: 2, className: 'max-w-none' }, { block: true })}</details>
      </div>
      <section class="dbg-sub" id="dbg-state"><h3>What the agent knew at this point</h3><div class="small faint">Loading…</div></section>
      ${isTool ? whatIfHtml(full) : ''}`
    bindEvidencePanels($('#replay-output', el))
    const bt = $('[data-break-tool]', el)
    if (bt) bt.onclick = () => update({ tools: [...new Set([...d.tools, bt.dataset.breakTool])] })
    if (isTool) bindWhatIf(full)
    get(`${base}/state?at=${Math.max(0, (full.callSeq ?? full.seq) - 1)}`).then(s => { if (me === token) $('#dbg-state', el).innerHTML = stateHtml(s) }).catch(() => {})
  }
  const stateHtml = s => `<h3>What the agent knew at this point</h3>
    <div class="dbg-state-grid"><span>Turn</span><b class="mono">${s.turn ?? '–'}</b><span>Tokens so far</span><b class="mono">${fmtN(s.tokensIn)} in · ${fmtN(s.tokensOut)} out</b><span>Cost so far</span><b class="mono">$${(s.costUsd ?? 0).toFixed(3)}</b><span>Failures so far</span><b class="mono ${s.errors ? 'bad' : ''}">${s.errors}</b>${s.openCalls?.length ? `<span>Still waiting on</span><b class="mono">${s.openCalls.map(c => esc(c.tool)).join(', ')}</b>` : ''}${s.goal ? `<span>Goal</span><b>${esc(typeof s.goal === 'string' ? s.goal : JSON.stringify(s.goal))}</b>` : ''}</div>
    ${s.messages?.length ? `<ol class="dbg-msgs">${s.messages.slice(-4).map(m => `<li class="${m.role}"><span class="small faint">${m.role === 'user' ? 'User' : 'Agent'} · <a class="mono" href="#/run/${enc(run.id)}/trajectory?sel=${m.seq}">#${m.seq}</a></span><div class="small">${esc(m.text)}</div></li>`).join('')}</ol>` : '<p class="small faint">No messages before this call.</p>'}`
  const whatIfHtml = full => {
    const a = assetFor(full.tool)
    if (!a) return `<section class="dbg-sub"><h3>Try a different definition</h3><p class="small faint">${esc(full.tool)} is not registered, so there is nothing to compare against yet.</p><div><button class="btn sm" data-adopt="${esc(full.tool)}" ${can('registry.write') ? '' : 'disabled'}>Register ${esc(full.tool)}</button></div></section>`
    const pick = a.latest.version
    return `<section class="dbg-sub" id="dbg-whatif"><h3>Try a different definition</h3><p class="small faint">Ask the model what it would do at this exact point with another version of <span class="mono">${esc(a.name)}</span>, using the conversation up to here.</p>
      <div class="row wrap"><select class="field" id="dbg-wi-v" aria-label="Version">${Array.from({ length: a.latest.version }, (_, k) => k + 1).reverse().map(v => `<option value="${v}" ${v === pick ? 'selected' : ''}>v${v}${a.channels.production === v ? ' · production' : a.channels.eval === v ? ' · eval' : ''}</option>`).join('')}</select>
      <button class="btn sm primary" id="dbg-wi-run">Ask what-if</button><button class="btn sm" id="dbg-wi-case" ${can('registry.write') ? '' : 'disabled'}>Make a test case</button><a class="btn sm" href="#/tools/${enc(a.id)}/definition">Draft a fix</a></div>
      <div id="dbg-wi-out"></div></section>`
  }
  const bindWhatIf = full => {
    const ad = $('[data-adopt]', el)
    if (ad) ad.onclick = async () => { try { const a = await api('POST', '/api/registry/assets', { kind: 'tool', name: ad.dataset.adopt, project: project ?? null, adopt: true }); assets.push(a); toast(`Registered ${a.name}`); show(st.cursor) } catch (e) { toast(e.message, 'err') } }
    const a = assetFor(full.tool); if (!a) return
    $('#dbg-wi-case', el).onclick = async () => { try { await api('POST', `/api/registry/assets/${enc(a.id)}/tests`, { fromRecording: { runId: run.id, seq: full.callSeq ?? full.seq } }); toast(`Added a test case to ${a.name}`) } catch (e) { toast(e.message, 'err') } }
    $('#dbg-wi-run', el).onclick = async () => {
      const out = $('#dbg-wi-out', el); out.innerHTML = '<p class="small faint">Asking…</p>'
      try {
        const r = await api('POST', `${base}/whatif`, { seq: full.callSeq ?? full.seq, assetId: a.id, version: Number($('#dbg-wi-v', el).value) })
        const side = (title, call, ok) => `<div class="dbg-wi-side"><span class="small faint">${title}</span>${call ? `<b class="mono">${esc(call.tool ?? call.called ?? 'no tool call')}</b><pre class="code small">${esc(JSON.stringify(call.args ?? {}, null, 2))}</pre>${ok}` : '<span class="faint small">–</span>'}</div>`
        out.innerHTML = `<div class="dbg-wi-grid">${side('Recorded', r.recorded, r.recorded.ok === false ? `<span class="bad small">Failed: ${esc(r.recorded.kind ?? 'error')}</span>` : '<span class="ok-text small">Succeeded</span>')}
          ${r.whatif ? side(`With v${r.candidate.version}`, r.whatif, r.whatif.argsFit === false ? '<span class="bad small">Arguments do not fit the schema</span>' : r.whatif.called ? '<span class="small">Would make this call instead</span>' : `<span class="small">${esc(r.whatif.text || 'Would not call a tool')}</span>`) : `<div class="dbg-wi-side"><span class="small faint">With v${r.candidate.version}</span><b class="${r.recordedArgsFit ? 'ok-text' : 'bad'}">${r.recordedArgsFit ? 'Recorded arguments fit' : 'Recorded arguments would be rejected'}</b></div>`}</div>
          <p class="small faint">${esc(r.note)}</p>`
      } catch (e) { out.innerHTML = `<p class="small bad">${esc(e.message)}</p>` }
    }
  }
  const nextFailure = () => { const n = failed.find(e => e.i > st.cursor); if (n) show(n.i) }
  if (entries.length) {
    drawList(); show(st.cursor)
    list.onclick = e => { const b = e.target.closest('.dbg-row'); if (b) show(Number(b.dataset.i)) }
    el.querySelectorAll('[data-filter]').forEach(b => b.onclick = () => {
      st.filter = b.dataset.filter
      el.querySelectorAll('[data-filter]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', String(x === b)) })
      drawList(); const v = visible(); if (v.length && !v.some(e => e.i === st.cursor)) show(v[0].i); else mark()
    })
    $('#replay-start', el).onclick = () => show(0)
    $('#replay-prev', el).onclick = () => show(st.cursor - 1)
    $('#replay-step', el).onclick = () => show(st.cursor + 1)
    $('#replay-error', el).onclick = nextFailure
  }
  if (keyHandler) document.removeEventListener('keydown', keyHandler)
  keyHandler = e => {
    if (!el.isConnected || !location.hash.includes('/debugger')) { document.removeEventListener('keydown', keyHandler); keyHandler = null; return }
    if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey || !entries.length) return
    const step = { ArrowDown: 1, j: 1, ArrowUp: -1, k: -1 }[e.key]
    if (step) { e.preventDefault(); const v = visible(), at = v.findIndex(x => x.i === st.cursor); const nx = v[at < 0 ? 0 : at + step]; if (nx) show(nx.i) }
    else if (e.key === 'e' || e.key === 'E') { e.preventDefault(); nextFailure() }
  }
  document.addEventListener('keydown', keyHandler)

  // ---------------------------------------------------------------- live control
  poll = setInterval(async () => {
    if (!el.isConnected || !el.querySelector('#debug-live-state') || !location.hash.includes('/debugger')) { clearInterval(poll); return }
    if (document.hidden) return
    try { const s = await get(`${base}/debugger`); const node = el.querySelector('#debug-live-state'); if (node) { node.textContent = liveWord(s); el.querySelectorAll('[data-debug]').forEach(b => b.disabled = !isLive(s)) } } catch {}
  }, 3000)
  const update = async body => { try { await api('POST', `${base}/debugger`, body); await renderDebugger(el, run) } catch (e) { toast(e.message, 'err') } }
  el.querySelectorAll('[data-debug]').forEach(b => b.onclick = () => update({ action: b.dataset.debug }))
  $('#break-save', el).onclick = () => update({ breakOnError: $('#break-errors', el).checked, tools: $('#break-tools', el).value.split(',').map(x => x.trim()).filter(Boolean) })

  // ---------------------------------------------------------------- evidence and attribution
  const form = (id, url, convert = x => x) => $(id, el).onsubmit = async e => {
    e.preventDefault()
    try { await api('POST', url, convert(Object.fromEntries(new FormData(e.target)))); const t = await get(base); Object.assign(run.t, t); await renderDebugger(el, run) } catch (err) { $('#debug-status', el).textContent = err.message }
  }
  $('#apply-aliases', el).onclick = async () => { try { const r = await api('POST', '/api/attribution/apply', {}); toast(`${r.assigned} runs assigned`) } catch (e) { toast(e.message, 'err') } }
  form('#evidence-form', `${base}/evidence`)
  form('#attribute-form', `${base}/attribution`)
  form('#register-form', '/api/attribution', b => ({ ...b, aliases: b.aliases.split(',').map(x => x.trim()).filter(Boolean) }))
}
