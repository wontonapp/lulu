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

  it('dials the address it checked instead of resolving again', async () => {
    const port = await serve((_request, response) => response.writeHead(200).end('local'))
    const queries: number[] = []
    let seenA = 0
    const dns = createSocket('udp4')
    dns.on('message', (message, peer) => {
      let at = 12
      while (message[at] !== 0) at += message[at]! + 1
      const type = message.readUInt16BE(at + 1)
      queries.push(type)
      let answers = Buffer.alloc(0)
      if (type === 1) {
        seenA += 1
        answers = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, ...(seenA === 1 ? [8, 8, 8, 8] : [127, 0, 0, 1])])
      }
      message.writeUInt16BE(0x8180, 2)
      message.writeUInt16BE(1, 6)
      message.writeUInt16BE(answers.length === 0 ? 0 : 1, 7)
      dns.send(Buffer.concat([message.subarray(0, 12), message.subarray(12), answers]), peer.port, peer.address)
    })
    const bound = Promise.withResolvers<void>()
    dns.bind(0, '127.0.0.1', bound.resolve)
    await bound.promise
    const dnsPort = (dns.address() as { port: number }).port
    try {
      const proxyPort = await proxy('user', ['--resolver-address', `127.0.0.1:${dnsPort}`, '--dns-timeout', '3s'])
      const result = await get(proxyPort, `http://rebind.r41.test:${port}/`)
      expect(queries.length).toBeGreaterThanOrEqual(1)
      expect(queries.length).toBeLessThanOrEqual(2)
      expect(seenA).toBe(1)
      expect(result.status).toBe(502)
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
