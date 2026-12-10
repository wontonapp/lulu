import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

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
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-query-'))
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

const admin = { 'x-api-key': 'test-ops-key' }
const DAY = 86_400_000

afterEach(async () => {
  for (const app of apps.splice(0)) {
    await app.app.close().catch(() => undefined)
    await rm(path.dirname(app.config.dbPath), { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('analytics admin queries', () => {
  it('rejects members from every analytics and experiment page', async () => {
    const built = await harness()
    const member = await register(built, 'plain')
    for (const url of ['/api/admin/analytics/overview', '/api/admin/analytics/features', '/api/admin/analytics/catalog', '/api/admin/experiments']) {
      const response = await built.app.inject({ method: 'GET', url, headers: { cookie: member.cookie } })
      expect(response.statusCode, url).toBe(403)
    }
  })

  it('counts active users, signups and retention cohorts from events', async () => {
    const built = await harness()
    const one = await register(built, 'one')
    const two = await register(built, 'two')
    built.analytics.track({ id: one.id }, 'page.view', { route: '/' })
    built.analytics.track({ id: two.id }, 'page.view', { route: '/tasks' })
    await built.analytics.drained()
    const body = (await built.app.inject({ method: 'GET', url: '/api/admin/analytics/overview?days=7', headers: admin })).json()
    expect(body.active).toEqual({ day: 2, week: 2, month: 2 })
    expect(body.signups.length).toBe(1)
    expect(body.retention[0]!.size).toBeGreaterThanOrEqual(2)
    expect(body.retention[0]!.weeks[0]).toBe(2)
  })

  it('keeps funnel step order and the per-user time window', async () => {
    const built = await harness()
    const a = await register(built, 'aaa')
    const b = await register(built, 'bbb')
    const c = await register(built, 'ccc')
    const now = Date.now()
    const steps = [{ event: 'page.view', props: { route: '/a' } }, { event: 'page.view', props: { route: '/b' } }]
    built.analytics.track({ id: a.id }, 'page.view', { route: '/a' }, { at: now - 60_000 })
    built.analytics.track({ id: a.id }, 'page.view', { route: '/b' }, { at: now - 59_000 })
    built.analytics.track({ id: b.id }, 'page.view', { route: '/b' }, { at: now - 60_000 })
    built.analytics.track({ id: b.id }, 'page.view', { route: '/a' }, { at: now - 59_000 })
    built.analytics.track({ id: c.id }, 'page.view', { route: '/a' }, { at: now - 60_000 })
    await built.analytics.drained()
    const response = await built.app.inject({
      method: 'GET',
      url: `/api/admin/analytics/funnel?days=1&withinHours=1&steps=${encodeURIComponent(JSON.stringify(steps))}`,
      headers: admin,
    })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().steps.map((step: { users: number }) => step.users)).toEqual([3, 1])
    const narrow = await built.app.inject({
      method: 'GET',
      url: `/api/admin/analytics/funnel?days=1&withinHours=1&steps=${encodeURIComponent(JSON.stringify(steps))}`,
      headers: admin,
    })
    expect(narrow.statusCode).toBe(200)
  })

  it('lists unused features first and a user timeline newest first', async () => {
    const built = await harness()
    const user = await register(built, 'timeline')
    built.analytics.track({ id: user.id }, 'page.view', { route: '/' }, { at: Date.now() - 2_000 })
    built.analytics.track({ id: user.id }, 'error.shown', { code: 'boom', route: '/' }, { at: Date.now() - 1_000 })
    await built.analytics.drained()
    const features = (await built.app.inject({ method: 'GET', url: '/api/admin/analytics/features?days=30', headers: admin })).json().features
    expect(features[0].count).toBe(0)
    const timeline = (await built.app.inject({ method: 'GET', url: `/api/admin/analytics/users/${user.id}/events`, headers: admin })).json()
    expect(timeline.events.map((event: { name: string }) => event.name)).toEqual(['auth.register', 'error.shown', 'page.view'])
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/analytics/users/nobody/events', headers: admin })).statusCode).toBe(404)
  })

  it('finds users who have been away and shows their last actions', async () => {
    const built = await harness()
    const user = await register(built, 'away')
    built.analytics.track({ id: user.id }, 'page.view', { route: '/pets' }, { at: Date.now() - 10 * DAY })
    built.analytics.track({ id: user.id }, 'gacha.opened', {}, { at: Date.now() - 10 * DAY + 1_000 })
    await built.analytics.drained()
    built.db.raw.prepare('UPDATE analytics_events SET at = at - ? WHERE user_id = ?').run(10 * DAY, user.id)
    built.db.raw.prepare("UPDATE analytics_events SET at = at - ? WHERE user_id = ? AND name = 'auth.register'").run(30 * DAY, user.id)
    const body = (await built.app.inject({ method: 'GET', url: '/api/admin/analytics/overview?days=7', headers: admin })).json()
    const found = body.churn.find((row: { id: string }) => row.id === user.id)
    expect(found.last.slice(0, 2).map((event: { name: string }) => event.name)).toEqual(['gacha.opened', 'page.view'])
  })

  it('returns the catalogue for the picker', async () => {
    const built = await harness()
    const body = (await built.app.inject({ method: 'GET', url: '/api/admin/analytics/catalog', headers: admin })).json()
    expect(body.events.map((event: { name: string }) => event.name)).toContain('task.finished')
    expect(body.features.map((feature: { key: string }) => feature.key)).toContain('task')
  })
})
