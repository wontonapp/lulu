#!/usr/bin/env node
// Picker injection tests for the preview gate: archive HTML, gzip upstream,
// untouched binaries, and a page that carries its own CSP meta tag.
import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { createServer, request } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const root = path.resolve(import.meta.dirname, '..')
const dir = await mkdtemp(path.join(os.tmpdir(), 'gate-pick-'))
const artifacts = path.join(dir, 'artifacts')
const secret = 'test-secret-0123456789'
const body = (html) => `<!doctype html><html><head><title>x</title></head><body>${html}</body></html>`

await mkdir(path.join(artifacts, 't1', 'public'), { recursive: true })
await writeFile(path.join(artifacts, 't1', 'public', 'page.html'), body('<button>买</button>'))
await writeFile(path.join(artifacts, 't1', 'public', 'csp.html'), '<html><head><meta http-equiv="Content-Security-Policy" content="script-src \'self\'"></head><body>csp</body></html>')
await writeFile(path.join(artifacts, 't1', 'public', 'data.txt'), 'plain text')

const upstream = createServer((req, res) => {
  if (req.url === '/big') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.write('<html><body>')
    for (let i = 0; i < 17 * 1024; i += 1) res.write('x'.repeat(1024))
    res.end('END</body></html>')
    return
  }
  if (req.url === '/gz') {
    const data = gzipSync(Buffer.from(body('压缩')))
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip', 'content-length': data.length })
    res.end(data)
    return
  }
  res.writeHead(200, { 'content-type': 'text/plain' })
  res.end('upstream text')
})
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve))
const upPort = upstream.address().port

const api = createServer((req, res) => {
  res.writeHead(req.url?.startsWith('/api/tasks/') ? 200 : 404, { 'content-type': 'application/json' })
  res.end('{}')
})
await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve))

const gatePort = await new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => {
    const port = probe.address().port
    probe.close(() => resolve(port))
  })
})
const env = {
  ...process.env,
  GATE_HOSTS: '127.0.0.1',
  GATE_PORT: String(gatePort),
  GATE_PUBLIC_PORT: '0',
  GATE_PATH_HOSTS: '127.0.0.1',
  GATE_FRAME_ANCESTORS: 'http://127.0.0.1:3020',
  GATE_PICK_FILE: path.join(root, 'deploy', 'zing', 'pick.js'),
  ARTIFACT_ROOT: artifacts,
  PREVIEW_MAP: path.join(dir, 'map.json'),
  PREVIEW_SECRET: secret,
  API_URL: `http://127.0.0.1:${api.address().port}`,
}
await writeFile(env.PREVIEW_MAP, JSON.stringify({ t2: `127.0.0.1:${upPort}` }))
const gate = spawn(process.execPath, [path.join(root, 'deploy', 'preview-gate.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] })
await new Promise((resolve, reject) => {
  gate.stdout.on('data', (chunk) => {
    if (chunk.toString().includes('listening')) resolve()
  })
  gate.on('exit', (code) => reject(new Error(`gate exited ${code}`)))
  setTimeout(() => reject(new Error('gate did not start')), 5_000)
})

const exp = Math.floor(Date.now() / 1000) + 60
const user = 'test-user'
const grant = (task) => `${exp}.${createHmac('sha256', secret).update(`grant\n${task}\n${user}\n${exp}\n`).digest('base64url')}.${user}`
function raw(reqPath, headers) {
  return new Promise((resolve, reject) => {
    const call = request({ host: '127.0.0.1', port: gatePort, path: reqPath, headers }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    call.on('error', reject)
    call.end()
  })
}
function get(p, headers = {}) {
  const [task, ...rest] = p.split('/')
  return raw(`/p/${task}/${grant(task)}/${rest.join('/')}`, headers)
}

const results = []
async function check(label, run, assert) {
  const response = await run()
  const detail = assert(response)
  results.push({ label, ok: detail === true, detail: detail === true ? response.status : `${detail} status=${response.status} body=${response.body?.slice(0, 120)}` })
}

try {
  await check('archive html gets the picker', () => get('t1/page.html'), (r) =>
    r.status === 200 && r.headers['x-preview-pick'] === '1' && r.body.includes('localStorage') && r.body.includes('src="/__zing/pick.js"') && r.body.includes('src="/__zing/zing.js"') && r.body.indexOf('__zing/pick.js') < r.body.indexOf('</head>') && r.body.includes('立即') === false)
  await check('csp page still gets it', () => get('t1/csp.html'), (r) => r.status === 200 && r.body.includes('__zing/pick.js') && r.body.includes('__zing/zing.js') && r.body.includes("script-src 'self'"))
  await check('gzip upstream is decoded and injected', () => get('t2/gz'), (r) => r.status === 200 && !r.headers['content-encoding'] && r.body.includes('压缩') && r.body.includes('__zing/pick.js') && r.body.includes('__zing/zing.js'))
  await check('oversized html streams through untouched', () => get('t2/big'), (r) => r.status === 200 && r.body.endsWith('END</body></html>') && !r.headers['x-preview-pick'] && r.body.length > 16 * 1024 * 1024)
  await check('non-html upstream passes through', () => get('t2/plain'), (r) => r.status === 200 && r.body === 'upstream text')
  await check('binary archive passes through', () => get('t1/data.txt'), (r) => r.status === 200 && r.body === 'plain text' && !r.headers['x-preview-pick'])
  await check('picker script is served', () => raw('/__zing/pick.js'), (r) => r.status === 200 && r.headers['content-type']?.includes('javascript') && r.body.includes('zing:picked'))
  await check('page runtime is served', () => raw('/__zing/zing.js'), (r) => r.status === 200 && r.headers['content-type']?.includes('javascript') && r.body.includes('window.zing'))
  await check('bad grant is refused', () => raw(`/p/t1/${exp}.bad.${user}/page.html`), (r) => r.status === 403)
} finally {
  gate.kill()
  upstream.close()
  api.close()
  await rm(dir, { recursive: true, force: true })
}

for (const result of results) console.log(`${result.ok ? 'ok  ' : 'FAIL'} ${result.label} -> ${JSON.stringify(result.detail)}`)
process.exit(results.every((result) => result.ok) ? 0 : 1)
