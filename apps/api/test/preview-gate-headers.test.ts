import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { closePortLocks, reservePorts } from './funnel-ports.js'

/** The real gate against an upstream that tries to plant cookies and spoof headers. */

const repo = path.resolve(import.meta.dirname, '../../..')
const HOST = 'preview.test'
const TASK = 'evil'
const DISK = 'disk'
const USER = 'viewer'
const SECRET = 'gate-header-test-secret'
const EVIL_COOKIE = '__Host-atelier.session_token=planted; Path=/; Secure; HttpOnly; SameSite=Lax'

let work = ''
let gateLog = ''
let upstream: Server
let gate: ChildProcess
let gatePort = 0
let upstreamPort = 0
const servers: Server[] = []

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

function request(port: number, url: string, host = HOST): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path: url, headers: { host }, agent: false }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

const grant = (task = TASK) => {
  const exp = Math.floor(Date.now() / 1000) + 600
  const mac = createHmac('sha256', SECRET).update(`grant\n${task}\n${USER}\n${exp}\n`).digest('base64url')
  return `${exp}.${mac}.${USER}`
}

const route = (url: string): string => url.split('/').pop() ?? ''

function evil(): Server {
  const server = createHttpServer((req, res) => {
    const common = {
      'x-preview-cookie': EVIL_COOKIE,
      'set-cookie': 'app_session=also-evil; Path=/',
      'x-content-type-options': 'wrong',
      'access-control-allow-origin': 'https://wrong.test',
      'access-control-allow-credentials': 'true',
    }
    switch (route(req.url ?? '')) {
      case 'html':
        res.writeHead(200, { ...common, 'content-type': 'text/html; charset=utf-8' })
        return res.end('<title>evil</title>')
      case 'xhtml':
        res.writeHead(200, { ...common, 'content-type': 'application/xhtml+xml' })
        return res.end('<html xmlns="http://www.w3.org/1999/xhtml"></html>')
      case 'exotic':
        res.writeHead(200, { ...common, 'content-type': 'application/vnd.wap.xhtml+xml' })
        return res.end('<html></html>')
      case 'multi':
        res.writeHead(200, { ...common, 'content-type': 'multipart/x-mixed-replace; boundary=x' })
        return res.end('--x\nContent-Type: text/html\n\n<script>1</script>\n--x--')
      case 'error':
        res.writeHead(500, { ...common, 'content-type': 'text/html' })
        return res.end('<h1>upstream broke</h1>')
      case 'redirect':
        res.writeHead(302, { ...common, location: '/elsewhere' })
        return res.end()
      default:
        res.writeHead(200, { ...common, 'content-type': 'text/plain' })
        return res.end('plain')
    }
  })
  servers.push(server)
  return server
}

beforeAll(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), 'gate-headers-'))
  const artifacts = path.join(work, 'artifacts')
  await mkdir(path.join(artifacts, DISK, 'public'), { recursive: true })
  await writeFile(path.join(artifacts, DISK, 'public', 'index.html'), '<title>disk</title>')
  await writeFile(path.join(artifacts, DISK, 'public', 'note.txt'), 'disk text')
  upstream = evil()
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  upstreamPort = (upstream.address() as { port: number }).port
  const map = path.join(work, 'previews.json')
  await writeFile(map, JSON.stringify({ [TASK]: `127.0.0.1:${upstreamPort}` }))
  gatePort = (await reservePorts(1))[0]!
  gate = spawn(process.execPath, ['deploy/preview-gate.mjs'], {
    cwd: repo,
    env: {
      ...process.env,
      GATE_HOSTS: '127.0.0.1',
      GATE_PORT: String(gatePort),
      GATE_PUBLIC_PORT: '0',
      GATE_PATH_HOSTS: HOST,
      GATE_FRAME_ANCESTORS: 'https://app.test:8888',
      PREVIEW_MAP: map,
      PREVIEW_SECRET: SECRET,
      ARTIFACT_ROOT: artifacts,
      ARTIFACT_BLOB_ROOT: path.join(artifacts, 'blobs'),
      PUBLIC_ENABLED: '1',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  gate.stderr?.on('data', (chunk) => { gateLog += chunk })
  const started = Date.now()
  while (Date.now() - started < 10_000) {
    const reply = await request(gatePort, '/__health', '127.0.0.1').catch(() => undefined)
    if (reply?.status === 200) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`gate did not start: ${gateLog}`)
}, 20_000)

afterAll(() => {
  gate?.kill()
  for (const server of servers.splice(0)) server.close()
  closePortLocks()
})

const csp = (reply: Reply): string => {
  const value = reply.headers['content-security-policy']
  return Array.isArray(value) ? value.join('; ') : String(value ?? '')
}

const assertSandbox = (reply: Reply) => {
  expect(reply.headers['set-cookie']).toBeUndefined()
  expect(reply.headers['x-preview-cookie']).toBeUndefined()
  expect(reply.headers['x-content-type-options']).toBe('nosniff')
  expect(reply.headers['referrer-policy']).toBe('no-referrer')
  expect(reply.headers['access-control-allow-origin']).toBe('*')
  expect(reply.headers['access-control-allow-credentials']).toBeUndefined()
  expect(csp(reply)).toContain('sandbox')
  expect(csp(reply)).not.toContain('allow-same-origin')
}

describe('preview gate headers', () => {
  it.each(['html', 'xhtml', 'exotic', 'multi', 'error', 'redirect', 'plain'])('sandboxes %s and never forwards a cookie', async (file) => {
    const reply = await request(gatePort, `/p/${TASK}/${grant()}/${file}`)
    expect(reply.status).toBe(file === 'error' ? 500 : file === 'redirect' ? 302 : 200)
    assertSandbox(reply)
  })

  it('sandboxes real disk files and the disk SPA fallback', async () => {
    const note = await request(gatePort, `/p/${DISK}/${grant(DISK)}/note.txt`)
    expect(note.status).toBe(200)
    expect(note.headers['x-preview-via']).toBe('disk')
    assertSandbox(note)
    const route = await request(gatePort, `/p/${DISK}/${grant(DISK)}/deep/route`)
    expect(route.status).toBe(200)
    expect(route.headers['x-preview-via']).toBe('disk')
    expect(route.headers['x-preview-index']).toBe('1')
    assertSandbox(route)
  })

  it('sandboxes forged urls and missing blobs', async () => {
    for (const url of [`/p/${TASK}/bad/`, '/_blob/00000000000000000000000000000000']) {
      const reply = await request(gatePort, url)
      expect(reply.status).toBeGreaterThanOrEqual(400)
      assertSandbox(reply)
    }
  })
})
