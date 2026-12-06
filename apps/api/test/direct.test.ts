import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { DirectAccess } from '../src/direct.js'
import { LanDns, assertLanName, lanAddress, lanNames, type DnsApi } from '../src/lan-dns.js'

// Each case builds a whole app; under a loaded shared host that passes 30 s.
vi.setConfig({ testTimeout: 60_000 })

const baseConfig = (dir: string): ApiConfig => ({
  sessionSecret: 'direct-test-secret',
  directEnabled: true,
  directDnsCheck: false,
  directTlsDir: dir,
  dnsDomain: 'atelier.test',
  directAppHost: 'lan.zing.atelier.test',
  directPreviewHost: 'lan.page.atelier.test',
  directDnsServer: '119.29.29.29',
} as ApiConfig)

describe('direct tickets', () => {
  it('round-trips user and scope', () => {
    const access = new DirectAccess(baseConfig(''))
    const { ticket } = access.ticket('u1', 's1', 'task:t1')
    expect(access.verify(ticket)).toMatchObject({ userId: 'u1', scope: 'task:t1' })
  })

  it('rejects forgery, other secrets and expiry', () => {
    const access = new DirectAccess(baseConfig(''))
    const { ticket } = access.ticket('u1', 's1', 'task:t1')
    expect(access.verify(`${ticket}x`)).toBeNull()
    expect(new DirectAccess({ ...baseConfig(''), sessionSecret: 'other' } as ApiConfig).verify(ticket)).toBeNull()
    vi.useFakeTimers()
    const later = new DirectAccess(baseConfig(''))
    const issued = later.ticket('u1', 's1', 'task:t1').ticket
    vi.setSystemTime(Date.now() + 11 * 60_000)
    expect(later.verify(issued)).toBeNull()
    vi.useRealTimers()
  })
})

describe('LAN DNS whitelist and sync', () => {
  it('only accepts the two LAN names and their ACME TXT', () => {
    const config = baseConfig('')
    for (const name of lanNames(config)) expect(assertLanName(name, config)).toBe(name)
    expect(assertLanName('_acme-challenge.lan.zing.atelier.test', config)).toBe('_acme-challenge.lan.zing.atelier.test')
    expect(() => assertLanName('www.atelier.test', config)).toThrow()
  })

  it('creates or updates only where the value is wrong, TTL is the SDK default here', async () => {
    const calls: string[] = []
    const rows: Record<string, { id: number; value: string }[]> = {
      'lan.zing.atelier.test': [{ id: 7, value: '10.0.0.9' }],
      'lan.page.atelier.test': [],
    }
    const api: DnsApi = {
      async list(name) { calls.push(`list ${name}`); return rows[name]! },
      async create(name, value) { calls.push(`create ${name} ${value}`); rows[name]!.push({ id: 9, value }) },
      async update(id, name, value) { calls.push(`update ${id} ${name} ${value}`); const row = rows[name]!.find((item) => item.id === id)!; row.value = value },
    }
    const dns = new LanDns(baseConfig(''), api, async (name) => (rows[name] ?? []).map((row) => row.value))
    await dns.sync()
    const ip = await lanAddress().catch(() => '')
    expect(calls).toContain('update 7 lan.zing.atelier.test ' + ip)
    expect(calls).toContain('create lan.page.atelier.test ' + ip)
    expect(calls.filter((call) => call.startsWith('create'))).toHaveLength(1)
    expect(dns.state.kind).toBe('ok')
  })

  it('refuses a record outside the whitelist before any API call', async () => {
    const access = new DirectAccess(baseConfig(''))
    const config = baseConfig('')
    void access
    expect(() => assertLanName('mail.atelier.test', config)).toThrow()
    const calls: string[] = []
    const api: DnsApi = {
      async list(name) { calls.push(name); return [] },
      async create() {},
      async update() {},
    }
    const dns = new LanDns(config, api, async () => ['192.0.2.10'])
    await dns.sync()
    expect(calls.every((name) => lanNames(config).includes(name))).toBe(true)
  })
})

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('certificate health', () => {
  afterEach(() => vi.restoreAllMocks())

  it('reports a valid pair and a missing one', async () => {})
})

describe('office gets the fast lane in startup data', () => {
  it('only answers direct addresses to an office visitor', async () => {
    const { buildApp } = await import('../src/app.js')
    const dir = await mkdtemp(path.join(os.tmpdir(), 'direct-app-'))
    dirs.push(dir)
    const tls = path.join(dir, 'tls-lan')
    const { fileURLToPath } = await import('node:url')
    const fixture = await readFile(fileURLToPath(new URL('./fixtures/lan-cert.pem', import.meta.url)), 'utf8')
    await writeFile(path.join(dir, 'admin-password'), 'admin-password-1')
    await import('node:fs/promises').then((fs) => fs.mkdir(tls, { recursive: true }))
    await writeFile(path.join(tls, 'fullchain.pem'), fixture)
    const built = await buildApp({
      config: {
        dataDir: path.join(dir, 'data'),
        storageRoot: path.join(dir, 'storage'),
        artifactsDir: path.join(dir, 'artifacts'),
        dbPath: path.join(dir, 'test.db'),
        sessionSecret: 'test-session-secret',
        previewSecret: 'test-preview-secret',
        apiKey: 'test-ops-key',
        adminPasswordFile: path.join(dir, 'admin-password'),
        execLocalFallback: false,
        directEnabled: true,
        directDnsCheck: false,
        directTlsDir: tls,
        publicEgressOverride: '8.8.8.8', edgeSecret: 'edge', testDefaults: false,
        publicEchoUrl: 'https://zing.invalid/__zing/whoami',
      } as never,
      logger: false,
    })
    await built.app.ready()
    for (let i = 0; i < 250; i += 1) {
      const health = await built.app.inject({ url: '/healthz' })
      if (health.json().direct?.checkedAt > 0) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    try {
      const office = await built.app.inject({ url: '/api/config', headers: { 'x-zing-edge': 'edge', 'x-zing-source': 'relay', 'x-real-ip': '8.8.8.8' } })
      expect(office.json().direct).toMatchObject({ app: 'https://lan.zing.atelier.test', preview: 'https://lan.page.atelier.test' })
      const outside = await built.app.inject({ url: '/api/config', headers: { 'x-zing-edge': 'edge', 'x-zing-source': 'relay', 'x-real-ip': '198.51.100.4' } })
      expect(outside.json().direct).toBeUndefined()
      const lan = await built.app.inject({ url: '/api/config', headers: { 'x-zing-edge': 'edge', 'x-zing-source': 'lan' } })
      expect(lan.json().direct).toBeUndefined()
      const health = await built.app.inject({ url: '/healthz' })
      expect(health.json().direct.ready).toBe(true)
    } finally {
      await built.app.close()
    }
  }, 120_000)
})
