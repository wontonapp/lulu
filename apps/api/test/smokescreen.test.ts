import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createSocket } from 'node:dgram'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import net from 'node:net'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../../..')
const bin = path.join(root, 'deploy/magpie/bin/smokescreen')
const egressArgs = path.join(root, 'deploy/magpie/egress-args.sh')
const proxies: ChildProcess[] = []
const servers: Server[] = []

async function freePort(): Promise<number> {
  const server = net.createServer()
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', resolve)
  await promise
  const port = (server.address() as { port: number }).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

async function serve(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<number> {
  const server = createServer(handler)
  servers.push(server)
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', resolve)
  await promise
  return (server.address() as { port: number }).port
}

/** Starts the proxy with the same flags production uses. */
async function proxy(mode: 'user' | 'platform' = 'user', extra: string[] = [], env: Record<string, string> = {}): Promise<number> {
  const port = await freePort()
  const flags = spawnSync('sh', [egressArgs, mode], { env: { ...process.env, ...env }, encoding: 'utf8' }).stdout.trim().split('\n')
  const child = spawn(bin, [...flags, ...extra, '--listen-ip', '127.0.0.1', '--listen-port', String(port)], {
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/proxy/i.test(key))), ...env },
    stdio: 'ignore',
  })
  proxies.push(child)
  for (let i = 0; i < 100; i += 1) {
    const open = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => {
        socket.destroy()
        resolve(true)
      })
      socket.once('error', () => resolve(false))
    })
    if (open) return port
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('smokescreen did not start')
}

function get(port: number, url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const client = net.connect(port, '127.0.0.1', () => {
      client.write(`GET ${url} HTTP/1.1\r\nHost: ${new URL(url).host}\r\nConnection: close\r\n\r\n`)
    })
    let text = ''
    client.on('data', (chunk) => (text += chunk))
    client.on('end', () => {
      const status = Number(text.split(' ')[1] ?? 0)
      resolve({ status, body: text })
    })
    client.on('error', reject)
  })
}

/** Minimal authoritative DNS whose answer count follows the query, not the packet length. */
async function fakeDns(answer: (type: number, seenA: number) => string[]): Promise<{ port: number; seenA: number; close: () => void }> {
  const dns = createSocket('udp4')
  let seenA = 0
  dns.on('message', (message, peer) => {
    let at = 12
    while (message[at] !== 0) at += message[at]! + 1
    const type = message.readUInt16BE(at + 1)
    if (type === 1) seenA += 1
    const answers = (type === 1 || type === 28 ? answer(type, seenA) : []).map((ip) => {
      const data = ip.includes(':') ? Buffer.concat([Buffer.alloc(15), Buffer.from([1])]) : Buffer.from(ip.split('.').map(Number))
      return Buffer.concat([Buffer.from([0xc0, 0x0c, 0, type, 0, 1, 0, 0, 0, 0, 0, data.length]), data])
    })
    const header = Buffer.alloc(12)
    message.copy(header, 0, 0, 2)
    header.writeUInt16BE(0x8180, 2)
    header.writeUInt16BE(1, 4)
    header.writeUInt16BE(answers.length, 6)
    dns.send(Buffer.concat([header, message.subarray(12, at + 5), ...answers]), peer.port, peer.address)
  })
  const bound = Promise.withResolvers<void>()
  dns.bind(0, '127.0.0.1', bound.resolve)
  await bound.promise
  return {
    port: (dns.address() as { port: number }).port,
    get seenA() {
      return seenA
    },
    close: () => dns.close(),
  }
}

afterEach(async () => {
  for (const child of proxies.splice(0)) child.kill()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    const { promise, resolve } = Promise.withResolvers<void>()
    server.close(() => resolve())
    await promise
  }
})

const suite = process.env.SMOKESCREEN_BIN ?? bin
if (!existsSync(suite)) spawnSync('sh', [path.join(root, 'deploy/magpie/smokescreen.sh')], { stdio: 'ignore' })

describe.skipIf(!existsSync(suite))('user egress proxy (smokescreen)', () => {
  it.each([
    ['127.0.0.1', 'http://127.0.0.1:18190/health'],
    ['IPv4-mapped IPv6', 'http://[::ffff:127.0.0.1]:18190/health'],
    ['IPv4-mapped hex', 'http://[::ffff:7f00:1]:18190/health'],
    ['IPv6 loopback', 'http://[::1]:18190/health'],
    ['unspecified', 'http://[::]:18190/health'],
    ['cloud metadata', 'http://169.254.169.254/latest/meta-data/'],
    ['private LAN', 'http://10.0.0.1:3426/v1/models'],
    ['mapped private LAN', 'http://[::ffff:10.0.0.1]:3426/v1/models'],
    ['IPv6 ULA', 'http://[fc00::1]:3426/v1/models'],
    ['docker bridge', 'http://172.17.0.1:18190/v1/models'],
  ])('refuses %s with 地址不允许', async (_name, url) => {
    const port = await proxy()
    const answer = await get(port, url)
    expect(answer.status).toBe(407)
    expect(answer.body).toContain('地址不允许')
  })

  it('refuses a loopback answer from the first lookup', async () => {
    let requests = 0
    const port = await serve((_request, response) => {
      requests += 1
      response.writeHead(200).end('local')
    })
    const dns = await fakeDns((type) => (type === 1 ? ['127.0.0.1'] : ['::1']))
    try {
      const proxyPort = await proxy('user', ['--resolver-address', `127.0.0.1:${dns.port}`, '--dns-timeout', '3s'])
      const result = await get(proxyPort, `http://control.r41.test.:${port}/`)
      expect(result.status).toBe(407)
      expect(result.body).toContain('地址不允许')
      expect(requests).toBe(0)
      expect(dns.seenA).toBe(1)
    } finally {
      dns.close()
    }
  })

  it('dials the checked address instead of resolving again', async () => {
    let requests = 0
    const port = await serve((_request, response) => {
      requests += 1
      response.writeHead(200).end('local')
    })
    const dns = await fakeDns((type, seenA) => (type === 1 ? [seenA === 1 ? '8.8.8.8' : '127.0.0.1'] : []))
    try {
      const proxyPort = await proxy('user', ['--resolver-address', `127.0.0.1:${dns.port}`, '--dns-timeout', '3s', '--timeout', '1s'])
      const result = await get(proxyPort, `http://rebind.r41.test.:${port}/`)
      expect(dns.seenA).toBe(1)
      expect(requests).toBe(0)
      // The status only proves the dial failed; seenA and requests prove it resolved once.
      expect([502, 504]).toContain(result.status)
    } finally {
      dns.close()
    }
  })

  it('uses the allowed IPv4 when the same lookup also returns forbidden IPv6', async () => {
    let v4requests = 0
    let v6requests = 0
    const port = await serve((_request, response) => {
      v4requests += 1
      response.writeHead(200).end('ipv4')
    })
    const v6 = createServer((_request, response) => {
      v6requests += 1
      response.writeHead(200).end('ipv6')
    })
    servers.push(v6)
    const listening = Promise.withResolvers<void>()
    v6.once('error', listening.reject)
    v6.listen(port, '::1', listening.resolve)
    await listening.promise
    const dns = await fakeDns((type) => (type === 1 ? ['127.0.0.1'] : ['::1']))
    try {
      const proxyPort = await proxy('platform', ['--resolver-address', `127.0.0.1:${dns.port}`, '--dns-timeout', '3s'], {
        MAGPIE_UPSTREAM_URL: `http://127.0.0.1:${port}`,
      })
      const result = await get(proxyPort, `http://positive.r41.test.:${port}/`)
      expect(result.status).toBe(200)
      expect(result.body).toContain('ipv4')
      expect(v4requests).toBe(1)
      expect(v6requests).toBe(0)
      expect(dns.seenA).toBe(1)
    } finally {
      dns.close()
    }
  })

  it('defaults the platform upstream port by URL scheme', () => {
    const flags = spawnSync('sh', [egressArgs, 'platform'], { env: { ...process.env, MAGPIE_EGRESS_BIND: '127.0.0.1', MAGPIE_UPSTREAM_URL: 'http://192.0.2.10/v1' }, encoding: 'utf8' }).stdout
    expect(flags).toContain('--allow-address\n192.0.2.10:80')
  })

  it('lets the platform proxy reach exactly its upstream', async () => {
    const allowed = await serve((_request, response) => response.writeHead(200).end('upstream'))
    const other = await serve((_request, response) => response.writeHead(200).end('other'))
    const proxyPort = await proxy('platform', [], { MAGPIE_UPSTREAM_URL: `http://127.0.0.1:${allowed}` })
    expect((await get(proxyPort, `http://127.0.0.1:${allowed}/`)).status).toBe(200)
    expect((await get(proxyPort, `http://127.0.0.1:${other}/`)).status).toBe(407)
  })

  it('passes a public host', async () => {
    const port = await proxy()
    const answer = await get(port, 'http://example.com/')
    expect(answer.status).toBe(200)
  })

  it('refuses the target of a 307', async () => {
    const target = await serve((_request, response) => response.end('landed'))
    const origin = await serve((_request, response) => {
      response.writeHead(307, { location: `http://[::1]:${target}/` })
      response.end()
    })
    // Platform allows its upstream origin; the redirect target is not allowed.
    const port = await proxy('platform', [], { MAGPIE_UPSTREAM_URL: `http://127.0.0.1:${origin}` })
    const first = await get(port, `http://127.0.0.1:${origin}/`)
    expect(first.status).toBe(307)
    const second = await get(port, `http://[::1]:${target}/`)
    expect(second.status).toBe(407)
    expect(second.body).toContain('地址不允许')
  })
})
