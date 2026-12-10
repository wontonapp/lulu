import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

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

function cookiesOf(header: string | string[] | undefined): string {
  return [header ?? ''].flat().filter((line) => !/max-age=0/i.test(line)).map((line) => line.split(';')[0]).join('; ')
}

async function harness(): Promise<{ built: BuiltApp; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-analytics-'))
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
  return { built, dir }
}

async function register(built: BuiltApp, username: string): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'password-123' } })
  expect(response.statusCode, response.body).toBe(201)
  return cookiesOf(response.headers['set-cookie'])
}

function rows(built: BuiltApp): { user_id: string | null; session_id: string | null; name: string; path: string | null; device: string | null; experiments: string | null; props: string }[] {
  return built.db.raw.prepare('SELECT user_id, session_id, name, path, device, experiments, props FROM analytics_events ORDER BY id').all() as never
}

afterEach(async () => {
  for (const app of apps.splice(0)) {
    await app.app.close().catch(() => undefined)
    await rm(path.dirname(app.config.dbPath), { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('analytics core', () => {
  it('writes a validated event with user, session, device and path after a flush', async () => {
    const { built } = await harness()
    const cookie = await register(built, 'tracker')
    const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user
    built.analytics.track(me, 'page.view', { route: '/tasks' }, { sessionId: 'session-1', path: '/tasks?tab=1', userAgent: 'Mozilla/5.0 (iPhone) Mobile' })
    await built.analytics.drained()
    const row = rows(built).findLast((item) => item.name === 'page.view')
    expect(row).toMatchObject({ user_id: me.id, name: 'page.view', path: '/tasks?tab=1', device: 'phone' })
    expect(row!.session_id).toBe('session-1')
    expect(JSON.parse(row!.props)).toEqual({ route: '/tasks' })
  })

  it('takes the session from the login, not from the body', async () => {
    const { built } = await harness()
    const cookie = await register(built, 'sessioned')
    const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user
    const response = await built.app.inject({ method: 'POST', url: '/api/track', headers: { cookie }, payload: { sessionId: 'fake', events: [{ name: 'auth.logout' }] } })
    expect(response.statusCode).toBe(202)
    await built.analytics.drained()
    const row = rows(built).find((item) => item.name === 'auth.logout')
    expect(row, JSON.stringify({ me, row })).toMatchObject({ user_id: me.id, name: 'auth.logout' })
    expect(row!.session_id).toBeTruthy()
    expect(row!.session_id).not.toBe('fake')
  })

  it('rejects events and fields outside the catalog before they are buffered', async () => {
    const { built } = await harness()
    expect(() => built.analytics.track(null, 'nope.event' as never, {})).toThrow('unknown event')
    expect(() => (built.analytics as unknown as { track: (u: null, n: string, p: unknown) => void }).track(null, 'page.view', { route: '/', extra: 1 })).toThrow('no prop extra')
    expect(() => (built.analytics as unknown as { track: (u: null, n: string, p: unknown) => void }).track(null, 'page.view', {})).toThrow('route is required')
    expect(() => (built.analytics as unknown as { track: (u: null, n: string, p: unknown) => void }).track(null, 'page.view', { route: `/${'x'.repeat(90)}` })).toThrow('longer than 80')
  })

  it('accepts an anonymous batch without a session and keeps content out of props', async () => {
    const { built } = await harness()
    const secret = '这是一段不该进事件表的正文 0123456789'
    const response = await built.app.inject({
      method: 'POST',
      url: '/api/track',
      headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14) Mobile' },
      payload: { events: [{ name: 'message.sent', props: { kind: 'main', chars: secret.length }, path: '/', at: Date.now() }] },
    })
    expect(response.statusCode, response.body).toBe(202)
    await built.analytics.drained()
    const [row] = rows(built)
    expect(row).toMatchObject({ user_id: null, session_id: null, device: 'phone' })
    expect(row!.props).not.toContain('不该进事件表')
    expect(JSON.parse(row!.props)).toEqual({ kind: 'main', chars: secret.length })
  })

  it('names the bad index in a batch and rejects more than 50 events', async () => {
    const { built } = await harness()
    const bad = await built.app.inject({ method: 'POST', url: '/api/track', payload: { events: [{ name: 'page.view', props: { route: '/' } }, { name: 'page.view', props: {} }] } })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().error.message).toBe('event 1: page.view.route is required')
    const many = await built.app.inject({ method: 'POST', url: '/api/track', payload: { events: Array.from({ length: 51 }, () => ({ name: 'auth.login' })) } })
    expect(many.statusCode).toBe(400)
  })

  it('records task, message and onboarding events on the server', async () => {
    const { built } = await harness()
    const cookie = await register(built, 'behaving')
    const main = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })).json().agent.mainChatId
    const patched = await built.app.inject({ method: 'PATCH', url: '/api/agent', headers: { cookie }, payload: { name: '新名字' } })
    expect(patched.statusCode).toBe(200)
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '做一件事' } })
    expect(created.statusCode).toBe(201)
    const taskId = created.json().task.id
    for (let i = 0; i < 100 && !['done', 'failed'].includes(built.db.task(taskId)!.status); i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    const first = await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie }, payload: { text: '你好' } })
    expect(first.statusCode).toBe(202)
    await built.analytics.drained()
    const names = (built.db.raw.prepare('SELECT name, props FROM analytics_events').all() as { name: string; props: string }[])
    expect(names.map((row) => row.name)).toEqual(expect.arrayContaining(['onboarding.step', 'message.sent', 'task.started', 'task.finished']))
    const steps = names.filter((row) => row.name === 'onboarding.step').map((row) => JSON.parse(row.props).step)
    expect(steps).toEqual(expect.arrayContaining(['named', 'first_message']))
    expect(names.filter((row) => row.name === 'message.sent').map((row) => JSON.parse(row.props).kind)).toEqual(expect.arrayContaining(['side', 'main']))
  })

  it('links a reply to the last proactive message', async () => {
    const { built } = await harness()
    const cookie = await register(built, 'replied')
    const main = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })).json().agent.mainChatId
    const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user
    built.db.addNotification({ id: 'n1', userId: me.id, kind: 'agent_check', target: { type: 'main' }, title: 't', body: 'b' })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie }, payload: { text: '收到' } })
    await built.analytics.drained()
    const reply = built.db.raw.prepare("SELECT props FROM analytics_events WHERE name = 'lulu.replied'").get() as { props: string } | undefined
    expect(reply).toBeTruthy()
    expect(JSON.parse(reply!.props).delayMs).toBeGreaterThanOrEqual(0)
  })

  it('records friend requests and acceptance', async () => {
    const { built } = await harness()
    const alice = await register(built, 'alice')
    const bob = await register(built, 'bob')
    const aliceId = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: alice } })).json().user.id
    const bobId = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: bob } })).json().user.id
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: alice }, payload: { userId: bobId } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${aliceId}/accept`, headers: { cookie: bob } })).statusCode).toBe(200)
    await built.analytics.drained()
    const names = (built.db.raw.prepare('SELECT name FROM analytics_events').all() as { name: string }[]).map((row) => row.name)
    expect(names).toEqual(expect.arrayContaining(['friend.requested', 'friend.accepted']))
  })

  it('flushes on close', async () => {
    const { built, dir } = await harness()
    built.analytics.track(null, 'auth.login', {})
    await built.app.close()
    apps.splice(apps.indexOf(built), 1)
    const reopened = new DatabaseSync(path.join(dir, 'test.db'))
    expect((reopened.prepare('SELECT name FROM analytics_events').get() as { name: string }).name).toBe('auth.login')
    reopened.close()
  })
})
