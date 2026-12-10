import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { srmP, twoProportionP, winProbability } from '../src/analytics/stats.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { assistantToken(text: string): Promise<void>; setFinished(summary: string): void } }) => {
    hooks.setFinished('done')
    await hooks.assistantToken('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const apps: BuiltApp[] = []

async function harness(): Promise<BuiltApp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-experiments-'))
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
      defaultQuota: { maxConcurrentTasks: 10, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
      testDefaults: true,
      officeLoopback: true,
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  return built
}

function cookiesOf(header: string | string[] | undefined): string {
  return [header ?? ''].flat().filter((line) => !/max-age=0/i.test(line)).map((line) => line.split(';')[0]).join('; ')
}

async function register(built: BuiltApp, username: string): Promise<{ id: string; cookie: string }> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'password-123' } })
  expect(response.statusCode, response.body).toBe(201)
  const cookie = cookiesOf(response.headers['set-cookie'])
  const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user
  return { id: me.id, cookie }
}

function createInput(key: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key,
    name: key,
    kind: 'flag',
    variants: [
      { name: 'control', weight: 50 },
      { name: 'variant', weight: 50 },
    ],
    ...extra,
  }
}

afterEach(async () => {
  for (const app of apps.splice(0)) {
    await app.app.close().catch(() => undefined)
    await rm(path.dirname(app.config.dbPath), { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('experiments', () => {
  it('keeps one deterministic variant and exposes only once', async () => {
    const built = await harness()
    const experiment = built.experiments.create('ops', createInput('stable'))
    built.experiments.setStatus(experiment.id, 'running')
    const user = { id: 'person-1', role: 'member' as const }
    const first = built.experiments.variantFor('stable', user)
    const again = built.experiments.variantFor('stable', user)
    expect(again.variant).toBe(first.variant)
    expect(built.db.raw.prepare('SELECT COUNT(*) AS n FROM experiment_exposures WHERE key = ?').get('stable') as { n: number }).toEqual({ n: 1 })
    await built.analytics.drained()
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM analytics_events WHERE name = 'experiment.exposure'").get() as { n: number }).n).toBe(1)
  })

  it('splits roughly by weight', async () => {
    const built = await harness()
    const experiment = built.experiments.create('ops', createInput('split'))
    built.experiments.setStatus(experiment.id, 'running')
    let treatment = 0
    for (let i = 0; i < 600; i += 1) if (built.experiments.variantFor('split', { id: `u${i}`, role: 'member' }).variant === 'variant') treatment += 1
    expect(treatment).toBeGreaterThan(240)
    expect(treatment).toBeLessThan(360)
  })

  it('keeps members out of admin-only rollouts', async () => {
    const built = await harness()
    const experiment = built.experiments.create('ops', createInput('admins-only', { audience: 'admins' }))
    built.experiments.setStatus(experiment.id, 'running')
    expect(built.experiments.variantFor('admins-only', { id: 'regular', role: 'member' })).toMatchObject({ enrolled: false, enabled: false })
    expect(built.experiments.variantFor('admins-only', { id: 'boss', role: 'admin' }).enrolled).toBe(true)
  })

  it('answers the client only after login and the admin routes only for admins', async () => {
    const built = await harness()
    expect((await built.app.inject({ method: 'GET', url: '/api/experiments/stable' })).statusCode).toBe(401)
    const member = await register(built, 'member')
    const admin = { 'x-api-key': 'test-ops-key' }
    const forbidden = await built.app.inject({ method: 'POST', url: '/api/admin/experiments', headers: { cookie: member.cookie }, payload: createInput('route') })
    expect(forbidden.statusCode).toBe(403)
    const created = await built.app.inject({ method: 'POST', url: '/api/admin/experiments', headers: admin, payload: createInput('route') })
    expect(created.statusCode, created.body).toBe(201)
    const id = created.json().experiment.id
    const started = await built.app.inject({ method: 'POST', url: `/api/admin/experiments/${id}/status`, headers: admin, payload: { status: 'running' } })
    expect(started.statusCode).toBe(200)
    const answer = await built.app.inject({ method: 'GET', url: '/api/experiments/route', headers: { cookie: member.cookie } })
    expect(answer.statusCode).toBe(200)
    expect(['control', 'variant']).toContain(answer.json().variant)
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/analytics/overview', headers: { cookie: member.cookie } })).statusCode).toBe(403)
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/analytics/overview', headers: admin })).statusCode).toBe(200)
  })

  it('reports lift, intervals, p-values and the small-sample caveat', async () => {
    const built = await harness()
    const experiment = built.experiments.create('ops', {
      ...createInput('converts', { kind: 'experiment' }),
      primaryMetric: { type: 'conversion', event: 'task.finished', windowDays: 7 },
    })
    built.experiments.setStatus(experiment.id, 'running')
    const insert = built.db.raw.prepare("INSERT INTO analytics_events (user_id, name, at, props) VALUES (?, 'task.finished', ?, '{}')")
    for (const variant of ['control', 'variant']) {
      for (let i = 0; i < 20; i += 1) {
        const id = `${variant}-${i}`
        built.db.raw.prepare('INSERT INTO experiment_assignments (key, user_id, variant, first_at) VALUES (?, ?, ?, ?)').run('converts', id, variant, 1_000)
        built.db.raw.prepare('INSERT INTO experiment_exposures (key, user_id, at) VALUES (?, ?, ?)').run('converts', id, 1_000)
      }
    }
    for (let i = 0; i < 10; i += 1) insert.run(`control-${i}`, 2_000)
    for (let i = 0; i < 16; i += 1) insert.run(`variant-${i}`, 2_000)
    const result = built.experiments.results(experiment.id, 10_000)
    expect(result.caveat).toContain('还看不出来')
    const control = result.variants.find((row) => row.name === 'control')!
    const variant = result.variants.find((row) => row.name === 'variant')!
    expect(control.rate).toBe(0.5)
    expect(variant.rate).toBe(0.8)
    expect(variant.lift).toBeCloseTo(0.6)
    expect(variant.pValue).toBeLessThan(0.1)
    expect(variant.ci95[0]).toBeGreaterThan(0)
    expect(result.srm.alarm).toBe(false)
  })

  it('serves one result page by experiment key', async () => {
    const built = await harness()
    const admin = { 'x-api-key': 'test-ops-key' }
    const experiment = built.experiments.create('ops', createInput('by-key'))
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/experiments/key/by-key', headers: admin })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/experiments/key/nope', headers: admin })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/admin/experiments/key/${experiment.key}`, headers: { cookie: 'x' } })).statusCode).toBe(401)
  })

  it('flags a sample ratio mismatch', async () => {
    const built = await harness()
    const experiment = built.experiments.create('ops', createInput('skewed'))
    built.experiments.setStatus(experiment.id, 'running')
    const assign = built.db.raw.prepare('INSERT INTO experiment_assignments (key, user_id, variant, first_at) VALUES (?, ?, ?, ?)')
    const expose = built.db.raw.prepare('INSERT INTO experiment_exposures (key, user_id, at) VALUES (?, ?, ?)')
    for (let i = 0; i < 190; i += 1) {
      assign.run('skewed', `c${i}`, 'control', 1)
      expose.run('skewed', `c${i}`, 1)
    }
    for (let i = 0; i < 100; i += 1) {
      assign.run('skewed', `v${i}`, 'variant', 1)
      expose.run('skewed', `v${i}`, 1)
    }
    const result = built.experiments.results(experiment.id, 10_000)
    expect(result.srm.p).toBeLessThan(0.001)
    expect(result.srm.alarm).toBe(true)
  })

  it('normalizes extreme weights without zeroes', async () => {
    const built = await harness()
    const skewed = built.experiments.create('ops', createInput('weights', { variants: [{ name: 'tiny', weight: 1 }, { name: 'huge', weight: 100_000 }] }))
    const rows = built.db.raw.prepare('SELECT name, weight FROM experiment_variants WHERE experiment_id = ? ORDER BY name').all(skewed.id) as { name: string; weight: number }[]
    expect(rows.reduce((sum, row) => sum + row.weight, 0)).toBe(10_000)
    expect(rows.every((row) => row.weight > 0)).toBe(true)
    const even = built.experiments.create('ops', createInput('even', { variants: [{ name: 'a', weight: 1 }, { name: 'b', weight: 1 }, { name: 'c', weight: 1 }] }))
    const evenRows = built.db.raw.prepare('SELECT weight FROM experiment_variants WHERE experiment_id = ?').all(even.id) as { weight: number }[]
    expect(evenRows.reduce((sum, row) => sum + row.weight, 0)).toBe(10_000)
  })

  it('validates metric names, variants and key format', async () => {
    const built = await harness()
    expect(() => built.experiments.create('ops', createInput('metric', { primaryMetric: { type: 'conversion', event: 'nope', windowDays: 7 } }))).toThrow('unknown metric event')
    expect(() => built.experiments.create('ops', createInput('bad key'))).toThrow()
    expect(() => built.experiments.create('ops', createInput('one', { variants: [{ name: 'control', weight: 1 }] }))).toThrow('2-4')
    expect(() => built.experiments.create('ops', createInput('dup', { variants: [{ name: 'a', weight: 1 }, { name: 'a', weight: 1 }] }))).toThrow('重复')
  })
})

describe('stats', () => {
  it('separates clear differences from noise', () => {
    expect(twoProportionP(10, 100, 30, 100)).toBeLessThan(0.01)
    expect(twoProportionP(50, 100, 52, 100)).toBeGreaterThan(0.5)
    expect(winProbability(10, 100, 30, 100)).toBeGreaterThan(0.99)
  })

  it('srm passes a matching split and fails a skewed one', () => {
    expect(srmP([500, 500], [50, 50])).toBeGreaterThan(0.5)
    expect(srmP([900, 100], [50, 50])).toBeLessThan(1e-6)
  })
})
