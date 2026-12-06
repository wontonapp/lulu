#!/usr/bin/env node
// agentd: the only in-sandbox helper process. OpenSandbox supplies execd for
// tool calls, so this stays tiny and does two things:
//
//   * 127.0.0.1:8788/healthz   liveness for the API and container healthcheck
//   * 0.0.0.0:8080             static preview of AGENTD_PUBLIC_DIR
//
// Previews are published by writing under /workspace/public; the gate in front
// of 8080 only lets signed URLs through. Serving rules: GET/HEAD only, index.html
// for directories, no listing, no traversal outside the public root (symlinks
// resolved), and no-store on HTML so a re-published page is never stale.
import { createReadStream } from 'node:fs'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'

const HEALTH_PORT = Number(process.env.AGENTD_PORT ?? 8788)
const PREVIEW_PORT = Number(process.env.AGENTD_PREVIEW_PORT ?? 8080)
const HOST = process.env.AGENTD_HOST ?? '0.0.0.0'
const WORKSPACE = process.env.AGENTD_WORKSPACE ?? '/workspace'
const PUBLIC_DIR = path.resolve(process.env.AGENTD_PUBLIC_DIR ?? path.join(WORKSPACE, 'public'))
const STARTED = Date.now()

const MIME = new Map(Object.entries({
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
}))

function json(response, status, body) {
  const payload = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  })
  response.end(payload)
}

// Map a request target to a real path under PUBLIC_DIR, or null.
// decodeURIComponent throws on malformed escapes; a NUL byte can smuggle
// truncation into syscalls; `..` is rejected after normalisation, then the
// resolved (symlink-free) path must still sit inside the resolved root.
async function resolvePublicPath(requestPath, rootReal) {
  let decoded
  try {
    decoded = decodeURIComponent(requestPath)
  } catch {
    return { status: 400 }
  }
  if (decoded.includes('\0')) return { status: 400 }

  const normalised = path.posix.normalize(decoded)
  if (normalised.includes('..')) return { status: 400 }

  const candidate = path.join(rootReal, normalised === '/' ? 'index.html' : normalised)
  let real
  try {
    real = await realpath(candidate)
  } catch {
    return { status: 404 }
  }
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return { status: 404 }

  const info = await stat(real).catch(() => null)
  if (!info) return { status: 404 }
  if (info.isDirectory()) {
    const index = path.join(real, 'index.html')
    const indexInfo = await stat(index).catch(() => null)
    if (!indexInfo?.isFile()) return { status: 404 }
    return { file: index, info: indexInfo }
  }
  if (!info.isFile()) return { status: 404 }
  return { file: real, info }
}

const preview = createServer(async (request, response) => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain' })
    response.end('method not allowed\n')
    return
  }

  const url = new URL(request.url ?? '/', 'http://preview.invalid')
  let rootReal
  try {
    rootReal = await realpath(PUBLIC_DIR)
  } catch {
    json(response, 503, { error: 'preview directory missing' })
    return
  }

  const resolved = await resolvePublicPath(url.pathname, rootReal)
  if (!resolved.file) {
    json(response, resolved.status ?? 404, { error: resolved.status === 400 ? 'bad path' : 'not found' })
    return
  }

  const extension = path.extname(resolved.file).toLowerCase()
  const headers = {
    'content-type': MIME.get(extension) ?? 'application/octet-stream',
    'content-length': resolved.info.size,
    'last-modified': resolved.info.mtime.toUTCString(),
    'cache-control': extension === '.html' || extension === '.htm' ? 'no-store' : 'no-cache',
    'x-content-type-options': 'nosniff',
  }
  response.writeHead(200, headers)
  if (request.method === 'HEAD') {
    response.end()
    return
  }
  createReadStream(resolved.file).on('error', () => response.destroy()).pipe(response)
})

const health = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://health.invalid')
  if (url.pathname === '/healthz') {
    json(response, 200, {
      status: 'ok',
      role: 'agentd',
      pid: process.pid,
      uptimeMs: Date.now() - STARTED,
      node: process.version,
      workspace: WORKSPACE,
      publicDir: PUBLIC_DIR,
      previewPort: PREVIEW_PORT,
    })
    return
  }
  json(response, 404, { error: 'not found' })
})

await mkdir(PUBLIC_DIR, { recursive: true }).catch(() => {})

preview.listen(PREVIEW_PORT, HOST, () => {
  console.log(`agentd preview on ${HOST}:${PREVIEW_PORT} (root ${PUBLIC_DIR})`)
})
health.listen(HEALTH_PORT, HOST, () => {
  console.log(`agentd health on ${HOST}:${HEALTH_PORT}`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    preview.close()
    health.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 2_000).unref()
  })
}
