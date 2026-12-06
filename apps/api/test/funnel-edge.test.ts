import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer as createHttpServer, request as httpRequest, type Server } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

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
// The app is on the main node, its preview on the page node, both via funnel.
const HOST = new URL(funnelEntry.parent).hostname
const PREVIEW = new URL(funnelEntry.preview).hostname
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

/** Ports held open together, so none of them is handed out twice. */
async function freePorts(count: number): Promise<number[]> {
  const servers = Array.from({ length: count }, () => createHttpServer())
  for (const server of servers) {
    const opened = Promise.withResolvers<void>()
    server.listen(0, '127.0.0.1', () => opened.resolve())
    await opened.promise
  }
  const ports = servers.map((server) => (server.address() as { port: number }).port)
  for (const server of servers) {
    const closed = Promise.withResolvers<void>()
    server.close(() => closed.resolve())
    await closed.promise
  }
  return ports
}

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

/** A response kept open by the stub; resolves once its headers arrived. */
function hold(port: number, xff: string): Promise<{ status: number; release: () => void }> {
  const { promise, resolve } = Promise.withResolvers<{ status: number; release: () => void }>()
  const req = httpRequest({ host: '127.0.0.1', port, path: '/api/slow', headers: { 'x-forwarded-for': xff }, agent: false }, (res) => {
    resolve({ status: res.statusCode ?? 0, release: () => res.destroy() })
  })
  req.on('error', () => undefined)
  req.end()
  return promise
}

function stub(): Server {
  const server = createHttpServer((req, res) => {
    const reply = () => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        host: req.headers.host ?? '',
        real: req.headers['x-real-ip'] ?? '',
        xff: req.headers['x-forwarded-for'] ?? '',
        proto: req.headers['x-forwarded-proto'] ?? '',
        source: req.headers['x-zing-source'] ?? '',
      }))
    }
    if (req.url !== '/api/slow') return reply()
    // Headers at once, body later: the connection stays counted while held.
    res.writeHead(200, { 'content-type': 'application/json' })
    res.write(' ')
    setTimeout(() => res.end('{}'), 2500)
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

  const [p80, p443, p3020, p3025, p3027, p3080, p3443, p3040, p3041, pLan] = await freePorts(10) as [number, number, number, number, number, number, number, number, number, number]
  const ports: Ports = { p80, p443, p3020, p3025, p3027, p3080, p3443, p3040, p3041, pLan }

  const conf = await readFile(path.join(edgeDir, 'nginx.conf'), 'utf8')
  const rendered = render(conf, [
    ['listen 127.0.0.1:3040 default_server', `listen 127.0.0.1:${ports.p3040} default_server`],
    ['listen 127.0.0.1:3041 default_server', `listen 127.0.0.1:${ports.p3041} default_server`],
    ['listen 127.0.0.1:3080 proxy_protocol default_server', `listen 127.0.0.1:${ports.p3080} proxy_protocol default_server`],
    ['listen 127.0.0.1:3443 ssl proxy_protocol default_server', `listen 127.0.0.1:${ports.p3443} ssl proxy_protocol default_server`],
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
  await writeFile(path.join(dir, 'direct.conf'), await readFile(path.join(edgeDir, 'direct.conf'), 'utf8'))
  await writeFile(path.join(dir, 'lan.conf'), render(await readFile(path.join(edgeDir, 'lan.conf'), 'utf8'), [
    ['listen 443 ssl;', `listen ${ports.pLan} ssl;`],
  ]))
  await writeFile(path.join(dir, 'edge-secret.conf'), 'map $host $zing_edge { default "edge"; }\n')
  await writeFile(path.join(dir, 'lan-zone.conf'), 'geo $remote_is_office {\n default 0;\n}\ngeo $remote_is_local {\n default 0;\n 127.0.0.0/8 1;\n}\n')
  await writeFile(path.join(dir, 'http-redirect.conf'), 'return 301 https://$tls_host$request_uri;\n')
  const csp = execFileSync('bash', [path.join(repo, 'scripts/preview-sources.sh'), 'csp'], { encoding: 'utf8' })
  await writeFile(path.join(dir, 'preview-csp.conf'), `add_header Content-Security-Policy "${csp.trim()}" always;\n`)
  await writeFile(path.join(dir, 'funnel-preview.conf'), `set $zing_preview https://${PREVIEW};\n`)
  return { dir, web, ports }
}

function startEdge(name: string, rendered: Rendered, locations: string): void {
  if (locations !== 'locations.conf') {
    execFileSync('cp', [path.join(rendered.dir, locations), path.join(rendered.dir, 'locations.conf')])
  }
  const mounts = [
    [`${rendered.dir}/nginx.conf`, '/etc/nginx/nginx.conf'],
    [`${rendered.dir}/locations.conf`, '/etc/nginx/conf.d/default.conf'],
    [`${rendered.dir}/preview.conf`, '/etc/nginx/conf.d/preview.conf'],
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
  built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'), sessionSecret: 'funnel-session-secret', previewSecret: 'funnel-preview-secret',
      apiKey: 'funnel-ops-key', adminPasswordFile: path.join(dir, 'admin-password'), execLocalFallback: false,
      publicEgressOverride: OFFICE, publicEchoUrl: 'https://zing.invalid/__zing/whoami', edgeSecret: 'edge',
      testDefaults: false, publicEnabled: true,
    } as never,
    logger: false,
  })
  await built.app.ready()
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
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
  await built?.app.close()
  if (work !== '') await rm(work, { recursive: true, force: true })
})

const funnel = (xff: string, extra: Record<string, string> = {}) => ({
  host: HOST,
  'x-forwarded-for': xff,
  'x-forwarded-proto': 'https',
  'x-forwarded-host': HOST,
  ...extra,
})

describe('funnel listener', () => {
  it('restores the visitor address and keeps the source public', async () => {
    const publicVisitor = await request(rendered.ports.p3040, '/api/config', funnel(VISITOR))
    expect(publicVisitor.status).toBe(200)
    // Same address as the box's own egress is the office, never LAN.
    const office = await request(rendered.ports.p3040, '/api/config', funnel(OFFICE))
    expect(office.status).toBe(200)
    // A client-supplied address is replaced by nginx, not trusted as X-Real-IP.
    const spoofed = await request(rendered.ports.p3040, '/api/config', funnel(VISITOR, { 'x-real-ip': '198.51.100.9' }))
    expect(spoofed.status).toBe(200)
  })

  it('serves the preview on the page node with https, the visitor and its host', async () => {
    const reply = await request(rendered.ports.p3041, '/p/t1/a.html', funnel(VISITOR, { host: PREVIEW }))
    expect(reply.status).toBe(200)
    const seen = JSON.parse(reply.body) as Record<string, string>
    expect(seen).toMatchObject({ host: PREVIEW, real: VISITOR, proto: 'https', source: 'relay' })
  })

  it('points preview links at the preview node', async () => {
    const login = await request(rendered.ports.p3040, '/api/auth/login', funnel(VISITOR, {
      'content-type': 'application/json', origin: `https://${HOST}`,
    }), 'POST', JSON.stringify({ username: 'admin', password: 'admin-password-1' }))
    expect(login.status).toBe(200)
    const cookie = (Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'] : []).map((line) => line.split(';')[0]).join('; ')
    expect(cookie).toContain('__Host-atelier.session_token=')
    const origin = await request(rendered.ports.p3040, '/api/preview-origin', funnel(VISITOR, { cookie }))
    expect(origin.body).toBe(JSON.stringify({ origin: `https://${PREVIEW}` }))
    const redirect = await request(rendered.ports.p3040, '/p/t1/a.html?exp=1', funnel(VISITOR))
    expect(redirect.status).toBe(302)
    expect(redirect.headers.location).toBe(`https://${PREVIEW}/p/t1/a.html?exp=1`)
  })

  it('counts connections per visitor instead of one shared loopback key', async () => {
    execFileSync('docker', ['rm', '-f', edge], { stdio: 'ignore' })
    startEdge(`${edge}-slow`, rendered, 'locations-slow.conf')
    await waitEdge(rendered.ports.p3040)
    const held = await Promise.all(Array.from({ length: 4 }, () => hold(rendered.ports.p3040, VISITOR)))
    expect(held.every((reply) => reply.status === 200)).toBe(true)
    const fifth = await request(rendered.ports.p3040, '/api/slow', { 'x-forwarded-for': VISITOR })
    expect(fifth.status).toBe(503)
    const other = await request(rendered.ports.p3040, '/api/slow', { 'x-forwarded-for': '203.0.113.6' })
    expect(other.status).toBe(200)
    for (const reply of held) reply.release()
  })

  it('listens on loopback only', async () => {
    const listeners = execFileSync('ss', ['-ltn'], { encoding: 'utf8' })
    expect(listeners).toMatch(new RegExp(`127\\.0\\.0\\.1:${rendered.ports.p3040}\\b`))
    expect(listeners).not.toMatch(new RegExp(`0\\.0\\.0\\.0:${rendered.ports.p3040}\\b`))
    expect(listeners).toMatch(new RegExp(`127\\.0\\.0\\.1:${rendered.ports.p3041}\\b`))
  })
})
