import { confirmAction } from './lib.js'
import { emptyState } from './lib.js'
// Govern: approvals inbox, the policy workspace (rules, access matrix, simulator,
// impact preview, version history) and the hash-chained audit log.
import { $, $$, esc, enc, fmtMs, fmtN, fmtPct, ago, agoLong, clock, icon, avatar, envTag, api, get, act, toast, S, gate, can, projects, approvalEvidence, evidenceHtml } from './lib.js'

const DEC = { deny: ['Denied', 'err'], require_approval: ['Needs approval', 'warn'], warn: ['Warned', 'warn'], allow: ['Allowed', 'ok'] }
const decPill = (d) => { const [l, c] = DEC[d] ?? [d, '']; return `<span class="dpill ${c}">${esc(l)}</span>` }
const approvalPill = (st) => `<span class="apill ${esc(st)}">${esc({ pending: 'Waiting', approved: 'Approved', denied: 'Denied', expired: 'Expired' }[st] ?? st)}</span>`

// ------------------------------------------------------------------ approvals
export async function renderApprovals(focus) {
  const center = $('#center')
  const all = await get('/api/approvals')
  const view = (S.apView ??= 'pending')
  const pending = all.filter((a) => a.status === 'pending')
  const list = view === 'pending' ? pending : view === 'decided' ? all.filter((a) => a.status !== 'pending') : all
  const me = S.me?.actor
  const card = (a) => {
    const needs = a.approvers?.length ? a.approvers : ['Security', 'Admin', 'Owner']
    const roleOk = me && (needs.includes(me.role) || me.role === 'Owner') && can('approvals.decide')
    const self = a.principal && me && (a.principal.id === me.id)
    const left = 24 * 3600e3 - (Date.now() - a.requestedAt)
    let parsed = null; try { parsed = typeof a.args === 'string' ? JSON.parse(a.args) : a.args } catch {}
    const fields = parsed && typeof parsed === 'object' ? Object.entries(parsed) : []
    const money = fields.find(([k]) => /amount|usd|price|total/i.test(k))
    const target = fields.find(([k]) => /(^|_)id$|order|ticket|path|repo|branch|email|to$/i.test(k))
    const ask = `${a.principal?.name ?? 'An agent'} wants to call <span class="mono">${esc(a.tool)}</span>${money ? ` for <b>${typeof money[1] === 'number' ? `$${money[1].toLocaleString('en-US', { minimumFractionDigits: 2 })}` : esc(money[1])}</b>` : ''}${target ? ` on <b>${esc(target[1])}</b>` : ''}`
    // What this person and this tool have done before: the context an approver actually uses.
    const prior = all.filter((x) => x.id !== a.id && x.tool === a.tool && x.principal?.id === a.principal?.id && x.status !== 'pending')
    const priorOk = prior.filter((x) => x.status === 'approved').length
    return `<div class="apcard ${a.id === focus ? 'focus' : ''}" id="ap-${esc(a.id)}">
      <div class="ap-head"><div><div class="ap-ask">${ask}</div><div class="ap-exp ${left < 3 * 3600e3 ? 'soon' : ''}">The agent is paused · expires in ${fmtMs(Math.max(0, left))}</div></div>${money ? `<div class="ap-fig"><span class="mono">${typeof money[1] === 'number' ? `$${money[1].toLocaleString('en-US', { minimumFractionDigits: 2 })}` : esc(money[1])}</span><span>${esc(a.tool.replace(/_/g, ' '))}</span></div>` : ''}</div>
      <div class="ap-why">${(a.matched ?? []).filter((m) => m.effect === 'require_approval').map((m) => `${esc(m.reason)} <span class="mono faint">${esc(m.id)}</span>`).join(' · ') || 'Held by a policy rule'} · decided by ${esc(needs.join(' or '))}</div>
      <div class="ap-grid">
        <div><div class="lbl-s">The call</div>${fields.length ? `<dl class="ap-args">${fields.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="mono">${esc(/amount|usd|price|total/i.test(k) && typeof v === 'number' ? `$${v.toLocaleString('en-US', { minimumFractionDigits: 2 })}` : typeof v === 'object' ? JSON.stringify(v) : v)}</dd>`).join('')}</dl>` : `<pre class="code">${esc(a.args)}</pre>`}</div>
        <div><div class="lbl-s">Acting for</div>${a.principal ? `<div>${esc(a.principal.name)}</div><div class="small faint">${esc(a.principal.role)}${a.principal.team ? ` · ${esc(a.principal.team)}` : ''}</div>` : '<span class="faint">Unknown principal</span>'}
          <div class="lbl-s" style="margin-top:12px">Before</div><div class="small">${prior.length ? `${priorOk} of ${prior.length} earlier ${esc(a.tool)} requests approved${prior[0]?.decidedBy ? `, last by ${esc(prior[0].decidedBy)}` : ''}` : `First ${esc(a.tool)} request from this person`}</div></div>
        <div><div class="lbl-s">What the agent saw</div><div class="ev-slot" data-ev="${esc(a.id)}"><span class="small faint">Loading the run's evidence…</span></div></div>
        <div><div class="lbl-s">Run</div><a href="#/run/${enc(a.threadId)}/trajectory" class="ellip" style="display:block;max-width:280px;color:var(--text-1);text-decoration:underline;text-decoration-color:var(--line-2);text-underline-offset:3px">${esc(a.runTitle ?? a.threadId)}</a><div class="small faint">${esc(a.project ?? '')} · ${envTag(a.env ?? 'production')} · requested ${agoLong(a.requestedAt)}</div></div>
      </div>
      <div class="ap-decide"><label class="lbl-s" for="reason-${esc(a.id)}">Decision reason · optional, recorded in the audit log</label><div class="row"><input class="field" id="reason-${esc(a.id)}" placeholder="For example: order checked against the carrier record" ${roleOk && !self ? '' : 'disabled'}>
        <button class="btn danger-solid" data-decide="deny" data-id="${esc(a.id)}" ${roleOk && !self ? '' : `disabled title="${esc(self ? 'You cannot decide a request made on your own behalf' : `Needs ${needs.join(' or ')}. You are acting as ${me?.name} (${me?.role})`)}"`}>Deny</button>
        <button class="btn primary" data-decide="approve" data-id="${esc(a.id)}" ${roleOk && !self ? '' : 'disabled'}>Approve</button></div></div>
      ${self ? '<div class="small warn-text" style="margin-top:8px">Separation of duties: this request was made on your behalf, so someone else has to decide it</div>' : ''}
    </div>`
  }
  center.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Approvals</h1></div></div>
    <div class="toolbar" style="margin-top:0"><div class="seg">${[['pending', 'Pending', pending.length], ['decided', 'Decided', all.length - pending.length], ['all', 'All', all.length]].map(([k, l, n]) => `<button data-av="${k}" class="${view === k ? 'on' : ''}">${l}<span class="n">${n}</span></button>`).join('')}</div>
      <span class="spacer"></span><span class="small faint">Median wait ${(() => { const d = all.filter((a) => a.decidedAt).map((a) => a.decidedAt - a.requestedAt).sort((x, y) => x - y); return d.length ? fmtMs(d[Math.floor(d.length / 2)]) : '–' })()} · ${fmtPct(all.filter((a) => a.status === 'approved').length / Math.max(1, all.filter((a) => a.decidedAt).length), 0)} approved</span></div>
    ${view === 'pending' ? (pending.map(card).join('') || '<div class="cult-notice"><div><h2>No pending approvals</h2><p>Calls held by your policy appear here with their arguments and evidence.</p><div class="toolbar"><a class="btn" href="#/policies/simulate">Simulate a call</a><a class="btn" href="#/audit">Review decisions</a></div></div></div>')
      : `<div class="card flush"><table class="t"><thead><tr><th>Tool</th><th>Acting for</th><th>Agent</th><th>Decision</th><th>By</th><th>Reason</th><th class="r">Waited</th><th class="r">Requested</th></tr></thead><tbody>${list.map((a) => `<tr class="click" data-run="${enc(a.threadId)}"><td class="mono">${esc(a.tool)}</td><td>${a.principal ? `${esc(a.principal.name)} <span class="faint small">· ${esc(a.principal.role)}</span>` : '–'}</td><td class="small">${esc(a.project ?? '')}</td><td>${approvalPill(a.status)}</td><td class="small">${a.decidedBy ? `${esc(a.decidedBy)} <span class="faint">· ${esc(a.decidedRole ?? '')}</span>` : '–'}</td><td class="small faint ellip" style="max-width:240px">${esc(a.reason ?? '')}</td><td class="r mono small">${a.decidedAt ? fmtMs(a.decidedAt - a.requestedAt) : '–'}</td><td class="r small faint">${ago(a.requestedAt)}</td></tr>`).join('')}</tbody></table></div>`}
  </div>`
  $$('[data-av]', center).forEach((b) => b.onclick = () => { S.apView = b.dataset.av; renderApprovals() })
  $$('tr[data-run]', center).forEach((tr) => tr.onclick = () => (location.hash = `#/run/${tr.dataset.run}/guard`))
  $$('[data-decide]', center).forEach((b) => b.onclick = async () => {
    const r = await act(() => api('POST', `/api/approvals/${enc(b.dataset.id)}/decide`, { decision: b.dataset.decide, reason: $(`#reason-${CSS.escape(b.dataset.id)}`).value }), b.dataset.decide === 'approve' ? 'Approved. The agent continues' : 'Denied. The agent is told why')
    if (r) { await import('./lib.js').then((m) => m.loadFleet()); (await import('./lib.js')).hooks.renderSide(); renderApprovals() }
  })
  if (focus) $(`#ap-${CSS.escape(focus)}`)?.scrollIntoView({ block: 'center' })
  for (const slot of $$('[data-ev]', center)) { const a = pending.find((x) => x.id === slot.dataset.ev); if (a) approvalEvidence(a).then((ev) => { if (slot.isConnected) slot.innerHTML = evidenceHtml(ev) }) }
}

// ------------------------------------------------------------------ policies
function condText(c) {
  if (!c) return 'always'
  switch (c.op) {
    case 'and': return c.of.map(condText).join(' and ')
    case 'or': return c.of.map(condText).join(' or ')
    case 'not': return `not (${condText(c.of[0])})`
    case 'matches': return `${c.field} matches /${c.pattern}/${c.flags ?? ''}`
    case 'outside_workspace': return `${c.field} outside the workspace`
    case 'not_in_allowlist': return `${c.field} not in allowlist ${c.list}`
    case 'in_allowlist': return `${c.field} in allowlist ${c.list}`
    case 'in': return `${c.field} is ${c.values.join(' or ')}`
    case 'not_in': return `${c.field} is not ${c.values.join(' or ')}`
    case 'contains': return `${c.field} contains "${c.value}"`
    case 'cmp': return `${c.field} ${c.cmp} ${c.value}`
  }
  return JSON.stringify(c)
}
const EFF = { deny: ['Deny', 'err'], require_approval: ['Approval', 'warn'], warn: ['Warn', 'warn'], allow: ['Allow', 'ok'] }
function compiledHtml(ir) {
  const rule = (r) => { const [l, c] = EFF[r.effect] ?? [r.effect, '']; return `<div class="rule"><span class="eff"><span class="dpill ${c}">${l}</span></span><div><div>${esc(r.reason)} <span class="mono small faint">${esc(r.tool.spec)} · ${esc(r.id)}</span></div><div class="cond">${esc(condText(r.when))}${r.approvers?.length ? ` · approved by ${esc(r.approvers.join(', '))}` : ''}</div></div></div>` }
  const limit = (l) => `<div class="rule"><span class="eff"><span class="dpill">Limit</span></span><div>${esc(l.metric.replace('_', ' '))} per ${esc(l.scope)} at most <span class="mono">${l.max}</span>${l.tool ? ` <span class="mono small faint">${esc(l.tool.spec)}</span>` : ''}</div></div>`
  const groups = new Map()
  for (const x of [...ir.rules, ...ir.limits]) { const k = x.origin ?? ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x) }
  return `<div class="row" style="margin-bottom:12px"><span class="mpill ${ir.mode}">${ir.mode === 'monitor' ? 'Monitor mode · decisions are logged, nothing is blocked' : 'Enforce mode'}</span><span class="small faint">${ir.rules.length} rules · ${ir.limits.length} limits · ${ir.grants.length} grants</span></div>
    ${ir.diagnostics.map((d) => `<div class="cite medium">${icon('alert')}<span>Line ${d.line}: ${esc(d.message)}</span></div>`).join('')}
    ${[...groups.entries()].map(([k, list]) => `<div class="intent-h">${k ? `From the intent “${esc(k)}”` : 'Written as rules'}</div>${list.map((x) => (x.effect ? rule(x) : limit(x))).join('')}`).join('')}
    ${ir.grants.length ? `<div class="intent-h">Temporary grants</div>${ir.grants.map((g) => `<div class="rule"><span class="eff"><span class="dpill grant">Grant</span></span><div><span class="mono">${esc(g.principal)}</span> may use <span class="mono">${esc(g.tool.spec)}</span> until ${esc(g.untilText)}${g.until < Date.now() ? ' <span class="bad">expired</span>' : ''}<div class="cond">${esc(g.reason)}</div></div></div>`).join('')}` : ''}
    ${ir.redactions.length ? `<div class="intent-h">Redaction</div>${ir.redactions.map((r) => `<div class="rule"><span class="eff"><span class="dpill">Redact</span></span><div>Secrets in ${esc(r.target.replace('_', ' '))}</div></div>`).join('')}` : ''}`
}

const PTABS = [['activity', 'What it did'], ['rules', 'Rules'], ['access', 'Who can call what'], ['simulate', 'Simulate a call'], ['impact', 'Impact of the draft'], ['history', 'Versions']]
export async function renderPolicies(tab = 'activity') {
  const center = $('#center')
  const [pol, versions, settings] = await Promise.all([get('/api/policy'), get('/api/policy/versions'), get('/api/settings')])
  S.policyDraft ??= pol.source
  const dirty = S.policyDraft !== pol.source
  const last = versions[0]
  // The lead needs to know, before anything else, what is live and whether a draft is waiting.
  center.innerHTML = `<div class="page wide gov-page">
    <header class="page-toolbar uim fill-panel stroke-lit"><div class="bar-l"><h1>Policies</h1><span class="crumb">Enforced on calls routed through the SDK, hook, or gateway</span></div>
      <div class="row">${dirty ? '<button class="btn" id="discard">Discard draft</button><button class="btn" id="go-impact">Impact of the draft</button>' : ''}${dirty ? `<button class="btn primary" id="activate"${gate('policy.write')}>Activate draft</button>` : '<button class="btn" id="activate" disabled title="Edit the rules to create a draft. Activating replaces the live policy and is recorded in the audit log">No draft to activate</button>'}</div></header>
    <div class="pstate"><span class="ps-live"><span class="ps-dot ${pol.compiled.mode}"></span><b>Live</b> ${esc(pol.compiled.name)} ${last ? `v${last.version}` : ''} · ${pol.compiled.mode === 'monitor' ? 'monitor mode, nothing is blocked' : 'enforcing'} · ${pol.compiled.rules.length} rules${last ? ` · activated by ${esc(last.by)} ${agoLong(last.ts)}` : ''}</span>
      ${dirty ? '<span class="ps-draft"><b>Draft</b> unsaved edits, not live until activated</span>' : ''}</div>
    <nav class="tabs-line" style="margin:16px 0">${PTABS.map(([k, l]) => `<a href="#/policies/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav>
    <div id="ptab"><div class="empty small">Loading policy…</div></div></div>`
  const el = $('#ptab')
  const gi = $('#go-impact'); if (gi) gi.onclick = () => (location.hash = '#/policies/impact')
  const dd = $('#discard'); if (dd) dd.onclick = async () => { if (await confirmAction({ title: 'Discard the draft?', description: 'You go back to the live policy. The draft is not saved.', confirm: 'Discard draft', danger: true })) { S.policyDraft = null; renderPolicies(tab) } }
  $('#activate').onclick = async () => {
    const note = prompt('Describe this change for the audit log', dirty ? '' : 'Re-activated without changes')
    if (note == null) return
    const r = await act(() => api('PUT', '/api/policy', { source: S.policyDraft, note }), 'Policy activated. New checks use it now')
    if (r) { S.policyDraft = null; renderPolicies(tab) }
  }
  if (tab === 'activity') {
    const act7 = await get('/api/policy/activity?days=7')
    const ruleById = new Map(pol.compiled.rules.map((r) => [r.id, r])), ruleByReason = new Map(pol.compiled.rules.map((r) => [r.reason, r]))
    const total = act7.reduce((n, r) => n + r.hits, 0)
    const silent = pol.compiled.rules.filter((r) => !act7.some((a) => a.id === r.id))
    const EFF = { deny: ['bad', 'Blocked'], require_approval: ['warn-text', 'Require approval'], warn: ['faint', 'Warned'], allow: ['faint', 'Allowed'] }
    el.innerHTML = `<p class="brief" style="margin-top:0">${total ? `${fmtN(total)} tool call${total === 1 ? '' : 's'} hit a rule in the last 7 days across ${act7.length} rule${act7.length === 1 ? '' : 's'}` : 'No recorded call hit a rule in the last 7 days'}${silent.length ? `<span class="sep">·</span>${silent.length} rules never fired, which is expected for guardrails` : ''}</p>
      <table class="t pact"><colgroup><col><col style="width:152px"><col style="width:64px"><col style="width:200px"><col style="width:128px"><col style="width:72px"><col style="width:200px"></colgroup>
        <thead><tr><th>Rule</th><th>Effect</th><th class="r">Calls</th><th>Acting for</th><th>Tools</th><th class="r">Last</th><th></th></tr></thead><tbody>
        ${act7.map((a) => { const r = ruleByReason.get(a.reason) ?? ruleById.get(a.id), eff = Object.entries(a.decisions).sort((x, y) => y[1] - x[1])[0]?.[0] ?? a.effect, [cls, label] = EFF[eff] ?? ['', eff]; return `<tr><td><div class="w5">${esc(a.reason ?? a.id)}</div><div class="small faint"><span class="mono">${esc(r?.id ?? a.id)}</span>${r ? ` · line ${r.line}${r.origin ? ` · from “${esc(r.origin)}”` : ''}` : ' · <span class="warn-text">not in the live policy any more</span>'}</div></td>
          <td class="${cls} small">${label}</td><td class="r mono">${a.hits}</td><td class="small ellip">${esc(a.principals.join(', ') || '–')}</td><td class="mono small ellip">${esc(a.tools.join(', '))}</td><td class="r small faint">${agoLong(a.last).replace(' ago', '')}</td>
          <td class="r"><span class="row" style="gap:8px;justify-content:flex-end"><a class="btn ghost sm" href="#/policies/rules" data-line="${r?.line ?? ''}">View rule</a>${a.runs[0] ? `<a class="btn ghost sm" href="#/run/${enc(a.runs[0].id)}/guard">Latest run</a>` : ''}</span></td></tr>` }).join('') || '<tr><td colspan="7" class="empty"><div class="cult-notice"><div><h2>No policy decisions recorded</h2><p>Check the active policy against a tool call.</p><div class="toolbar"><a class="btn" href="#/policies/simulate">Simulate a call</a><a class="btn" href="#/sources">Connect agent</a></div></div></div></td></tr>'}</tbody></table>
      <p class="small faint" style="margin-top:12px">Held calls wait in the <a href="#/approvals">Approvals inbox</a></p>`
  } else if (tab === 'rules') {
    el.innerHTML = `<div class="cols halves">
      <div class="card"><h2>Source</h2><p class="sub">Rules and intents</p>
        <textarea class="field" id="src" rows="28" spellcheck="false"${gate('policy.write')}>${esc(S.policyDraft)}</textarea>
        <details style="margin-top:12px"><summary class="small faint" style="cursor:pointer">Rule language</summary><pre class="code" style="margin-top:8px">deny | allow | warn | require approval for  tool NAME | glob | @group
  [only for role A, B | for role A | only for team T | for team T]
  [in env production] [in project NAME]
  [when FIELD matches /re/ | outside workspace | in [a, b] | &gt; n | not in allowlist L]
  [approved by role Security, Admin]  [because "reason"]
grant PRINCIPAL_ID tool NAME until YYYY-MM-DD because "reason"
limit tool_calls | tokens | cost | errors per turn | thread to N [for tool X]
mode enforce | mode monitor        allowlist NAME [host, host]

fields  args args.command args.path args.url args.&lt;key&gt;
        principal.role principal.team principal.id env project
groups  @shell @write @read @network @delegate @mcp</pre></details></div>
      <div class="card"><h2 id="ir-name">Compiled</h2><div id="ir"></div></div></div>`
    const show = async () => { let html; try { const ir = await api('POST', '/api/policy/compile', { source: S.policyDraft }); if ($('#ir-name')) $('#ir-name').textContent = `Compiled “${ir.name}”`; html = compiledHtml(ir) } catch (e) { html = `<div class="cite high"><span>${esc(e.message)}</span></div>` } if ($('#ir')) $('#ir').innerHTML = html }
    let t = null
    $('#src').oninput = (e) => { S.policyDraft = e.target.value; clearTimeout(t); t = setTimeout(show, 300) }
    show()
  } else if (tab === 'access') {
    const env = S.matrixEnv ?? 'production'
    const m = await api('POST', '/api/policy/matrix', { env, source: S.policyDraft })
    const cellHtml = (c) => {
      const [l, cls] = { allow: ['Allowed', 'ok'], require_approval: ['Approval', 'warn'], deny: ['Denied', 'err'], warn: ['Warned', 'warn'] }[c.decision]
      const tip = [...c.reasons, ...c.conditional.map((x) => `Depends on arguments: ${x.id} ${x.effect} · ${x.reason}`)].join('\n')
      return `<td class="mcell ${cls}" title="${esc(tip)}"><span>${l}</span>${c.conditional.length ? `<span class="cond-mark" aria-label="Has argument-dependent rules">+${c.conditional.length}</span>` : ''}</td>`
    }
    el.innerHTML = `<div class="card"><div class="row"><h2 style="margin:0">Who can call what</h2><span class="spacer"></span><div class="seg">${['production', 'staging'].map((e) => `<button data-menv="${e}" class="${env === e ? 'on' : ''}">${e === 'production' ? 'Production' : 'Staging'}</button>`).join('')}</div></div>
      <p class="sub">Computed from the ${S.policyDraft === null ? 'active' : 'current draft'} policy for each employee role, before looking at arguments. A +n marks rules that depend on the call's arguments, such as refund amounts. Hover a cell for the rules</p>
      <div style="overflow-x:auto"><table class="t matrix-t"><thead><tr><th>Tool</th>${m.roles.map((r) => `<th class="c">${esc(r.role)}<div class="faint small">${esc(r.team)}</div></th>`).join('')}</tr></thead><tbody>
        ${m.tools.map((t) => `<tr><td class="mono">${esc(t)}</td>${m.roles.map((r) => cellHtml(m.cells[t][r.role])).join('')}</tr>`).join('')}</tbody></table></div>
      ${m.global.length ? `<div class="intent-h">Rules for every tool</div>${m.global.map((g) => `<div class="small" style="padding:4px 0">${decPill(g.effect)} ${esc(g.reason)} <span class="mono faint">${esc(g.id)}</span></div>`).join('')}` : ''}</div>`
    $$('[data-menv]', el).forEach((b) => b.onclick = () => { S.matrixEnv = b.dataset.menv; renderPolicies('access') })
  } else if (tab === 'simulate') {
    const ppl = settings.principals ?? []
    const sim = (S.simCall ??= { principal: ppl[0]?.id ?? '', env: 'production', project: projects()[0] ?? '', tool: 'issue_refund', args: '{"order_id":"LK-48213","amount_usd":240,"reason":"Damaged parcel"}' })
    el.innerHTML = `<div class="cols main-side"><div class="card"><h2>Simulate a tool call</h2><p class="sub">Draft policy · dry run</p>
      <div class="form-grid">
        <label class="lbl" for="sp">Acting for</label><select class="field" id="sp">${ppl.map((p) => `<option value="${esc(p.id)}" ${sim.principal === p.id ? 'selected' : ''}>${esc(p.name)} · ${esc(p.role)} · ${esc(p.team)}</option>`).join('')}<option value="" ${!sim.principal ? 'selected' : ''}>Unknown employee</option></select>
        <label class="lbl" for="se">Environment</label><select class="field" id="se">${['production', 'staging', 'eval'].map((e) => `<option ${sim.env === e ? 'selected' : ''}>${e}</option>`).join('')}</select>
        <label class="lbl" for="sa">Agent</label><select class="field" id="sa">${projects().map((p) => `<option ${sim.project === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>
        <label class="lbl" for="st">Tool</label><input class="field mono" id="st" value="${esc(sim.tool)}">
        <label class="lbl" for="sg">Arguments</label><textarea class="field" id="sg" rows="5">${esc(sim.args)}</textarea>
      </div>
      <div class="row" style="margin-top:16px"><span class="small faint">Try: deploy as Lucas (temporary grant), bash as Rhea (contractor), issue_refund over $500 as Jordan</span><span class="spacer"></span><button class="btn primary" id="sgo">Check</button></div></div>
      <div class="card" id="sres">${emptyState('Run a check to see the decision', '', { ic: 'Scales' })}</div></div>`
    $('#sgo').onclick = async () => {
      Object.assign(sim, { principal: $('#sp').value, env: $('#se').value, project: $('#sa').value, tool: $('#st').value.trim(), args: $('#sg').value })
      let args; try { args = JSON.parse(sim.args) } catch { args = sim.args }
      const p = ppl.find((x) => x.id === sim.principal) ?? null
      // Simulate against the draft by compiling it server-side through a dry check.
      const ir = await api('POST', '/api/policy/compile', { source: S.policyDraft })
      const d = await act(() => api('POST', '/api/policy/check', { tool: sim.tool, args, principal: p, env: sim.env, project: sim.project, record: false, source: S.policyDraft }))
      if (!d) return
      $('#sres').innerHTML = `<h2>${decPill(d.wouldBe)} <span class="mono" style="font-weight:400">${esc(sim.tool)}</span></h2>
        <p class="sub">${p ? `${esc(p.name)} (${esc(p.role)}, ${esc(p.team)})` : 'Unknown employee'} · ${esc(sim.env)} · ${esc(sim.project)}${d.mode === 'monitor' ? ' · monitor mode, so it would be logged and allowed' : ''}</p>
        ${d.matched.map((x) => `<div class="rule"><span class="eff">${decPill(x.effect)}</span><div>${esc(x.reason)}${x.waived ? ' <span class="ok-text">waived by a temporary grant</span>' : ''}<div class="cond">${esc(x.id)}${x.origin ? ` · from “${esc(x.origin)}”` : ''}</div></div></div>`).join('') || '<p class="small faint">Allowed · no matching rule</p>'}
        ${d.approvers?.length ? `<p class="small" style="margin-top:12px">Approval needed from <b class="w5">${esc(d.approvers.join(' or '))}</b>. The requester cannot approve their own request</p>` : ''}
        ${d.grant ? `<p class="small ok-text" style="margin-top:8px">Temporary grant ${esc(d.grant.id)} until ${esc(d.grant.until)}: ${esc(d.grant.reason)}</p>` : ''}
        <p class="small faint" style="margin-top:12px">Checked against the current draft of “${esc(ir.name)}”</p>`
    }
  } else if (tab === 'impact') {
    el.innerHTML = '<div class="card"><div class="empty small">Replaying 14 days of recorded tool calls against the draft…</div></div>'
    const r = await act(() => api('POST', '/api/policy/impact', { source: S.policyDraft, days: 14 }))
    if (!r) return
    el.innerHTML = `<div class="stats">
      <div class="stat"><div class="l">Calls replayed</div><div class="v">${fmtN(r.calls)}</div><div class="c faint">Last ${r.days} days, all environments</div></div>
      <div class="stat"><div class="l">Would change</div><div class="v">${fmtN(r.changed)}</div><div class="c faint">${fmtPct(r.changed / Math.max(1, r.calls))} of calls</div></div>
      <div class="stat"><div class="l">Newly blocked</div><div class="v ${r.newlyDenied ? 'bad' : ''}">${fmtN(r.newlyDenied)}</div><div class="c faint">${fmtN(r.newlyApproval)} newly need approval</div></div>
      <div class="stat"><div class="l">Newly allowed</div><div class="v">${fmtN(r.newlyAllowed)}</div><div class="c faint">Were blocked or held before</div></div></div>
    <div class="cols halves" style="margin-top:16px">
      <div class="card flush"><div class="card-head"><h2>By tool</h2></div>${r.byTool.length ? `<table class="t"><thead><tr><th>Tool</th><th>Before</th><th>After</th><th class="r">Calls</th></tr></thead><tbody>${r.byTool.map((x) => `<tr><td class="mono">${esc(x.tool)}</td><td>${decPill(x.before)}</td><td>${decPill(x.after)}</td><td class="r mono">${x.count}</td></tr>`).join('')}</tbody></table>` : emptyState('The draft decides every recorded call the same way as the active policy', '', { ic: 'ShieldCheck' })}</div>
      <div class="card flush"><div class="card-head"><h2>Examples</h2></div>${r.examples.length ? `<table class="t"><tbody>${r.examples.slice(0, 20).map((x) => `<tr class="click" onclick="location.hash='#/run/${enc(x.threadId)}/trajectory?sel=${x.seq}'"><td><div class="ellip" style="max-width:280px">${esc(x.title)}</div><div class="small faint">${esc(x.principal ?? 'Unknown')} · ${esc(x.role ?? '')}</div></td><td class="mono small">${esc(x.tool)}</td><td>${decPill(x.after)}</td></tr>`).join('')}</tbody></table>` : emptyState('No examples', '', { ic: 'Tray' })}</div></div>`
  } else if (tab === 'history') {
    el.innerHTML = `<div class="card flush"><table class="t"><thead><tr><th class="r">Version</th><th>Note</th><th>Mode</th><th class="r">Rules</th><th>Activated by</th><th class="r">When</th><th></th></tr></thead><tbody>
      ${versions.map((v, k) => `<tr><td class="r mono">${v.version}</td><td>${esc(v.note || '–')}${k === 0 ? ' <span class="dpill ok">Active</span>' : ''}</td><td><span class="mpill ${v.mode}">${esc(v.mode === 'monitor' ? 'Monitor' : 'Enforce')}</span></td><td class="r mono">${v.rules}</td><td>${esc(v.by)}</td><td class="r small faint">${clock(v.ts)}</td>
        <td class="r"><button class="btn ghost" data-view="${v.version}">View</button>${k ? `<button class="btn ghost" data-roll="${v.version}"${gate('policy.write')}>Roll back</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="empty">No versions yet</td></tr>'}</tbody></table></div><div id="vsrc"></div>`
    $$('[data-view]', el).forEach((b) => b.onclick = async () => { const v = await get(`/api/policy/versions/${b.dataset.view}`); $('#vsrc').innerHTML = `<div class="card" style="margin-top:16px"><h2>Version ${v.version}</h2><p class="sub">${esc(v.note)} · ${esc(v.by)} · ${clock(v.ts)}</p><pre class="code" style="max-height:480px">${esc(v.source)}</pre></div>` })
    $$('[data-roll]', el).forEach((b) => b.onclick = async () => { if (!(await confirmAction({ title: `Roll back to version ${b.dataset.roll}?`, description: 'This creates a new version and is recorded in the audit log.', confirm: 'Roll back' }))) return; const r = await act(() => api('POST', `/api/policy/rollback/${b.dataset.roll}`), 'Rolled back'); if (r) { S.policyDraft = null; renderPolicies('history') } })
  }
}

// ------------------------------------------------------------------ audit log
export async function renderAudit() {
  const center = $('#center')
  let data
  try { data = await get('/api/audit') } catch (e) {
    center.innerHTML = `<div class="page"><div class="page-head"><div><h1>Audit log</h1></div></div><div class="card"><h2>${icon('lock')} You cannot read the audit log</h2><p class="sub" style="margin:0">${esc(e.message)}</p></div></div>`
    return
  }
  const st = (S.auditF ??= { actor: '', action: '', q: '' })
  const actors = [...new Set(data.entries.map((e) => e.actor.name))]
  const actions = [...new Set(data.entries.map((e) => e.action.split('.')[0]))]
  const list = data.entries.filter((e) => (!st.actor || e.actor.name === st.actor) && (!st.action || e.action.startsWith(st.action + '.')) && (!st.q || JSON.stringify(e).toLowerCase().includes(st.q.toLowerCase())))
  const v = data.verification
  center.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Audit log</h1></div><button class="btn" id="csv">${icon('download')}Export CSV</button></div>
    <div class="gate ${v.ok ? 'pass' : 'block'}">${icon(v.ok ? 'badge' : 'alert')}<div><b>${v.ok ? 'Chain verified' : `Chain broken at entry ${v.brokenAt}`}</b><div class="small mono">${v.entries} entries${v.head ? ` · head ${esc(v.head.slice(0, 16))}…` : ''}</div></div></div>
    <div class="toolbar"><select class="field compact" id="af-actor"><option value="">Anyone</option>${actors.map((a) => `<option ${st.actor === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select>
      <select class="field compact" id="af-action"><option value="">Any action</option>${actions.map((a) => `<option ${st.action === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select><span class="spacer"></span>
      <label class="search">${icon('search')}<input id="af-q" placeholder="Search entries" value="${esc(st.q)}"></label></div>
    <div class="card flush"><table class="t"><thead><tr><th class="r">#</th><th class="r">When</th><th>Who</th><th>Action</th><th>Target</th><th>Details</th></tr></thead><tbody>
      ${list.map((e) => `<tr><td class="r mono small faint">${e.seq}</td><td class="r small faint" style="white-space:nowrap">${clock(e.ts)}</td><td><span class="row" style="gap:8px">${avatar(e.actor.name, 'xs')}<span class="small">${esc(e.actor.name)} <span class="faint">· ${esc(e.actor.role)}</span></span></span></td>
        <td class="mono small">${esc(e.action)}</td><td class="mono small ellip" style="max-width:200px">${esc(e.target)}</td><td class="small faint ellip" style="max-width:320px" title="${esc(JSON.stringify(e.details))}">${esc(Object.entries(e.details ?? {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · '))}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">No entries match</td></tr>'}
    </tbody></table></div></div>`
  $('#af-actor').onchange = (e) => { st.actor = e.target.value; renderAudit() }
  $('#af-action').onchange = (e) => { st.action = e.target.value; renderAudit() }
  const q = $('#af-q'); q.oninput = () => { st.q = q.value; renderAudit().then(() => { const n = $('#af-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length) }) }
  $('#csv').onclick = () => {
    const rows = [['seq', 'time', 'actor', 'role', 'action', 'target', 'details', 'hash'], ...list.map((e) => [e.seq, new Date(e.ts).toISOString(), e.actor.name, e.actor.role, e.action, e.target, JSON.stringify(e.details), e.hash])]
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'audit-log.csv'; a.click(); URL.revokeObjectURL(a.href)
  }
}
