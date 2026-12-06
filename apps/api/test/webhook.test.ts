import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import {
  isPublicAddress,
  localNetsAllowed,
  parseCidr,
  parseWebhookUrl,
  resolveWebhook,
  sendWebhook,
  WebhookError,
} from '../src/webhook.js'

const allow = (...nets: string[]) => nets.map((net) => parseCidr(net)!)
const closers: (() => Promise<void>)[] = []

interface Hit { method?: string; url?: string; body: string }

async function listenAny(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, () => resolve())
  })
  closers.push(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return address.port
}

function collect(hits: Hit[]): (request: IncomingMessage, response: ServerResponse) => void {
  return (request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => (body += String(chunk)))
    request.on('end', () => {
      hits.push({ method: request.method, url: request.url, body })
      if (request.url === '/moved') {
        response.writeHead(302, { location: '/final' })
        response.end('moved')
      } else if (request.url === '/slow') {
        // Never answer within the 5 s budget.
      } else {
        response.writeHead(200, { 'content-type': 'text/plain' })
        response.end('ok')
      }
    })
  }
}

async function target(): Promise<{ server: Server; base: string; hits: Hit[] }> {
  const hits: Hit[] = []
  const server = createServer(collect(hits))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  closers.push(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  return { server, base: `http://127.0.0.1:${address.port}`, hits }
}

async function domainTarget(): Promise<{ base: string; hits: Hit[] }> {
  const hits: Hit[] = []
  const port = await listenAny(createServer(collect(hits)))
  return { base: `http://localhost:${port}`, hits }
}

async function secureDomainTarget(): Promise<{ base: string; hits: Hit[]; servernames: string[] }> {
  const hits: Hit[] = []
  const servernames: string[] = []
  const [key, cert] = await Promise.all([
    readFile(new URL('./fixtures/localhost-key.pem', import.meta.url)),
    readFile(new URL('./fixtures/localhost-cert.pem', import.meta.url)),
  ])
  const server = createSecureServer({ key, cert }, collect(hits))
  server.on('secureConnection', (socket) => {
    if (socket.servername) servernames.push(socket.servername)
  })
  const port = await listenAny(server)
  return { base: `https://localhost:${port}`, hits, servernames }
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('webhook address guard', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.20.0.1',
    '192.168.56.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    'fe80::1',
    'fc00::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '2001:db8::1',
  ])('rejects %s', (address) => {
    expect(isPublicAddress(address)).toBe(false)
  })

  it.each(['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8'])(
    'accepts public %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true)
    },
  )

  it('flags allowlists that open loopback or private ranges', () => {
    expect(localNetsAllowed([])).toEqual([])
    expect(localNetsAllowed(allow('1.1.1.1'))).toEqual([])
    expect(localNetsAllowed(allow('0.0.0.0/0'))).toEqual([
      '127.0.0.0/8 (loopback)',
      '10.0.0.0/8 (private)',
      '172.16.0.0/12 (private)',
      '192.168.0.0/16 (private)',
    ])
    expect(localNetsAllowed(allow('127.0.0.1/32'))).toEqual(['127.0.0.0/8 (loopback)'])
    expect(localNetsAllowed(allow('::1', 'fc00::/7'))).toEqual(['::1/128 (loopback)', 'fc00::/7 (private)'])
  })

  it.each([
    'http://127.0.0.1:3020/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://127.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://localhost:3020/',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.1.10:9000/hook',
  ])('rejects %s at save time', async (raw) => {
    await expect(resolveWebhook(parseWebhookUrl(raw), [])).rejects.toMatchObject({
      code: 'private',
      message: expect.stringContaining('这个地址在内网，出于安全不能用作通知地址'),
    })
  })

  it('accepts an allowlisted private address and mapped form', async () => {
    await expect(resolveWebhook(parseWebhookUrl('http://127.0.0.1:3020/'), allow('127.0.0.1/32'))).resolves.toEqual({
      address: '127.0.0.1',
      family: 4,
    })
    await expect(
      resolveWebhook(parseWebhookUrl('http://[::ffff:127.0.0.1]/'), allow('127.0.0.1')),
    ).resolves.toMatchObject({ address: '::ffff:7f00:1', family: 6 })
  })

  it('rejects non-http protocols and bad CIDRs', () => {
    expect(() => parseWebhookUrl('ftp://example.com/')).toThrow(WebhookError)
    expect(parseCidr('10.0.0.0/33')).toBeNull()
    expect(() => loadConfig({ WEBHOOK_ALLOWED_NETS: 'nope/8' })).toThrow(/WEBHOOK_ALLOWED_NETS/)
  })
  it('defaults the allowlist to empty when WEBHOOK_ALLOWED_NETS is unset', () => {
    expect(loadConfig({}).webhookAllowedNets).toEqual([])
  })
})

describe('webhook sender', () => {
  it('posts JSON to the URL itself and does not follow redirects', async () => {
    const { base, hits } = await target()
    await sendWebhook(`${base}/moved`, { hello: 'world' }, allow('127.0.0.1/32'))
    expect(hits).toHaveLength(1)
    expect(hits[0]!.method).toBe('POST')
    expect(hits[0]!.url).toBe('/moved')
    expect(JSON.parse(hits[0]!.body)).toEqual({ hello: 'world' })
  })

  it('gives up after 5 seconds', async () => {
    const { base } = await target()
    const started = Date.now()
    await expect(sendWebhook(`${base}/slow`, {}, allow('127.0.0.1/32'))).rejects.toThrow()
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(4_500)
    expect(elapsed).toBeLessThan(7_500)
  }, 15_000)
  it('posts JSON to a hostname target', async () => {
    const { base, hits } = await domainTarget()
    await sendWebhook(`${base}/notify`, { hello: 'domain' }, allow('127.0.0.1/32', '::1/128'))
    expect(hits).toHaveLength(1)
    expect(hits[0]!.method).toBe('POST')
    expect(hits[0]!.url).toBe('/notify')
    expect(JSON.parse(hits[0]!.body)).toEqual({ hello: 'domain' })
  })

  it('posts over https with the hostname as server name', async () => {
    const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    try {
      const { base, hits, servernames } = await secureDomainTarget()
      await sendWebhook(`${base}/tls`, { hello: 'tls' }, allow('127.0.0.1/32', '::1/128'))
      expect(hits).toHaveLength(1)
      expect(JSON.parse(hits[0]!.body)).toEqual({ hello: 'tls' })
      expect(servernames).toEqual(['localhost'])
    } finally {
      if (previous === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous
    }
  })
  it('refuses a private target that is not allowlisted', async () => {
    const { base, hits } = await target()
    await expect(sendWebhook(base, {}, [])).rejects.toMatchObject({ code: 'private' })
    expect(hits).toHaveLength(0)
  })
})

describe('PATCH /api/auth/me webhook', () => {
  async function harness(extra: Record<string, unknown> = {}): Promise<{ built: BuiltApp; cookie: string }> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-webhook-'))
    const passwordFile = path.join(dir, 'admin-password')
    await writeFile(passwordFile, 'admin-password-1')
    const built = await buildApp({
      config: {
        dataDir: path.join(dir, 'data'),
        storageRoot: path.join(dir, 'storage'),
        artifactsDir: path.join(dir, 'artifacts'),
        dbPath: path.join(dir, 'test.db'),
        sessionSecret: 'test-session-secret',
        previewSecret: 'test-preview-secret',
        apiKey: 'test-ops-key',
        adminPasswordFile: passwordFile,
        modelApiKey: 'test',
        ...extra,
      },
      logger: false,
    })
    await built.app.ready()
    closers.push(async () => {
      await built.app.close().catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    })
    const login = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'admin', password: 'admin-password-1' },
    })
    const raw = login.headers['set-cookie']
    const cookie = ((Array.isArray(raw) ? raw[0] : raw) ?? '').split(';')[0] ?? ''
    return { built, cookie }
  }

  it('returns the human message for private targets', async () => {
    const { built, cookie } = await harness()
    const response = await built.app.inject({
      method: 'PATCH',
      url: '/api/auth/me',
      headers: { cookie },
      payload: { notifyWebhook: 'http://127.0.0.1:3020/' },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.message).toContain('这个地址在内网，出于安全不能用作通知地址')
  })

  it('saves an allowlisted private target and a public literal', async () => {
    const { built, cookie } = await harness({ webhookAllowedNets: allow('127.0.0.1/32') })
    const privateSave = await built.app.inject({
      method: 'PATCH',
      url: '/api/auth/me',
      headers: { cookie },
      payload: { notifyWebhook: 'http://127.0.0.1:3020/hook' },
    })
    expect(privateSave.statusCode).toBe(200)
    expect(privateSave.json().user.notifyWebhook).toBe('http://127.0.0.1:3020/hook')

    const publicSave = await built.app.inject({
      method: 'PATCH',
      url: '/api/auth/me',
      headers: { cookie },
      payload: { notifyWebhook: 'http://1.1.1.1/hook' },
    })
    expect(publicSave.statusCode).toBe(200)
  })

  it.each([
    'http://127.0.0.1:3026/',
    'http://localhost:3026/',
    'http://192.168.56.1:3026/hook',
    'http://[::1]:3026/',
  ])('rejects %s with the human message when nothing is allowlisted', async (notifyWebhook) => {
    const { built, cookie } = await harness({ webhookAllowedNets: [] })
    const response = await built.app.inject({
      method: 'PATCH',
      url: '/api/auth/me',
      headers: { cookie },
      payload: { notifyWebhook },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.message).toContain('这个地址在内网，出于安全不能用作通知地址')
  })
})
