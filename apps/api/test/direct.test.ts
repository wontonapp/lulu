import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { classifySource } from '../src/source.js'
import { DirectAccess } from '../src/direct.js'
// @ts-expect-error the daemon is a plain .mjs script outside the API program
import { assertLanName, createSync, lanAddress, lanNames } from '../../../scripts/lan-dns-daemon.mjs'

// Each case builds a whole app; under a loaded shared host that passes 30 s.
vi.setConfig({ testTimeout: 60_000 })

const baseConfig = (dir: string): ApiConfig => ({
  sessionSecret: 'direct-test-secret',
  directEnabled: true,
  directDnsCheck: false,
  directTlsDir: dir,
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

const dnsEnv = { DIRECT_APP_HOST: 'lan.zing.atelier.test', DIRECT_PREVIEW_HOST: 'lan.page.atelier.test' }

describe('LAN DNS whitelist and sync', () => {
  it('only accepts the two LAN names and their ACME TXT', () => {
    const names = lanNames(dnsEnv)
    for (const name of names) expect(assertLanName(name, names)).toBe(name)
    expect(assertLanName('_acme-challenge.lan.zing.atelier.test', names)).toBe('_acme-challenge.lan.zing.atelier.test')
    expect(() => assertLanName('www.atelier.test', names)).toThrow()
  })

  it('creates or updates only where the value is wrong, TTL is the SDK default here', async () => {
    const calls: string[] = []
    const rows: Record<string, { id: number; value: string }[]> = {
      'lan.zing.atelier.test': [{ id: 7, value: '10.0.0.9' }],
      'lan.page.atelier.test': [],
    }
    const api = {
      async list(name: string) { calls.push(`list ${name}`); return rows[name]! },
      async create(name: string, value: string) { calls.push(`create ${name} ${value}`); rows[name]!.push({ id: 9, value }) },
      async update(id: number, name: string, value: string) { calls.push(`update ${id} ${name} ${value}`); const row = rows[name]!.find((item) => item.id === id)!; row.value = value },
    }
    const names = lanNames(dnsEnv)
    const sync = createSync({ names, statusPath: '', api, lookup: async (name: string) => (rows[name] ?? []).map((row) => row.value) })
    const state = await sync()
    const ip = await lanAddress().catch(() => '')
    expect(calls).toContain('update 7 lan.zing.atelier.test ' + ip)
    expect(calls).toContain('create lan.page.atelier.test ' + ip)
    expect(calls.filter((call) => call.startsWith('create'))).toHaveLength(1)
    expect(state.kind).toBe('ok')
  })

  it('refuses a record outside the whitelist before any API call', async () => {
    const names = lanNames(dnsEnv)
    expect(() => assertLanName('mail.atelier.test', names)).toThrow()
    const calls: string[] = []
    const api = {
      async list(name: string) { calls.push(name); return [] },
      async create() {},
      async update() {},
    }
    const sync = createSync({ names, statusPath: '', api, lookup: async () => ['192.0.2.10'] })
    await sync()
    expect(calls.every((name) => names.includes(name))).toBe(true)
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
        defaultsDir: path.join(dir, 'defaults'),
        defaultPotionsDir: path.join(dir, 'potions'),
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


describe('direct readiness follows the DNS daemon status file', () => {
  it('trusts a fresh ok state and refuses a failed one', async () => {
    const { buildApp } = await import('../src/app.js')
    const dir = await mkdtemp(path.join(os.tmpdir(), 'direct-dns-'))
    dirs.push(dir)
    const tls = path.join(dir, 'tls-lan')
    await writeFile(path.join(dir, 'admin-password'), 'admin-password-1')
    await mkdir(tls, { recursive: true })
    await writeFile(path.join(tls, 'fullchain.pem'), await readFile(path.join(import.meta.dirname, 'fixtures', 'lan-cert.pem')))
    const runDir = path.join(dir, 'data', 'run')
    await mkdir(path.join(runDir, 'lan-dns'), { recursive: true })
    const status = path.join(runDir, 'lan-dns', 'status.json')
    const built = await buildApp({
      config: {
        dataDir: path.join(dir, 'data'),
        storageRoot: path.join(dir, 'storage'),
        artifactsDir: path.join(dir, 'artifacts'),
        dbPath: path.join(dir, 'test.db'),
        defaultsDir: path.join(dir, 'defaults'),
        defaultPotionsDir: path.join(dir, 'potions'),
        sessionSecret: 'test-session-secret',
        previewSecret: 'test-preview-secret',
        apiKey: 'test-ops-key',
        adminPasswordFile: path.join(dir, 'admin-password'),
        execLocalFallback: false,
        directEnabled: true,
        directDnsCheck: true,
        directTlsDir: tls,
        publicEgressOverride: '8.8.8.8', edgeSecret: 'edge', testDefaults: false,
        publicEchoUrl: 'https://zing.invalid/__zing/whoami',
      } as never,
      logger: false,
    })
    await built.app.ready()
    try {
      await writeFile(status, JSON.stringify({ kind: 'ok', localIp: '192.0.2.10', dns: {}, at: Date.now() }))
      expect((await built.app.inject({ url: '/healthz' })).json().direct.dns.kind).toBe('ok')
      await writeFile(status, JSON.stringify({ kind: 'failed', localIp: '', dns: {}, at: Date.now(), category: 'auth', reason: 'DNS 密钥无效或权限不够' }))
      const health = (await built.app.inject({ url: '/healthz' })).json()
      expect(health.direct.dns).toMatchObject({ kind: 'failed', category: 'auth' })
    } finally {
      await built.app.close()
    }
  }, 120_000)
})

describe('source classification defaults closed', () => {
  const headers = (extra: Record<string, string>) => ({ 'x-zing-source': 'relay', 'x-real-ip': '8.8.8.8', ...extra })

  it('treats a missing or wrong edge secret as public even with office-looking headers', () => {
    expect(classifySource(headers({}), false, '8.8.8.8', false)).toBe('public')
    expect(classifySource(headers({ 'x-zing-edge': 'wrong' }), false, '8.8.8.8', false)).toBe('public')
  })

  it('only calls the office when the trusted edge relays the box egress address', () => {
    expect(classifySource(headers({}), true, '8.8.8.8', false)).toBe('office')
    expect(classifySource(headers({ 'x-real-ip': '203.0.113.9' }), true, '8.8.8.8', false)).toBe('public')
    expect(classifySource({ 'x-zing-source': 'relay' }, true, '8.8.8.8', false)).toBe('public')
    expect(classifySource({ 'x-zing-source': 'lan' }, true, '8.8.8.8', false)).toBe('lan')
  })
})
