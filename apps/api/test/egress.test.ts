import { readFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp } from '../src/app.js'

vi.setConfig({ testTimeout: 30_000 })

const fixtures = path.join(import.meta.dirname, 'fixtures')
const servers: Server[] = []
const dirs: string[] = []

async function echoServer(cert = 'echo-cert.pem', key = 'echo-key.pem'): Promise<string> {
  const server = createServer(
    { cert: await readFile(path.join(fixtures, cert)), key: await readFile(path.join(fixtures, key)) },
    (req, res) => {
      const nonce = new URL(req.url ?? '/', 'https://x').searchParams.get('nonce') ?? ''
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`8.8.8.8 ${nonce}\n`)
    },
  )
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `https://127.0.0.1:${(server.address() as { port: number }).port}/__zing/whoami`
}

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve))
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function harness(echo: string, cert: string, root?: string) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'egress-'))
  dirs.push(dir)
  await writeFile(path.join(dir, 'admin-password'), 'admin-password-1')
  return buildApp({
    config: {
      edgeSecret: 'edge', testDefaults: false,
      dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'),
      defaultsDir: path.join(dir, 'defaults'), defaultPotionsDir: path.join(dir, 'potions'),
      dbPath: path.join(dir, 'test.db'), sessionSecret: 's', previewSecret: 'p', apiKey: 'k',
      adminPasswordFile: path.join(dir, 'admin-password'), execLocalFallback: false,
      publicEchoUrl: echo, publicEchoResolve: '127.0.0.1', publicEgressOverride: '',
      echoCertPath: path.join(fixtures, cert),
      ...(root ? { echoRootCertPath: path.join(fixtures, root) } : {}),
    } as never,
    logger: false,
  })
}

describe('egress echo probe', () => {
  it('accepts the pinned certificate and echoes back through the nonce', async () => {
    const built = await harness(await echoServer(), 'echo-cert.pem')
    await built.app.ready()
    try {
      const refresh = await built.app.inject({ method: 'POST', url: '/api/egress/refresh' })
      expect(refresh.statusCode).toBe(200)
      expect(refresh.json().egressIp).toBe('8.8.8.8')
    } finally {
      await built.app.close()
    }
  })

  it('verifies a leaf against its root while pinning it', async () => {
    const built = await harness(await echoServer('chained-cert.pem', 'chained-key.pem'), 'chained-cert.pem', 'echo-root.pem')
    await built.app.ready()
    try {
      const refresh = await built.app.inject({ method: 'POST', url: '/api/egress/refresh' })
      expect(refresh.json().egressIp).toBe('8.8.8.8')
    } finally {
      await built.app.close()
    }
  })

  it('keeps the egress unknown when the peer certificate does not match', async () => {
    const built = await harness(await echoServer(), 'other-cert.pem')
    await built.app.ready()
    try {
      const refresh = await built.app.inject({ method: 'POST', url: '/api/egress/refresh' })
      expect(refresh.json().egressIp).toBe('unknown')
      const health = await built.app.inject({ url: '/healthz', headers: { 'x-zing-edge': 'edge', 'x-zing-source': 'lan' } })
      expect(health.json().egressIp).toBe('unknown')
      expect(health.json().egressReason).toMatch(/证书/)
    } finally {
      await built.app.close()
    }
  })

  it('hides egress details from a public healthz', async () => {
    const built = await harness(await echoServer(), 'echo-cert.pem')
    await built.app.ready()
    try {
      await built.app.inject({ method: 'POST', url: '/api/egress/refresh' })
      const pub = await built.app.inject('/healthz')
      expect(pub.json().egressIp).toBeUndefined()
      expect(pub.json().egressReason).toBeUndefined()
      const lan = await built.app.inject({ url: '/healthz', headers: { 'x-zing-edge': 'edge', 'x-zing-source': 'lan' } })
      expect(lan.json()).toHaveProperty('egressIp')
    } finally {
      await built.app.close()
    }
  })

  it('only lets a direct loopback call refresh', async () => {
    const built = await harness(await echoServer(), 'echo-cert.pem')
    await built.app.ready()
    try {
      const denied = await built.app.inject({ method: 'POST', url: '/api/egress/refresh', headers: { 'x-zing-source': 'relay' } })
      expect(denied.statusCode).toBe(403)
    } finally {
      await built.app.close()
    }
  })
})
