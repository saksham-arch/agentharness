import { emptyState } from './lib.js'
import './run-tab-motion.js'
import './inspector-resize.js'
import './workbench.js'
import { authenticate } from './auth.js'
// Harness Observatory — app shell: sidebar, router, live updates.
// Monitor (Overview, Runs, Incidents) → Improve (Evals, Optimize, Tools) → Govern (Approvals, Policies, Audit) → Settings.
import { $, $$, esc, enc, icon, avatar, statusDot, get, S, loadFleet, hooks, parseRoute, setDetails, dispose3d, currentTheme, isTyping, toast, sweepCharts } from './lib.js'
import { rank } from './search.js'
import { tuff } from './lib.js'

// Page modules load when a page is first opened, not at boot. After the first page paints, the rest are
// fetched in idle time, and hovering a nav link fetches that page early, so later navigation is instant.
const PAGE_MODULES = { engineering: () => import("./engineering.js"), archive:()=>import("./archive.js"), run: () => import('./run.js'), monitor: () => import('./monitor.js'), home: () => import('./home.js'), improve: () => import('./improve.js'), govern: () => import('./govern.js'), chain: () => import('./chain.js'), admin: () => import('./admin.js'), workshop: () => import('./workshop.js'), review: () => import('./review.js'), charts: () => import('./page-charts.js') }
const loaded = {}
const mod = (k) => (loaded[k] instanceof Promise ? loaded[k] : loaded[k] ? Promise.resolve(loaded[k]) : (loaded[k] = PAGE_MODULES[k]().then((m) => (loaded[k] = m))))
const now = (k) => (loaded[k] && !(loaded[k] instanceof Promise) ? loaded[k] : null)
const MODULE_FOR = { engineering: 'engineering', archive:'archive',profile:'archive',studio:'archive', overview: 'home', runs: 'monitor', incidents: 'monitor', evals: 'improve', compare: 'improve', optimize: 'improve', tools: 'workshop', review: 'review', chain: 'chain', approvals: 'govern', policies: 'govern', policy: 'govern', audit: 'govern', sources: 'admin', connect: 'admin', settings: 'admin', run: 'run' }
const prefetchAll = () => (window.requestIdleCallback ?? ((f) => setTimeout(f, 300)))(() => Object.keys(PAGE_MODULES).forEach((k) => mod(k).catch(() => {})))
addEventListener('pointerover', (e) => { const a = e.target.closest?.('.nav a[href^="#/"], .recent a'); if (!a) return; const page = a.getAttribute('href').slice(2).split(/[/?]/)[0] || 'overview'; const k = MODULE_FOR[page]; if (k) mod(k).catch(() => {}) }, { passive: true })

const NAV = [
  ['Engineering', [['engineering', '#/engineering/directory', 'code', 'Workbench']]],
  ['Monitor', [['overview', '#/', 'overview', 'Overview'], ['runs', '#/runs', 'runs', 'Runs'], ['archive','#/archive','search','Sessions'], ['profile','#/profile','optimize','Profiler'], ['incidents', '#/incidents', 'incidents', 'Incidents']]],
  ['Improve', [['evals', '#/evals', 'evals', 'Evals and releases'], ['chain', '#/chain', 'branch', 'Agent chain'], ['optimize', '#/optimize', 'optimize', 'Optimize'], ['studio','#/studio','evals','Experiments'], ['tools', '#/tools', 'tools', 'Tools and skills'], ['review', '#/review', 'audit', 'Work review']]],
  ['Govern', [['approvals', '#/approvals', 'approvals', 'Approvals'], ['policies', '#/policies', 'policy', 'Policies'], ['audit', '#/audit', 'audit', 'Audit log']]],
  ['Workspace', [['sources', '#/sources', 'sources', 'Sources'], ['settings', '#/settings', 'settings', 'Settings']]],
]

async function refreshCounts() {
  const [inc, ap] = await Promise.all([get('/api/incidents'), get('/api/approvals?status=pending')])
  S.counts = { incidents: inc.filter((i) => i.status === 'open').length, incidentsAck: inc.filter((i) => i.status === 'acknowledged').length, approvals: ap.length }
}

function renderSide() {
  const side = $('#side')
  const route = parseRoute()
  const active = route.page === 'run' ? 'runs' : route.page === 'compare' ? 'runs' : route.page
  const c = S.counts ?? {}
  const badge = { incidents: c.incidents ? `<span class="nbadge ${c.incidents ? 'hot' : ''}">${c.incidents}</span>` : '', approvals: c.approvals ? `<span class="nbadge hot">${c.approvals}</span>` : '' }
  const me = S.me?.actor
  const ws = S.fleet?.workspace ?? { name: 'Workspace' }
  side.innerHTML = `
    <div class="ws-head">
      <svg class="mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 3 7.5l9 4.5 9-4.5z"/><path d="m3 12 9 4.5 9-4.5" opacity=".55"/><path d="m3 16.5 9 4.5 9-4.5" opacity=".3"/></svg>
      <div class="ws-text"><b>${esc(ws.name)}</b><span>Harness Observatory${S.fleet?.mode === 'demo' || S.fleet?.workspace?.demoData ? ' · demo data' : ''}</span></div>
      <button class="pin" id="pin" title="${railed() ? 'Expand the sidebar' : 'Collapse the sidebar'}" aria-label="${railed() ? 'Expand the sidebar' : 'Collapse the sidebar'}">${icon(railed() ? 'panel-left-open' : 'panel-left-close')}</button>
    </div>
    <button class="side-search" id="pal-open" aria-label="Search and run commands">${icon('search')}<span>Search</span><kbd>⌘K</kbd></button>
    <div class="side-scroll"><nav class="nav" aria-label="Main navigation">${NAV.map(([group, items]) => `<div class="nav-label">${group}</div>${items.map(([k, href, ic, label]) => `<a href="${href}" aria-label="${label}" title="${label}" ${active === k ? 'aria-current="page"' : ''} class="${active === k ? 'on' : ''}">${icon(ic)}<span>${label}</span>${badge[k] ?? ''}</a>`).join('')}`).join('')}</nav>
    ${S.recent.length ? `<div class="nav-label">Recent runs</div><div class="recent">${S.recent.slice(0, 5).map((r) => `<a class="run-row ${route.run === r.id ? 'on' : ''}" href="#/run/${enc(r.id)}" ${route.run === r.id ? 'aria-current="page"' : ''} aria-label="${esc(r.title)}">${statusDot(r.status)}<span class="t">${esc(r.title)}</span></a>`).join('')}</div>` : ''}
    </div><div class="side-foot">
      <button class="actor" id="actor-btn" aria-haspopup="true" title="${S.fleet?.mode === 'demo' ? 'Demo role simulation' : S.fleet?.hosted ? 'Sign out' : 'Workspace access'}">${avatar(me?.name ?? '?', 'sm')}<span class="actor-text"><b>${esc(me?.name ?? '')}</b><span>${esc(me?.role ?? '')}</span></span>${icon('chevDown')}</button>
      <div class="row" style="gap:4px">${S.fleet?.hosted ? '<span class="livechip" title="Private workspace">Hosted</span>' : `<span class="livechip ${S.live ? 'on' : ''}" title="${S.live ? 'New events appear automatically' : 'Reconnecting to the live stream'}">${S.live ? 'Live' : 'Offline'}</span>`}
        <button class="icon-btn sm" id="theme" title="Switch to ${currentTheme() === 'dark' ? 'light' : 'dark'} theme" aria-label="Toggle theme">${icon(currentTheme() === 'dark' ? 'sun' : 'moon')}</button></div>
    </div>`
  $('#theme', side).onclick = toggleTheme
  $('#pin', side).onclick = () => { setRail(!railed()); renderSide() }
  $$('.nav a, .recent a', side).forEach(a=>a.addEventListener('click',()=>{
    if(innerWidth<=700)return
    clearTimeout(peekTimer);peekBlocked=true;setRail(true);a.blur()
  }))
  $('#pal-open', side).onclick = openPalette
  $('#actor-btn', side).onclick = async (e) => {
    if (S.fleet?.mode !== 'demo') { if (S.fleet?.hosted) { await fetch('/api/auth/logout', {method:'POST'}); location.reload() } else toast('Local workspace owner'); return }
    e.stopPropagation()
    $$('.menu').forEach((m) => m.remove())
    const s = await get('/api/settings')
    const m = document.createElement('div')
    m.className = 'menu'
    const r = $('#actor-btn').getBoundingClientRect()
    Object.assign(m.style, { position: 'fixed', left: `${r.left}px`, bottom: `${innerHeight - r.top + 6}px` })
    m.innerHTML = `<div class="menu-title">Act as a member to see what their role allows</div>${s.members.map((x) => `<a href="#" data-actor="${esc(x.id)}">${avatar(x.name, 'xs')}<span class="ellip">${esc(x.name)}</span><span class="faint small">${esc(x.role)}</span>${x.id === me?.id ? icon('check') : ''}</a>`).join('')}`
    document.body.appendChild(m)
    $$('[data-actor]', m).forEach((a) => a.onclick = async (ev) => {
      ev.preventDefault()
      S.actorId = a.dataset.actor
      try { localStorage.setItem('aho-actor', S.actorId) } catch {}
      m.remove()
      await loadFleet()
      toast(`Acting as ${S.me.actor.name} (${S.me.actor.role})`)
      router()
    })
    setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }))
  }
}
hooks.renderSide = renderSide

let autoRail = false
function railed() { return $('#frame').classList.contains('rail') }
function setRail(on) { autoRail = false; $('#frame').classList.remove('side-peek'); $('#frame').classList.toggle('rail', on); try { localStorage.setItem('aho-rail', on ? '1' : '0') } catch {} }
try { if (localStorage.getItem('aho-rail') === '1') document.getElementById('frame').classList.add('rail') } catch {}

let peekTimer,peekBlocked=false
const sidebar=document.getElementById('side')
function peek(open){
 clearTimeout(peekTimer)
 if(!railed()||innerWidth<=700)return
 $('#frame').classList.toggle('side-peek',open)
}
sidebar.addEventListener('pointerenter',e=>{
 if(e.pointerType==='touch'||peekBlocked)return
 clearTimeout(peekTimer);peekTimer=setTimeout(()=>peek(true),100)
})
sidebar.addEventListener('pointerleave',()=>{
 peekBlocked=false;clearTimeout(peekTimer)
 peekTimer=setTimeout(()=>{if(!sidebar.contains(document.activeElement))peek(false)},160)
})
sidebar.addEventListener('focusin',()=>{if(!peekBlocked)peek(true)})
sidebar.addEventListener('focusout',e=>{if(!sidebar.contains(e.relatedTarget))peek(false)})
sidebar.addEventListener('keydown',e=>{if(e.key==='Escape'){peekBlocked=true;peek(false);document.activeElement?.blur()}})
window.addEventListener('resize',()=>{if(innerWidth<=700)peek(false)})

function toggleTheme() {
  const n = currentTheme() === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = n
  try { localStorage.setItem('aho-theme', n) } catch {}
  router()
}

async function actAs(id) {
  S.actorId = id
  try { localStorage.setItem('aho-actor', id) } catch {}
  await loadFleet()
  toast(`Acting as ${S.me.actor.name} (${S.me.actor.role})`)
  router()
}

// ------------------------------------------------------------------ command palette (⌘K)
// Ranking is a port of T3 Code's palette search (web/search.js): word starts, camelCase, one-typo tolerance.
let members = null
async function openPalette() {
  if ($('.pal-back')) return
  members ??= (await get('/api/settings').catch(() => ({ members: [] }))).members
  S.registry = await get('/api/registry/assets').catch(() => [])
  const go = (h) => () => (location.hash = h)
  const engineering = await import('./engineering-catalog.js')
  const agents = [...new Set(S.fleet.threads.map((t) => t.project))].sort()
  const items = [
    ...NAV.flatMap(([g, list]) => list.map(([, href, ic, label]) => ({ group: 'Pages', label, hint: g, ic, run: go(href) }))),
    ...engineering.tools.map(([id,label,hint]) => ({group:'Engineering tools',label,hint,ic:'code',run:go('#/engineering/'+id)})),
    ...agents.flatMap((p) => [
      { group: 'Agents', label: `${p} runs`, hint: 'Runs', ic: 'runs', run: go(`#/runs?project=${encodeURIComponent(p)}`) },
      { group: 'Agents', label: `Tune ${p} tools and prompt`, hint: 'Agent chain', ic: 'branch', run: go(`#/chain?project=${encodeURIComponent(p)}`) },
    ]),
    { group: 'Actions', label: 'New tool', hint: 'Tools and skills', ic: 'tools', run: go('#/tools?new=tool') },
    { group: 'Actions', label: 'New skill', hint: 'Tools and skills', ic: 'tools', run: go('#/tools?new=skill') },
    ...(S.registry ?? []).map((x) => ({ group: 'Tools and skills', label: `Open ${x.name}`, hint: `${x.kind} · ${x.project ?? 'all agents'}`, ic: 'tools', run: go(`#/tools/${encodeURIComponent(x.id)}`) })),
    { group: 'Actions', label: 'Simulate a tool call against the policy', hint: 'Policies', ic: 'policy', run: go('#/policies/simulate') },
    { group: 'Actions', label: 'Who can call which tool', hint: 'Policies', ic: 'users', run: go('#/policies/access') },
    { group: 'Actions', label: 'Run the what-if cost simulator', hint: 'Optimize', ic: 'coins', run: () => { location.hash = '#/optimize'; setTimeout(() => $('#sim')?.scrollIntoView({ behavior: 'smooth' }), 300) } },
    { group: 'Actions', label: `Switch to ${currentTheme() === 'dark' ? 'light' : 'dark'} theme`, hint: 'Theme', ic: currentTheme() === 'dark' ? 'sun' : 'moon', run: toggleTheme },
    ...(S.fleet?.mode === 'demo' ? members : []).map((m) => ({ group: 'Act as', label: `Act as ${m.name}`, hint: m.role, ic: 'user', keys: [m.role, m.team], run: () => actAs(m.id) })),
    ...S.fleet.threads.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 400).map((t) => ({ group: 'Runs', label: t.title, hint: t.project, ic: t.outcome === 'failed' ? 'fail' : 'ok', keys: [t.id, t.root?.title], run: go(`#/run/${encodeURIComponent(t.id)}`) })),
  ]
  const back = document.createElement('div')
  back.className = 'pal-back'
  back.innerHTML = `<div class="pal" role="dialog" aria-label="Command palette"><div class="pal-in">${icon('search')}<input id="pal-q" placeholder="Search pages, agents, runs and actions" autocomplete="off" spellcheck="false"><kbd>esc</kbd></div><div class="pal-list" id="pal-list" role="listbox"></div>
    <div class="pal-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>?</kbd> shortcuts</span></div></div>`
  document.body.appendChild(back)
  const input = $('#pal-q', back), list = $('#pal-list', back)
  let shown = [], sel = 0
  const draw = () => {
    const q = input.value.trim()
    shown = q ? rank(q, items, (it) => [it.label, it.hint, ...(it.keys ?? [])], 40) : items.filter((it) => it.group !== 'Runs').slice(0, 24)
    sel = Math.min(sel, Math.max(0, shown.length - 1))
    let last = ''
    list.innerHTML = shown.map((it, i) => { const head = !q && it.group !== last ? `<div class="pal-group">${esc(it.group)}</div>` : ''; last = it.group; return `${head}<button class="pal-item ${i === sel ? 'on' : ''}" data-i="${i}" role="option">${icon(it.ic)}<span class="ellip">${esc(it.label)}</span><span class="hint">${esc(it.hint ?? '')}</span></button>` }).join('') || '<div class="empty small">No matches</div>'
    $$('[data-i]', list).forEach((b) => { b.onclick = () => pick(+b.dataset.i); b.onmousemove = () => { if (sel !== +b.dataset.i) { sel = +b.dataset.i; $$('.pal-item', list).forEach((x, k) => x.classList.toggle('on', k === sel)) } } })

  }
  const close = () => back.remove()
  const pick = (i) => { const it = shown[i]; close(); it?.run() }
  input.oninput = () => { sel = 0; draw() }
  input.onkeydown = (e) => {
    // Keys typed into the palette belong to the palette: never let them reach page shortcuts.
    e.stopPropagation()
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length); $$('.pal-item', list).forEach((x, k) => x.classList.toggle('on', k === sel)); $$('.pal-item', list)[sel]?.scrollIntoView({ block: 'nearest' }) }
    else if (e.key === 'Enter') { e.preventDefault(); pick(sel) }
    else if (e.key === 'Escape') close()
  }
  back.onclick = (e) => { if (e.target === back) close() }
  draw()
  input.focus()
}

function showShortcuts() {
  if ($('.pal-back')) return
  const back = document.createElement('div')
  back.className = 'pal-back'
  const rows = [['⌘ K', 'Search and run commands'], ['?', 'Show these shortcuts'], ['g o', 'Overview'], ['g r', 'Runs'], ['g i', 'Incidents'], ['g c', 'Agent chain'], ['g p', 'Policies'], ['g a', 'Approvals'], ['j / k', 'Next or previous step in a run'], ['esc', 'Close dialogs']]
  back.innerHTML = `<div class="pal" role="dialog" aria-label="Keyboard shortcuts"><div class="pal-in"><b style="font-weight:500">Keyboard shortcuts</b><span class="spacer"></span><kbd>esc</kbd></div><div class="pal-list">${rows.map(([k, l]) => `<div class="pal-item" style="cursor:default"><span>${l}</span><span class="hint">${k === '⌘ K' ? tuff('KeyCombo', { keys: 'mod+k' }) : k.split(' ').map((x) => `<kbd>${x}</kbd>`).join(k.includes('/') ? ' ' : ' <span class="faint small">then</span> ')}</span></div>`).join('')}</div></div>`
  document.body.appendChild(back)
  back.onclick = () => back.remove()
}

let gPending = 0
addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return }
  if (e.key === 'Escape') { $$('.pal-back').forEach((b) => b.remove()); return }
  if (isTyping() || e.metaKey || e.ctrlKey || e.altKey) return
  if (e.key === '?') { showShortcuts(); return }
  if (e.key === 'g') { gPending = Date.now(); return }
  if (Date.now() - gPending < 800) {
    const to = { o: '#/', r: '#/runs', i: '#/incidents', c: '#/chain', p: '#/policies', a: '#/approvals' }[e.key]
    gPending = 0
    if (to) location.hash = to
  }
})

// ------------------------------------------------------------------ router
// Each navigation gets a token. A render that finishes after the reader has moved on must not leave its
// output or its errors on screen, so the router re-renders whatever is current when that happens.
let navSeq = 0, paintedSeq = 0, booted = false
async function router() {
  const token = ++navSeq
  await dispose3d()
  sweepCharts()
  now('run')?.stopPlay()
  $$('.menu, .rowtip').forEach((m) => m.remove())
  const route = parseRoute()
  renderSide()
  const center = $('#center')
  try {
    // A run needs the width: fold the sidebar while one is open (not remembered), and unfold on the way out
    // unless the person folded it themselves.
    if (route.page === 'run') { if (!railed()) { autoRail = true; $('#frame').classList.add('rail') } await (await mod('run')).runView(route); renderSide(); return }
    if (autoRail) { autoRail = false; let kept = false; try { kept = localStorage.getItem('aho-rail') === '1' } catch {} if (!kept) $('#frame').classList.remove('rail') }
    now('run')?.resetRun()
    setDetails(false)
    center.scrollTop = 0
    // Pages that wait on the API show TUFFUI skeletons after a short beat, instead of the previous page.
    const previousPage=center.firstElementChild
    const skel = setTimeout(() => { if (token === navSeq && center.firstElementChild===previousPage) center.innerHTML = `<div class="page skel-page">${tuff('SkeletonGroup', { label: 'Loading the page' }, { block: true })}<div class="skel-grid">${tuff('CardSkeleton', { media: true }, { block: true })}${tuff('CardSkeleton', { media: true }, { block: true })}${tuff('CardSkeleton', { media: false }, { block: true })}</div></div>` }, 180)
    try {
    switch (route.page) {
      case 'engineering': (await mod('engineering')).renderEngineering(route); break
      case 'archive': case 'profile': case 'studio': await (await mod('archive')).renderArchive(route); break
      case 'overview': await (await mod('home')).renderOverview(); break
      case 'runs': (await mod('monitor')).renderRuns(); break
      case 'incidents': await (await mod('monitor')).renderIncidents(route.id); break
      case 'evals': await (await mod('improve')).renderEvals(route.id); break
      case 'compare': await (await mod('improve')).renderCompare(route.id, route.sub); break
      case 'chain': await (await mod('chain')).renderChain(); break
      case 'optimize': await (await mod('improve')).renderOptimize(); break
      case 'tools': if (new URLSearchParams(location.hash.split('?')[1] ?? '').get('view') === 'work') await (await mod('improve')).renderTools(); else await (await mod('workshop')).renderWorkshop(); break
      case 'review': (await mod('review')).renderReview(); break
      case 'approvals': await (await mod('govern')).renderApprovals(route.id); break
      case 'policies': case 'policy': await (await mod('govern')).renderPolicies(route.id ?? 'activity'); break
      case 'audit': await (await mod('govern')).renderAudit(); break
      case 'sources': case 'connect': await (await mod('admin')).renderSources(); break
      case 'settings': await (await mod('admin')).renderSettings(route.id ?? 'workspace'); break
      default: center.innerHTML = `<div class="page">${emptyState('Page not found', '', { ic: 'Signpost' })}</div>`
    }
    } finally { clearTimeout(skel) }
    if (token === navSeq) { paintedSeq = token; mod('charts').then((m) => m.decorate(route, () => token === navSeq)); if (!booted) { booted = true; prefetchAll() } }
    // A newer page already painted and this slower render overwrote it: draw the current page again.
    else if (paintedSeq > token) router()
  } catch (err) {
    if (err?.quiet || token !== navSeq) return
    center.innerHTML = `<div class="page"><div class="card"><h2>Something went wrong</h2><pre class="code">${esc(err.stack ?? err.message)}</pre></div></div>`
  }
}
hooks.router = router
addEventListener('hashchange', router)

// ------------------------------------------------------------------ live stream
let liveTimer = null
function connectLive() {
  // Serverless hosting has no long-lived connections: the hosted demo is static between reloads.
  if (S.fleet?.hosted) { setInterval(async () => { const run = now('run'); if (document.hidden || isTyping() || !run?.R) return; try { await run.refreshRun() } catch {} }, 15000); return }
  const es = new EventSource('/api/stream')
  es.onopen = () => { S.live = true; renderSide() }
  es.onerror = () => { S.live = false; renderSide() }
  es.onmessage = (m) => {
    const ev = JSON.parse(m.data)
    clearTimeout(liveTimer)
    liveTimer = setTimeout(async () => {
      await Promise.all([loadFleet(), refreshCounts()])
      renderSide()
      const route = parseRoute()
      const run = now('run'); if (route.page === 'run' && run?.R && ev.threadId === route.run && !isTyping()) run.refreshRun()
    }, 1500)
  }
}

// ------------------------------------------------------------------ boot
await authenticate()
await Promise.all([loadFleet(), refreshCounts()])
connectLive()
router()
