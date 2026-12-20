import { confirmAction } from './lib.js'
import { emptyState } from './lib.js'
// Chain: tune one agent's tool names, descriptions, schemas and system prompt.
// Findings come from recorded runs; every candidate is verified on held-out decisions before it can be applied,
// and applied changes are versioned overrides that the MCP gateway serves to agents.
import { chart, palette, $, $$, esc, enc, fmtN, fmtPct, fmtUsd0, agoLong, sevTag, icon, api, get, act, S, gate, projects } from './lib.js'

const KIND = { description: 'Description', schema: 'Schema', remove: 'Remove tool', rename: 'Rename', prompt: 'System prompt', merge: 'Merge tools' }
const VERDICT = { improves: ['ok', 'Improves'], 'no-change': ['', 'No change'], regresses: ['bad', 'Regresses'] }

// Word-level diff (LCS) so a reviewer sees exactly what the candidate adds or drops.
function wordDiff(a, b) {
  const x = String(a ?? '').split(/(\s+)/), y = String(b ?? '').split(/(\s+)/)
  if (x.length * y.length > 400000) return { before: esc(a), after: esc(b) }
  const m = x.length, n = y.length, L = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1))
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  let i = 0, j = 0, before = '', after = ''
  while (i < m && j < n) {
    if (x[i] === y[j]) { before += esc(x[i]); after += esc(y[j]); i++; j++ }
    else if (L[i + 1][j] >= L[i][j + 1]) before += `<del>${esc(x[i++])}</del>`
    else after += `<ins>${esc(y[j++])}</ins>`
  }
  while (i < m) before += `<del>${esc(x[i++])}</del>`
  while (j < n) after += `<ins>${esc(y[j++])}</ins>`
  return { before, after }
}

const status = (f) => {
  if (f.applied) return '<span class="cstat ok">Applied</span>'
  const x = f.experiment
  if (!x) return f.fix && KIND[f.fix.kind] && f.fix.kind !== 'merge' ? '<span class="cstat faint">Proposed</span>' : '<span class="cstat faint">Manual</span>'
  if (!x.canApply) return '<span class="cstat bad">Regresses</span>'
  return x.mode === 'model' ? '<span class="cstat ok">Replay passed</span>' : x.mode === 'static' ? '<span class="cstat ok">Checked</span>' : '<span class="cstat est">Estimate only</span>'
}

const impactText = (f) => {
  const i = f.impact ?? {}
  const parts = []
  if (i.errorsPerMonth) parts.push(`${fmtN(i.errorsPerMonth)} failed calls/mo`)
  if (i.monthlyUsd) parts.push(`${i.monthlyUsd < 0 ? '−' : '+'}${fmtUsd0(Math.abs(i.monthlyUsd)) === '$0' ? '<$1' : fmtUsd0(Math.abs(i.monthlyUsd))}/mo`)
  else if (i.tokensPerCall) parts.push(`${i.tokensPerCall > 0 ? '+' : '−'}${Math.abs(i.tokensPerCall)} tok/call`)
  return parts.join(' · ')
}

// Failure kinds are categories: fixed slot order, never cycled (dataviz reference palette, dark steps).
const KIND_COLOR = { 'not-found': '#d95926', 'bad-arguments': '#c98500', upstream: '#e66767', timeout: '#9085e9', permission: '#d55181', 'command-failed': '#199e70', other: '#3987e5' }
const KIND_NAME = { 'not-found': 'Not found', 'bad-arguments': 'Bad arguments', upstream: 'Upstream error', timeout: 'Timeout', permission: 'Refused', 'command-failed': 'Command failed', other: 'Other' }
const SEVW = { high: 3, medium: 2, low: 1 }
const targetKey = (t) => `${t.kind}:${t.name}`

export async function renderChain() {
  const center = $('#center')
  const q = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] ?? ''))
  const st = (S.chain ??= { project: null, target: null, sel: null })
  st.project = q.project || st.project || 'support-agent'
  if (!projects().includes(st.project)) st.project = projects()[0]
  const [c, exps] = await Promise.all([get(`/api/chain/${enc(st.project)}`), get(`/api/experiments?project=${enc(st.project)}`)])
  const open = c.findings.filter((f) => !f.applied)
  const byTarget = new Map()
  for (const f of c.findings) { const k = targetKey(f.target); byTarget.set(k, [...(byTarget.get(k) ?? []), f]) }
  const score = (f) => (f.applied ? -1 : (f.impact?.errorsPerMonth ?? 0) * 10 + SEVW[f.severity] * 100 + (f.fix && f.fix.kind !== 'merge' ? 50 : 0))
  const best = open.slice().sort((x, y) => score(y) - score(x))[0]
  if (q.tool && st.toolFrom !== location.hash) { st.toolFrom = location.hash; st.target = `tool:${q.tool}`; st.sel = null }
  if (!st.target || !byTarget.has(st.target)) { st.target = best ? targetKey(best.target) : null; st.sel = null }
  const fs = byTarget.get(st.target) ?? []
  if (!fs.some((f) => f.id === st.sel)) st.sel = (fs.find((f) => !f.applied && f.fix && f.fix.kind !== 'merge') ?? fs[0])?.id ?? null
  const unused = c.tools.filter((t) => !t.calls)
  const history = c.overrides?.history ?? []
  const failing = c.tools.filter((t) => t.errors).sort((x, y) => y.errors - x.errors)
  const fixable = open.reduce((n, f) => n + (f.impact?.errorsPerMonth ?? 0), 0)
  // Low-severity nits (an undocumented parameter) are listed but do not count as fixes worth a person's time.
  const ready = open.filter((f) => f.fix && f.fix.kind !== 'merge' && !f.experiment && f.severity !== 'low').length

  const brief = [`${fmtN(c.tools.reduce((n,t)=>n+t.calls,0))} calls · ${fmtN(c.tools.reduce((n,t)=>n+t.errors,0))} failed`]
  if (c.observedOnly) brief.push('Tool declarations not recorded')
  if (ready) brief.push(`${ready} proposals to check`)

  const maxCalls = Math.max(1, ...c.tools.map((t) => t.calls))
  const statusOf = (k) => {
    const list = byTarget.get(k) ?? []
    if (!list.length) return '<span class="cs faint">No findings</span>'
    if (list.every((f) => f.applied)) return '<span class="cs ok">Fixed</span>'
    const e = list.find((f) => f.experiment && !f.applied)
    if (e) { const x = e.experiment; return !x.canApply ? '<span class="cs bad">Regresses on held-out</span>' : x.mode === 'model' ? '<span class="cs go">Replay passed</span>' : x.mode === 'static' ? '<span class="cs go">Checked</span>' : '<span class="cs est">Estimated, not replayed</span>' }
    const top = list.filter((f) => !f.applied).sort((x, y) => SEVW[y.severity] - SEVW[x.severity])[0]
    if (top.severity === 'low') return '<span class="cs low">Minor</span>'
    if (top.fix?.kind === 'remove') return '<span class="cs medium">Can be removed</span>'
    return top.fix && top.fix.kind !== 'merge' ? '<span class="cs prop">Proposal ready</span>' : `<span class="cs ${top.severity}">Needs a code change</span>`
  }
  const why = (k) => { const list = (byTarget.get(k) ?? []).filter((f) => !f.applied); return list.length ? `<span class="ellip">${esc(list.sort((x, y) => SEVW[y.severity] - SEVW[x.severity])[0].title)}</span>${list.length > 1 ? `<span class="faint"> +${list.length - 1}</span>` : ''}` : '' }
  const bar = (t) => {
    if (!t.calls) return `<span class="faint small">Never called in ${fmtN(c.runs)} runs</span>`
    const w = (n) => ((n / maxCalls) * 100).toFixed(2)
    const segs = Object.entries(t.kinds).sort((x, y) => y[1] - x[1])
    return `<span class="cbar" title="${esc([`${t.calls - t.errors} succeeded`, ...segs.map(([k, n]) => `${n} ${KIND_NAME[k] ?? k}`)].join(' · '))}"><span class="seg-ok" style="width:${w(t.calls - t.errors)}%"></span>${segs.map(([k, n]) => `<span style="width:${w(n)}%;background:${KIND_COLOR[k] ?? KIND_COLOR.other}"></span>`).join('')}</span>`
  }
  const tools = c.tools.slice().sort((x, y) => (y.errors - x.errors) || (y.calls - x.calls))
  const usedKinds = [...new Set(c.tools.flatMap((t) => Object.keys(t.kinds)))]
  const toolsetFindings = c.findings.filter((f) => f.target.kind === 'toolset')

  center.innerHTML = `<div class="page wide chain-page">
    <header class="page-toolbar uim fill-panel stroke-lit"><div class="bar-l"><h1>Agent chain</h1><span class="crumb">${esc(st.project)} · ${fmtN(c.runs)} runs · ${esc(c.model ?? 'model unknown')}</span></div>
      <div class="row"><select class="field compact" id="ch-project" aria-label="Agent">${projects().map((p) => `<option ${p === st.project ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
        <span class="judge" title="${c.judge.mode === 'model' ? 'Candidates are replayed against the model on recorded decision points' : 'Set ANTHROPIC_API_KEY on the server to replay candidates against a model. Until then results are estimates from argument validity and failure patterns'}">${icon(c.judge.mode === 'model' ? 'bot' : 'scale')}${c.judge.mode === 'model' ? `Replays on ${esc(c.judge.model)}` : 'Estimated checks'}</span></div></header>
    <p class="brief">${brief.join('<span class="sep">·</span>')}</p>

    <section><div class="sb-head"><div><b>Call graph · top 12 tools</b><span class="faint">${fmtN(c.runs)} runs</span></div></div><div class="rv" id="ch-flow" style="height:${Math.max(240, Math.min(12,c.tools.filter((t) => t.calls).length) * 30)}px"></div></section>

    <section class="chain-split">
      <div class="ledger-wrap"><div class="sb-head"><div><b>The chain</b></div></div>
        <div class="kinds"><span><i style="background:var(--b-ok)"></i>Succeeded</span>${usedKinds.map((k) => `<span><i style="background:${KIND_COLOR[k] ?? KIND_COLOR.other}"></i>${KIND_NAME[k] ?? k}</span>`).join('')}</div>
        <table class="t ledger"><colgroup><col style="width:38%"><col><col style="width:64px"><col style="width:96px"><col style="width:156px"></colgroup><thead><tr><th>Part</th><th>Outcomes</th><th class="r">Calls</th><th class="r">Failed</th><th>Status</th></tr></thead><tbody>
          ${c.system ? `<tr class="click lrow ${st.target === 'prompt:system prompt' ? 'on' : ''}" data-target="prompt:system prompt"><td><div class="part">${icon('file')}System prompt <span class="faint mono">${fmtN(c.system.tokens)} tok</span></div><div class="pf">${why('prompt:system prompt') || 'Sent on every model call'}</div></td><td><span class="faint small">Sent on ~${fmtN(c.callsPerMonth)} model calls a month</span></td><td></td><td></td><td>${statusOf('prompt:system prompt')}</td></tr>` : ''}
          ${tools.map((t) => { const k = `tool:${t.name}`; return `<tr class="click lrow ${st.target === k ? 'on' : ''} ${t.calls ? '' : 'unused'}" data-target="${esc(k)}"><td><div class="part mono" title="${esc(t.name)}">${esc(t.name)}</div><div class="pf">${why(k) || `<span class="faint">${t.tokens} tokens declared</span>`}</div></td><td>${bar(t)}</td><td class="r mono">${t.calls ? fmtN(t.calls) : '–'}</td><td class="r mono ${t.errors ? 'bad' : 'faint'}">${t.errors ? `${t.errors} · ${fmtPct(t.errors / t.calls, 0)}` : '–'}</td><td>${statusOf(k)}</td></tr>` }).join('')}
          ${toolsetFindings.map((f) => { const k = targetKey(f.target); return `<tr class="click lrow ${st.target === k ? 'on' : ''}" data-target="${esc(k)}"><td><div class="part">${icon('layers')}Tool set</div><div class="pf">${why(k)}</div></td><td><span class="faint small mono ellip">${esc(f.target.name.replace('+', ' + '))}</span></td><td></td><td></td><td>${statusOf(k)}</td></tr>` }).join('')}
        </tbody></table></div>
      <aside class="ipanel chain-detail" id="ch-detail"></aside>
    </section>

    <section class="board two" style="margin-top:32px">
      <div class="tile flush"><div class="th pad"><b>Change history</b></div>
        ${history.length ? `<table class="t dense"><thead><tr><th>Version</th><th>Change</th><th>By</th><th class="r"></th></tr></thead><tbody>${history.slice().reverse().map((h) => `<tr><td class="mono">v${h.version}</td><td><div>${esc(KIND[h.kind] ?? h.kind)} <span class="mono small faint">${esc(h.target.name)}</span></div><div class="small faint">${agoLong(h.at)}${h.revertedAt ? ` · reverted by ${esc(h.revertedBy ?? '')}` : ''}</div></td><td class="small">${esc(h.by)}</td><td class="r">${h.revertedAt ? '<span class="small faint">Reverted</span>' : `<button class="btn ghost" data-revert="${h.version}"${gate('chain.apply')}>${icon('undo')}Revert</button>`}</td></tr>`).join('')}</tbody></table>` : emptyState('No changes', '', { ic: 'Tray' })}</div>
      <div class="tile"><div class="th"><b>Gateway</b></div><p class="small" style="margin:0 0 12px;color:var(--text-2);line-height:20px">MCP gateway command</p>
        <pre class="code">aho mcp-gateway --agent ${esc(st.project)} --env production \\
  --principal '{"name":"Priya Raman","role":"Support","team":"support"}' \\
  -- npx -y @your-org/${esc(st.project)}-mcp</pre>
        <div class="row" style="margin-top:12px"><span class="small faint">${exps.length} checks recorded for this agent</span><span class="spacer"></span><button class="btn" id="ch-export">${icon('download')}Export overrides</button></div></div>
    </section></div>`

  $('#ch-project').onchange = (e) => { st.target = null; location.hash = `#/chain?project=${enc(e.target.value)}` }
  $$('[data-target]', center).forEach((r) => r.onclick = (e) => { e.preventDefault(); st.target = r.dataset.target; st.sel = null; renderChain() })
  $$('[data-revert]').forEach((b) => b.onclick = () => act(() => api('POST', `/api/chain/${enc(st.project)}/revert`, { version: Number(b.dataset.revert) }), `Reverted v${b.dataset.revert}`).then((r) => r && renderChain()))
  $('#ch-export').onclick = () => {
    const blob = new Blob([JSON.stringify({ agent: st.project, exportedAt: new Date().toISOString(), ...c.overrides }, null, 2)], { type: 'application/json' })
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${st.project}-overrides.json` })
    a.click(); URL.revokeObjectURL(a.href)
  }
  // reaviz Sankey: tools on the left, outcomes on the right; link width is the number of calls.
  const used = c.tools.filter((t) => t.calls).sort((a,b)=>b.calls-a.calls).slice(0,12)
  const outcomes = ['Succeeded', ...new Set(used.flatMap((t) => Object.keys(t.kinds).map((k) => KIND_NAME[k] ?? k)))]
  const nodes = [...used.map((t) => ({ id: `t:${t.name}`, title: t.name.replace(/^mcp__/, '') })), ...outcomes.map((o) => ({ id: `o:${o}`, title: o }))]
  const links = used.flatMap((t) => [{ source: `t:${t.name}`, target: 'o:Succeeded', value: t.calls - t.errors }, ...Object.entries(t.kinds).map(([k, n]) => ({ source: `t:${t.name}`, target: `o:${KIND_NAME[k] ?? k}`, value: n }))]).filter((l) => l.value > 0)
  const P = palette()
  if (links.length) chart('#ch-flow', { type: 'sankey', height: Math.max(240, used.length * 30), colors: [...used.map(() => P.muted), P.ok, ...outcomes.slice(1).map((o) => KIND_COLOR[Object.keys(KIND_NAME).find((k) => KIND_NAME[k] === o)] ?? P.err)], nodes, links, onClick: (n) => { if (n.id?.startsWith('t:')) { st.target = `tool:${n.id.slice(2)}`; st.sel = null; renderChain() } } })
  if(!links.length) { $('#ch-flow').style.height='auto'; $('#ch-flow').innerHTML='<div class="cult-notice"><div><h2>No call graph recorded</h2><p>Choose another agent or import tool calls.</p><a class="btn" href="#/sources">Import transcripts</a></div></div>' }
  detail(c, st, fs)
}

function detail(c, st, fs = []) {
  const el = $('#ch-detail')
  const f = c.findings.find((x) => x.id === st.sel)
  if (!f) { const t = c.tools.find((x) => `tool:${x.name}` === st.target); el.innerHTML = `<div class="issue-empty">${t ? `${esc(t.name)} passes every check: ${fmtN(t.calls)} calls, none failed for a reason its description or schema could prevent` : 'No findings from recorded calls'}</div>`; return }
  const tool = c.tools.find((t) => t.name === f.target.name)
  const exp = f.experiment
  const canFix = f.fix && ['description', 'schema', 'remove', 'rename', 'prompt'].includes(f.fix.kind)
  let diff = ''
  if (f.fix?.kind === 'description') { const d = wordDiff(tool?.description ?? '', f.fix.candidate); diff = pair('Current description', d.before, 'Candidate', d.after) }
  else if (f.fix?.kind === 'schema') { const d = wordDiff(JSON.stringify(tool?.parameters ?? {}, null, 2), JSON.stringify(f.fix.candidate, null, 2)); diff = pair('Current schema', d.before, `Candidate · ${esc((f.fix.changes ?? []).join(', '))}`, d.after, true) }
  else if (f.fix?.kind === 'prompt') { const d = wordDiff(c.overrides?.prompt?.text ?? f.evidence?.current ?? '', f.fix.candidate); diff = pair('Current prompt', d.before || '<span class="faint">See the run\'s Harness tab for the full prompt</span>', 'Candidate', d.after, true) }
  else if (f.fix?.kind === 'remove') diff = `<div class="callout">${icon('trash')}<div>Remove <span class="mono">${esc(f.target.name)}</span> from the declared tools. The gateway stops listing it; nothing is deleted on the server</div></div>`
  else if (f.fix?.kind === 'rename') diff = `<div class="callout">${icon('pencil')}<div>Rename <span class="mono">${esc(f.target.name)}</span> to <span class="mono">${esc(f.fix.to)}</span>. The gateway keeps the old name as an alias for one release</div></div>`
  else if (f.fix?.kind === 'merge') diff = `<div class="callout">${icon('layers')}<div>Merge <span class="mono">${esc(f.fix.tools.join(' and '))}</span> into one tool with a mode argument, or state in each description when to use it. This needs a code change in the MCP server, so it is not applied automatically</div></div>`
  const ex = (f.evidence?.examples ?? []).filter((x) => x && typeof x === 'object')
  const passages = (f.evidence?.examples ?? []).filter((x) => typeof x === 'string')
  const tabs = fs.length > 1 ? `<div class="seg sm ftabs">${fs.map((x) => `<button data-fsel="${esc(x.id)}" class="${x.id === f.id ? 'on' : ''}">${esc(KIND[x.fix?.kind] ?? x.rule)}${x.applied ? ' · applied' : ''}</button>`).join('')}</div>` : ''
  el.innerHTML = `<div class="cd-main">${tabs}
    <div class="row" style="gap:8px">${sevTag(f.severity)}<span class="small faint">${esc(KIND[f.fix?.kind] ?? 'Finding')} · <span class="mono">${esc(f.target.name)}</span></span><span class="spacer"></span>${status(f)}</div>
    <h2 style="margin:12px 0 4px">${esc(f.title)}</h2><p class="sub" style="margin-bottom:16px">${esc(f.detail)}</p>
    ${tool && ['description', 'schema'].includes(f.fix?.kind) && tool.errors ? (() => {
      const kinds = f.fix.kind === 'schema' ? ['bad-arguments'] : ['not-found']
      const hit = kinds.reduce((n, k) => n + (tool.kinds[k] ?? 0), 0)
      const subs = Object.entries(f.evidence?.substitutes ?? {}).reduce((n, [, v]) => n + v, 0)
      const covered = Math.min(tool.errors, hit + (f.rule === 'description' ? subs : 0))
      const rest = Object.entries(tool.kinds).filter(([k]) => !kinds.includes(k)).map(([k, n]) => `${n} ${(KIND_NAME[k] ?? k).toLowerCase()}`)
      return `<div class="cover"><div class="cover-bar"><span style="width:${(covered / tool.errors) * 100}%"></span></div><div class="small"><b>Addresses ${covered} of ${tool.errors} failed calls</b>${rest.length ? `<span class="faint"> · out of reach for this fix: ${esc(rest.join(', '))}</span>` : ''}</div></div>`
    })() : ''}
    ${tool ? `<div class="kv"><span>Calls</span><b class="mono">${fmtN(tool.calls)}</b><span>Failed</span><b class="mono ${tool.errors ? 'bad' : ''}">${fmtN(tool.errors)}${tool.calls ? ` · ${fmtPct(tool.errors / tool.calls, 0)}` : ''}</b><span>Declaration</span><b class="mono">${tool.tokens} tok</b>${f.impact?.errorsPerMonth ? `<span>Projected</span><b>about ${fmtN(f.impact.errorsPerMonth)} failed calls a month <span class="faint">from the observed failures in ${fmtN(c.runs)} stored runs over 14 days, scaled by the sampling rate</span></b>` : impactText(f) ? `<span>Impact</span><b>${impactText(f)}</b>` : ''}</div>` : ''}
    ${diff ? `<div style="margin-top:16px">${diff}</div>` : ''}
    ${ex.length ? `<h3 class="h3">Failing calls</h3><div class="exlist">${ex.map((x) => `<a class="ex" href="#/run/${enc(x.runId)}/trajectory"><span class="mono small">${esc(JSON.stringify(x.args ?? {})).slice(0, 140)}</span><span class="small bad ellip">${esc(x.output.split('\n')[0])}</span>${x.fixedBy ? `<span class="small faint">Retried with ${esc(JSON.stringify(x.fixedBy)).slice(0, 100)}</span>` : ''}</a>`).join('')}</div>` : ''}
    ${passages.length ? `<h3 class="h3">Repeated passages</h3>${passages.map((x) => `<div class="quote small">${esc(x)}</div>`).join('')}` : ''}
    <div id="ch-verify">${exp ? verifyView(exp) : ''}</div>
    <div class="cd-actions">
      ${canFix ? `<button class="btn" id="ch-run-verify"${gate('chain.apply')}>${icon('beaker')}${exp ? 'Check again' : 'Check on held-out decisions'}</button>` : ''}
      <span class="spacer"></span>
      ${f.applied ? '<span class="small faint">Applied. Revert it from the change history</span>' : canFix ? `<button class="btn primary" id="ch-apply"${exp?.canApply ? gate('chain.apply') : ' disabled title="Check it first. Apply unlocks when the held-out decisions do not get worse"'}>${icon('check')}${exp?.mode === 'estimate' ? 'Apply on estimate' : 'Apply change'}</button>` : ''}
    </div></div>`
  $$('[data-fsel]', el).forEach((b) => b.onclick = () => { st.sel = b.dataset.fsel; detail(c, st, fs) })

  const run = $('#ch-run-verify')
  if (run) run.onclick = async () => {
    run.disabled = true; run.innerHTML = `${icon('progress')}${c.judge.mode === 'model' ? 'Replaying decisions…' : 'Checking…'}`
    const r = await act(() => api('POST', `/api/chain/${enc(st.project)}/verify`, { findingId: f.id }))
    if (r) { f.experiment = r; detail(c, st, fs) } else { run.disabled = false; run.innerHTML = `${icon('beaker')}Verify` }
  }
  const ap = $('#ch-apply')
  if (ap) ap.onclick = async () => (exp?.mode !== 'estimate' || await confirmAction({ title: 'Apply an estimated change?', description: 'This change was only estimated, not replayed against a model. Set ANTHROPIC_API_KEY on the server to replay candidates before applying.', confirm: 'Apply anyway' })) && act(() => api('POST', `/api/chain/${enc(st.project)}/apply`, { findingId: f.id }), 'Change applied. The gateway serves it on the next tools/list').then((r) => r && renderChain())
}

const pair = (la, a, lb, b, mono = false) => `<div class="diff2"><div><div class="dl">${la}</div><div class="dbox ${mono ? 'mono' : ''}">${a || '<span class="faint">Empty</span>'}</div></div><div><div class="dl">${lb}</div><div class="dbox ${mono ? 'mono' : ''}">${b}</div></div></div>`

// Before → after on a 0–100% track: the grey mark is the current version, the accent mark the candidate.
const dumbbell = (label, v) => {
  if (v?.baseline == null || v?.candidate == null) return ''
  const a = v.baseline * 100, b = v.candidate * 100, lo = Math.min(a, b), hi = Math.max(a, b), worse = b < a
  return `<div class="db"><div class="db-l"><span>${label}</span><span class="faint">${v.n} decisions</span></div>
    <div class="db-track"><span class="db-span ${worse ? 'worse' : ''}" style="left:${lo}%;width:${hi - lo}%"></span><span class="db-a" style="left:${a}%"></span><span class="db-b ${worse ? 'worse' : ''}" style="left:${b}%"></span></div>
    <div class="db-v mono"><span class="faint">${fmtPct(v.baseline, 0)}</span> → <b class="${worse ? 'bad' : ''}">${fmtPct(v.candidate, 0)}</b></div></div>`
}

function verifyView(e) {
  const [tone, label] = VERDICT[e.verdict] ?? ['', e.verdict]
  const scored = e.heldout?.n || e.mode !== 'static'
  const head = e.mode === 'estimate' ? (e.verdict === 'improves' ? 'Estimated improvement' : e.verdict === 'regresses' ? 'Estimated regression' : 'No estimated change') : e.mode === 'model' ? `Replay ${e.verdict === 'improves' ? 'passed' : e.verdict === 'regresses' ? 'failed' : 'showed no change'}` : label
  return `<div class="verify ${tone}"><div class="row"><b>${head}</b><span class="small faint">${e.mode === 'model' ? `Replayed on ${esc(e.model)}` : e.mode === 'static' ? 'Static check' : 'Estimated'} · ${agoLong(e.createdAt)} by ${esc(e.by)}</span></div>
    ${scored ? `<div class="dbs"><div class="db-head small faint"><span></span><span>Valid tool selections (%)</span><span></span></div>${dumbbell('Train', e.train)}${dumbbell('Held out', e.heldout)}</div>` : ''}
    ${e.note ? `<p class="small" style="margin:8px 0 0;color:var(--text-2)">${esc(e.note)}</p>` : ''}
    ${!e.canApply ? '<p class="small bad" style="margin:8px 0 0">Blocked · held-out regression</p>' : ''}</div>`
}


