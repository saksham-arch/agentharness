import { confirmAction } from './lib.js'
import { tuff } from './lib.js'
import { downloadJson } from './workflow-utils.js'
import { evidencePanel, bindEvidencePanels } from './evidence-panels.js'
import { ImportQueue, uploadFile } from './import-queue.js'
import { bindHaloDropzone, haloProgress } from './cult-upload.js'
// Settings: sources and integrations, workspace, members and roles, employees,
// API keys, data handling, budgets and SLOs.
import { $, $$, esc, enc, fmtMs, fmtUsd0, fmtPct, agoLong, clock, icon, avatar, api, get, act, toast, S, gate, can, loadFleet, hooks, harnessName } from './lib.js'

const uploads = new ImportQueue({
  upload: (item, progress) => uploadFile(item, { hosted: !!S.fleet?.hosted, api, onProgress: progress }),
  onChange: () => renderUploadQueue(),
  onBatch: async () => { await loadFleet(); hooks.renderSide() },
})
addEventListener('beforeunload', e => { if (uploads.running) { e.preventDefault(); e.returnValue = '' } })
let queuePage = 0
function renderUploadQueue() {
  const el = $('#upload-queue'); if (!el) return
  const q = uploads.snapshot(), done = q.counts.imported + q.counts.skipped + q.counts.failed
  const receiptKey='aho-import-receipt:'+String(S.fleet?.workspaceId??'local')
  const receipt={exportedAt:new Date().toISOString(),counts:q.counts,files:q.items.map(i=>({path:i.path,bytes:i.file.size,status:i.state,message:i.message,threadId:i.threadId??null}))}
  if(q.total&&!q.running&&!q.counts.queued){try{localStorage.setItem(receiptKey,JSON.stringify(receipt))}catch{}}
  if(!q.total){
    let last;try{last=JSON.parse(localStorage.getItem(receiptKey)||'null')}catch{}
    if(last?.files?.length){el.innerHTML=`<details class="workflow-disclosure"><summary>Last import · ${last.counts.imported||0} imported · ${last.counts.skipped||0} skipped · ${last.counts.failed||0} failed</summary><div><button class="btn" id="last-import-receipt">Export receipt</button><a class="btn" href="#/runs?imported=1">View imported runs</a><p class="small faint">${esc(last.exportedAt)}</p></div></details>`;$('#last-import-receipt').onclick=()=>downloadJson('import-receipt.json',last);return}
  }

  const visible=q.items.slice(queuePage*50,(queuePage+1)*50)
  const state=q.running ? q.paused ? 'Pausing after this file' : q.cancelled ? 'Stopping after this file' : 'Importing' : q.paused ? 'Paused' : q.cancelled ? 'Stopped' : q.counts.queued ? 'Ready' : 'Finished'
  const fileSize=bytes=>bytes<1024?`${bytes} B`:bytes<1048576?`${(bytes/1024).toFixed(1)} KB`:`${(bytes/1048576).toFixed(1)} MB`
  el.classList.toggle('cult-queue',!!q.total)
  el.innerHTML = q.total ? `<div class="toolbar"><b>${state}</b>${q.counts.imported ? '<a class="btn" href="#/runs?imported=1">View imported runs</a>' : ''}<span>${done} / ${q.total} files</span><span>${q.counts.imported} imported · ${q.counts.skipped} skipped · ${q.counts.failed} failed</span><button class="btn" data-queue="start" ${q.running || !q.counts.queued ? 'disabled' : ''}>${done ? 'Resume' : 'Start'}</button><button class="btn" data-queue="pause" ${!q.running || q.paused ? 'disabled' : ''}>Pause</button><button class="btn" data-queue="cancel" ${!q.running ? 'disabled' : ''}>Stop</button><button class="btn" data-queue="retry" ${q.running || !q.counts.failed ? 'disabled' : ''}>Retry failed</button><button class="btn" data-queue="receipt">Export receipt</button><button class="btn ghost" data-queue="clear" ${q.running ? 'disabled' : ''}>Clear</button></div>
    ${haloProgress(done+(q.items.find(i=>i.id===q.active)?.progress??0),q.total,'Files processed',q.counts.failed>0)}
    <div class="upload-table"><table class="t dense"><thead><tr><th>File</th><th>Status</th><th>Result</th></tr></thead><tbody>${visible.map(i=>`<tr><td><div class="cult-file"><span class="cult-file-badge" aria-hidden="true">${esc(i.file.name.replace(/\.(gz|zstd|zst)$/i,'').split('.').at(-1).slice(0,5).toUpperCase())}</span><span class="cult-file-details"><span class="upload-path" title="${esc(i.path)}">${esc(i.path)}</span><small>${fileSize(i.file.size)}</small></span></div></td><td><span class="cult-upload-status" data-state="${esc(i.state)}">${i.state==='uploading'?'Uploading':esc(i.state)}</span>${i.state==='uploading'?`<div class="cult-file-progress">${haloProgress(i.progress,1,'File upload')}</div>`:''}</td><td>${i.threadId?`<a href="#/run/${enc(i.threadId)}">${esc(i.message)}</a>`:esc(i.message)}</td></tr>`).join('')}</tbody></table></div>${q.total>50?`<div class="toolbar"><button class="btn" data-queue="prev" ${queuePage===0?'disabled':''}>Previous</button><span>${queuePage*50+1}–${Math.min((queuePage+1)*50,q.total)} / ${q.total}</span><button class="btn" data-queue="next" ${(queuePage+1)*50>=q.total?'disabled':''}>Next</button></div>`:''}` : ''
  el.onclick = e => { const action=e.target.closest('[data-queue]')?.dataset.queue;if(!action)return;if(action==='receipt'){downloadJson('import-receipt.json',{exportedAt:new Date().toISOString(),counts:q.counts,files:q.items.map(i=>({path:i.path,bytes:i.file.size,status:i.state,message:i.message,threadId:i.threadId??null}))});return}if(action==='prev'||action==='next'){queuePage=Math.max(0,queuePage+(action==='next'?1:-1));renderUploadQueue()}else{if(action==='clear')queuePage=0;uploads[action]()} }
  const disabled=q.running || !can('settings.write') || S.fleet?.mode==='demo'
  for(const id of ['upload-import','choose-folder','upload-file','upload-folder','upload-dropzone']){const input=$('#'+id);if(input)input.disabled=disabled}
  const summary=$('#imp-res');if(summary && q.total && !q.running)summary.textContent=`Imported ${q.counts.imported} run${q.counts.imported===1?'':'s'}${q.counts.failed?` · ${q.counts.failed} failed`:''}`
}
// ------------------------------------------------------------------ sources
export async function renderSources() {
  const center = $('#center')
  const settings = await get('/api/settings')
  const demo = S.fleet?.mode === 'demo'
  const base = location.origin
  const SNIPS = {
    sdk: ['JavaScript SDK', `import { Aho, PolicyDenied } from './sdk/js/aho-sdk.mjs'
const aho = new Aho({ url: '${base}' })
const run = await aho.thread({
  title: 'Refund for damaged parcel', harness: 'custom-loop',
  meta: { project: 'support-agent', env: 'production', version: 'v2.3.1',
          principal: { id: 'p_jordan', name: 'Jordan Ellis', role: 'Support Agent', team: 'Support' } },
})
// Policy check (as Jordan), approval wait, idempotency and tracing in one call
const refund = await run.tool('issue_refund', { order_id, amount_usd: 128.5 },
  () => payments.refund(order_id, 128.5), { idempotencyKey: \`refund-\${order_id}\` })
await run.end('completed')`],
    py: ['Python SDK', `from aho_sdk import Aho
aho = Aho("${base}")
run = aho.thread(title="Backfill orders_daily", harness="langgraph",
                 meta={"project": "data-pipeline-agent", "env": "production",
                       "principal": {"id": "p_lena", "role": "Data Engineer", "team": "Data"}})
with run.turn("Backfill orders_daily for yesterday"):
    rows = run.tool("sql_query", {"sql": "SELECT count(*) FROM raw.orders"}, lambda: wh.query(...))
run.end("completed")`],
    otel: ['OpenTelemetry', `# Any OTLP/HTTP JSON exporter using the gen_ai.* semantic conventions
OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=${base}/v1/traces
OTEL_EXPORTER_OTLP_HEADERS="authorization=Bearer aho_…"`],
    wrap: ['Wrap a CLI', `# Record any agent CLI. Output lines become events; JSON lines with "kind" are structured
aho wrap --title "codex fix" -- codex exec "fix the failing test"`],
    hook: ['Pre-tool hook', `// Claude Code or Codex: every tool call is recorded and checked against policy first
{ "hooks": { "PreToolUse": [{ "matcher": "*", "hooks": [
  { "type": "command", "command": "node /opt/aho/bin/aho.mjs hook" } ] }] } }`],
    http: ['HTTP', `curl -X POST ${base}/api/ingest -H 'authorization: Bearer aho_…' -H 'content-type: application/json' -d '{
  "thread": { "id": "run-42", "title": "Nightly eval", "harness": "my-agent",
              "meta": { "project": "my-agent", "env": "eval", "suite": "nightly", "task": "T-7", "outcome": "pass" } },
  "events": [ { "kind": "tool.call", "name": "bash", "callId": "c1", "data": { "arguments": { "command": "pytest" } } },
              { "kind": "tool.result", "callId": "c1", "durationMs": 3100 } ] }'`],
  }
  const cur = S.snip ?? 'sdk'
  const src = (key, ic, name, path) => `<div class="src"><span class="ic">${icon(ic)}</span><div style="min-width:0"><div class="w5">${name}</div><div class="p ellip">${path}</div></div><span class="c">${(S.fleet?.threads ?? []).filter((t) => t.source === key).length} runs</span><button class="btn" data-imp="${key}" ${demo ? 'disabled title="Importing local transcripts is turned off in the demo workspace"' : gate('settings.write')}>Import</button></div>`
  // The admin's first question: is everything that should be reporting actually reporting, and through which
  // enforcement point? A quiet dashboard is only good news if the data is still arriving.
  const threads = S.fleet?.threads ?? []
  const POINT = { sdk: ['SDK', 'In-process: policy checked before every tool runs'], gateway: ['MCP gateway', 'Sees only calls routed through it'], hook: ['Pre-tool hook', 'Checked by the harness before each tool'], otlp: ['OpenTelemetry', 'Observed after the fact, not enforced'], import: ['Import', 'Historical, not enforced'], cli: ['CLI', 'Recorded by hand'] }
  const reporting = [...new Set(threads.map((t) => `${t.project}|${t.harness}|${t.source}`))].map((k) => { const [p, h, src] = k.split('|'); const r = threads.filter((t) => t.project === p && t.harness === h && t.source === src); const last = Math.max(...r.map((t) => t.updatedAt ?? t.createdAt)); return { p, h, src, n: r.length, last, day: r.filter((t) => t.createdAt > Date.now() - 86400e3).length } }).sort((a, b) => a.last - b.last)
  const stale = reporting.filter((x) => Date.now() - x.last > 6 * 3600e3)
  center.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Sources</h1></div></div>
    <p class="brief" style="margin-top:0">${reporting.length} agent and harness pairs are reporting${stale.length ? `<span class="sep">·</span><span class="warn-text">${stale.length} quiet for more than 6 hours</span>` : '<span class="sep">·</span>all sent events in the last 6 hours'}</p>
    <table class="t dense" style="margin-bottom:32px;border-top:1px solid var(--line-1)"><thead><tr><th>Agent</th><th>Harness</th><th>Enforcement point</th><th class="r">Runs, last 24 h</th><th class="r">Stored runs</th><th class="r">Last event</th></tr></thead><tbody>
      ${reporting.map((x) => `<tr><td class="w5">${esc(x.p)}</td><td>${esc(harnessName(x.h))}</td><td><span>${esc(POINT[x.src]?.[0] ?? x.src)}</span> <span class="small faint">${esc(POINT[x.src]?.[1] ?? '')}</span></td><td class="r mono">${x.day}</td><td class="r mono">${x.n}</td><td class="r small ${Date.now() - x.last > 6 * 3600e3 ? 'warn-text' : 'faint'}">${agoLong(x.last)}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Nothing has reported yet. Connect a harness below</td></tr>'}</tbody></table>
    <div class="card"><h2>Connect SDK</h2><p class="sub">Send <span class="mono">meta.project</span>, <span class="mono">env</span>, <span class="mono">version</span> and <span class="mono">principal</span> with each run so dashboards, SLOs and identity-aware policy work</p>
      <div class="seg code-tabs">${Object.entries(SNIPS).map(([k, [l]]) => `<button data-snip="${k}" class="${k === cur ? 'on' : ''}">${l}</button>`).join('')}</div>
      ${evidencePanel(SNIPS[cur][1],{label:SNIPS[cur][0]})}
      <p class="small faint" style="margin:12px 0 0">${S.fleet?.hosted || settings.enforceKeys ? 'Ingest requires a workspace API key.' : 'Ingest is open on this server. Turn on key enforcement in Settings before exposing it.'} Create keys under Settings → API keys</p></div>
    <div class="card" style="margin-top:16px"><h2>Import transcripts</h2><p class="sub">Auto-detect also accepts AgentsView session JSON, AgentSight v1 snapshots and Opik optimization results. Captures may include private content. Review the file and redaction settings before uploading.</p><div class="toolbar"><a class="btn sm" href="#/archive">Search sessions</a><a class="btn sm" href="#/profile">System profiler</a><a class="btn sm" href="#/studio">Experiments</a></div><p class="sub">${demo ? 'Demo data only' : 'Re-import replaces events; notes and tags are kept'}</p>
      ${src('dsh', 'layers', 'DeepSeek Harness', '~/.dsh/sessions')}${src('claude-code', 'terminal', 'Claude Code', '~/.claude/projects')}${src('codex', 'code', 'Codex', '~/.codex/sessions')}${src('antigravity', 'code', 'Antigravity', '~/.gemini/antigravity*/brain — plaintext JSONL')}
      <div class="cult-upload">
        <button type="button" class="cult-dropzone" id="upload-dropzone" aria-label="Choose transcript files or drop files and folders" aria-describedby="upload-format" ${demo?'disabled':gate('settings.write')}><span class="cult-dropzone-icon" aria-hidden="true">${icon('upload')}</span><span class="cult-dropzone-copy"><strong id="upload-drop-label">Drop transcripts or a folder</strong><small id="upload-format">JSON / JSONL / gzip / Zstandard · 64 MB per file${S.fleet?.hosted?' · 128 MB workspace':''}</small></span></button>
        <div class="cult-upload-controls"><select class="field compact" id="upload-source" aria-label="Transcript source"><option value="auto">Auto-detect</option>${['claude-code','codex','dsh','antigravity','generic'].map(x=>`<option value="${x}">${esc(harnessName(x))}</option>`).join('')}</select><button class="btn" id="upload-import" ${demo?'disabled':gate('settings.write')}>Choose files</button><button class="btn" id="choose-folder" ${demo?'disabled':gate('settings.write')}>Choose folder</button><span class="small faint">Subfolders included · batches of 10</span></div>
        <input id="upload-file" type="file" multiple hidden accept=".jsonl,.json,.gz,.zstd,.zst" aria-label="Transcript file"><input id="upload-folder" type="file" webkitdirectory directory multiple hidden aria-label="Transcript folder"><div id="upload-error" class="cult-upload-error" role="status"></div>
      </div><div id="upload-queue" aria-live="polite"></div>
      <div id="imp-res" class="small faint" style="margin-top:8px"></div></div>
    <div class="card" style="margin-top:16px"><h2>Integrations</h2><p class="sub">Disconnected · delivery disabled</p>
      <div class="integrations">${settings.integrations.map((i) => `<div class="intg"><div class="row"><span class="w5">${esc(i.name)}</span><span class="spacer"></span><span class="ipill resolved">Not connected</span></div><div class="small faint">${esc(i.category)}</div><div class="small" style="margin-top:6px">${esc(i.desc)}</div><button class="btn" style="margin-top:12px" disabled title="Available in a production deployment">Connect</button></div>`).join('')}</div></div>
  </div>`
  bindEvidencePanels(center)
  const cards=[...center.querySelectorAll('.page > .card')]; if(cards.length>=2)cards[0].before(cards[1])
  $$('[data-snip]', center).forEach((b) => b.onclick = () => { S.snip = b.dataset.snip; renderSources() })
  const oldCopy=$('#copy-snip'); if(oldCopy)oldCopy.onclick = async () => { await navigator.clipboard.writeText($('#snip').textContent); toast('Copied') }
  const addFiles=files=>{const error=$('#upload-error');if(error)error.textContent='';uploads.add(files,$('#upload-source').value);renderUploadQueue();uploads.start()}
  $('#upload-import').onclick=()=>$('#upload-file').click()
  $('#upload-file').onchange=e=>{addFiles(e.target.files);e.target.value=''}
  $('#choose-folder').onclick=()=>$('#upload-folder').click()
  $('#upload-folder').onchange=e=>{addFiles(e.target.files);e.target.value=''}
  bindHaloDropzone($('#upload-dropzone'),{
    chooseFiles:()=>$('#upload-file').click(),onFiles:addFiles,
    disabled:()=>uploads.running||!can('settings.write')||S.fleet?.mode==='demo',
    onError:message=>{const error=$('#upload-error');if(error)error.textContent=message},
    onScan:scanning=>{const label=$('#upload-drop-label');if(label)label.textContent=scanning?'Reading folder…':'Drop transcripts or a folder'},
  })
  renderUploadQueue()
  if (S.fleet?.hosted) $$('[data-imp]', center).forEach(b => { b.textContent = 'Choose files'; b.title = 'Upload this transcript format' })
  $$('[data-imp]', center).forEach((b) => b.onclick = async () => {
    if(S.fleet?.hosted){$('#upload-source').value=b.dataset.imp;$('#upload-file').click();return}
    b.disabled = true; b.textContent = 'Importing'
    const r = await act(() => api('POST', '/api/import', { source: b.dataset.imp, limit: 10000 }))
    if (r) { $('#imp-res').textContent = `Imported ${r.imported} run${r.imported === 1 ? '' : 's'}${r.errors.length ? `, ${r.errors.length} could not be read` : ''}`; await loadFleet(); hooks.renderSide() }
    b.disabled = false; b.textContent = 'Import'
  })
}

// ------------------------------------------------------------------ settings
const STABS = [['workspace', 'Workspace'], ['members', 'Members and roles'], ['employees', 'Employees'], ['keys', 'API keys'], ['data', 'Data handling'], ['targets', 'Budgets and SLOs']]
export async function renderSettings(tab = 'workspace') {
  const center = $('#center')
  const s = await get('/api/settings')
  const w = can('settings.write')
  center.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Settings</h1><p>${esc(s.workspace.name)} · ${esc(s.workspace.deployment)}</p></div></div>
    <nav class="tabs-line uim-category-nav uim fill-panel stroke-lit" style="margin-bottom:16px">${STABS.map(([k, l]) => `<a href="#/settings/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav><div id="stab"></div></div>`
  const el = $('#stab')
  const save = (patch, ok) => act(() => api('PATCH', '/api/settings', patch), ok).then(async (r) => { if (r) { await loadFleet(); renderSettings(tab) } })
  if (tab === 'workspace') {
    el.innerHTML = `<div class="cols halves"><div class="card"><h2>Workspace</h2><div class="form-grid" style="margin-top:12px">
        <label class="lbl" for="ws-name">Name</label><input class="field" id="ws-name" value="${esc(s.workspace.name)}" ${w ? '' : 'disabled'}>
        <span class="lbl">Deployment</span><span>${esc(s.workspace.deployment)}</span>
        <span class="lbl">Region</span><span class="mono">${esc(s.workspace.region)}</span>
        <span class="lbl">Plan</span><span>${esc(s.workspace.plan)}</span></div>
      <div class="row" style="margin-top:16px"><span class="spacer"></span><button class="btn primary" id="ws-save"${gate('settings.write')}>Save</button></div></div>
      <div class="card"><h2>Where data lives</h2><p class="sub">Workspace storage</p>
        <div class="kv"><span>Events</span><span class="mono">events/*.jsonl</span><span>Audit log</span><span class="mono">audit.jsonl (hash-chained)</span><span>Policy history</span><span class="mono">policy-history.jsonl</span><span>Approvals</span><span class="mono">approvals.json</span><span>Settings</span><span class="mono">settings.json</span></div></div></div>`
    $('#ws-save').onclick = () => save({ workspace: { name: $('#ws-name').value } }, 'Saved')
  } else if (tab === 'members') {
    const perms = Object.keys(s.permissions)
    el.innerHTML = `<div class="card flush"><div class="card-head"><h2>Members</h2><span class="small faint">People who use this console. SSO and SCIM provisioning need an identity provider integration</span></div>
      <table class="t"><thead><tr><th>Member</th><th>Team</th><th>Role</th></tr></thead><tbody>${s.members.map((m) => `<tr><td><span class="row" style="gap:10px">${avatar(m.name, 'sm')}<span><span class="w5">${esc(m.name)}</span><div class="small faint">${esc(m.email)}</div></span></span></td><td class="small">${esc(m.team)}</td>
        <td><select class="field compact" data-member="${esc(m.id)}" ${w ? '' : 'disabled'}>${Object.keys(s.roles).map((r) => `<option ${m.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table></div>
      <div class="card flush" style="margin-top:16px"><div class="card-head"><h2>What each role can do</h2></div><div style="overflow-x:auto"><table class="t matrix-t"><thead><tr><th>Role</th>${perms.map((p) => `<th class="c small">${esc(p)}</th>`).join('')}</tr></thead><tbody>
        ${Object.entries(s.roles).map(([r, desc]) => `<tr><td><div class="w5">${r}</div><div class="small faint">${esc(desc)}</div></td>${perms.map((p) => `<td class="c">${s.permissions[p].includes(r) ? icon('check') : '<span class="faint">–</span>'}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>`
    $$('[data-member]', el).forEach((sel) => sel.onchange = () => act(() => api('PATCH', `/api/members/${enc(sel.dataset.member)}`, { role: sel.value }), 'Role changed and recorded in the audit log').then(async (r) => { await loadFleet(); hooks.renderSide(); renderSettings('members'); void r }))
  } else if (tab === 'employees') {
    el.innerHTML = `<div class="card flush"><div class="card-head"><h2>Employees agents act for</h2><span class="small faint">Policy principals. In production these sync from your identity provider</span></div>
      <table class="t"><thead><tr><th>Employee</th><th>Principal id</th><th>Role</th><th>Team</th><th class="r">Runs</th></tr></thead><tbody>${(s.principals ?? []).map((p) => `<tr><td><span class="row" style="gap:10px">${avatar(p.name, 'sm')}<span class="w5">${esc(p.name)}</span></span></td><td class="mono small">${esc(p.id)}</td><td>${esc(p.role)}</td><td>${esc(p.team)}</td><td class="r mono">${(S.fleet?.threads ?? []).filter((t) => t.principal?.id === p.id).length}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No employees yet. They appear when runs send meta.principal</td></tr>'}</tbody></table></div>
      <p class="small faint" style="margin-top:12px">Use roles and teams in policy rules, for example <span class="mono">allow tool issue_refund only for role Support Agent, Support Lead</span>. See Policies → Access matrix for the result</p>`
  } else if (tab === 'keys') {
    el.innerHTML = `<div class="card"><div class="row"><h2 style="margin:0">API keys</h2><span class="spacer"></span><input class="field compact" id="key-name" placeholder="Key name, for example ci-ingest" style="width:240px"${gate('keys.manage')}><button class="btn primary" id="key-new"${gate('keys.manage')}>Create key</button></div>
      <p class="sub">Harnesses send keys as <span class="mono">Authorization: Bearer aho_…</span>. The full key is shown once; only a hash is stored</p><div id="key-secret"></div>
      <table class="t"><thead><tr><th>Name</th><th>Key</th><th>Scopes</th><th>Created</th><th>Last used</th><th></th></tr></thead><tbody>${s.keys.map((k) => `<tr><td class="w5">${esc(k.name)}</td><td class="mono small">${esc(k.prefix)}…</td><td class="small">${esc(k.scopes.join(', '))}</td><td class="small faint">${esc(k.createdBy)} · ${agoLong(k.createdAt)}</td><td class="small faint">${k.lastUsedAt ? agoLong(k.lastUsedAt) : 'Never'}</td><td class="r">${k.revokedAt ? '<span class="faint small">Revoked</span>' : `<button class="btn ghost danger" data-revoke="${esc(k.id)}"${gate('keys.manage')}>Revoke</button>`}</td></tr>`).join('') || '<tr><td colspan="6" class="empty small">No keys yet</td></tr>'}</tbody></table>
      <div class="checkrow">${tuff('Switch', { label: 'Require a key for ingest, policy checks and checkpoints', description: S.fleet?.mode === 'demo' ? 'Not enforced in the demo workspace' : 'Requests without a valid key are refused', defaultChecked: !!s.enforceKeys, disabled: !w, onCheckedChange: (on) => save({ enforceKeys: on }, on ? 'Ingest now requires a key' : 'Ingest no longer requires a key') })}</div></div>`
    $('#key-new').onclick = async () => { const k = await act(() => api('POST', '/api/keys', { name: $('#key-name').value || 'Untitled key' })); if (k) { await renderSettings('keys'); $('#key-secret').innerHTML = `<div class="cite low" style="margin-bottom:12px">${icon('key')}<span>Copy this key now. It will not be shown again: <span class="mono">${esc(k.secret)}</span></span></div>` } }
    $$('[data-revoke]', el).forEach((b) => b.onclick = async () => { if (await confirmAction({ title: 'Revoke this key?', description: 'Harnesses using it will stop sending runs.', confirm: 'Revoke key', danger: true })) act(() => api('DELETE', `/api/keys/${enc(b.dataset.revoke)}`), 'Key revoked').then(() => renderSettings('keys')) })
  } else if (tab === 'data') {
    const r = s.redaction, ret = s.retention
    const red = { atIngest: !!r.atIngest, secrets: !!r.secrets, emails: !!r.emails }
    const keep = Object.fromEntries(['production', 'staging', 'eval'].map((e) => [e, ret[e] ?? ret.default]))
    el.innerHTML = `<div class="cols halves"><div class="card"><h2>Redaction at ingest</h2><p class="sub">Scan, then redact before storage</p>
        <div class="tuff-stack">${[['atIngest', 'Redact before storing', 'Matches are replaced before anything is written to disk'], ['secrets', 'Secrets and credentials', 'API keys, tokens, private keys'], ['emails', 'Email addresses', 'In messages, arguments and tool results']].map(([k, label, description]) => tuff('Switch', { label, description, defaultChecked: !!r[k], disabled: !w, onCheckedChange: (on) => { red[k] = on; save({ redaction: { ...red } }, 'Redaction updated') } })).join('')}</div></div>
      <div class="card"><h2>Retention</h2><p class="sub">Event retention / days · aggregates retained</p>
        <div class="tuff-stack">${['production', 'staging', 'eval'].map((e) => tuff('Slider', { label: `${e[0].toUpperCase() + e.slice(1)} · days`, defaultValue: ret[e] ?? ret.default, min: 7, max: 730, step: 1, disabled: !w, marks: [{ value: 30, label: '30' }, { value: 90, label: '90' }, { value: 365, label: '1 year' }, { value: 730, label: '2 years' }], format: (v) => `${v} days`, onValueChange: (v) => { keep[e] = v } })).join('')}</div>
        <div class="row" style="margin-top:16px"><span class="small faint">Archiving to S3 past retention needs the S3 integration</span><span class="spacer"></span><button class="btn primary" id="ret-save"${gate('settings.write')}>Save</button></div></div></div>`
    $('#ret-save').onclick = () => save({ retention: { ...keep } }, 'Retention saved')
  } else if (tab === 'targets') {
    const ps = [...new Set([...Object.keys(s.budgets), ...Object.keys(s.slos)])]
    el.innerHTML = `<div class="card flush"><div class="card-head"><h2>Budgets and service levels</h2><span class="small faint">Used by Optimize, the Overview SLO table and the spend and latency alert rules</span></div>
      <table class="t"><thead><tr><th>Agent</th><th>Monthly budget</th><th>Success target</th><th>p95 duration target</th><th>Cost per success target</th></tr></thead><tbody>
      ${ps.map((p) => `<tr data-p="${esc(p)}"><td class="w5">${esc(p)}</td><td><div class="row"><span class="faint">$</span><input class="field compact" type="number" data-k="budget" value="${s.budgets[p]?.monthlyUsd ?? ''}" style="width:96px" ${w ? '' : 'disabled'}></div></td>
        <td><div class="row"><input class="field compact" type="number" step="0.5" data-k="success" value="${s.slos[p] ? (s.slos[p].success * 100).toFixed(1) : ''}" style="width:80px" ${w ? '' : 'disabled'}><span class="faint">%</span></div></td>
        <td><div class="row"><input class="field compact" type="number" data-k="p95" value="${s.slos[p] ? Math.round(s.slos[p].p95Ms / 1000) : ''}" style="width:96px" ${w ? '' : 'disabled'}><span class="faint">s</span></div></td>
        <td><div class="row"><span class="faint">$</span><input class="field compact" type="number" step="0.001" data-k="cps" value="${s.slos[p]?.costPerSuccess ?? ''}" style="width:96px" ${w ? '' : 'disabled'}></div></td></tr>`).join('') || '<tr><td colspan="5" class="empty">No agents yet</td></tr>'}</tbody></table>
      <div class="row" style="padding:12px 16px"><span class="spacer"></span><button class="btn primary" id="t-save"${gate('settings.write')}>Save targets</button></div></div>`
    $('#t-save').onclick = () => {
      const budgets = {}, slos = {}
      for (const tr of $$('tr[data-p]', el)) {
        const p = tr.dataset.p, v = (k) => Number($(`[data-k="${k}"]`, tr).value)
        budgets[p] = { ...(s.budgets[p] ?? {}), monthlyUsd: v('budget') }
        slos[p] = { success: v('success') / 100, p95Ms: v('p95') * 1000, costPerSuccess: v('cps') }
      }
      save({ budgets, slos }, 'Targets saved')
    }
  }
}
