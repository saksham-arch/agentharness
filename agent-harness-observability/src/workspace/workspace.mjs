// Workspace administration: settings, members and roles, API keys, budgets and SLO
// targets, data handling, integrations, the approvals inbox and a hash-chained audit log.
// Everything is stored as local files in the data dir. External integrations are
// catalogued but never contacted: this build only records what it would send.

import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { newId } from '../schema.mjs'

export const ROLES = {
  Owner: 'Full control, including billing and deleting the workspace',
  Admin: 'Manage members, settings, keys, policies and runs',
  Security: 'Write policies, decide approvals, read the audit log',
  Engineer: 'Edit and annotate runs, manage incidents',
  Auditor: 'Read everything, including the audit log; change nothing',
  Viewer: 'Read runs and dashboards',
}

export const PERMISSIONS = {
  'runs.edit': ['Owner', 'Admin', 'Engineer'],
  'runs.delete': ['Owner', 'Admin'],
  'policy.write': ['Owner', 'Admin', 'Security'],
  'approvals.decide': ['Owner', 'Admin', 'Security'],
  'incidents.manage': ['Owner', 'Admin', 'Engineer'],
  'settings.write': ['Owner', 'Admin'],
  'keys.manage': ['Owner', 'Admin'],
  'audit.read': ['Owner', 'Admin', 'Security', 'Auditor'],
  'chain.apply': ['Owner', 'Admin', 'Engineer'],
  'registry.write': ['Owner', 'Admin', 'Engineer'],
  'registry.promote': ['Owner', 'Admin'],
}

export const INTEGRATIONS = [
  { id: 'okta', name: 'Okta', category: 'Single sign-on', desc: 'SAML 2.0 / OIDC sign-in and SCIM user provisioning' },
  { id: 'entra', name: 'Microsoft Entra ID', category: 'Single sign-on', desc: 'OIDC sign-in and group-to-role mapping' },
  { id: 'slack', name: 'Slack', category: 'Notifications', desc: 'Incident and approval notifications to channels' },
  { id: 'pagerduty', name: 'PagerDuty', category: 'Notifications', desc: 'Page on-call for critical and high incidents' },
  { id: 'email', name: 'Email', category: 'Notifications', desc: 'Digest and budget alerts by email' },
  { id: 'webhook', name: 'Webhooks', category: 'Notifications', desc: 'Signed JSON payloads for incidents, approvals and policy events' },
  { id: 'datadog', name: 'Datadog', category: 'Telemetry export', desc: 'Forward run metrics and OpenTelemetry spans' },
  { id: 'splunk', name: 'Splunk', category: 'SIEM', desc: 'Stream the audit log and security findings' },
  { id: 's3', name: 'Amazon S3', category: 'Archive', desc: 'Archive raw event logs past the retention window' },
  { id: 'jira', name: 'Jira', category: 'Ticketing', desc: 'Open tickets from incidents and eval regressions' },
  { id: 'github', name: 'GitHub', category: 'CI', desc: 'Post release-gate results on pull requests' },
]

const DEFAULTS = () => ({
  workspace: { name: 'Local workspace', deployment: 'Self-hosted', region: 'local', plan: 'Self-hosted' },
  members: [{ id: 'owner', name: 'You', email: '', role: 'Owner', team: '' }],
  defaultActor: 'owner',
  keys: [],
  budgets: {},
  slos: {},
  retention: { production: 90, staging: 30, eval: 180, default: 90 },
  redaction: { atIngest: false, secrets: true, emails: false },
  enforceKeys: false,
  integrations: {},
})

export class Workspace {
  constructor(dir) {
    this.dir = dir
    this.file = path.join(dir, 'settings.json')
    try { this.s = { ...DEFAULTS(), ...JSON.parse(fs.readFileSync(this.file, 'utf8')) } } catch { this.s = DEFAULTS(); this.save() }
    this.audit = new AuditLog(dir)
    this.approvals = new Approvals(dir)
    this.incidentsFile = path.join(dir, 'incidents.json')
    try { this.incidentState = JSON.parse(fs.readFileSync(this.incidentsFile, 'utf8')) } catch { this.incidentState = {} }
  }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.s, null, 2)) }
  saveIncidents() { fs.writeFileSync(this.incidentsFile, JSON.stringify(this.incidentState, null, 2)) }

  replace(settings) { this.s = { ...DEFAULTS(), ...settings }; this.save() }
  actor(id) { return this.s.members.find((m) => m.id === id) ?? this.s.members.find((m) => m.id === this.s.defaultActor) ?? this.s.members[0] }
  can(actor, perm) { return !perm || (PERMISSIONS[perm] ?? []).includes(actor?.role) }

  /** Public view of settings: key hashes never leave the server. */
  view() {
    return {
      ...this.s,
      keys: this.s.keys.map(({ hash, ...k }) => k),
      roles: ROLES, permissions: PERMISSIONS,
      integrations: INTEGRATIONS.map((i) => ({ ...i, status: this.s.integrations[i.id]?.status ?? 'not-connected' })),
    }
  }

  createKey(actor, { name, scopes = ['ingest'] }) {
    const secret = `aho_${randomBytes(18).toString('base64url')}`
    const key = { id: newId().slice(0, 8), name: name || 'Untitled key', prefix: secret.slice(0, 12), scopes, createdAt: Date.now(), createdBy: actor.name, lastUsedAt: null, hash: createHash('sha256').update(secret).digest('hex') }
    this.s.keys.push(key)
    this.save()
    return { ...key, hash: undefined, secret }
  }
  revokeKey(id) { const k = this.s.keys.find((x) => x.id === id); if (!k) return null; k.revokedAt = Date.now(); this.save(); return { ...k, hash: undefined } }
  checkKey(secret) {
    if (!secret) return null
    const h = createHash('sha256').update(secret).digest('hex')
    const k = this.s.keys.find((x) => x.hash === h && !x.revokedAt)
    if (k) { k.lastUsedAt = Date.now(); this.save() }
    return k ?? null
  }
}

/** Append-only, hash-chained audit log: editing or deleting any entry breaks verification. */
export class AuditLog {
  constructor(dir) {
    this.file = path.join(dir, 'audit.jsonl')
    this.entries = []
    try { for (const l of fs.readFileSync(this.file, 'utf8').split('\n')) if (l) this.entries.push(JSON.parse(l)) } catch {}
  }
  static hashOf(e) { const { hash, ...rest } = e; return createHash('sha256').update(JSON.stringify(rest)).digest('hex') }
  append(actor, action, target, details = {}, ts = Date.now()) {
    const prev = this.entries.at(-1)?.hash ?? 'genesis'
    const e = { seq: this.entries.length + 1, ts, actor: actor ? { id: actor.id, name: actor.name, role: actor.role } : { id: 'system', name: 'System', role: 'System' }, action, target, details, prev }
    e.hash = AuditLog.hashOf(e)
    this.entries.push(e)
    fs.appendFileSync(this.file, JSON.stringify(e) + '\n')
    return e
  }
  verify() {
    let prev = 'genesis'
    for (const e of this.entries) {
      if (e.prev !== prev || AuditLog.hashOf(e) !== e.hash) return { ok: false, brokenAt: e.seq, entries: this.entries.length }
      prev = e.hash
    }
    return { ok: true, entries: this.entries.length, head: prev }
  }
}

/** Approvals inbox: tool calls a policy held for a human decision. */
export class Approvals {
  constructor(dir) {
    this.file = path.join(dir, 'approvals.json')
    try { this.items = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { this.items = [] }
  }
  save() { fs.writeFileSync(this.file, JSON.stringify(this.items)) }
  create(a) {
    const item = { id: `apr_${newId().slice(0, 10)}`, status: 'pending', requestedAt: Date.now(), ...a }
    this.items.push(item)
    this.save()
    return item
  }
  get(id) { const a = this.items.find((x) => x.id === id); return a ? this.withExpiry(a) : null }
  withExpiry(a) { return a.status === 'pending' && Date.now() - a.requestedAt > 24 * 3600e3 ? { ...a, status: 'expired' } : a }
  list({ status, threadId } = {}) {
    return this.items.map((a) => this.withExpiry(a)).filter((a) => (!status || a.status === status) && (!threadId || a.threadId === threadId)).sort((a, b) => b.requestedAt - a.requestedAt)
  }
  decide(id, actor, decision, reason) {
    const a = this.items.find((x) => x.id === id)
    if (!a) return null
    if (this.withExpiry(a).status !== 'pending') throw Object.assign(new Error(`Approval is already ${this.withExpiry(a).status}`), { status: 409 })
    Object.assign(a, { status: decision === 'approve' ? 'approved' : 'denied', decidedBy: actor.name, decidedRole: actor.role, decidedAt: Date.now(), reason: reason ?? '' })
    this.save()
    return a
  }
}
