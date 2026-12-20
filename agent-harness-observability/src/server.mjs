// HTTP server: REST API + OTLP/HTTP JSON receiver + SSE live stream + dashboard.

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { Core, route } from './core.mjs'
import { authorizeHttp, isLoopback } from './http-auth.mjs'

const WEB = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'web')
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.webp': 'image/webp', '.png': 'image/png' }

// Static files and API answers are compressed for the client (Brotli, else gzip). Compressed static
// files are kept in memory per file version. Content-hashed bundle chunks are cached for a year;
// everything else is revalidated with an ETag, so an unchanged file costs a 304.
const COMPRESSIBLE = /\.(html|js|mjs|css|svg|json)$/
const packed = new Map()
const encodingFor = (req) => { const a = String(req.headers['accept-encoding'] ?? ''); return /\bbr\b/.test(a) ? 'br' : /\bgzip\b/.test(a) ? 'gzip' : null }
const compress = (buf, enc) => (enc === 'br' ? zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } }) : zlib.gzipSync(buf, { level: 9 }))
function serveStatic(req, res, file, url) {
  const st = fs.statSync(file)
  const etag = `W/"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`
  // Only content-hashed chunk names are safe to cache forever; everything else revalidates (a 304 when unchanged).
  const immutable = /^\/vendor\/tuff\/chunk-[A-Z0-9]+\.js$/.test(url)
  const headers = { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache', etag, vary: 'accept-encoding' }
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end() }
  const enc = COMPRESSIBLE.test(file) && st.size > 1024 ? encodingFor(req) : null
  if (!enc) { res.writeHead(200, { ...headers, 'content-length': st.size }); return fs.createReadStream(file).pipe(res) }
  const key = `${file}|${enc}`
  let hit = packed.get(key)
  if (!hit || hit.etag !== etag) { hit = { etag, body: compress(fs.readFileSync(file), enc) }; packed.set(key, hit) }
  res.writeHead(200, { ...headers, 'content-encoding': enc, 'content-length': hit.body.length })
  res.end(hit.body)
}

export function startServer({ port = Number(process.env.AHO_PORT ?? 7070), host = process.env.AHO_HOST ?? '127.0.0.1', dir, token = process.env.AHO_TOKEN, mode } = {}) {
  if (!isLoopback(host) && !token) throw new Error('Set AHO_TOKEN before binding to a network interface')
  const core = new Core({ dir, mode })
  const clients = new Set()
  core.store.on('change', (ev) => {
    const msg = `data: ${JSON.stringify({ type: ev.type, threadId: ev.threadId ?? ev.thread?.id ?? ev.id, count: ev.events?.length ?? ev.count, kinds: ev.events ? [...new Set(ev.events.map((e) => e.kind))] : undefined })}\n\n`
    for (const res of clients) res.write(msg)
  })

  const server = http.createServer(async (req, res) => {
    const url = req.url ?? '/'
    res.setHeader('cache-control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    let denied
    try { denied = authorizeHttp(req, core, { token, local: isLoopback(host) }) } catch { return send(res, 400, { error: 'Invalid request host' }) }
    if (denied) {
      if (denied.status === 401) res.setHeader('WWW-Authenticate', 'Basic realm="Harness Observatory", charset="UTF-8"')
      return send(res, denied.status, { error: denied.error })
    }
    if (req.method === 'OPTIONS') return res.end()

    if (url.startsWith('/api/stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      res.write(': connected\n\n')
      clients.add(res)
      const ping = setInterval(() => res.write(': ping\n\n'), 15000)
      req.on('close', () => { clients.delete(res); clearInterval(ping) })
      return
    }

    if (url.startsWith('/api/') || url.startsWith('/v1/')) {
      let body
      try {
        const raw = await readBody(req)
        body = raw ? (req.headers['content-type']?.includes('json') || /^[\[{]/.test(raw.trim()) ? JSON.parse(raw) : raw) : undefined
      } catch (err) { return send(res, 400, { error: `invalid body: ${err.message}` }) }
      const out = await route(core, req.method, url, body, req.headers)
      return send(res, out.status, out.body, req)
    }

    // Static dashboard
    let file
    try { file = path.resolve(WEB, '.' + decodeURIComponent(url.split('?')[0])) } catch { return send(res, 400, { error: 'Invalid URL' }) }
    if (file !== WEB && !file.startsWith(WEB + path.sep)) return send(res, 403, { error: 'forbidden' })
    if (url === '/' || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB, 'index.html')
    return serveStatic(req, res, file, url)
  })
  server.listen(port, host)
  return { server, core, url: `http://${host}:${port}` }
}

function send(res, status, body, req) {
  const json = Buffer.from(JSON.stringify(body))
  // Large answers (the fleet, event lists) are compressed; gzip at a low level keeps it cheap per request.
  const enc = req && json.length > 8192 ? encodingFor(req) : null
  if (!enc) { res.writeHead(status, { 'content-type': 'application/json' }); return res.end(json) }
  const out = enc === 'br' ? zlib.brotliCompressSync(json, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }) : zlib.gzipSync(json, { level: 5 })
  res.writeHead(status, { 'content-type': 'application/json', 'content-encoding': enc, vary: 'accept-encoding' })
  res.end(out)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => { size += c.length; if (size > 96 * 1024 * 1024) { reject(new Error('Request exceeds 96 MB')); req.destroy() } else chunks.push(c) })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}
