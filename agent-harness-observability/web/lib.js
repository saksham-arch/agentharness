import { reconcileRecent } from './recent.js'
// Shared helpers for every page: formatting, icons (Lucide), API client, scope,
// permissions and small chart primitives.

export const $ = (s, r = document) => r.querySelector(s)
export const $$ = (s, r = document) => [...r.querySelectorAll(s)]
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
export const enc = encodeURIComponent

// ------------------------------------------------------------------ formatting
export const fmtMs = (ms) => (ms == null || Number.isNaN(ms) ? '–' : ms < 1000 ? `${Math.round(ms)} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : ms < 3600000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${(ms / 3600000).toFixed(1)} h`)
export const fmtN = (n) => (n == null ? '–' : n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${(n / 1e3).toFixed(1)}k` : Math.round(n).toLocaleString('en-US'))
export const fmtCost = (n) => (n == null ? '–' : n > 0 && n < 0.01 ? '<$0.01' : `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
export const fmtUsd0 = (n) => (n == null ? '–' : `$${Math.round(n).toLocaleString('en-US')}`)
export const fmtPct = (x, d = 1) => (x == null || Number.isNaN(x) ? '–' : `${(x * 100).toFixed(d)}%`)
export const ago = (ts) => { const s = (Date.now() - ts) / 1000; return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : s < 86400 * 30 ? `${Math.floor(s / 86400)}d` : new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) }
export const agoLong = (ts) => { const s = (Date.now() - ts) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago` }
export const clock = (ts) => new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
export const dateShort = (ts) => new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
export const SEV_RANK = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
export const STATUS_LABEL = { running: 'Running', completed: 'Completed', failed: 'Failed', aborted: 'Aborted', unknown: 'Unknown' }
const HARNESS_LABEL = { 'deepseek-harness': 'DeepSeek Harness', 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', dsh: 'DeepSeek Harness', otel: 'OpenTelemetry', 'openai-messages': 'OpenAI messages', 'custom-loop': 'Custom loop', langgraph: 'LangGraph' }
export const harnessName = (h) => HARNESS_LABEL[h] ?? h ?? 'Other'
export const ENV_LABEL = { production: 'Production', staging: 'Staging', eval: 'Eval', default: 'Default' }
export let LAYERS = [
  ['L1', 'Infrastructure & Network'], ['L2', 'Model & Provider'], ['L3', 'Context & Memory'], ['L4', 'Agent Loop & Reasoning'],
  ['L5', 'Tool Execution'], ['L6', 'Orchestration & Multi-agent'], ['L7', 'Policy & Security'], ['L8', 'State & Durability'],
].map(([id, name]) => ({ id, name }))
export const layerName = (id) => LAYERS.find((l) => l.id === id)?.name ?? id
export const initials = (name) => String(name ?? '?').split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase()

// ------------------------------------------------------------------ icons
// Lucide (lucide.dev, ISC) loaded from jsDelivr; the inline set below covers offline use.
const LUCIDE = {
  overview: 'layout-dashboard', runs: 'list-tree', incidents: 'siren', evals: 'flask-conical', optimize: 'gauge', tools: 'wrench', approvals: 'inbox', policy: 'shield-check', audit: 'scroll-text', sources: 'plug', settings: 'settings',
  plus: 'plus', search: 'search', sun: 'sun', moon: 'moon', chevDown: 'chevron-down', chevLeft: 'chevron-left', chevRight: 'chevron-right', skipBack: 'skip-back', skipFwd: 'skip-forward', play: 'play', pause: 'pause',
  download: 'download', trash: 'trash-2', note: 'message-square', pencil: 'pencil', x: 'x', folder: 'folder', terminal: 'terminal', copy: 'copy', layers: 'layers', arrowRight: 'arrow-right', check: 'check', beaker: 'flask-conical', code: 'code',
  compare: 'git-compare', user: 'user-round', users: 'users', key: 'key-round', clock: 'clock', bell: 'bell', alert: 'triangle-alert', lock: 'lock', bot: 'bot', zap: 'zap', coins: 'coins', history: 'history', scale: 'scale', ban: 'ban', ok: 'circle-check', fail: 'circle-x', wait: 'hourglass', file: 'file-text', eye: 'eye', badge: 'badge-check', undo: 'undo-2', external: 'external-link', building: 'building-2', trend: 'trending-down', rocket: 'rocket', filter: 'filter', activity: 'activity', database: 'database', branch: 'git-branch', help: 'circle-help', circle: 'circle', progress: 'circle-dot-dashed', grid: 'grid-3x3', pending: 'circle-dashed',
}
const FALLBACK = {
  plus: '<path d="M5 12h14M12 5v14"/>', search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', chevDown: '<path d="m6 9 6 6 6-6"/>', chevLeft: '<path d="m15 18-6-6 6-6"/>', chevRight: '<path d="m9 18 6-6-6-6"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>', check: '<path d="M20 6 9 17l-5-5"/>', play: '<path d="M7 4v16l13-8z"/>', pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>', arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
}
const FALLBACK_DOT = '<circle cx="12" cy="12" r="3"/>'
export const icon = (n) => `<i class="i" data-lucide="${LUCIDE[n] ?? n}" data-fb="${esc(n)}" aria-hidden="true"></i>`
function hydrateIcons() {
  if (window.lucide?.createIcons) { window.lucide.createIcons({ attrs: { width: 16, height: 16, 'stroke-width': 1.5 } }); return }
  if (window.__lucideFailed) for (const el of $$('i[data-lucide]')) el.outerHTML = `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${FALLBACK[el.dataset.fb] ?? FALLBACK_DOT}</svg>`
}
let iconTimer = null
new MutationObserver(() => { if (iconTimer) return; iconTimer = requestAnimationFrame(() => { iconTimer = null; hydrateIcons() }) }).observe(document.documentElement, { childList: true, subtree: true })
window.addEventListener('lucide-ready', hydrateIcons)

// Signature: the layer chip — eight stacked ticks with the faulty layer filled.
// Short layer names travel with the glyph everywhere, so a layer is never just a code.
export const LAYER_SHORT = { L1: 'Infra', L2: 'Model', L3: 'Context', L4: 'Loop', L5: 'Tools', L6: 'Orchestration', L7: 'Policy', L8: 'State' }
export function lchip(layer, sev = '', label = `${layer} ${LAYER_SHORT[layer] ?? ''}`.trim()) {
  if (!layer) return ''
  const n = Number(String(layer).slice(1))
  let r = ''
  for (let k = 1; k <= 8; k++) r += `<rect x="0" y="${(14 - k * 1.75).toFixed(2)}" width="6" height="1.25" rx="0.4" fill="currentColor" opacity="${k === n ? 1 : 0.22}"/>`
  return `<span class="lchip ${esc(sev)}" title="${esc(layer)} ${esc(layerName(layer))}"><svg viewBox="0 0 6 14" aria-hidden="true">${r}</svg>${esc(label)}</span>`
}
// Status is a glyph with meaning (check, cross, slash, clock), never a bare coloured dot.
const STATUS_ICON = { completed: 'ok', succeeded: 'ok', failed: 'fail', aborted: 'ban', running: 'clock', unknown: 'help' }
export const statusDot = (s) => `<span class="st ${esc(s)}" title="${esc(STATUS_LABEL[s] ?? s)}">${icon(STATUS_ICON[s] ?? 'help')}</span>`
// TUFFUI StatusPill and Avatar drawn as static markup with the components' own classes and glyphs.
// They have no state, so tables of hundreds of rows cost no React roots. Same look as the mounted ones.
const PILL_TONE = { neutral: 'bg-foreground/[0.07] text-muted-foreground', brand: 'bg-brand/15 text-brand', positive: 'bg-positive/15 text-positive', negative: 'bg-negative/15 text-negative', warning: 'bg-warning/15 text-warning' }
const CIRCLE = '<circle cx="8" cy="8" r="8"/>', TRIANGLE = '<path d="M8 1.1c.55 0 1.03.29 1.3.76l6.03 10.72c.55.98-.16 2.2-1.3 2.2H1.97c-1.14 0-1.85-1.22-1.3-2.2L6.7 1.86c.27-.47.75-.76 1.3-.76Z"/>'
const BANG = (y) => `<path d="M8 ${y}v3"/><circle cx="8" cy="${y + 5.7}" r="0.45" fill="black"/>`
const GLYPHS = { CheckCircle: [CIRCLE, '<path d="M4.9 8.3 7 10.3l4.1-4.5"/>'], XCircle: [CIRCLE, '<path d="m5.6 5.6 4.8 4.8m0-4.8-4.8 4.8"/>'], Warning: [TRIANGLE, BANG(5.2)], WarningOctagon: [TRIANGLE, BANG(5.2)], WarningCircle: [CIRCLE, BANG(4.2)], Info: [CIRCLE, '<circle cx="8" cy="4.9" r="0.45" fill="black"/><path d="M8 7.6v3.6"/>'], Clock: [CIRCLE, '<path d="M8 4.3v3.9l2.5 1.5"/>'] }
let glyphSeq = 0
export function pillHtml(label, tone = 'neutral', ic) {
  const g = GLYPHS[ic]
  const id = g ? `pg${++glyphSeq}` : ''
  const svg = g ? `<svg viewBox="0 0 16 16" aria-hidden="true" class="shrink-0 size-3"><mask id="${id}"><rect width="16" height="16" fill="white"/><g fill="none" stroke="black" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${g[1]}</g></mask><g fill="currentColor" mask="url(#${id})">${g[0]}</g></svg>` : ''
  return `<span class="tuff tpill"><span class="inline-flex shrink-0 items-center rounded-full font-medium whitespace-nowrap h-5 gap-1 px-2 text-[0.6875rem] ${PILL_TONE[tone] ?? PILL_TONE.neutral}">${svg}${esc(label)}</span></span>`
}
const TINTS = ['#0a84ff', '#5e5ce6', '#bf5af2', '#1a9e8c', '#30c05a', '#ff9f0a', '#ff375f']
const AV_SIZE = { xs: 'size-5 text-[0.5625rem]', sm: 'size-7 text-[0.6875rem]', md: 'size-9 text-[0.8125rem]', lg: 'size-12 text-base' }
export function avatarHtml(name, size = 'sm', kind = 'person') {
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0
  const tint = TINTS[Math.abs(h) % TINTS.length]
  const words = name.trim().split(/[\s._-]+/).filter(Boolean)
  const ini = (words.length > 1 ? words[0][0] + words[1][0] : name.slice(0, 2)).toUpperCase()
  const [box, text] = (AV_SIZE[size] ?? AV_SIZE.sm).split(' ')
  return `<span class="tuff tavatar"><span role="img" aria-label="${esc(name)}" class="relative inline-flex shrink-0 ${box}"><span aria-hidden="true" class="flex size-full items-center justify-center font-medium ${kind === 'agent' ? 'rounded-[30%]' : 'rounded-full'} ${text}" style="background:color-mix(in oklab, ${tint} 22%, transparent);color:${tint}">${esc(ini)}</span></span></span>`
}

// Severity, outcome and environment are TUFFUI StatusPills: tone plus a glyph plus the word, never colour alone.
const SEV = { critical: ['Critical', 'negative', 'WarningOctagon'], high: ['High', 'negative', 'Warning'], medium: ['Medium', 'warning', 'WarningCircle'], low: ['Low', 'neutral', 'Info'], info: ['Info', 'neutral', 'Info'], wait: ['Approval', 'warning', 'Clock'] }
export const sevTag = (s) => { const [label, tone, ic] = SEV[s] ?? [s, 'neutral']; return `<span class="sevtag-host" data-sev="${esc(s)}">${pillHtml(label, tone, ic)}</span>` }
export const avatar = (name, size = '') => `<span class="avatar-host" title="${esc(name)}">${avatarHtml(String(name ?? '?'), size === 'xs' ? 'xs' : 'sm', 'person')}</span>`
export const agentAvatar = (name, size = 'sm') => avatarHtml(String(name ?? '?'), size, 'agent')
const OUT = { succeeded: ['Succeeded', 'positive', 'CheckCircle'], failed: ['Failed', 'negative', 'XCircle'], running: ['Running', 'brand', 'Clock'], waiting: ['Awaiting approval', 'warning', 'Clock'], stalled: ['Stalled', 'warning', 'WarningCircle'], unknown: ['Unknown', 'neutral', 'Info'] }
export const outcomePill = (o) => { const [label, tone, ic] = OUT[o] ?? [o, 'neutral']; return `<span class="outcome-host" data-outcome="${esc(o)}">${pillHtml(label, tone, ic)}</span>` }
const ENVT = { production: 'neutral', staging: 'warning', eval: 'brand', default: 'neutral' }
export const envTag = (e) => pillHtml(ENV_LABEL[e] ?? e, ENVT[e] ?? 'neutral')
/** TUFFUI StatusPill with any label. */
export const pill = (label, tone = 'neutral', ic) => pillHtml(String(label), tone, ic)
/** TUFFUI EmptyState. */
export const emptyState = (title, description, { ic = 'Tray', compact = true, action } = {}) => tuff('EmptyState', { title, description, icon: ic, compact, action }, { block: true, cls: 'empty-host' })
/** TUFFUI ProgressBar used as a meter. */
export const meter = (value, max = 1, { tone = 'brand', label = 'Level', size, valueText } = {}) => tuff('ProgressBar', { value: Math.max(0, Math.min(max, value ?? 0)), max, tone, label, kind: 'meter', size, valueText }, { block: true, cls: 'meter-host' })
/** TUFFUI Kbd combination, e.g. keys('mod+k'). */
export const keys = (combo) => tuff('KeyCombo', { keys: combo })

// ------------------------------------------------------------------ state + api
export const S = {
  fleet: null, me: null, settings: null, live: false, recent: [],
  scope: { env: 'production', range: 7, project: '' },
  actorId: null,
}
try { Object.assign(S.scope, JSON.parse(localStorage.getItem('aho-scope') ?? '{}')); S.actorId = localStorage.getItem('aho-actor') } catch {}
export const saveScope = () => { try { localStorage.setItem('aho-scope', JSON.stringify(S.scope)) } catch {} }
export const hooks = { renderSide: () => {}, router: () => {} }

export async function api(method, url, body) {
  const headers = { 'content-type': 'application/json' }
  if (S.actorId) headers['x-aho-actor'] = S.actorId
  const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const j = await res.json()
  if (!res.ok) throw Object.assign(new Error(j.error ?? res.statusText), { status: res.status })
  return j
}
export const get = (u) => api('GET', u)
export function toast(msg, kind = '') { const tt = window.tuff?.toast; if (tt) { (kind === 'err' ? tt.error : kind === 'ok' ? tt.success : tt)(msg); return }$$('.toast').forEach((t) => t.remove()); const t = document.createElement('div'); t.className = `toast ${kind}`; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 3200) }
export async function act(fn, ok) { try { const r = await fn(); if (ok) toast(ok); return r } catch (e) { toast(e.message, 'err'); return null } }

export async function loadFleet() {
  const [fleet, me] = await Promise.all([get('/api/fleet'), get('/api/me')])
  S.fleet = fleet
  S.me = me
  S.recentWorkspace = fleet.workspaceId ?? 'local'
  let ids = []
  try { ids = JSON.parse(localStorage.getItem(`aho-recent:${S.recentWorkspace}`) ?? '[]') } catch {}
  S.recent = reconcileRecent(ids, fleet.threads)
  // Imported transcripts carry no environment. If nothing is tagged production, start on all environments
  // rather than an empty production view.
  if (S.scope.env === 'production' && !S.scopeTouched && fleet.threads.length && !fleet.threads.some((t) => t.env === 'production')) S.scope.env = 'all'
  if (fleet.layers?.length) LAYERS = fleet.layers
  return fleet
}
export const can = (perm) => !!S.me?.permissions?.[perm]
const PERM_ROLES = { 'runs.edit': 'Engineer, Admin or Owner', 'runs.delete': 'Admin or Owner', 'policy.write': 'Security, Admin or Owner', 'approvals.decide': 'Security, Admin or Owner', 'incidents.manage': 'Engineer, Admin or Owner', 'settings.write': 'Admin or Owner', 'keys.manage': 'Admin or Owner', 'audit.read': 'Security, Auditor, Admin or Owner', 'registry.write': 'Engineer, Admin or Owner', 'registry.promote': 'Admin or Owner' }
/** Attributes for a control that needs a permission: disabled with an explanation when the acting member lacks it. */
export const gate = (perm) => (can(perm) ? '' : ` disabled title="Needs the ${PERM_ROLES[perm] ?? perm} role. You are acting as ${esc(S.me?.actor?.name)} (${esc(S.me?.actor?.role)})"`)

let v3d = null
export const load3d = () => (v3d ??= import('/views3d.js'))
export const dispose3d = async () => { if (v3d) (await v3d).disposeActive() }

export const prefersDark = () => matchMedia('(prefers-color-scheme: dark)').matches
export const currentTheme = () => document.documentElement.dataset.theme ?? 'dark'
try { const t = localStorage.getItem('aho-theme'); if (t) document.documentElement.dataset.theme = t } catch {}

export const isTyping = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName) || document.activeElement?.isContentEditable
export function setDetails(on) { $('#frame').classList.toggle('with-details', on); $('#details').hidden = !on }

const LEGACY_TABS = { overview: 'trajectory', replay: 'trajectory', events: 'trajectory', trace: 'graph', security: 'guard', predict: 'forecast' }
export function parseRoute() {
  const [p, qs] = (location.hash.slice(1) || '/').split('?')
  const parts = p.split('/').filter(Boolean)
  const query = Object.fromEntries(new URLSearchParams(qs ?? ''))
  const page = parts[0] ?? 'overview'
  if (page === 'run' || page === 'thread') return { page: 'run', run: decodeURIComponent(parts[1] ?? ''), tab: LEGACY_TABS[parts[2]] ?? parts[2] ?? 'trajectory', query }
  return { page, id: parts[1] ? decodeURIComponent(parts[1]) : null, sub: parts[2] ? decodeURIComponent(parts[2]) : null, query }
}

// ------------------------------------------------------------------ scope (environment, time range, agent)
const DAY = 86400e3
export const weight = (t) => (t.env === 'eval' ? 1 : (t.parentId ? 1 : (S.fleet?.mode === 'demo' ? 40 : 1)))
export function inScope(t, { env = S.scope.env, range = S.scope.range, project = S.scope.project, offset = 0 } = {}) {
  const now = Date.now() - offset * range * DAY
  return (env === 'all' || t.env === env) && (!project || t.project === project) && (range === 'all' || (t.createdAt >= now - range * DAY && t.createdAt < now))
}
export const projects = () => [...new Set((S.fleet?.threads ?? []).map((t) => t.project))].sort()
// The scope bar is TUFFUI: two Segmented controls and a Select. bindScope tells it what to redraw.
let scopeRerender = () => hooks.router()
const setScope = (k, v) => { S.scopeTouched = true; S.scope[k] = k === 'range' && v !== 'all' ? Number(v) : k === 'project' && v === '*' ? '' : v; saveScope(); scopeRerender() }
export function scopeBar({ envs = ['production', 'staging', 'eval', 'all'], showProject = true } = {}) {
  return `<div class="scopebar">
    ${tuff('Segmented', { label: 'Environment', size: 'sm', value: String(S.scope.env), options: envs.map((e) => ({ value: e, label: e === 'all' ? 'All environments' : ENV_LABEL[e] })), onValueChange: (v) => setScope('env', v) })}
    ${tuff('Segmented', { label: 'Time range', size: 'sm', value: String(S.scope.range), options: [['1', '24 h'], ['7', '7 days'], ['14', '14 days'], ['all', 'All time']].map(([value, label]) => ({ value, label })), onValueChange: (v) => setScope('range', v) })}
    ${showProject ? `<span class="scope-project" id="scope-project">${tuff('Select', { value: S.scope.project || '*', options: [{ value: '*', label: 'All agents' }, ...projects().map((p) => ({ value: p, label: p }))], onValueChange: (v) => setScope('project', v), className: 'w-48' })}</span>` : ''}
  </div>`
}
export function bindScope(root, rerender) { scopeRerender = rerender }
/** TUFFUI Segmented tabs. Options: [{ value, label, count }]. */
export const segTabs = ({ label, value, options, onChange, size = 'sm', attr = 'data-tab' }) => tuff('Segmented', { label, size, value: String(value), options: options.map((o) => ({ value: String(o.value), disabled: o.disabled, label: o.count == null ? o.label : th(`<span class="seg-l" ${attr}="${esc(o.value)}">${esc(o.label)}<span class="n">${esc(o.count)}</span></span>`) })), onValueChange: onChange })
/** TUFFUI Select. Empty values are allowed: they are mapped to a placeholder key. */
export const tselect = ({ value, options, onChange, placeholder, label, className = 'w-48', disabled = false, id = '' }) => {
  const map = (v) => (v === '' || v == null ? '__none' : String(v))
  return `<span class="tselect"${id ? ` id="${esc(id)}"` : ''}>${tuff('Select', { label, placeholder, disabled, value: map(value), options: options.map((o) => ({ value: map(o.value), label: String(o.label), description: o.description, icon: o.icon })), onValueChange: (v) => onChange(v === '__none' ? '' : v), className })}</span>`
}
export const scopeLabel = () => `${S.scope.env === 'all' ? 'All environments' : ENV_LABEL[S.scope.env]} · ${S.scope.range === 'all' ? 'All time' : S.scope.range === 1 ? 'last 24 hours' : `last ${S.scope.range} days`}${S.scope.project ? ` · ${S.scope.project}` : ''}`

/** Aggregate a set of fleet rows into the headline metrics, weighted for sampling. */
export function aggregate(rows) {
  const finished = rows.filter((t) => ['succeeded', 'failed'].includes(t.outcome))
  const w = (t) => weight(t)
  const runs = rows.reduce((s, t) => s + w(t), 0)
  const fin = finished.reduce((s, t) => s + w(t), 0)
  const ok = finished.filter((t) => t.outcome === 'succeeded').reduce((s, t) => s + w(t), 0)
  const cost = rows.reduce((s, t) => s + t.stats.costUsd * w(t), 0)
  const durs = finished.map((t) => t.stats.durationMs).sort((a, b) => a - b)
  const calls = rows.reduce((s, t) => s + t.stats.toolCalls * w(t), 0), errs = rows.reduce((s, t) => s + t.stats.toolErrors * w(t), 0)
  return { runs, stored: rows.length, success: fin ? ok / fin : null, failed: fin - ok, cost, costPerSuccess: ok ? cost / ok : null, p95: durs.length ? durs[Math.min(durs.length - 1, Math.floor(durs.length * 0.95))] : null, toolErrorRate: calls ? errs / calls : null, tokens: rows.reduce((s, t) => s + (t.stats.tokensIn + t.stats.tokensOut) * w(t), 0) }
}

/** "+1.2 pts vs previous 7 days" style comparison text with a good/bad class. */
export function delta(cur, prev, { kind = 'pct', goodWhen = 'up', unit = '' } = {}) {
  if (S.scope.range === 'all') return '<span class="delta">All stored runs</span>'
  if (cur == null || prev == null) return '<span class="delta">No earlier data to compare</span>'
  const d = cur - prev
  const pctChange = prev ? d / prev : 0
  const flat = kind === 'pts' ? Math.abs(d) < 0.0005 : Math.abs(pctChange) < 0.005
  const good = flat ? '' : (d > 0) === (goodWhen === 'up') ? 'good' : 'bad'
  const txt = flat ? 'No change' : kind === 'pts' ? `${d > 0 ? '+' : '−'}${Math.abs(d * 100).toFixed(1)} pts` : `${d > 0 ? '+' : '−'}${Math.abs(pctChange * 100).toFixed(0)}%${unit}`
  return `<span class="delta ${good}">${txt} vs previous ${S.scope.range === 1 ? '24 h' : `${S.scope.range} days`}</span>`
}

export function remember(run) {
  S.recent = [run, ...S.recent.filter((r) => r.id !== run.id)].slice(0, 6)
  try { localStorage.setItem(`aho-recent:${S.recentWorkspace}`, JSON.stringify(S.recent.map(r => r.id))) } catch {}
}

// ------------------------------------------------------------------ pixel graphs
// GitHub contribution-style grids: each square is one bucket, the shade is volume
// (5 levels) and a separate tone marks trouble. Squares can link to what they count.
export const level = (v, max) => (!v ? 0 : Math.min(4, 1 + Math.floor((v / Math.max(1, max)) * 3.999)))
export function pixelGrid({ rows, cols = [], legend = true, troubleLabel = 'Trouble', size = 'md' }) {
  const colHead = cols.length ? `<div class="px-row px-head"><span class="px-label"></span>${cols.map((c) => `<span class="px-col">${esc(c)}</span>`).join('')}</div>` : ''
  return `<div class="pxgrid ${size}">${colHead}${rows.map((r) => `<div class="px-row">${r.label != null ? `<span class="px-label" title="${esc(r.label)}">${esc(r.label)}</span>` : ''}${r.cells.map((c) => {
    const tag = c.href ? 'a' : c.i != null ? 'button' : 'span'
    return `<${tag} class="px l${c.l ?? 0} ${c.tone ?? ''}"${c.href ? ` href="${c.href}"` : ''}${c.i != null ? ` data-px="${c.i}"` : ''} title="${esc(c.title ?? '')}"></${tag}>`
  }).join('')}${r.after ? `<span class="px-after">${r.after}</span>` : ''}</div>`).join('')}
  ${legend ? `<div class="px-legend"><span>Less</span>${[0, 1, 2, 3, 4].map((k) => `<span class="px l${k}"></span>`).join('')}<span>More</span><span class="px l3 bad" style="margin-left:12px"></span><span>${esc(troubleLabel)}</span></div>` : ''}</div>`
}

// ------------------------------------------------------------------ reaviz charts
// The reaviz bundle (web/vendor/charts.js, built by `npm run build:charts`) is loaded on first use.
let chartsMod = null
export const charts = () => (chartsMod ??= import('/vendor/charts.js'))
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
/** Theme colours for charts: series order is accent, success, warning, error, model, teal. */
export const palette = () => ({
  accent: cssVar('--accent') || '#7c9bff', ok: cssVar('--ok') || '#4ade80', warn: cssVar('--warn') || '#f59e0b', err: cssVar('--err') || '#f25a5a',
  model: cssVar('--lane-model') || '#9d8cf0', tool: cssVar('--lane-tool') || '#f0a43a', muted: cssVar('--text-4') || '#61666b', text: cssVar('--text-3') || '#81858c',
})
/** Mount a reaviz chart into an element (by selector or node). Errors render inline, never break the page. */
export async function chart(target, spec) {
  const el = typeof target === 'string' ? document.querySelector(target) : target
  if (!el) return null
  try { const m = await charts(); return m.mount(el, spec) } catch (e) { el.innerHTML = `<div class="small faint">Chart unavailable: ${esc(e.message)}</div>`; return null }
}
export async function sweepCharts() { if (chartsMod) (await chartsMod).sweep() }

// What the agent saw before a held call: tool results in the same run that mention the values the held call
// acts on (an order id, a ticket, a path). This is the evidence an approver needs, read from the record.
export async function approvalEvidence(a) {
  let args = {}; try { args = typeof a.args === 'string' ? JSON.parse(a.args) : a.args ?? {} } catch {}
  const keys = Object.values(args).filter((v) => typeof v === 'string' && v.length >= 4)
  if (!keys.length || !a.threadId) return []
  const events = await get(`/api/threads/${encodeURIComponent(a.threadId)}/events`).catch(() => [])
  const out = []
  for (const e of events) {
    if (e.kind !== 'tool.result' || e.status === 'error') continue
    const text = typeof e.data?.output === 'string' ? e.data.output : JSON.stringify(e.data?.output ?? '')
    if (!keys.some((k) => text.includes(k))) continue
    let fields = null; try { const j = JSON.parse(text); if (j && typeof j === 'object' && !Array.isArray(j)) fields = Object.entries(j).slice(0, 8) } catch {}
    out.push({ tool: e.name, ts: e.ts, fields, text: fields ? null : text.slice(0, 240) })
  }
  const amount = Object.entries(args).find(([k]) => /amount|usd/i.test(k))?.[1]
  const total = out.flatMap((x) => x.fields ?? []).find(([k]) => /total|amount|price/i.test(k))?.[1]
  return { items: out.slice(-3), ratio: typeof amount === 'number' && typeof total === 'number' && total > 0 ? { amount, total, share: amount / total } : null }
}
export function evidenceHtml(ev) {
  if (!ev?.items?.length) return '<div class="small faint">No tool result in this run mentions what the call acts on</div>'
  const money = (v) => `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return `${ev.ratio ? `<div class="ev-ratio"><b class="mono">${money(ev.ratio.amount)}</b> of a <b class="mono">${money(ev.ratio.total)}</b> total <span class="faint">· ${Math.round(ev.ratio.share * 100)}%</span><span class="ev-bar"><span style="width:${Math.min(100, ev.ratio.share * 100)}%"></span></span></div>` : ''}
    ${ev.items.map((x) => `<div class="ev-src"><div class="ev-h"><span class="mono">${esc(x.tool)}</span><span class="faint">returned ${x.ts ? agoLong(x.ts) : ''}</span></div>${x.fields ? `<dl class="ap-args">${x.fields.map(([k, v]) => `<dt>${esc(k)}</dt><dd class="mono">${esc(typeof v === 'object' ? JSON.stringify(v) : /total|amount|price|usd/i.test(k) && typeof v === 'number' ? money(v) : v)}</dd>`).join('')}</dl>` : `<div class="small mono">${esc(x.text)}</div>`}</div>`).join('')}`
}

// ------------------------------------------------------------------ TUFFUI islands
// TUFFUI (tuffui.com, MIT) components, bundled in web/vendor/tuff.js. A page writes
// tuff('StatusPill', { tone: 'positive', children: 'Passed' }) into its HTML; the bundle
// mounts every host it finds and unmounts it when the host leaves the page.
// Functions in props are kept in a page-wide map and called by key.
const TF = (window.__tuffFns ??= new Map())
let tfSeq = 0
function packTuff(v) {
  if (typeof v === 'function') { const k = `f${++tfSeq}`; TF.set(k, v); return { $fn: k } }
  if (Array.isArray(v)) return v.map(packTuff)
  if (v && typeof v === 'object' && !(v instanceof Date)) { const o = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined) o[k] = packTuff(x); return o }
  if (v instanceof Date) return { $date: +v }
  return v
}
/** HTML for a TUFFUI host. `block` makes the host a block box instead of display:contents. */
export const tuff = (name, props = {}, { block = false, cls = '', attrs = '' } = {}) =>
  `<span class="tuff${block ? ' tuff-block' : ''}${cls ? ` ${cls}` : ''}" data-tuff="${esc(name)}" data-props="${esc(JSON.stringify(packTuff(props)))}"${attrs ? ` ${attrs}` : ''}></span>`
/** Trusted, already-escaped app markup inside a TUFFUI prop. */
export const th = (html) => ({ $html: html })
/** A nested TUFFUI component inside a prop. */
export const tel = (name, props = {}) => ({ $el: name, props })
const tuffReady = new Promise((ok) => { if (window.tuff) ok(window.tuff); else addEventListener('tuff-ready', () => ok(window.tuff), { once: true }) })
/** Mount a TUFFUI component into an element; resolves to { update(props), destroy() }. */
export async function mountTuff(el, name, props = {}) {
  const t = await tuffReady
  el.classList.add('tuff', 'tuff-block')
  return t.mount(el, name, packTuff(props))
}

/** A TUFFUI confirmation dialog. Resolves true when the person confirms, false on Cancel, Esc or the backdrop. */
export function confirmAction({ title, description, confirm = 'Confirm', danger = false }) {
  return new Promise((done) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    let settled = false
    const finish = (ok) => { if (settled) return; settled = true; done(ok); handle.then((h) => { h.update({ open: false }); setTimeout(() => { h.destroy(); host.remove() }, 250) }) }
    const handle = mountTuff(host, 'Dialog', {
      open: true, size: 'sm', title, description,
      onOpenChange: (open) => { if (!open) finish(false) },
      footer: [
        tel('Button', { key: 'no', variant: 'secondary', children: 'Cancel', onClick: () => finish(false) }),
        tel('Button', { key: 'yes', variant: danger ? 'danger' : 'primary', children: confirm, onClick: () => finish(true), 'data-confirm': 'yes', autoFocus: true }),
      ],
    })
  })
}
