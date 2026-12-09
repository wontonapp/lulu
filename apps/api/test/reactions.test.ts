import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { splitReaction } from '@cellar/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { randomUUID } from 'node:crypto'

import { buildApp, type BuiltApp } from '../src/app.js'
import { toSessionUser } from '../src/auth.js'

const state = { reply: '', segments: null as string[] | null, finish: true }

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async () => ({ text: JSON.stringify({ level: 'pass', reason: 'x', hit: false }), totalUsage: { inputTokens: 10, outputTokens: 5 } }),
}))

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async ({ hooks, tools }: { hooks: { signal: AbortSignal; assistantToken(text: string): Promise<void>; setFinished(summary: string): void }; tools: Record<string, { execute(args: unknown, options: { toolCallId: string }): Promise<unknown> }> }) => {
      if (hooks.signal.aborted) throw new Error('aborted')
      if (state.segments) {
        for (const segment of state.segments) {
          if (segment === '@tool') {
            await tools['plan_update']!.execute({ steps: ['查天气', '说结果'] }, { toolCallId: 'c1' })
          } else if (segment !== '') {
            await hooks.assistantToken(segment)
          }
        }
      } else if (state.reply !== '') {
        await hooks.assistantToken(state.reply)
      }
      if (state.finish) hooks.setFinished('done')
      return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
    },
  }
})

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-reactions-'))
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
  const userId = (me.json() as { user: { id: string } }).user.id
  return { built, cookie, userId }
}

async function until(check: () => boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

beforeEach(() => {
  state.reply = ''
  state.segments = null
  state.finish = true
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('splitReaction', () => {
  it('peels an emoji that stands alone on the first line', () => {
    expect(splitReaction('👍\n收到，马上弄', true)).toEqual({ emoji: '👍', body: '收到，马上弄', pending: false })
    expect(splitReaction('  🎉\n\n 好耶', true)).toEqual({ emoji: '🎉', body: ' 好耶', pending: false })
    expect(splitReaction('👍\r\n好', true)).toEqual({ emoji: '👍', body: '好', pending: false })
  })

  it('takes an emoji-only reply and keeps compound emoji whole', () => {
    expect(splitReaction('👍', true)).toEqual({ emoji: '👍', body: '', pending: false })
    expect(splitReaction('👍🏽\n好', true).emoji).toBe('👍🏽')
    expect(splitReaction('👨‍👩‍👧\n到家了', true).emoji).toBe('👨‍👩‍👧')
    expect(splitReaction('🇨🇳\n到了', true).emoji).toBe('🇨🇳')
    expect(splitReaction('1️⃣\n第一步', true)).toEqual({ body: '1️⃣\n第一步', pending: false })
  })

  it('keeps a first line with several emoji as text', () => {
    expect(splitReaction('👍🎉\n好', true)).toEqual({ body: '👍🎉\n好', pending: false })
    expect(splitReaction('👍 🎉\n好', true)).toEqual({ body: '👍 🎉\n好', pending: false })
    expect(splitReaction('🔥🔥🔥', true)).toEqual({ body: '🔥🔥🔥', pending: false })
  })

  it('drops half emoji lines and keeps them as text', () => {
    expect(splitReaction('🇨\n到了', true).emoji).toBeUndefined()
    expect(splitReaction('🏽\n好', true).emoji).toBeUndefined()
    expect(splitReaction('👍\u200D\n好', true).emoji).toBeUndefined()
  })

  it('leaves an emoji that shares the line with prose alone', () => {
    expect(splitReaction('😀 今天天气不错', true)).toEqual({ body: '😀 今天天气不错', pending: false })
    expect(splitReaction('😀今天天气不错', true)).toEqual({ body: '😀今天天气不错', pending: false })
    expect(splitReaction('1. 第一步\n第二步', true)).toEqual({ body: '1. 第一步\n第二步', pending: false })
  })

  it('withholds a bare emoji while it can still grow into a line', () => {
    expect(splitReaction('👍', false)).toEqual({ body: '👍', pending: true })
    expect(splitReaction('👍🏽', false)).toEqual({ body: '👍🏽', pending: true })
    expect(splitReaction('👍\n', false)).toEqual({ emoji: '👍', body: '', pending: false })
    expect(splitReaction('👍 好', false)).toEqual({ body: '👍 好', pending: false })
    expect(splitReaction('1024', false)).toEqual({ body: '1024', pending: false })
  })
})

async function member(built: BuiltApp, cookie: string, username: string): Promise<{ cookie: string; id: string }> {
  const created = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie }, payload: { username, password: 'password-123' } })
  const id = (created.json() as { user: { id: string } }).user.id
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  const raw = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']
  return { cookie: (raw ?? '').split(';')[0] ?? '', id }
}

describe('a reply that starts with an emoji line', () => {
  it('stores the reaction on the user message and drops it from the reply', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    state.reply = '👍\n收到，这就去办'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '帮我看下明天的安排' } })
    await until(() => built.db.task(main.id)?.status === 'done')

    const userRow = built.db.messages(main.id).find((row) => row.role === 'user')!
    const assistant = built.db.messages(main.id).find((row) => row.role === 'assistant')!
    expect(assistant.text).toBe('收到，这就去办')
    expect(built.db.reactionsFor([userRow.id])).toEqual([expect.objectContaining({ message_id: userRow.id, emoji: '👍' })])

    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie } })
    const messages = (detail.json() as { messages: { id: string; text: string; reactions: { emoji: string; agent: { name: string } }[] }[] }).messages
    expect(messages.find((row) => row.id === userRow.id)?.reactions.map((row) => row.emoji)).toEqual(['👍'])
    expect(messages.find((row) => row.id === userRow.id)?.reactions[0]?.agent.name).toBe('管理员的噜噜')
    expect(messages.find((row) => row.id === assistant.id)?.text).toBe('收到，这就去办')

    const events = await built.log.history(main.id, 0, undefined, 1_000)
    expect(events.filter((event) => event.kind === 'message.reaction').map((event) => event.payload)).toEqual([
      expect.objectContaining({ messageId: userRow.id, emoji: '👍' }),
    ])
  })

  it('keeps an emoji-only reply as a reaction with no text', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    state.reply = '🎉'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '上线了' } })
    await until(() => built.db.task(main.id)?.status === 'done')

    const userRow = built.db.messages(main.id).find((row) => row.role === 'user')!
    expect(built.db.messages(main.id).filter((row) => row.role === 'assistant')).toEqual([])
    expect(built.db.bubbles(userRow.round_id!)).toEqual([])
    expect(built.db.reactionsFor([userRow.id])[0]?.emoji).toBe('🎉')
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie } })
    expect((detail.json() as { messages: { id: string; role: string }[] }).messages.filter((row) => row.role === 'assistant')).toEqual([])
  })

  it('succeeds on an emoji-only reply without task_finish', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    state.reply = '👍'
    state.finish = false
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '好的谢谢' } })
    await until(() => ['done', 'failed'].includes(built.db.task(main.id)?.status ?? ''))

    expect(built.db.task(main.id)?.status).toBe('done')
    const userRow = built.db.messages(main.id).find((row) => row.role === 'user')!
    expect(built.db.reactionsFor([userRow.id])[0]?.emoji).toBe('👍')
  })

  it('parses the first non-empty reply when the turn speaks in segments', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    state.segments = ['👍\n先查一下', '@tool', '上海今天晴']
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '明天天气' } })
    await until(() => ['done', 'failed'].includes(built.db.task(main.id)?.status ?? ''))

    const rows = built.db.messages(main.id).filter((row) => row.role === 'assistant')
    expect(rows.map((row) => row.text)).toEqual(['先查一下', '上海今天晴'])
    expect(built.db.bubbles(built.db.messages(main.id)[0]!.round_id!)[0]?.text).toBe('先查一下\n\n上海今天晴')
    const userRow = built.db.messages(main.id).find((row) => row.role === 'user')!
    expect(built.db.reactionsFor([userRow.id])[0]?.emoji).toBe('👍')
  })

  it('parses the first non-empty reply after a tool before any text', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    state.segments = ['@tool', '👍\n上海今天晴']
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '明天天气' } })
    await until(() => ['done', 'failed'].includes(built.db.task(main.id)?.status ?? ''))

    const rows = built.db.messages(main.id).filter((row) => row.role === 'assistant')
    expect(rows.map((row) => row.text)).toEqual(['', '上海今天晴'])
    expect(built.db.bubbles(built.db.messages(main.id)[0]!.round_id!)[0]?.text).toBe('上海今天晴')
    const userRow = built.db.messages(main.id).find((row) => row.role === 'user')!
    expect(built.db.reactionsFor([userRow.id])[0]?.emoji).toBe('👍')
  })

  it('does not touch a sentence that opens with an inline emoji', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    state.reply = '😀 今天不错'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '怎么样' } })
    await until(() => built.db.task(main.id)?.status === 'done')

    expect(built.db.messages(main.id).find((row) => row.role === 'assistant')?.text).toBe('😀 今天不错')
    expect(built.db.reactionsFor(built.db.messages(main.id).map((row) => row.id))).toEqual([])
  })

  it('shows every lulu that reacted under the group line', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const alice = await member(built, cookie, 'alice')
    const bob = await member(built, cookie, 'bob')
    for (const to of [alice, bob]) {
      await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: to.id } })
      await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${userId}/accept`, headers: { cookie: to.cookie } })
    }
    const group = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie }, payload: { name: '周五午饭', memberIds: [alice.id, bob.id] } })
    const groupId = (group.json() as { groupId: string }).groupId
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: alice.cookie } })
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: bob.cookie } })
    const taskId = built.db.groupById(groupId)!.task_id

    state.reply = '👍\n收到'
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: alice.cookie }, payload: { text: `@[lulu:${userId}] @[lulu:${bob.id}] 明天吃什么` } })
    await until(() => built.db.reactionsFor(built.db.messages(taskId).map((row) => row.id)).length === 2)

    const view = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: alice.cookie } })
    const messages = (view.json() as { group: { messages: { text: string; reactions: { emoji: string; agent: { userId: string } }[] }[] } }).group.messages
    const line = messages.find((row) => row.text.includes('明天吃什么'))!
    expect(line.reactions).toHaveLength(2)
    expect(new Set(line.reactions.map((row) => row.agent.userId))).toEqual(new Set([userId, bob.id]))
    expect(built.db.reactionsFor(built.db.messages(taskId).map((row) => row.id))).toHaveLength(2)
  })

  it('leaves no empty reply row when a DM answers with only an emoji', { timeout: 15_000 }, async () => {
    const { built, cookie } = await harness()
    const alice = await member(built, cookie, 'alice')
    const bob = await member(built, cookie, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: alice.cookie }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${alice.id}/accept`, headers: { cookie: bob.cookie } })
    const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${bob.id}/dm`, headers: { cookie: alice.cookie } })
    const taskId = (opened.json() as { taskId: string }).taskId

    state.reply = '👋'
    await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: bob.cookie }, payload: { text: '在吗' } })
    await until(() => built.db.reactionsFor(built.db.messages(taskId).map((row) => row.id)).length === 1)

    const view = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: bob.cookie } })
    const messages = (view.json() as { dm: { messages: { role: string; text: string; reactions?: { emoji: string }[] }[] } }).dm.messages
    expect(messages.filter((row) => row.role === 'assistant')).toEqual([])
    expect(messages.find((row) => row.text === '在吗')?.reactions?.[0]?.emoji).toBe('👋')
  })

  it('leaves no empty reply row when a group lulu only reacts', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const alice = await member(built, cookie, 'alice')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: alice.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${userId}/accept`, headers: { cookie: alice.cookie } })
    const group = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie }, payload: { name: '周五午饭', memberIds: [alice.id] } })
    const groupId = (group.json() as { groupId: string }).groupId
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: alice.cookie } })
    const taskId = built.db.groupById(groupId)!.task_id

    state.reply = '👍'
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: alice.cookie }, payload: { text: `@[lulu:${userId}] 好` } })
    await until(() => built.db.reactionsFor(built.db.messages(taskId).map((row) => row.id)).length === 1 && built.db.task(taskId)?.status === 'done')

    const view = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: alice.cookie } })
    const messages = (view.json() as { group: { messages: { role: string; text: string; reactions?: { emoji: string }[] }[] } }).group.messages
    expect(messages.filter((row) => row.role === 'assistant')).toEqual([])
    expect(messages.find((row) => row.text.includes('好'))?.reactions?.[0]?.emoji).toBe('👍')
  })

  it('reacts to the peer line a handback answers, not my own later line', { timeout: 15_000 }, async () => {
    const { built, cookie } = await harness()
    const alice = await member(built, cookie, 'alice')
    const bob = await member(built, cookie, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: alice.cookie }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${alice.id}/accept`, headers: { cookie: bob.cookie } })
    const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${bob.id}/dm`, headers: { cookie: alice.cookie } })
    const taskId = (opened.json() as { taskId: string }).taskId

    const first = randomUUID()
    const later = randomUUID()
    built.db.createRound(first, taskId)
    built.db.addMessage({ id: first, taskId, role: 'user', text: '在吗', roundId: first, senderId: bob.id, seq: built.db.nextMessageSeq(taskId) })
    built.db.createRound(later, taskId)
    built.db.addMessage({ id: later, taskId, role: 'user', text: '我先回一句', roundId: later, senderId: alice.id, seq: built.db.nextMessageSeq(taskId) })
    built.db.setDmTakeover(built.db.dmByTask(taskId)!.id, alice.id, Date.now() + 60_000)
    state.reply = '👋'

    expect(built.tasks.dmHandback(built.db.dmByTask(taskId)!, toSessionUser(built.db.user(alice.id)!))).toBe(true)
    await until(() => built.db.reactionsFor([first, later]).length === 1, 10_000)
    expect(built.db.reactionsFor([first, later])[0]?.message_id).toBe(first)
  })

  it('shows the reaction to the other side of a DM', { timeout: 15_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const alice = await member(built, cookie, 'alice')
    const bob = await member(built, cookie, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: alice.cookie }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${alice.id}/accept`, headers: { cookie: bob.cookie } })
    const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${bob.id}/dm`, headers: { cookie: alice.cookie } })
    const taskId = (opened.json() as { taskId: string }).taskId

    state.reply = '👋\n在的'
    await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: bob.cookie }, payload: { text: '在吗' } })
    await until(() => built.db.reactionsFor(built.db.messages(taskId).map((row) => row.id)).length === 1)

    const view = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: bob.cookie } })
    const messages = (view.json() as { dm: { messages: { text: string; reactions: { emoji: string; agent: { name: string } }[] }[] } }).dm.messages
    const line = messages.find((row) => row.text === '在吗')!
    expect(line.reactions.map((row) => row.emoji)).toEqual(['👋'])
    expect(line.reactions[0]?.agent.name).toBe('alice的噜噜')
    void alice
  })
})
