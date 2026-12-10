import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { toSessionUser } from '../src/auth.js'
import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, blocks: [] as (() => void)[] }

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { signal: AbortSignal; setFinished(summary: string): void } }) => {
    state.calls += 1
    const blocked = Promise.withResolvers<void>()
    state.blocks.push(blocked.resolve)
    hooks.signal.addEventListener('abort', () => blocked.resolve(), { once: true })
    await blocked.promise
    if (hooks.signal.aborted) throw new Error('aborted')
    hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []

async function harness(concurrent: number): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-chat-lane-'))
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
      defaultQuota: { maxConcurrentTasks: concurrent, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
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

async function status(built: BuiltApp, cookie: string, id: string): Promise<string> {
  const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })
  const body: { task: { status: string } } = detail.json()
  return body.task.status
}

beforeEach(() => {
  state.calls = 0
  state.blocks = []
})

afterEach(async () => {
  for (const release of state.blocks) release()
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('chat and work run on separate lanes', () => {
  it('starts a main-chat message while the work lane is full', async () => {
    const { built, cookie, userId } = await harness(1)
    const main = built.db.mainTask(userId)!
    const roundId = randomUUID()
    built.db.createRound(roundId, main.id)
    const user = toSessionUser(built.db.user(userId)!)
    const card = await built.tasks.dispatch(main, user, roundId, '占着名额', '慢慢做')
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 4_000 })

    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '在吗' } })
    expect(sent.statusCode).toBe(202)
    const sentBody: { queued: boolean } = sent.json()
    expect(sentBody.queued).toBe(false)
    expect(await status(built, cookie, main.id)).toBe('running')
    expect(await status(built, cookie, card.taskId)).toBe('running')
  })

  it('starts a fifth card past the limit queue instead of blocking the chat', async () => {
    const { built, cookie, userId } = await harness(10)
    const main = built.db.mainTask(userId)!
    const user = toSessionUser(built.db.user(userId)!)
    // At most three cards per round; two rounds reach the card limit of five.
    for (let round = 0; round < 2; round += 1) {
      const roundId = randomUUID()
      built.db.createRound(roundId, main.id)
      for (let index = 0; index < 3; index += 1) await built.tasks.dispatch(main, user, roundId, `card ${round}-${index}`, '慢慢做')
    }
    await vi.waitFor(() => expect(state.calls).toBe(5), { timeout: 4_000 })

    const past = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '你好' } })
    const pastBody: { queued: boolean } = past.json()
    expect(pastBody.queued).toBe(false)
    expect(await status(built, cookie, main.id)).toBe('running')

    const lastRound = randomUUID()
    built.db.createRound(lastRound, main.id)
    const extra = await built.tasks.dispatch(main, user, lastRound, '第六张', '慢慢做')
    expect(await status(built, cookie, extra.taskId)).toBe('queued')
    expect(await status(built, cookie, main.id)).toBe('running')
  })

  it('starts every side chat of one user without counting a quota', async () => {
    const { built, cookie } = await harness(10)
    const ids: string[] = []
    for (let index = 0; index < 10; index += 1) {
      const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: `第 ${index} 件` } })
      const createdBody: { task: { id: string } } = created.json()
      ids.push(createdBody.task.id)
    }
    await vi.waitFor(() => expect(state.calls).toBe(10), { timeout: 4_000 })
    for (const id of ids) expect(await status(built, cookie, id)).toBe('running')
  })
})
