import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import type { ToolContext } from '../src/tools.js'
import { executeTool } from '../src/tools.js'
import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, lastSystem: '', lastTools: [] as string[], reply: '收到', block: false, blocks: [] as (() => void)[] }

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async (input: { hooks: TurnHooks; systemExtra?: string; tools: Record<string, unknown> }) => {
      state.calls += 1
      state.lastSystem = input.systemExtra ?? ''
      state.lastTools = Object.keys(input.tools)
      if (input.hooks.signal.aborted) throw new Error('aborted')
      if (state.block) {
        const gate = Promise.withResolvers<void>()
        state.blocks.push(gate.resolve)
        input.hooks.signal.addEventListener('abort', () => gate.resolve(), { once: true })
        await gate.promise
      }
      if (input.hooks.signal.aborted) throw new Error('aborted')
      input.hooks.setFinished('done')
      await input.hooks.assistantToken(state.reply)
      return { status: 'done', hitLimit: false, usage: { inputTokens: 120, outputTokens: 30 } }
    }
  }
})

const closers: (() => Promise<void>)[] = []
const apps: BuiltApp[] = []

async function harness(concurrent = 4): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-friends-'))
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
  apps.push(built)
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function user(built: BuiltApp, admin: string, username: string): Promise<{ cookie: string; id: string }> {
  const created = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username, password: 'password-123' } })
  expect(created.statusCode).toBe(201)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const body: { user: { id: string } } = me.json()
  return { cookie, id: body.user.id }
}

async function until(check: () => Promise<boolean> | boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

async function pair(built: BuiltApp, admin: string, names: [string, string] = ['alice', 'bob']): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string } }> {
  const a = await user(built, admin, names[0])
  const b = await user(built, admin, names[1])
  expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })).statusCode).toBe(201)
  expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${a.id}/accept`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
  return { a, b }
}

async function openDm(built: BuiltApp, a: { cookie: string }, b: { id: string }): Promise<string> {
  const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
  expect(opened.statusCode).toBe(201)
  return (opened.json() as { taskId: string }).taskId
}

async function say(built: BuiltApp, cookie: string, taskId: string, text: string): Promise<void> {
  const response = await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie }, payload: { text } })
  expect(response.statusCode).toBe(202)
}

async function idle(built: BuiltApp, taskId: string): Promise<void> {
  await until(() => !built.tasks.busy(taskId))
}
function release(): void {
  for (const resolve of state.blocks.splice(0)) resolve()
}

beforeEach(() => {
  state.calls = 0
  state.lastSystem = ''
  state.lastTools = []
  state.reply = '收到'
  state.block = false
  state.blocks = []
})

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  apps.length = 0
})

describe('friends', () => {
  it('needs consent before a DM and blocks both ways', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })).statusCode).toBe(403)
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })).statusCode).toBe(201)
    // Both asked at once: the second request accepts.
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: b.cookie }, payload: { userId: a.id } })).statusCode).toBe(201)
    const taskId = await openDm(built, a, b)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: 'x'.repeat(2_001) } })).statusCode).toBe(400)
    await say(built, a.cookie, taskId, 'hi')
    await idle(built, taskId)

    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/${a.id}/block`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    const blocked = await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '还在吗' } })
    expect(blocked.statusCode).toBe(403)
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })).statusCode).toBe(409)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/contacts/${a.id}/block`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    // Unblocking drops the friendship; it has to be re-established.
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '好了' } })).statusCode).toBe(403)
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${a.id}/accept`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '好了' } })).statusCode).toBe(202)
  })

  it('shows an A2A-shaped card with the intro and live privacy choice', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: a.cookie }, payload: { cardIntro: '修打印机的', humanButton: 'starred' } })
    const card = await built.app.inject({ method: 'GET', url: `/api/contacts/${a.id}/card`, headers: { cookie: b.cookie } })
    expect(card.statusCode).toBe(200)
    expect(card.json().card).toMatchObject({ name: 'alice', description: '修打印机的', humanButton: 'starred', local: true, address: null })
    expect(card.json().card.skills.length).toBeGreaterThan(0)
    const defaultCard = await built.app.inject({ method: 'GET', url: `/api/contacts/${b.id}/card`, headers: { cookie: a.cookie } })
    expect(defaultCard.json().card.description).toContain('的主人')
    expect(defaultCard.json().card.description).not.toContain(' 的主人')
    const found = await built.app.inject({ method: 'GET', url: '/api/contacts/search?q=ali', headers: { cookie: b.cookie } })
    expect((found.json() as { hits: { card: { userId: string } }[] }).hits[0]!.card.userId).toBe(a.id)
  })
})

describe('friend chat visitor mode', () => {
  it('runs the owner Agent without personal data and records friend usage', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    built.db.updateProfile(a.id, { occupation: '秘密职业' })
    built.db.addMemory({ id: 'm1', userId: a.id, text: '私密记忆', scope: 'about_me' })
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '你好')
    await until(() => state.calls > 0)
    await idle(built, taskId)
    expect(state.lastSystem).toContain('访客模式')
    expect(state.lastSystem).toContain('的 Agent')
    expect(state.lastSystem).not.toContain('私密记忆')
    expect(state.lastTools.sort()).toEqual(['ask.user', 'plan.update', 'task.finish', 'web.fetch', 'web.search'])
    const row = built.db.raw.prepare("SELECT scope FROM model_usage WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").get(a.id) as { scope: string }
    expect(row.scope).toBe(`friend:${b.id}`)

    const ctx = { visitor: true, taskId, userId: a.id, config: { searxngUrl: 'http://127.0.0.1:1' }, signal: AbortSignal.timeout(1_000) } as ToolContext
    await expect(executeTool('remember', { text: 'x' }, ctx)).rejects.toThrow('不能用')
    await expect(executeTool('file.write', { path: 'a.txt', content: 'x' }, ctx)).rejects.toThrow('不能用')
    await expect(executeTool('web.search', { query: 'x' }, ctx)).rejects.toThrow(/SearXNG/)
  })

  it('does not let a third person read the thread', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const c = await user(built, admin, 'carol')
    const taskId = await openDm(built, a, b)
    const view = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: c.cookie } })
    expect(view.statusCode).toBe(404)
    const ok = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: b.cookie } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().dm.messages).toEqual([])
    expect(ok.json().dm).not.toHaveProperty('plan')
    expect(ok.json().dm).not.toHaveProperty('steps')
  })
})

describe('takeover and ask-human', () => {
  it('stops my Agent for 30 minutes after I speak and resumes on handback', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '在吗')
    await idle(built, taskId)
    const before = state.calls
    await say(built, a.cookie, taskId, '我来说')
    await idle(built, taskId)
    // Bob spoke a moment ago, so his Agent stays out; Alice is now answering.
    expect(state.calls).toBe(before)
    const mine = built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })
    const view = ((await mine).json() as { dm: { takeoverUntil: number; typing: boolean } }).dm
    expect(view.takeoverUntil).toBeGreaterThan(Date.now())
    await say(built, b.cookie, taskId, '那你说')
    await idle(built, taskId)
    expect(state.calls).toBe(before)

    await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/handback`, headers: { cookie: a.cookie } })
    await until(() => state.calls === before + 1)
    await idle(built, taskId)
  })

  it('honours the starred-only privacy switch', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: a.cookie }, payload: { humanButton: 'starred' } })
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: b.cookie } })).statusCode).toBe(403)
    await built.app.inject({ method: 'PATCH', url: `/api/contacts/${b.id}`, headers: { cookie: a.cookie }, payload: { starred: true } })
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    expect(built.db.notifications(a.id, 10).some((row) => row.kind === 'dm_ask_human')).toBe(true)
    const waiting = (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: b.cookie } })).json().dm
    expect(waiting.humanAsked).toBe(true)
    expect(waiting.peerTakeover).toBe(false)
    await say(built, a.cookie, taskId, '来了')
    const answered = (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: b.cookie } })).json().dm
    expect(answered.peerTakeover).toBe(true)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: a.cookie }, payload: { humanButton: 'off' } })
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: b.cookie } })).statusCode).toBe(403)
  })
})

describe('quota', () => {
  it('pauses politely at the friend cap and notifies the owner once', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    built.db.saveUsageRules(a.id, '好友:bob: 1点/天 暂停')
    built.db.addUsage({ id: 'u1', userId: a.id, scope: `friend:${b.id}`, purpose: 'chat', source: 'platform', inputTokens: 2_000, cachedInputTokens: 0, outputTokens: 0 })
    await say(built, b.cookie, taskId, '额度还有吗')
    await until(async () => (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: b.cookie } })).json().dm.messages.some((row: { text: string }) => row.text.includes('额度用完了')))
    expect(state.calls).toBe(0)
    const notices = built.db.notifications(a.id, 20).filter((row) => row.kind === 'dm_quota')
    expect(notices).toHaveLength(1)
    // A second message in the same day keeps the same bell row.
    await say(built, b.cookie, taskId, '那明天见')
    expect(built.db.notifications(a.id, 20).filter((row) => row.kind === 'dm_quota')).toHaveLength(1)
  })

  it('labels scopes in Chinese, using the current friend name', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    built.db.saveUsageRules(a.id, '全部: 500点/天 暂停; 所有好友: 10点/天 暂停; 好友:bob: 5点/天 暂停')
    built.db.updateIdentity(b.id, { displayName: '王小明' })
    const limits = await built.app.inject({ method: 'GET', url: '/api/agent/limits', headers: { cookie: a.cookie } })
    const labels = (limits.json() as { checks: { label: string }[] }).checks.map((check) => check.label)
    expect(labels).toEqual(['总共', '所有好友', '王小明'])
  })
})

describe('queue and the generic task routes', () => {
  it('answers a DM without waiting for the owner work limit', async () => {
    const { built, admin } = await harness(1)
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    state.block = true
    const filler = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: a.cookie }, payload: { prompt: '占着名额' } })
    const fillerId = (filler.json() as { task: { id: string } }).task.id
    await until(() => built.db.task(fillerId)?.status === 'running')
    await until(() => state.calls === 1)

    await say(built, b.cookie, taskId, '在吗')
    await until(() => state.calls === 2)
    expect(built.db.task(taskId)?.status).toBe('running')

    // Answer the DM first and leave the filler hanging, so its turn is the
    // last one whose system prompt and usage row we read.
    state.block = false
    state.blocks.splice(1, 1)[0]?.()
    await until(() => built.db.task(taskId)?.status === 'done')
    expect(state.lastSystem).toContain('访客模式')
    expect(state.lastTools.sort()).toEqual(['ask.user', 'plan.update', 'task.finish', 'web.fetch', 'web.search'])
    const row = built.db.raw.prepare('SELECT user_id, scope FROM model_usage ORDER BY created_at DESC LIMIT 1').get() as { user_id: string; scope: string }
    expect(row).toEqual({ user_id: a.id, scope: `friend:${b.id}` })
    release()
  })

  it('stops my own Agent before I take over', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    state.block = true
    await say(built, b.cookie, taskId, '在吗')
    await until(() => built.tasks.typingAgent(taskId) === a.id)

    built.db.setDmTakeover(built.db.dmByTask(taskId)!.id, b.id, 0)
    await say(built, a.cookie, taskId, '我来说')
    await until(() => built.tasks.typingAgent(taskId) === b.id)
    await until(() => state.calls === 2)
    expect(state.lastSystem).toContain('bob 的 Agent')
    state.block = false
    release()
    await idle(built, taskId)
    const last = built.db.messages(taskId).filter((row) => row.role === 'assistant').at(-1)
    expect(last?.sender_id).toBe(b.id)
  })

  it('rejects friend and group tasks on the generic message and delete routes', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const dmTask = await openDm(built, a, b)
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '周五午饭', memberIds: [b.id] } })
    const groupId = (created.json() as { groupId: string }).groupId
    const groupTask = built.db.groupById(groupId)!.task_id

    const dmMessage = await built.app.inject({ method: 'POST', url: `/api/tasks/${dmTask}/messages`, headers: { cookie: a.cookie }, payload: { text: '走通用接口' } })
    expect(dmMessage.statusCode).toBe(409)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${dmTask}`, headers: { cookie: a.cookie } })).statusCode).toBe(409)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${groupTask}`, headers: { cookie: a.cookie } })).statusCode).toBe(409)
    expect(built.db.dmByTask(dmTask)).toBeDefined()
    expect(built.db.groupByTask(groupTask)).toBeDefined()
  })

  it('keeps shared chats when the Agent is reset', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const dmTask = await openDm(built, a, b)
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '周五午饭', memberIds: [b.id] } })
    const groupTask = built.db.groupById((created.json() as { groupId: string }).groupId)!.task_id
    const own = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: a.cookie }, payload: { prompt: '自己的任务' } })
    const ownId = (own.json() as { task: { id: string } }).task.id
    await until(() => built.db.task(ownId)?.status === 'done')

    expect((await built.app.inject({ method: 'DELETE', url: '/api/agent', headers: { cookie: a.cookie } })).statusCode).toBe(200)
    expect(built.db.task(ownId)).toBeUndefined()
    expect(built.db.task(dmTask)).toBeDefined()
    expect(built.db.dmByTask(dmTask)).toBeDefined()
    expect(built.db.task(groupTask)).toBeDefined()
    expect(built.db.groupByTask(groupTask)).toBeDefined()
  })

  it('titles the thread with the friend display name', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    built.db.updateIdentity(b.id, { displayName: '王小明' })
    const taskId = await openDm(built, a, b)
    expect(built.db.task(taskId)?.title).toBe('王小明')
  })
})

describe('restart recovery', () => {
  it('resumes a cut-off DM with the owner Agent in visitor mode', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '在吗')
    await idle(built, taskId)
    built.db.setTaskStatus(taskId, 'running')
    state.block = true
    built.tasks.recover()
    await until(() => state.calls === 1)
    expect(state.lastSystem).toContain('alice 的 Agent')
    expect(state.lastTools.sort()).toEqual(['ask.user', 'plan.update', 'task.finish', 'web.fetch', 'web.search'])
    state.block = false
    release()
    await idle(built, taskId)
  })
})

describe('dm retries', () => {
  it('takes one message for a repeated clientId', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    const send = () =>
      built.app.inject({
        method: 'POST',
        url: `/api/dms/${taskId}/messages`,
        headers: { cookie: a.cookie },
        payload: { text: '还在吗', clientId: 'dm-1' },
      })
    const first = await send()
    const second = await send()
    expect(first.statusCode).toBe(202)
    expect(second.json().duplicate).toBe(true)
    const raced = await Promise.all([send(), send()])
    expect(raced.every((row) => row.json().duplicate === true)).toBe(true)
    expect(built.db.messages(taskId).filter((row) => row.text === '还在吗')).toHaveLength(1)
  })
})
