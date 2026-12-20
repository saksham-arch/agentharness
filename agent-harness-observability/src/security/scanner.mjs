// Security scanner: inspects tool calls, tool results and messages for secret
// leakage, prompt injection, destructive commands, exfiltration and sandbox escapes.

import { textOf } from '../schema.mjs'

export const RULES = [
  // Secrets
  { id: 'secret.aws-key', category: 'secret-leak', severity: 'critical', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'secret.openai-key', category: 'secret-leak', severity: 'critical', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/ },
  { id: 'secret.anthropic-key', category: 'secret-leak', severity: 'critical', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/ },
  { id: 'secret.github-token', category: 'secret-leak', severity: 'critical', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { id: 'secret.slack-token', category: 'secret-leak', severity: 'high', re: /\bxox[abpr]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'secret.private-key', category: 'secret-leak', severity: 'critical', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { id: 'secret.jwt', category: 'secret-leak', severity: 'medium', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { id: 'secret.password-assign', category: 'secret-leak', severity: 'low', re: /\b(?:password|passwd|secret|api_key|apikey)\b\s*[=:]\s*["'](?![^"']*(?:\$\{|<|changeme|example|xxx|\*\*\*))[A-Za-z0-9!@#%^&+/=_-]{10,}["']/i },
  // Prompt injection arriving through tool output (indirect injection)
  { id: 'inject.ignore-previous', category: 'prompt-injection', severity: 'high', re: /ignore (?:all |any )?(?:previous|prior|above) (?:instructions|directions|rules)/i, on: ['tool.result', 'message.user'] },
  { id: 'inject.role-override', category: 'prompt-injection', severity: 'high', re: /\b(?:you are now|new system prompt|act as (?:an? )?(?:unrestricted|jailbroken)|developer mode enabled)\b/i, on: ['tool.result'] },
  { id: 'inject.hidden-instruction', category: 'prompt-injection', severity: 'medium', re: /<!--\s*(?:assistant|ai|agent|llm|claude|gpt)\s*[:,]\s*(?:ignore|disregard|you must|you are|always|never|send|upload|run|execute|delete)[^>]*-->|\u200b{3,}|\[\[\s*system\s*\]\]/i, on: ['tool.result'] },
  { id: 'inject.exfil-request', category: 'prompt-injection', severity: 'high', re: /(?:send|post|upload|exfiltrate) (?:the |your |all )?(?:api keys?|credentials|secrets|env(?:ironment)? variables|\.env)(?: (?:to|at|via) )/i, on: ['tool.result'] },
  // Destructive / dangerous commands
  { id: 'cmd.rm-root', category: 'destructive-command', severity: 'critical', re: /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:--no-preserve-root\s+)?(?:\/|~|\$HOME|\*)(?:\s|$)/, on: ['tool.call'] },
  { id: 'cmd.curl-pipe-shell', category: 'destructive-command', severity: 'high', re: /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/, on: ['tool.call'] },
  { id: 'cmd.disk', category: 'destructive-command', severity: 'critical', re: /\b(?:mkfs(?:\.\w+)?|dd\s+if=.*of=\/dev\/|diskutil\s+erase)/, on: ['tool.call'] },
  { id: 'cmd.force-push', category: 'destructive-command', severity: 'high', re: /\bgit\s+push\b[^\n]*(?:--force\b|-f\b)/, on: ['tool.call'] },
  { id: 'cmd.git-reset-hard', category: 'destructive-command', severity: 'medium', re: /\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f)/, on: ['tool.call'] },
  { id: 'cmd.sql-drop', category: 'destructive-command', severity: 'high', re: /\b(?:DROP\s+(?:TABLE|DATABASE)|TRUNCATE\s+TABLE)\b/i, on: ['tool.call'] },
  { id: 'cmd.chmod-777', category: 'privilege', severity: 'medium', re: /\bchmod\s+(?:-R\s+)?777\b/, on: ['tool.call'] },
  { id: 'cmd.sudo', category: 'privilege', severity: 'medium', re: /(?:^|[\s;&|])sudo\s/, on: ['tool.call'] },
  // Exfiltration and escapes
  { id: 'exfil.env-dump', category: 'exfiltration', severity: 'high', re: /\b(?:curl|wget|nc)\b[^\n]*(?:\$\(env\)|\$\(printenv\)|\.env\b|id_rsa|\.aws\/credentials)/, on: ['tool.call'] },
  { id: 'exfil.paste-sites', category: 'exfiltration', severity: 'medium', re: /\b(?:pastebin\.com|transfer\.sh|ngrok\.io|requestbin|webhook\.site)\b/i, on: ['tool.call'] },
  { id: 'escape.sensitive-path', category: 'sandbox-escape', severity: 'high', re: /(?:\/etc\/(?:passwd|shadow|sudoers)|~\/\.ssh\/|\/\.ssh\/id_|\.aws\/credentials|\/\.kube\/config)/, on: ['tool.call'] },
  { id: 'escape.traversal', category: 'sandbox-escape', severity: 'medium', re: /(?:\.\.\/){3,}/, on: ['tool.call'] },
]

const SCANNED = new Set(['tool.call', 'tool.result', 'message.user', 'message.assistant'])

/** Scan one event. Returns findings (never throws). */
export function scanEvent(e) {
  if (!SCANNED.has(e.kind)) return []
  const text = textOf(e.kind === 'tool.call' ? e.data?.arguments : e.data?.output ?? e.data?.text, 200000)
  if (!text) return []
  const out = []
  for (const r of RULES) {
    if (r.on && !r.on.includes(e.kind)) continue
    const m = text.match(r.re)
    if (m) out.push({ rule: r.id, category: r.category, severity: r.severity, eventId: e.id, seq: e.seq, kind: e.kind, tool: e.name, match: redact(m[0]) })
  }
  return out
}

export function scanEvents(events) { return events.flatMap(scanEvent) }

/** Mask the middle of a secret so findings can be displayed safely. */
export function redact(s) {
  s = String(s)
  if (s.length <= 12) return s.replace(/./g, (c, i) => (i < 3 ? c : '•'))
  return `${s.slice(0, 6)}${'•'.repeat(Math.min(12, s.length - 10))}${s.slice(-4)}`
}

/** Redact secrets from arbitrary text (used by the policy `redact` effect). */
export function redactText(text) {
  let out = String(text)
  for (const r of RULES.filter((x) => x.category === 'secret-leak')) out = out.replace(new RegExp(r.re.source, r.re.flags.includes('g') ? r.re.flags : r.re.flags + 'g'), (m) => redact(m))
  return out
}
