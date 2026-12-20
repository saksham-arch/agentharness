import { createHash, timingSafeEqual } from 'node:crypto'

const equal = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
export const isLoopback = host => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)
export function authorizeHttp(req, core, { token, local = false, hosted = false } = {}) {
  const raw = String(req.headers.authorization ?? '')
  const bearer = raw.startsWith('Bearer ') ? raw.slice(7) : ''
  let basic = ''
  if (raw.startsWith('Basic ')) {
    const value = Buffer.from(raw.slice(6), 'base64').toString('utf8')
    if (value.startsWith('aho:')) basic = value.slice(4)
  }
  const master = !!token && (equal(bearer, token) || equal(basic, token))
  const pathname = new URL(req.url, 'http://local').pathname
  const ingest = req.method === 'POST' && /^\/(?:v1\/traces$|api\/ingest$|api\/threads\/[^/]+\/(?:events|checkpoints)$|api\/policy\/check$|api\/ops\/)/.test(pathname)
  const key = bearer && !master && ingest ? core.ws.checkKey(bearer) : null
  const scopedKey = !!key?.scopes?.includes('ingest')
  const origin = req.headers.origin
  const expectedOrigin = `${hosted || req.socket?.encrypted ? 'https' : 'http'}://${req.headers.host}`
  // Do not let arbitrary sites read or mutate a local owner workspace.
  if (origin && origin !== expectedOrigin) return { status: 403, error: 'Cross-origin requests are not allowed' }
  if (local && !isLoopback(new URL(`http://${req.headers.host}`).hostname)) return { status: 403, error: 'Unrecognized local host' }
  if (!master && !scopedKey && (token || !local)) return { status: 401, error: 'Sign in with username aho and the configured workspace access token' }
  if (core.ws.s.enforceKeys && ingest && !master && !scopedKey) return { status: 401, error: 'A workspace API key with ingest scope is required' }
  return null
}
