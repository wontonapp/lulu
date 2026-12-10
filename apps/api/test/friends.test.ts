import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import type { ToolContext } from '../src/tools.js'
import { executeTool } from '../src/tools.js'
import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, quickCalls: 0, lastSystem: '', lastPrompt: '', lastTools: [] as string[], reply: '收到', block: false, linger: 0, blocks: [] as (() => void)[] }

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async (input: { system?: string }) => ({ text: input.system?.includes('检查员') ? JSON.stringify({ level: 'pass', reason: 'x', hit: false }) : JSON.stringify({ has_new_info: { reason: 'x', value: true }, is_pleasantry_or_waiting: { reason: 'x', value: false }, is_looping: { reason: 'x', value: false } }), totalUsage: { inputTokens: 10, outputTokens: 5 } }),
}))

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    quickStream: async (input: { onText(text: string): void }) => {
      state.quickCalls += 1
      input.onText('快回')
      return { usage: { inputTokens: 5, outputTokens: 2 } }
    },
    runTurn: async (input: { hooks: TurnHooks; prelude?: { content: string | { type: string; text?: string }[] }[]; prompt?: unknown; tools: Record<string, unknown> }) => {
      state.calls += 1
      state.lastPrompt = JSON.stringify(input.prompt)
      state.lastSystem = (input.prelude ?? []).map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n')
      state.lastTools = Object.keys(input.tools)
      if (input.hooks.signal.aborted) throw new Error('aborted')
      if (state.block) {
        const gate = Promise.withResolvers<void>()
        state.blocks.push(gate.resolve)
        input.hooks.signal.addEventListener('abort', () => gate.resolve(), { once: true })
        await gate.promise
      }
      if (state.linger) await new Promise((resolve) => setTimeout(resolve, state.linger))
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
  await until(() => {
    if (!built.tasks.busy(taskId)) return true
    release()
    return false
  })
}
function release(): void {
  for (const resolve of state.blocks.splice(0)) resolve()
}

beforeEach(() => {
  state.calls = 0
  state.quickCalls = 0
  state.linger = 0
  state.lastSystem = ''
  state.lastPrompt = ""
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
  it('raises a live notice and badge until the request is accepted or declined', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const c = await user(built, admin, 'carol')
    const seen: string[] = []
    built.userEvents.subscribe(a.id, built.userEvents.seq, (events) => seen.push(...events.map((event) => event.kind)))

    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: b.cookie }, payload: { userId: a.id } })).statusCode).toBe(201)
    const agent = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json() as { agent: { unreadMessages: number } }
    expect(agent.agent.unreadMessages).toBe(1)
    const contacts = (await built.app.inject({ method: 'GET', url: '/api/contacts', headers: { cookie: a.cookie } })).json() as { requests: { userId: string }[] }
    expect(contacts.requests.map((row) => row.userId)).toEqual([b.id])
    const notices = (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: a.cookie } })).json() as {
      unread: number
      notifications: { kind: string; actorId: string; target: { type: string } }[]
    }
    expect(notices).toMatchObject({ unread: 1, notifications: [{ kind: 'friend_request', target: { type: 'contacts' } }] })
    expect(seen).toEqual(expect.arrayContaining(['notification', 'contacts']))

    const beforeAccept = seen.filter((kind) => kind === 'notification').length
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${b.id}/accept`, headers: { cookie: a.cookie } })).statusCode).toBe(200)
    expect(seen.filter((kind) => kind === 'notification').length).toBeGreaterThan(beforeAccept)
    const cleared = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json() as { agent: { unreadMessages: number } }
    expect(cleared.agent.unreadMessages).toBe(0)
    const after = (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: a.cookie } })).json() as { unread: number }
    expect(after.unread).toBe(0)

    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: c.cookie }, payload: { userId: a.id } })).statusCode).toBe(201)
    const beforeDecline = seen.filter((kind) => kind === 'notification').length
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${c.id}/decline`, headers: { cookie: a.cookie } })).statusCode).toBe(200)
    expect(seen.filter((kind) => kind === 'notification').length).toBeGreaterThan(beforeDecline)
    const rejected = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json() as { agent: { unreadMessages: number } }
    expect(rejected.agent.unreadMessages).toBe(0)
    const rejectedNotices = (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: a.cookie } })).json() as { unread: number }
    expect(rejectedNotices.unread).toBe(0)
  })

  it('pushes the request over the real event stream', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const base = await built.app.listen({ port: 0, host: '127.0.0.1' })
    const controller = new AbortController()
    let streamed = ''
    try {
      const response = await fetch(`${base}/api/events`, { headers: { cookie: a.cookie }, signal: controller.signal })
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      const reading = (async () => {
        try {
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            streamed += decoder.decode(value, { stream: true })
            if (streamed.includes('friend_request') && streamed.includes('"kind":"contacts"')) break
          }
        } catch {
          // Abort closes the reader.
        }
      })()
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: b.cookie }, payload: { userId: a.id } })).statusCode).toBe(201)
      await until(() => streamed.includes('friend_request') && streamed.includes('"kind":"contacts"'))
      await reading
    } finally {
      controller.abort()
    }
    expect(streamed).toContain('"kind":"contacts"')
  })

  it('clears the request notice when both sides add each other at once', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const seen: string[] = []
    built.userEvents.subscribe(b.id, built.userEvents.seq, (events) => seen.push(...events.map((event) => event.kind)))
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: b.cookie } })).json().agent.unreadMessages).toBe(1)
    const before = seen.filter((kind) => kind === 'notification').length
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: b.cookie }, payload: { userId: a.id } })).statusCode).toBe(201)
    expect(seen.filter((kind) => kind === 'notification').length).toBeGreaterThan(before)
    expect((await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: b.cookie } })).json().unread).toBe(0)
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: b.cookie } })).json().agent.unreadMessages).toBe(0)
  })

  it('lets the friend say 算了 without touching private background cards', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: b.cookie }, payload: { userId: a.id } })
    const taskId = await openDm(built, a, b)
    await idle(built, taskId)
    built.db.setTaskStatus(taskId, 'waiting_user')
    const main = built.db.ensureMainTask(a.id)
    built.db.createTask({ id: 'card-a', userId: a.id, kind: 'task', parentId: main.id, depth: 1, title: '私人活', prompt: 'x', status: 'running' })
    const calls = state.calls
    await say(built, b.cookie, taskId, '算了')
    await until(() => state.calls > calls)
    expect(state.calls).toBeGreaterThan(calls)
    expect(built.db.task('card-a')?.status).toBe('running')
    expect(built.db.task(taskId)?.status).not.toBe('cancelled')
  })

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
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: 'hi', attachments: ['../x.txt'] } })).json().error.code).toBe('path_outside')
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: 'hi', attachments: ['uploads/a.txt', 1] } })).json().error.code).toBe('invalid_input')
    const before = built.db.messages(taskId).length
    const staging = await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '', attachments: ['staging/fake'] } })
    expect(staging.statusCode).toBe(400)
    expect(staging.json().error.code).toBe('path_outside')
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '', attachments: ['staging/../x'] } })).statusCode).toBe(400)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: 'hi', attachments: '../x' } })).json().error.code).toBe('invalid_input')
    expect(built.db.messages(taskId)).toHaveLength(before)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '', attachments: [] } })).statusCode).toBe(400)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '', attachments: ['uploads/../../photo.webp', 'uploads/./photo.webp'] } })).statusCode).toBe(202)
    expect(JSON.parse(built.db.messages(taskId).at(-1)!.attachments)).toEqual(['uploads/photo.webp'])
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
    expect(state.lastSystem).toContain('的噜噜')
    expect(state.lastPrompt).toMatch(/<G-[0-9a-f]{8}>好友 bob（/)
    expect(state.lastSystem).not.toContain('私密记忆')
    expect(state.lastSystem).not.toContain('## 我现在的形象')
    expect(state.lastTools.sort()).toEqual(['ask_owner', 'remember', 'search_memory', 'task_finish', 'web_fetch', 'web_search'])
    const row = built.db.raw.prepare("SELECT scope FROM model_usage WHERE user_id = ? ORDER BY created_at DESC LIMIT 1").get(a.id) as { scope: string }
    expect(row.scope).toBe(`friend:${b.id}`)

    const ctx = { visitor: true, taskId, userId: a.id, config: { searxngUrl: 'http://127.0.0.1:1' }, signal: AbortSignal.timeout(1_000) } as ToolContext
    await expect(executeTool('file_write', { path: 'a.txt', content: 'x' }, ctx)).rejects.toThrow('不能用')
    await expect(executeTool('web_search', { query: 'x' }, ctx)).rejects.toThrow(/搜索服务不可用/)
    await expect(executeTool('site_propose', { path: '/api/mint/pets' }, ctx)).rejects.toThrow(/site_propose/)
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
    await until(() => built.tasks.busy(taskId))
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

  it('keeps my takeover out of waiting after several replies', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '在吗')
    await until(() => built.tasks.busy(taskId))
    await idle(built, taskId)
    await say(built, a.cookie, taskId, '我来说')
    await say(built, a.cookie, taskId, '再补一句')
    expect(built.db.task(taskId)?.status).toBe('done')
    await new Promise((resolve) => setTimeout(resolve, 1_700))
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.state).not.toBe('waiting')
  })

  it('enters waiting when the friend asks during my takeover', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '在吗')
    await until(() => built.tasks.busy(taskId))
    await idle(built, taskId)
    await say(built, a.cookie, taskId, '我来说')
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    expect(built.db.task(taskId)?.status).toBe('waiting_user')
  })

  it('keeps the owner idle when the owner asks the friend for a human', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '在吗')
    await until(() => built.tasks.busy(taskId))
    await idle(built, taskId)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: a.cookie } })).statusCode).toBe(200)
    expect(built.db.task(taskId)?.status).not.toBe('waiting_user')
  })

  it('keeps cancelled when my Agent was the one interrupted', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    state.block = true
    await say(built, b.cookie, taskId, '在吗')
    await until(() => built.tasks.typingAgent(taskId) === a.id)
    await say(built, a.cookie, taskId, '我来说')
    await until(() => !built.tasks.busy(taskId))
    expect(built.db.task(taskId)?.status).toBe('cancelled')
  })

  it('clears the friend ask when replying wakes my Agent', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, a.cookie, taskId, '在吗')
    await until(() => built.tasks.busy(taskId))
    await idle(built, taskId)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    await say(built, b.cookie, taskId, '补一句')
    const dm = built.db.dmByTask(taskId)!
    expect(built.db.dmMember(dm.id, b.id)?.human_asked).toBe(0)
  })

  it('keeps a transfer question on the main chat instead of the notice page', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '周五晚上吃火锅行不')
    await idle(built, taskId)
    const noticePage = async (): Promise<{ unread: number; notifications: { kind: string }[] }> =>
      (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: a.cookie } })).json() as { unread: number; notifications: { kind: string }[] }
    const before = await noticePage()
    const inbound = built.db.messages(taskId).filter((row) => row.role === 'user').at(-1)!
    await built.tasks.ownerAsk(built.db.task(taskId)!, built.db.user(a.id)!, inbound, '吃火锅')
    const after = await noticePage()
    expect(after.notifications).toHaveLength(before.notifications.length)
    expect(after.unread).toBe(before.unread)
    const main = built.db.mainTask(a.id)!
    const seen: string[] = []
    built.userEvents.subscribe(a.id, built.userEvents.seq, (events) => seen.push(...events.map((event) => event.kind)))
    await built.tasks.ownerSafety(built.db.task(taskId)!, built.db.user(a.id)!, inbound, '金额没确认', 'dm')
    expect(seen).toContain('agent')
    expect(seen).toContain('task')
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.unread).toBe(true)
    expect(((await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie: a.cookie } })).json() as { unread: number }).unread).toBeGreaterThan(0)
    expect(((await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })).json() as { dm: { unread: number } }).dm.unread).toBeGreaterThan(0)
    const seq = Math.max(0, ...built.db.messages(main.id).map((row) => row.seq))
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/read`, headers: { cookie: a.cookie }, payload: { seq } })
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.unread).toBe(false)
  })

  it('clears an unread card even when the read cursor does not move', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '周五晚上吃火锅行不')
    await idle(built, taskId)
    const main = built.db.ensureMainTask(a.id)
    const seq = Math.max(0, ...built.db.messages(main.id).map((row) => row.seq))
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/read`, headers: { cookie: a.cookie }, payload: { seq } })
    const inbound = built.db.messages(taskId).filter((row) => row.role === 'user').at(-1)!
    await built.tasks.ownerAsk(built.db.task(taskId)!, built.db.user(a.id)!, inbound, '吃火锅')
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.unread).toBe(true)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/read`, headers: { cookie: a.cookie }, payload: { seq } })
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.unread).toBe(false)
  })

  it('clears a card written in the same millisecond as the read', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '周五晚上吃火锅行不')
    await idle(built, taskId)
    const main = built.db.ensureMainTask(a.id)
    const seq = Math.max(0, ...built.db.messages(main.id).map((row) => row.seq))
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    try {
      const inbound = built.db.messages(taskId).filter((row) => row.role === 'user').at(-1)!
      await built.tasks.ownerAsk(built.db.task(taskId)!, built.db.user(a.id)!, inbound, '吃火锅')
      await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/read`, headers: { cookie: a.cookie }, payload: { seq } })
    } finally {
      now.mockRestore()
    }
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.unread).toBe(false)
  })

  it('keeps a card written in the same millisecond after the read', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '周六去爬山吗')
    await idle(built, taskId)
    const main = built.db.ensureMainTask(a.id)
    const seq = Math.max(0, ...built.db.messages(main.id).map((row) => row.seq))
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    try {
      await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/read`, headers: { cookie: a.cookie }, payload: { seq } })
      const inbound = built.db.messages(taskId).filter((row) => row.role === 'user').at(-1)!
      await built.tasks.ownerAsk(built.db.task(taskId)!, built.db.user(a.id)!, inbound, '爬山')
    } finally {
      now.mockRestore()
    }
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.unread).toBe(true)
  })

  it('keeps the bottom card on the first partial read', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '下周团建去不去')
    await idle(built, taskId)
    const main = built.db.ensureMainTask(a.id)
    const round = built.db.createRound('later', main.id)
    built.db.raw.prepare("INSERT INTO messages (id, task_id, round_id, role, text, attachments, created_at, seq) VALUES ('m5', ?, ?, 'assistant', '后到的话', '[]', 5, 5)").run(main.id, round.id)
    const inbound = built.db.messages(taskId).filter((row) => row.role === 'user').at(-1)!
    await built.tasks.ownerAsk(built.db.task(taskId)!, built.db.user(a.id)!, inbound, '团建')
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.unread).toBe(true)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/read`, headers: { cookie: a.cookie }, payload: { seq: 0 } })
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: a.cookie } })).json().agent.unread).toBe(true)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie: a.cookie } })).json().unread).toBe(2)
    expect((built.db.raw.prepare('SELECT read_card_rowid FROM task_reads WHERE user_id = ? AND task_id = ?').get(a.id, main.id) as { read_card_rowid: number }).read_card_rowid).toBe(0)
  })

  it('clamps a read seq past the newest message', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await say(built, b.cookie, taskId, '下周团建去不去')
    await idle(built, taskId)
    const main = built.db.ensureMainTask(a.id)
    const round = built.db.createRound('later', main.id)
    built.db.raw.prepare("INSERT INTO messages (id, task_id, round_id, role, text, attachments, created_at, seq) VALUES ('m5', ?, ?, 'assistant', '先到的话', '[]', 5, 5)").run(main.id, round.id)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/read`, headers: { cookie: a.cookie }, payload: { seq: 999_999 } })
    built.db.raw.prepare("INSERT INTO messages (id, task_id, round_id, role, text, attachments, created_at, seq) VALUES ('m6', ?, ?, 'assistant', '后来的话', '[]', 6, 6)").run(main.id, round.id)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie: a.cookie } })).json().unread).toBe(1)
    expect(built.db.taskReadSeq(a.id, main.id)).toBe(5)
  })

  it('honours the starred-only privacy switch', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: a.cookie }, payload: { humanButton: 'starred' } })
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: b.cookie } })).statusCode).toBe(403)
    await built.app.inject({ method: 'PATCH', url: `/api/contacts/${b.id}`, headers: { cookie: a.cookie }, payload: { starred: true } })
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/ask-human`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    const page = (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: a.cookie } })).json() as { notifications: { kind: string }[] }
    expect(page.notifications.some((row) => row.kind === 'dm_ask_human')).toBe(true)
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
    expect((limits.json() as { usedPoints: number }).usedPoints).toBe(0)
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
    expect(state.lastTools.sort()).toEqual(['ask_owner', 'remember', 'search_memory', 'task_finish', 'web_fetch', 'web_search'])
    const row = built.db.raw.prepare('SELECT user_id, scope FROM model_usage ORDER BY created_at DESC LIMIT 1').get() as { user_id: string; scope: string }
    expect(row).toEqual({ user_id: a.id, scope: `friend:${b.id}` })
    release()
  })

  it('stops my own Agent before I take over', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    // Opening the thread confirms the empty read cursor, like the page does.
    await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/read`, headers: { cookie: a.cookie }, payload: { seq: 0 } })
    state.block = true
    await say(built, b.cookie, taskId, '在吗')
    await until(() => built.tasks.typingAgent(taskId) === a.id)

    built.db.setDmTakeover(built.db.dmByTask(taskId)!.id, b.id, 0)
    await say(built, a.cookie, taskId, '我来说')
    await until(() => built.tasks.typingAgent(taskId) === b.id)
    await until(() => state.calls === 2)
    expect(state.lastSystem).toContain('bob的噜噜')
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
    await until(() => built.tasks.busy(taskId))
    await idle(built, taskId)
    built.db.setTaskStatus(taskId, 'running')
    state.block = true
    built.tasks.recover()
    await until(() => state.calls === 1)
    expect(state.lastSystem).toContain('alice的噜噜')
    expect(state.lastTools.sort()).toEqual(['ask_owner', 'remember', 'search_memory', 'task_finish', 'web_fetch', 'web_search'])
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
    // The same client id from the other person is a different sentence.
    const peer = await built.app.inject({
      method: 'POST',
      url: `/api/dms/${taskId}/messages`,
      headers: { cookie: b.cookie },
      payload: { text: '也在', clientId: 'dm-1' },
    })
    expect(peer.statusCode).toBe(202)
    expect(peer.json().duplicate).not.toBe(true)
    expect(built.db.messages(taskId).filter((row) => row.client_id === 'dm-1')).toHaveLength(2)
  })
  it('puts the reader\'s own Agent on their side, not the peer\'s', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    built.db.addMessage({ id: 'agent-b', taskId, role: 'assistant', text: 'b 的噜噜', seq: built.db.nextMessageSeq(taskId), senderId: b.id })
    built.db.addMessage({ id: 'agent-a', taskId, role: 'assistant', text: 'a 的噜噜', seq: built.db.nextMessageSeq(taskId), senderId: a.id })
    const view = (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })).json().dm
    expect(view.messages.find((row: { id: string }) => row.id === 'agent-b').mine).toBe(false)
    expect(view.messages.find((row: { id: string }) => row.id === 'agent-a').mine).toBe(true)
  })
  it('keeps the peer unread and notifies, then marks their own read receipt', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    const sent = await built.app.inject({
      method: 'POST',
      url: `/api/dms/${taskId}/messages`,
      headers: { cookie: a.cookie },
      payload: { text: '在吗', clientId: 'dm-unread' },
    })
    expect(sent.statusCode).toBe(202)
    await idle(built, taskId)
    const seenByB = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: b.cookie } })
    expect(seenByB.json().dm.unread).toBe(1)
    expect(built.db.raw.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = \'dm_message\'').get(b.id)).toMatchObject({ n: 1 })
    const row = built.db.message(sent.json().messageId)!
    expect(seenByB.json().dm.messages.find((message: { id: string }) => message.id === row.id).read).toBe(false)

    const read = await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/read`, headers: { cookie: b.cookie }, payload: { seq: row.seq } })
    expect(read.statusCode).toBe(200)
    const fromA = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })
    expect(fromA.json().dm.messages.find((message: { id: string }) => message.id === row.id).read).toBe(true)
    const events = await built.tasks.deps.log.history(taskId, 0)
    expect(events.some((event) => event.kind === 'message.read' && (event.payload as { readerId?: string }).readerId === b.id)).toBe(true)
  })

})

describe('visitor one-bubble guard', () => {
  it('answers a second DM line in a follow-up turn without a fast bubble', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    state.block = true
    state.linger = 2_500
    await say(built, b.cookie, taskId, '先说')
    await until(() => built.tasks.busy(taskId))
    await say(built, b.cookie, taskId, '补充')
    state.block = false
    release()
    await idle(built, taskId)
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    expect(state.quickCalls).toBe(0)
    expect(built.db.messages(taskId).filter((row) => row.role === 'assistant')).toHaveLength(2)
  })

  it('sends one bubble for a single DM line', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    state.reply = '收到'
    await say(built, b.cookie, taskId, '在吗')
    await until(() => built.tasks.busy(taskId))
    await idle(built, taskId)
    expect(state.quickCalls).toBe(0)
    expect(built.db.messages(taskId).filter((row) => row.role === 'assistant')).toHaveLength(1)
  })
})

describe('DM list preview and paging', () => {
  it('uses the latest renderable line, including attachment-only lines', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    const dmId = built.db.dmByTask(taskId)!.id
    built.db.createRound('dm-old', taskId)
    built.db.addMessage({ id: 'dm-old', taskId, role: 'user', text: '在吗', roundId: 'dm-old', seq: 1, senderId: b.id })
    built.db.createRound('dm-photo', taskId)
    const photoAt = Date.now() + 10
    built.db.raw.prepare("INSERT INTO messages (id, task_id, role, text, attachments, round_id, created_at, seq, sender_id, indexed) VALUES ('dm-photo', ?, 'user', '', '[\"photo.png\"]', 'dm-photo', ?, 2, ?, 0)").run(taskId, photoAt, b.id)

    const list = (await built.app.inject({ method: 'GET', url: '/api/dms', headers: { cookie: a.cookie } })).json().dms as { id: string; lastMessage: string | null; updatedAt: string }[]
    const row = list.find((one) => one.id === dmId)!
    expect(row.lastMessage).toBeNull()
    expect(row.updatedAt).toBe(new Date(photoAt).toISOString())

    for (let n = 0; n < 3; n += 1) {
      built.db.createRound(`dm-empty-${n}`, taskId)
      built.db.addMessage({ id: `dm-empty-${n}`, taskId, role: 'assistant', text: ' ', roundId: `dm-empty-${n}`, seq: 3 + n })
    }
    const page = (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}/messages?limit=2`, headers: { cookie: a.cookie } })).json().messages as { text: string }[]
    expect(page).toHaveLength(2)
    expect(page.map((one) => one.text)).toEqual(['在吗', ''])
  })
})
