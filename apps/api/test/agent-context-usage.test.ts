import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const WINDOW = 65_536

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks, onUsage }: { hooks: { setFinished(summary: string): void }; onUsage: (phase: 'first' | 'follow', usage: Record<string, number>) => void }) => {
    onUsage('first', { inputTokens: 4321, outputTokens: 10, cachedInputTokens: 0, cacheWriteTokens: 0 })
    onUsage('follow', { inputTokens: 9999, outputTokens: 10, cachedInputTokens: 0, cacheWriteTokens: 0 })
    hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-context-use-'))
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
      defaultQuota: { maxConcurrentTasks: 2, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
      modelContextWindow: WINDOW,
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const raw = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']
  const cookie = (raw ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const body: { user: { id: string } } = me.json()
  await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
  return { built, cookie, userId: body.user.id }
}

const activity = async (built: BuiltApp, cookie: string, taskId?: string): Promise<{ context: { used: number; window: number } | null }> =>
  (await built.app.inject({ method: 'GET', url: `/api/agent/activity${taskId ? `?taskId=${taskId}` : ''}`, headers: { cookie } })).json()

async function member(built: BuiltApp, name: string): Promise<{ id: string; cookie: string }> {
  const registered = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: name, password: 'member-password-1' } })
  const id = registered.json().user.id as string
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: name, password: 'member-password-1' } })
  const raw = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']
  return { id, cookie: (raw ?? '').split(';')[0] ?? '' }
}

describe('agent activity context use', () => {
  it('is null before any turn and carries the first step input and window after one', async () => {
    const { built, cookie, userId } = await harness()
    expect((await activity(built, cookie)).context).toBeNull()

    const main = built.db.mainTask(userId)!
    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '在吗' } })
    expect(sent.statusCode).toBe(202)
    await vi.waitFor(async () => expect((await activity(built, cookie)).context).toEqual({ used: 4321, window: WINDOW }), { timeout: 4_000 })
  })

  it('forgets the figure once the history is compacted', async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.mainTask(userId)!
    built.tasks.noteContextUse(main.id, userId, { used: 5000, window: WINDOW })
    expect((await activity(built, cookie)).context).toEqual({ used: 5000, window: WINDOW })
    built.tasks.clearFirstInput(main.id)
    expect((await activity(built, cookie)).context).toBeNull()
  })

  it('keeps the main conversation figure while a side chat is running', async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.mainTask(userId)!
    built.tasks.noteContextUse(main.id, userId, { used: 5000, window: WINDOW })
    const now = Date.now()
    built.db.raw
      .prepare('INSERT INTO tasks (id, user_id, kind, title, prompt, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('side-1', userId, 'side', '旁聊', 'p', 'running', now, now)
    built.db.createRound('round-side-1', 'side-1', userId)
    built.tasks.noteContextUse('side-1', userId, { used: 9000, window: 32_768 })

    expect((await activity(built, cookie)).context).toEqual({ used: 5000, window: WINDOW })
    expect((await activity(built, cookie, 'side-1')).context).toEqual({ used: 9000, window: 32_768 })
  })

  it('shows each member of a group only their own Lulu', async () => {
    const { built, cookie, userId } = await harness()
    const bob = await member(built, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${userId}/accept`, headers: { cookie: bob.cookie } })
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie }, payload: { name: '组', memberIds: [bob.id] } })
    if (created.statusCode !== 201) throw new Error(created.body)
    const taskId = created.json().taskId as string
    built.db.raw.prepare('UPDATE group_members SET joined = 1 WHERE group_id = ?').run(created.json().groupId)

    built.tasks.noteContextUse(taskId, userId, { used: 7000, window: WINDOW })
    expect((await activity(built, bob.cookie, taskId)).context).toBeNull()
    expect((await activity(built, cookie, taskId)).context).toEqual({ used: 7000, window: WINDOW })

    built.tasks.noteContextUse(taskId, bob.id, { used: 3000, window: 32_768 })
    expect((await activity(built, bob.cookie, taskId)).context).toEqual({ used: 3000, window: 32_768 })
    expect((await activity(built, cookie, taskId)).context).toEqual({ used: 7000, window: WINDOW })
  })
})
