#!/usr/bin/env node
// Serve a production web build with /api proxied to one local API. Responses
// stream through so SSE stays open.
//   node e2e/r47-preview.mjs --dist apps/web/dist --api http://127.0.0.1:3323 --port 3324
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  port: { type: 'string' },
  api: { type: 'string' },
  dist: { type: 'string' },
} })
for (const key of ['port', 'api', 'dist']) if (!values[key]) throw new Error(`missing --${key}`)
const port = Number(values.port)
if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('--port is not a valid port')
const api = new URL(values.api)
if (!['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname)) throw new Error('--api must be a local address')
const root = path.resolve(values.dist)
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon' }

function inside(file) {
  const real = path.resolve(file)
  return real === root || real.startsWith(`${root}${path.sep}`) ? real : null
}

http.createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', 'http://x')
  if (url.pathname.startsWith('/api') || url.pathname === '/healthz') {
    const stop = new AbortController()
    response.on('close', () => { if (!response.writableEnded) stop.abort() })
    try {
      const body = request.method === 'GET' || request.method === 'HEAD'
        ? undefined
        : await new Promise((resolve) => { const chunks = []; request.on('data', (chunk) => chunks.push(chunk)); request.on('end', () => resolve(Buffer.concat(chunks))) })
      const headers = { ...request.headers }
      headers.host = api.host
      const proxied = await fetch(new URL(`${url.pathname}${url.search}`, api), { method: request.method, headers, ...(body ? { body } : {}), signal: stop.signal })
      const out = Object.fromEntries(proxied.headers)
      // fetch already decompressed the body; the original lengths no longer fit.
      delete out['content-encoding']
      delete out['content-length']
      response.writeHead(proxied.status, out)
      if (proxied.body) await pipeline(Readable.fromWeb(proxied.body), response)
      else response.end()
    } catch (error) {
      if (stop.signal.aborted) return
      console.error(error)
      if (response.headersSent) response.destroy(error)
      else {
        response.writeHead(502, { 'content-type': 'text/plain' })
        response.end(String(error))
      }
    }
    return
  }
  let decoded = url.pathname
  try { decoded = decodeURIComponent(url.pathname) } catch { response.writeHead(400).end('bad path'); return }
  let file = inside(path.join(root, decoded))
  const info = file ? await stat(file).catch(() => null) : null
  if (!info?.isFile()) file = path.join(root, 'index.html')
  response.writeHead(200, { 'content-type': types[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' })
  createReadStream(file).pipe(response)
}).listen(port, '127.0.0.1', () => console.log(`preview ${port} -> ${api.href}`))
