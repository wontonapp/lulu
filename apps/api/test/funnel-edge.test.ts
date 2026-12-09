import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http'
import { connect as netConnect } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import WebSocket from 'ws'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { closePortLocks, reservePorts } from './funnel-ports.js'

import { buildApp, type BuiltApp } from '../src/app.js'

/**
 * The funnel entry as tailscaled delivers it: TLS ends at the ingress, the
 * request arrives on loopback with X-Forwarded-For = visitor, https and the
 * ts.net host. Runs the real edge config so per-visitor keys, the https
 * proto and the preview origin are proven on nginx, not by reading config.
 * Container start and the stub's slow route are real time; poll for the
 * condition instead of waiting a guessed duration.
 */

const repo = path.resolve(import.meta.dirname, '../../..')
const edgeDir = path.join(repo, 'deploy/edge')
// The funnel entry comes from the one list the edge, gate and API share.
const sources = JSON.parse(readFileSync(path.join(repo, 'deploy/preview-sources.json'), 'utf8')) as {
  parents: { parent: string; preview: string; funnel?: boolean }[]
}
const funnelEntry = sources.parents.find((entry) => entry.funnel === true)
if (!funnelEntry) throw new Error('preview-sources.json has no funnel entry')
const publicEntry = sources.parents.find((entry) => (entry as { public?: boolean }).public === true && !entry.funnel)
if (!publicEntry) throw new Error('preview-sources.json has no public entry')
// Public entry is the same hostname on two ports; funnel names have no port.
const HOST = new URL(publicEntry.parent).hostname
const PREVIEW = new URL(publicEntry.preview).hostname
const APP_ORIGIN = new URL(publicEntry.parent).origin
const PREVIEW_ORIGIN = new URL(publicEntry.preview).origin
const FUNNEL = new URL(funnelEntry.parent).hostname
const FUNNEL_PREVIEW = new URL(funnelEntry.preview).hostname
const VISITOR = '203.0.113.5'
const OFFICE = '8.8.8.8'
const IMAGE = 'nginx:1.30.2-alpine'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface Ports {
  p80: number
  p443: number
  p3020: number
  p3025: number
  p3027: number
  p3080: number
  p3443: number
  p3444: number
  p3040: number
  p3041: number
  pLan: number
}

interface Rendered {
  dir: string
  web: string
  ports: Ports
}

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

const containers: string[] = []
const servers: Server[] = []
let work = ''
let built: BuiltApp | undefined
let api = ''
let preview = ''
let slow = ''

function request(port: number, url: string, headers: Record<string, string> = {}, method = 'GET', body?: string): Promise<Reply> {
  const { promise, resolve, reject } = Promise.withResolvers<Reply>()
  const req = httpRequest({ host: '127.0.0.1', port, path: url, method, headers, agent: false }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (chunk: Buffer) => chunks.push(chunk))
    res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
  })
  req.on('error', reject)
  req.end(body)
  return promise
}

/**
 * frpc's relay shape: a PROXY v2 header, then TLS, then HTTP/1.1. The visitor
 * address must survive into nginx's $remote_addr.
 */
function relayRequest(port: number, host: string, path: string, headers: Record<string, string> = {}, visitor = VISITOR, method = 'GET', body = ''): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const raw = netConnect({ host: '127.0.0.1', port }, () => {
      const source = visitor.split('.').map(Number)
      const header = Buffer.alloc(28)
      Buffer.from([0x0d, 0x0a, 0x0d, 0x0a, 0x00, 0x0d, 0x0a, 0x51, 0x55, 0x49, 0x54, 0x0a]).copy(header)
      header[12] = 0x21
      header[13] = 0x11
      header.writeUInt16BE(12, 14)
      Buffer.from(source).copy(header, 16)
      Buffer.from([127, 0, 0, 1]).copy(header, 20)
      header.writeUInt16BE(51234, 24)
      header.writeUInt16BE(port, 26)
      raw.write(header)
      const socket = tlsConnect({ socket: raw, servername: host, rejectUnauthorized: false }, () => {
        const lines = [`${method} ${path} HTTP/1.1`, `Host: ${host}`, 'Connection: close', `Content-Length: ${Buffer.byteLength(body)}`]
        for (const [key, value] of Object.entries(headers)) lines.push(`${key}: ${value}`)
        socket.write(`${lines.join('\r\n')}\r\n\r\n${body}`)
      })
      const chunks: Buffer[] = []
      socket.on('data', (chunk: Buffer) => chunks.push(chunk))
      socket.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        const split = text.indexOf('\r\n\r\n')
        if (split < 0) return reject(new Error(`short relay reply: ${text}`))
        const head = text.slice(0, split).split('\r\n')
        const status = Number(head[0]?.split(' ')[1] ?? 0)
        const out: Record<string, string | string[]> = {}
        for (const line of head.slice(1)) {
          const at = line.indexOf(':')
          if (at > 0) {
            const key = line.slice(0, at).toLowerCase()
            const value = line.slice(at + 1).trim()
            const old = out[key]
            out[key] = old === undefined ? value : Array.isArray(old) ? [...old, value] : [old, value]
          }
        }
        resolve({ status, headers: out, body: text.slice(split + 4) })
      })
      socket.on('error', reject)
    })
    raw.on('error', reject)
  })
}

/** A response kept open by the stub; resolves once its headers arrived. */
function hold(port: number, xff: string, url = '/api/slow', headers: Record<string, string> = {}): Promise<{ status: number; release: () => void }> {
  const { promise, resolve } = Promise.withResolvers<{ status: number; release: () => void }>()
  const req = httpRequest({ host: '127.0.0.1', port, path: url, headers: { 'x-forwarded-for': xff, ...headers }, agent: false }, (res) => {
    resolve({ status: res.statusCode ?? 0, release: () => res.destroy() })
  })
  req.on('error', () => undefined)
  req.end()
  return promise
}

function stub(): Server {
  const server = createHttpServer((req, res) => {
    const reply = () => {
      const body = JSON.stringify({
        host: req.headers.host ?? '',
        real: req.headers['x-real-ip'] ?? '',
        xff: req.headers['x-forwarded-for'] ?? '',
        proto: req.headers['x-forwarded-proto'] ?? '',
        source: req.headers['x-zing-source'] ?? '',
        cookie: req.headers.cookie ?? '',
        edge: req.headers['x-zing-edge'] ?? '',
      })
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'set-cookie': 'app_session=leak; Path=/; HttpOnly', 'x-preview-cookie': 'atelier_preview=ticket; Path=/; HttpOnly' })
      res.end(body)
    }
    if (req.url !== '/api/slow') return reply()
    // Headers at once, body later: the connection stays counted while held.
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write(' ')
    setTimeout(() => res.end('{}'), 20_000)
  })
  servers.push(server)
  return server
}

const render = (text: string, pairs: [string, string][]): string =>
  pairs.reduce((value, [from, to]) => value.replaceAll(from, to), text)

async function writeRendered(): Promise<Rendered> {
  const dir = await mkdtemp(path.join(work, 'edge-'))
  const web = path.join(dir, 'web')
  await mkdir(web)
  await mkdir(path.join(dir, 'tls'))
  await mkdir(path.join(dir, 'tls-lan'))
  await writeFile(path.join(web, 'index.html'), '<!doctype html><title>e</title>')
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${HOST}`,
    '-addext', `subjectAltName=DNS:${HOST},DNS:page.atelier.test,DNS:zing.atelier.test`,
    '-keyout', path.join(dir, 'tls/privkey.pem'), '-out', path.join(dir, 'tls/fullchain.pem'),
  ], { stdio: 'ignore' })
  execFileSync('cp', [path.join(dir, 'tls/fullchain.pem'), path.join(dir, 'tls/privkey.pem'), path.join(dir, 'tls-lan/')])

  const [p80, p443, p3020, p3025, p3027, p3080, p3443, p3444, p3040, p3041, pLan] = await reservePorts(11) as [number, number, number, number, number, number, number, number, number, number, number]
  const ports: Ports = { p80, p443, p3020, p3025, p3027, p3080, p3443, p3444, p3040, p3041, pLan }

  const conf = await readFile(path.join(edgeDir, 'nginx.conf'), 'utf8')
  const rendered = render(conf, [
    ['127.0.0.1:3024', `127.0.0.1:${preview}`],
    ['listen 127.0.0.1:3040 default_server', `listen 127.0.0.1:${ports.p3040} default_server`],
    ['listen 127.0.0.1:3041 default_server', `listen 127.0.0.1:${ports.p3041} default_server`],
    ['listen 127.0.0.1:3080 proxy_protocol default_server', `listen 127.0.0.1:${ports.p3080} proxy_protocol default_server`],
    ['listen 127.0.0.1:3443 ssl proxy_protocol default_server', `listen 127.0.0.1:${ports.p3443} ssl proxy_protocol default_server`],
    ['listen 127.0.0.1:3444 ssl proxy_protocol default_server', `listen 127.0.0.1:${ports.p3444} ssl proxy_protocol default_server`],
    ['listen 127.0.0.1:3444 ssl proxy_protocol;', `listen 127.0.0.1:${ports.p3444} ssl proxy_protocol;`],
    ['listen 127.0.0.1:3443 ssl proxy_protocol;', `listen 127.0.0.1:${ports.p3443} ssl proxy_protocol;`],
    ['listen 443 ssl default_server', `listen ${ports.p443} ssl default_server`],
    ['listen 443 ssl;', `listen ${ports.p443} ssl;`],
    ['listen 80 default_server', `listen ${ports.p80} default_server`],
    ['listen 3020 default_server', `listen ${ports.p3020} default_server`],
    ['listen 3025 ssl default_server', `listen ${ports.p3025} ssl default_server`],
    ['listen 3025 ssl;', `listen ${ports.p3025} ssl;`],
    ['listen 3027 default_server', `listen ${ports.p3027} default_server`],
  ])
  await writeFile(path.join(dir, 'nginx.conf'), rendered)
  await writeFile(path.join(dir, 'locations.conf'), render(await readFile(path.join(edgeDir, 'locations.conf'), 'utf8'), [
    ['127.0.0.1:3026', `127.0.0.1:${api}`],
  ]))
  await writeFile(path.join(dir, 'locations-slow.conf'), render(await readFile(path.join(edgeDir, 'locations.conf'), 'utf8'), [
    ['127.0.0.1:3026', `127.0.0.1:${slow}`],
  ]))
  await writeFile(path.join(dir, 'preview.conf'), render(await readFile(path.join(edgeDir, 'preview.conf'), 'utf8'), [
    ['127.0.0.1:3024', `127.0.0.1:${preview}`],
  ]))
  await writeFile(path.join(dir, 'sse.conf'), render(await readFile(path.join(edgeDir, 'sse.conf'), 'utf8'), [
    ['127.0.0.1:3026', `127.0.0.1:${api}`],
  ]))
  await writeFile(path.join(dir, 'direct.conf'), await readFile(path.join(edgeDir, 'direct.conf'), 'utf8'))
  await writeFile(path.join(dir, 'lan.conf'), render(await readFile(path.join(edgeDir, 'lan.conf'), 'utf8'), [
    ['listen 443 ssl;', `listen ${ports.pLan} ssl;`],
  ]))
  await writeFile(path.join(dir, 'edge-secret.conf'), 'map $host $zing_edge { default "edge"; }\n')
  await writeFile(path.join(dir, 'lan-zone.conf'), 'geo $remote_is_office {\n default 0;\n}\ngeo $remote_is_local {\n default 0;\n 127.0.0.0/8 1;\n}\n')
  await writeFile(path.join(dir, 'http-redirect.conf'), 'return 301 https://$tls_host$request_uri;\n')
  const csp = execFileSync('bash', [path.join(repo, 'scripts/preview-sources.sh'), 'csp'], { encoding: 'utf8' })
  await writeFile(path.join(dir, 'preview-csp.conf'), `add_header Content-Security-Policy "${csp.trim()}" always;\n`)
  await writeFile(path.join(dir, 'funnel-preview.conf'), `set $zing_preview https://${FUNNEL_PREVIEW};\n`)
  return { dir, web, ports }
}

function startEdge(name: string, rendered: Rendered, locations: string): void {
  execFileSync('cp', [path.join(rendered.dir, locations), path.join(rendered.dir, 'active-locations.conf')])
  const mounts = [
    [`${rendered.dir}/nginx.conf`, '/etc/nginx/nginx.conf'],
    [`${rendered.dir}/active-locations.conf`, '/etc/nginx/conf.d/default.conf'],
    [`${rendered.dir}/preview.conf`, '/etc/nginx/conf.d/preview.conf'],
    [`${rendered.dir}/sse.conf`, '/etc/nginx/conf.d/sse.conf'],
    [`${rendered.dir}/direct.conf`, '/etc/nginx/conf.d/direct.conf'],
    [`${rendered.dir}/lan.conf`, '/etc/nginx/conf.d/lan.conf'],
    [`${rendered.dir}/edge-secret.conf`, '/etc/nginx/conf.d/edge-secret.conf'],
    [`${rendered.dir}/lan-zone.conf`, '/etc/nginx/conf.d/lan-zone.conf'],
    [`${rendered.dir}/http-redirect.conf`, '/etc/nginx/conf.d/http-redirect.conf'],
    [`${rendered.dir}/preview-csp.conf`, '/etc/nginx/conf.d/preview-csp.conf'],
    [`${rendered.dir}/funnel-preview.conf`, '/etc/nginx/conf.d/funnel-preview.conf'],
    [`${rendered.dir}/tls`, '/etc/nginx/tls'],
    [`${rendered.dir}/tls-lan`, '/etc/nginx/tls-lan'],
    [rendered.web, '/srv/web'],
  ]
  const volumes = mounts.flatMap(([from, to]) => ['-v', `${from}:${to}:ro`])
  execFileSync('docker', ['run', '--rm', '--network', 'host', ...volumes, IMAGE, 'nginx', '-t'], { stdio: 'pipe' })
  containers.push(name)
  execFileSync('docker', ['run', '--rm', '-d', '--name', name, '--network', 'host', ...volumes, IMAGE], { stdio: 'pipe' })
}

async function waitEdge(port: number): Promise<void> {
  for (let tries = 0; tries < 100; tries += 1) {
    const reply = await request(port, '/healthz').catch(() => undefined)
    if (reply?.status === 200) return
    await sleep(100)
  }
  const name = containers[containers.length - 1]
  const logs = execFileSync('docker', ['logs', name ?? ''], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  throw new Error(`edge did not come up:\n${logs}`)
}

let rendered: Rendered
let edge = ''

beforeAll(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), 'funnel-edge-'))
  const dir = await mkdtemp(path.join(work, 'api-'))
  await writeFile(path.join(dir, 'admin-password'), 'admin-password-1')
  const stubs = [stub(), stub()]
  for (const server of stubs) {
    const opened = Promise.withResolvers<void>()
    server.listen(0, '127.0.0.1', () => opened.resolve())
    await opened.promise
  }
  preview = String((stubs[0]!.address() as { port: number }).port)
  slow = String((stubs[1]!.address() as { port: number }).port)
  const directTls = path.join(dir, 'tls')
  await mkdir(directTls, { recursive: true })
  await writeFile(path.join(directTls, 'fullchain.pem'), await readFile(path.join(import.meta.dirname, 'fixtures', 'echo-cert.pem')))
  built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'), sessionSecret: 'funnel-session-secret', previewSecret: 'funnel-preview-secret',
      apiKey: 'funnel-ops-key', adminPasswordFile: path.join(dir, 'admin-password'), execLocalFallback: false,
      publicEgressOverride: OFFICE, publicEchoUrl: 'https://zing.invalid/__zing/whoami', edgeSecret: 'edge',
      testDefaults: false, publicEnabled: true, directEnabled: true, directDnsCheck: false, directTlsDir: directTls,
      directAppHost: 'lan.zing.example.com', directPreviewHost: 'lan.page.example.com',
    } as never,
    logger: false,
  })
  await built.app.ready()
  await built.direct.check()
  const address = await built.app.listen({ port: 0, host: '127.0.0.1' })
  api = String(new URL(address).port)
  rendered = await writeRendered()
  edge = `r10-edge-${process.pid}-${Date.now()}`
  startEdge(edge, rendered, 'locations.conf')
  await waitEdge(rendered.ports.p3040)
}, 120_000)

afterAll(async () => {
  for (const name of containers.splice(0)) {
    try { execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' }) } catch { /* already gone */ }
  }
  for (const server of servers.splice(0)) {
    await Promise.race([new Promise<void>((resolve) => server.close(() => resolve())), sleep(2_000)])
  }
  await Promise.race([built?.app.close(), sleep(2_000)])
  if (work !== '') await rm(work, { recursive: true, force: true })
  await closePortLocks()
}, 120_000)

const funnel = (xff: string, extra: Record<string, string> = {}) => ({
  host: FUNNEL,
  'x-forwarded-for': xff,
  'x-forwarded-proto': 'https',
  'x-forwarded-host': FUNNEL,
  ...extra,
})

describe('funnel listener', () => {
  it('restores the visitor address and keeps the source public', async () => {
    const publicVisitor = await request(rendered.ports.p3040, '/api/config', funnel(VISITOR))
    expect(publicVisitor.status).toBe(200)
    expect(JSON.parse(publicVisitor.body).direct).toBeUndefined()
    // Same address as the box's own egress is the office and gets the fast lane.
    const office = await request(rendered.ports.p3040, '/api/config', funnel(OFFICE))
    expect(office.status).toBe(200)
    expect(JSON.parse(office.body).direct, JSON.stringify(office)).toMatchObject({ app: 'https://lan.zing.example.com', preview: 'https://lan.page.example.com' })
    // A client-supplied address is replaced by nginx, not trusted as X-Real-IP.
    const spoofed = await request(rendered.ports.p3040, '/api/config', funnel(VISITOR, { 'x-real-ip': OFFICE }))
    expect(spoofed.status).toBe(200)
    expect(JSON.parse(spoofed.body).direct).toBeUndefined()
  })

  it('serves the preview on the page node with https, the visitor and its host', async () => {
    const reply = await request(rendered.ports.p3041, '/p/t1/a.html', funnel(VISITOR, { host: FUNNEL_PREVIEW }))
    expect(reply.status).toBe(200)
    const seen = JSON.parse(reply.body) as Record<string, string>
    expect(seen).toMatchObject({ host: FUNNEL_PREVIEW, real: VISITOR, proto: 'https', source: 'relay' })
  })

  it('points preview links at the preview node', async () => {
    const login = await request(rendered.ports.p3040, '/api/auth/login', funnel(VISITOR, {
      'content-type': 'application/json', origin: `https://${FUNNEL}`,
    }), 'POST', JSON.stringify({ username: 'admin', password: 'admin-password-1' }))
    expect(login.status).toBe(200)
    const cookie = (Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'] : []).map((line) => line.split(';')[0]).join('; ')
    expect(cookie, JSON.stringify(login)).toContain('__Host-atelier.session_token=')
    const origin = await request(rendered.ports.p3040, '/api/preview-origin', funnel(VISITOR, { cookie }))
    expect(origin.body).toBe(JSON.stringify({ origin: `https://${FUNNEL_PREVIEW}` }))
    const redirect = await request(rendered.ports.p3040, '/p/t1/a.html?exp=1', funnel(VISITOR))
    expect(redirect.status).toBe(302)
    expect(redirect.headers.location).toBe(`https://${FUNNEL_PREVIEW}/p/t1/a.html?exp=1`)
  })

  it('counts connections per login session instead of one shared loopback key', async () => {
    execFileSync('docker', ['rm', '-f', edge], { stdio: 'ignore' })
    try {
      startEdge(`${edge}-slow`, rendered, 'locations-slow.conf')
      await waitEdge(rendered.ports.p3040)
      const cookie = { cookie: '__Host-atelier.session_token=visitor-a' }
      const held = await Promise.all(Array.from({ length: 64 }, () => hold(rendered.ports.p3040, VISITOR, '/api/slow', cookie)))
      expect(held.every((reply) => reply.status === 200)).toBe(true)
      const tooMany = await request(rendered.ports.p3040, '/api/slow', { 'x-forwarded-for': VISITOR, ...cookie })
      expect(tooMany.status).toBe(503)
      const otherSession = await request(rendered.ports.p3040, '/api/slow', { 'x-forwarded-for': VISITOR, cookie: '__Host-atelier.session_token=visitor-b' })
      expect(otherSession.status).toBe(200)
      for (const reply of held) reply.release()
    } finally {
      // Shuffled tests continue on the same port; put the normal API back.
      try {
        execFileSync('docker', ['rm', '-f', `${edge}-slow`], { stdio: 'ignore' })
      } catch {
        // The slow container may never have started.
      }
      startEdge(edge, rendered, 'locations.conf')
      await waitEdge(rendered.ports.p3040)
    }
  })

  it('gives SSE its own connection budget without eating the api pool', async () => {
    execFileSync('docker', ['rm', '-f', `${edge}-slow`], { stdio: 'ignore' })
    execFileSync('docker', ['rm', '-f', edge], { stdio: 'ignore' })
    const held: (() => void)[] = []
    try {
      startEdge(`${edge}-sse`, rendered, 'locations-slow.conf')
      await waitEdge(rendered.ports.p3020)
      const login = await built!.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
      const cookie = (Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'] : [login.headers['set-cookie']]).filter(Boolean).map((line) => String(line).split(';')[0]).join('; ')
      const events = await Promise.all(Array.from({ length: 32 }, () => hold(rendered.ports.p3020, VISITOR, '/api/events', { cookie })))
      held.push(...events.map((reply) => reply.release))
      expect(events.every((reply) => reply.status === 200)).toBe(true)
      const apiCookie = { cookie: 'atelier.session_token=api-visitor' }
      const api = await Promise.all(Array.from({ length: 64 }, () => hold(rendered.ports.p3020, VISITOR, '/api/slow', apiCookie)))
      held.push(...api.map((reply) => reply.release))
      expect(api.every((reply) => reply.status === 200)).toBe(true)
      expect((await request(rendered.ports.p3020, '/api/events', { 'x-forwarded-for': VISITOR, cookie })).status).toBe(503)
      expect((await request(rendered.ports.p3020, '/api/slow', { 'x-forwarded-for': VISITOR, ...apiCookie })).status).toBe(503)
    } finally {
      for (const release of held) release()
      execFileSync('docker', ['rm', '-f', `${edge}-sse`], { stdio: 'ignore' })
      execFileSync('docker', ['rm', '-f', `${edge}-slow`], { stdio: 'ignore' })
      startEdge(edge, rendered, 'locations.conf')
      await waitEdge(rendered.ports.p3040)
    }
  })

  it('listens on loopback only', async () => {
    const listeners = execFileSync('ss', ['-ltn'], { encoding: 'utf8' })
    expect(listeners).toMatch(new RegExp(`127\\.0\\.0\\.1:${rendered.ports.p3040}\\b`))
    expect(listeners).not.toMatch(new RegExp(`0\\.0\\.0\\.0:${rendered.ports.p3040}\\b`))
    expect(listeners).toMatch(new RegExp(`127\\.0\\.0\\.1:${rendered.ports.p3041}\\b`))
  })
})

describe('public relay ports', () => {
  it('logs in and allocates the sibling preview port for the main origin', async () => {
    const login = await relayRequest(rendered.ports.p3443, HOST, '/api/auth/login', {
      'content-type': 'application/json', origin: APP_ORIGIN,
    }, VISITOR, 'POST', JSON.stringify({ username: 'admin', password: 'admin-password-1' }))
    if (login.status !== 200) console.error('LOGIN', login)
    expect(login.status).toBe(200)
    const cookies = login.headers['set-cookie']
    const lines = Array.isArray(cookies) ? cookies : [cookies ?? '']
    expect(lines.join('\n')).toContain('__Host-atelier.session_token=')
    expect(lines.join('\n').toLowerCase()).toContain('httponly')
    const cookie = lines.map((line) => line.split(';')[0]).join('; ')
    const origin = await relayRequest(rendered.ports.p3443, HOST, '/api/preview-origin', { cookie })
    expect(origin.status).toBe(200)
    expect(origin.body).toBe(JSON.stringify({ origin: PREVIEW_ORIGIN }))
    const redirect = await relayRequest(rendered.ports.p3443, HOST, '/p/t1/a.html?exp=1')
    expect(redirect.status).toBe(302)
    expect(redirect.headers.location).toBe(`${PREVIEW_ORIGIN}/p/t1/a.html?exp=1`)
  })

  it('accepts the port-qualified origin on the browser WebSocket', async () => {
    const login = await relayRequest(rendered.ports.p3443, HOST, '/api/auth/login', {
      'content-type': 'application/json', origin: APP_ORIGIN,
    }, VISITOR, 'POST', JSON.stringify({ username: 'admin', password: 'admin-password-1' }))
    const cookie = (Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'] : [])
      .map((line) => line.split(';')[0]).join('; ')
    const reason = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${rendered.ports.p3020}/api/tasks/missing/browser/input`, {
        headers: { origin: APP_ORIGIN, cookie },
      })
      const timer = setTimeout(() => { socket.terminate(); reject(new Error('WebSocket did not close')) }, 5_000)
      socket.on('close', (code, why) => { clearTimeout(timer); resolve(`${code} ${why.toString()}`) })
      socket.on('error', () => undefined)
    })
    expect(reason).not.toContain('cross-site origin')
  })

  it('preview strips every request cookie and both response cookie headers', async () => {
    const seen = await relayRequest(rendered.ports.p3444, PREVIEW, '/p/t1/a.html', {
      cookie: 'x__Host-atelier.session_token=one; atelier.session_token=dup; atelier.session_token=real; __Host-atelier.session_token=main-secret; atelier.session_data=sd; __Host-atelier.account_data=ad; atelier_sid=sid; theme=dark',
    })
    if (seen.status !== 200) console.error('PREVIEW', seen)
    expect(seen.status).toBe(200)
    const parsed = JSON.parse(seen.body) as { host: string; cookie: string; real: string; edge: string }
    expect(parsed.cookie).toBe('')
    expect(seen.headers['set-cookie']).toBeUndefined()
    expect(seen.headers['x-preview-cookie']).toBeUndefined()
    expect(seen.headers['strict-transport-security']).toContain('max-age=')
    expect(seen.headers['x-zing-source']).toBe('relay')
    expect(parsed.edge).toBe('edge')
    expect(parsed.real).toBe(VISITOR)
  })

  it('the LAN preview entry strips the app session the same way', async () => {
    const seen = await request(rendered.ports.p3027, '/p/t1/a.html', {
      host: PREVIEW,
      cookie: 'atelier.session_token=a; __Host-atelier.session_token=real; __Host-atelier.dont_remember=1; theme=dark',
    })
    if (seen.status !== 200) console.error('LAN PREVIEW', seen)
    expect(seen.status).toBe(200)
    const parsed = JSON.parse(seen.body) as { cookie: string }
    expect(parsed.cookie).toBe('')
    expect(seen.headers['set-cookie']).toBeUndefined()
    expect(seen.headers['x-preview-cookie']).toBeUndefined()
  })

  it('unknown names get 421 on both relay listeners', async () => {
    expect((await relayRequest(rendered.ports.p3443, 'evil.test', '/')).status).toBe(421)
    expect((await relayRequest(rendered.ports.p3444, 'evil.test', '/')).status).toBe(421)
    if (HOST !== PREVIEW) expect((await relayRequest(rendered.ports.p3444, HOST, '/')).status).toBe(421)
  })
})
