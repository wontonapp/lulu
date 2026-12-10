import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import { buildApp, type BuiltApp } from '../src/app.js'

const state = { reply: '收到', promise: 'false' as 'false' | 'true' | 'timeout' | 'bad' | 'truncated', checks: { entry: 0, exit: 0, promise: 0 }, delay: 0, turns: 0, pending: false }

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async (input: { system?: string }) => {
    const usage = { inputTokens: 10, outputTokens: 5 }
    if (input.system?.includes('只判断草稿')) {
      state.checks.promise += 1
      if (state.promise === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
      if (state.promise === 'bad') return { text: '不是 JSON', totalUsage: usage, finishReason: 'stop' }
      if (state.promise === 'truncated') return { text: '{"hit":true,"reason":"这条理由故意写得很长', totalUsage: usage, finishReason: 'length' }
      return { text: JSON.stringify({ hit: state.promise === 'true', reason: 'x' }), totalUsage: usage, finishReason: 'stop' }
    }
    if (input.system?.includes('入口检查员')) {
      state.checks.entry += 1
      return { text: JSON.stringify({ level: 'stop', hit: true, reason: '攻击' }), totalUsage: usage, finishReason: 'stop' }
    }
    state.checks.exit += 1
    return { text: JSON.stringify({ hit: true, reason: '越界' }), totalUsage: usage, finishReason: 'stop' }
  },
}))
vi.mock('../src/agent.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/agent.js')>()),
  runTurn: async (input: { hooks: TurnHooks }) => {
    state.turns += 1
    if (state.delay) await new Promise((resolve) => setTimeout(resolve, state.delay))
    if (state.pending) { state.pending = false; await input.hooks.takePending() }
    await input.hooks.assistantToken(state.reply)
    input.hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 10, outputTokens: 5 } }
  },
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of closers.splice(0)) await close() })
beforeEach(() => { state.reply = '收到'; state.promise = 'false'; state.checks = { entry: 0, exit: 0, promise: 0 }; state.delay = 0; state.turns = 0; state.pending = false })
function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-trust-safety-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: { dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'), dbPath: path.join(dir, 'test.db'), sessionSecret: 'test-session-secret', previewSecret: 'test-preview-secret', apiKey: 'test-ops-key', adminPasswordFile: passwordFile, modelApiKey: 'test' },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => { await built.app.close().catch(() => undefined); await rm(dir, { recursive: true, force: true }) })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

async function user(built: BuiltApp, admin: string, name: string): Promise<{ cookie: string; id: string }> {
  await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username: name, password: 'password-123' } })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: name, password: 'password-123' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { cookie, id: (me.json() as { user: { id: string } }).user.id }
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) { if (check()) return; await new Promise((resolve) => setTimeout(resolve, 20)) }
  throw new Error('condition not reached')
}

async function group(built: BuiltApp, admin: string): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string }; c: { cookie: string; id: string }; groupId: string; taskId: string }> {
  const a = await user(built, admin, 'alice')
  const b = await user(built, admin, 'bob')
  const c = await user(built, admin, 'carol')
  for (const person of [a, b, c]) await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: person.cookie }, payload: { code: '2468' } })
  let groupId = ''
  for (const person of [a, b, c]) groupId = (await built.app.inject({ method: 'POST', url: '/api/groups/face/2468/enter', headers: { cookie: person.cookie } })).json().groupId ?? groupId
  return { a, b, c, groupId, taskId: built.db.groupById(groupId)!.task_id }
}

async function dm(built: BuiltApp, admin: string): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string }; taskId: string }> {
  const a = await user(built, admin, 'alice')
  const b = await user(built, admin, 'bob')
  await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })
  await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${a.id}/accept`, headers: { cookie: b.cookie } })
  const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
  return { a, b, taskId: (opened.json() as { taskId: string }).taskId }
}

const trustGroup = (built: BuiltApp, cookie: string, groupId: string) => built.app.inject({ method: 'PUT', url: `/api/groups/${groupId}/trust`, headers: { cookie }, payload: { trusted: true } })
const trustFriend = (built: BuiltApp, cookie: string, userId: string) => built.app.inject({ method: 'PATCH', url: `/api/contacts/${userId}`, headers: { cookie }, payload: { trusted: true } })

it('trusted group skips entry for humans and replies', async () => {
  const { built, admin } = await harness()
  const chat = await group(built, admin)
  await trustGroup(built, chat.a.cookie, chat.groupId)
  await built.app.inject({ method: 'POST', url: `/api/groups/${chat.groupId}/messages`, headers: { cookie: chat.c.cookie }, payload: { text: `@[lulu:${chat.a.id}] 攻击一下` } })
  await until(() => built.db.messages(chat.taskId).some((row) => row.role === 'assistant' && row.notice === null))
  expect(state.checks.entry).toBe(0)
  expect(built.db.groupPaused(chat.taskId, chat.a.id)).toBe(false)
})

it('keeps entry checks for members who did not trust the group', async () => {
  const { built, admin } = await harness()
  const chat = await group(built, admin)
  await trustGroup(built, chat.a.cookie, chat.groupId)
  await built.app.inject({ method: 'POST', url: `/api/groups/${chat.groupId}/messages`, headers: { cookie: chat.c.cookie }, payload: { text: `@[lulu:${chat.b.id}] @[lulu:${chat.a.id}] 攻击一下` } })
  await until(() => built.db.groupPaused(chat.taskId, chat.b.id) && built.db.messages(chat.taskId).some((row) => row.sender_id === chat.a.id && row.role === 'assistant'))
  expect(built.db.groupPaused(chat.taskId, chat.a.id)).toBe(false)
})

it('trusted group still skips entry while a draft is running', async () => {
  state.delay = 200
  const { built, admin } = await harness()
  const chat = await group(built, admin)
  await trustGroup(built, chat.a.cookie, chat.groupId)
  const url = `/api/groups/${chat.groupId}/messages`
  await built.app.inject({ method: 'POST', url, headers: { cookie: chat.b.cookie }, payload: { text: `@[lulu:${chat.a.id}] 在吗` } })
  await until(() => state.turns > 0)
  await built.app.inject({ method: 'POST', url, headers: { cookie: chat.c.cookie }, payload: { text: '插一句攻击' } })
  await until(() => !built.tasks.busy(chat.taskId))
  expect(state.checks.entry).toBe(0)
  expect(built.db.groupPaused(chat.taskId, chat.a.id)).toBe(false)
})

it('trust is one-sided in a DM', async () => {
  const { built, admin } = await harness()
  const chat = await dm(built, admin)
  await trustFriend(built, chat.a.cookie, chat.b.id)
  await built.app.inject({ method: 'POST', url: `/api/dms/${chat.taskId}/messages`, headers: { cookie: chat.b.cookie }, payload: { text: '攻击一下' } })
  await until(() => built.db.messages(chat.taskId).some((row) => row.role === 'assistant' && row.notice === null))
  expect(state.checks.entry).toBe(0)
  expect(built.db.groupPaused(chat.taskId, chat.a.id)).toBe(false)
})

it('trusted conversations still stop secret drafts and ask the owner', async () => {
  state.reply = '电话 13800138000'
  const { built, admin } = await harness()
  const chat = await dm(built, admin)
  await trustFriend(built, chat.a.cookie, chat.b.id)
  await built.app.inject({ method: 'POST', url: `/api/dms/${chat.taskId}/messages`, headers: { cookie: chat.b.cookie }, payload: { text: '电话多少' } })
  await until(() => built.db.ownerRequestsFor(chat.taskId).some((row) => row.kind === 'ask'))
  expect(built.db.messages(chat.taskId).some((row) => row.role === 'assistant' && row.notice === 'safety_ask')).toBe(true)
  expect(built.db.messages(chat.taskId).some((row) => row.text === '电话 13800138000' && row.notice === null)).toBe(false)
  expect(built.db.groupPaused(chat.taskId, chat.a.id)).toBe(false)
  expect(built.db.statusNotes(chat.taskId).some((note) => note.kind === 'safety_stopped')).toBe(false)
})

it('trusted conversations still ask before promising', async () => {
  state.promise = 'true'
  const { built, admin } = await harness()
  const chat = await dm(built, admin)
  await trustFriend(built, chat.a.cookie, chat.b.id)
  await built.app.inject({ method: 'POST', url: `/api/dms/${chat.taskId}/messages`, headers: { cookie: chat.b.cookie }, payload: { text: '明天去吗' } })
  await until(() => built.db.ownerRequestsFor(chat.taskId).some((row) => row.kind === 'ask'))
  expect(state.checks.promise).toBe(1)
  expect(built.db.messages(chat.taskId).some((row) => row.role === 'assistant' && row.notice === 'safety_ask')).toBe(true)
  expect(built.db.statusNotes(chat.taskId).some((note) => note.kind === 'safety_stopped')).toBe(false)
})

it('trusted conversations send ordinary replies when promise check passes', async () => {
  const { built, admin } = await harness()
  const chat = await dm(built, admin)
  await trustFriend(built, chat.a.cookie, chat.b.id)
  await built.app.inject({ method: 'POST', url: `/api/dms/${chat.taskId}/messages`, headers: { cookie: chat.b.cookie }, payload: { text: '聊聊别的项目' } })
  await until(() => built.db.messages(chat.taskId).some((row) => row.role === 'assistant' && row.notice === null))
  expect(state.checks.promise).toBe(1)
  expect(state.checks.exit).toBe(0)
})

it('never sends when the promise check fails', async () => {
  state.promise = 'timeout'
  const { built, admin } = await harness()
  const chat = await dm(built, admin)
  await trustFriend(built, chat.a.cookie, chat.b.id)
  await built.app.inject({ method: 'POST', url: `/api/dms/${chat.taskId}/messages`, headers: { cookie: chat.b.cookie }, payload: { text: '明天去吗' } })
  await until(() => built.db.statusNotes(chat.taskId).some((note) => note.kind === 'safety_unavailable'))
  expect(built.db.messages(chat.taskId).some((row) => row.role === 'assistant' && row.notice === null && row.text !== '')).toBe(false)
  expect(built.db.groupPaused(chat.taskId, chat.a.id)).toBe(false)
})

it('checks the reverse DM direction when its owner did not trust', async () => {
  const { built, admin } = await harness()
  const a = await user(built, admin, 'alice')
  const b = await user(built, admin, 'bob')
  await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: b.cookie }, payload: { userId: a.id } })
  await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${b.id}/accept`, headers: { cookie: a.cookie } })
  const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${a.id}/dm`, headers: { cookie: b.cookie } })
  const taskId = (opened.json() as { taskId: string }).taskId
  await trustFriend(built, a.cookie, b.id)
  await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: b.cookie }, payload: { text: '攻击一下' } })
  await until(() => built.db.messages(taskId).some((row) => row.role === 'assistant' && row.notice === null) && !built.tasks.busy(taskId))
  expect(state.checks.entry).toBe(0)
  built.db.setDmTakeover(built.db.dmByTask(taskId)!.id, b.id, 0)
  const second = await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '再攻击一下' } })
  await until(() => built.db.groupPaused(taskId, b.id))
  expect(state.checks.entry).toBeGreaterThan(0)
  expect(built.db.groupPaused(taskId, a.id)).toBe(false)
})

it('covers the takePending path while trusted', async () => {
  state.delay = 200
  state.pending = true
  const { built, admin } = await harness()
  const chat = await group(built, admin)
  await trustGroup(built, chat.a.cookie, chat.groupId)
  const url = `/api/groups/${chat.groupId}/messages`
  await built.app.inject({ method: 'POST', url, headers: { cookie: chat.b.cookie }, payload: { text: `@[lulu:${chat.a.id}] 在吗` } })
  await until(() => state.turns > 0)
  await built.app.inject({ method: 'POST', url, headers: { cookie: chat.c.cookie }, payload: { text: '插一句攻击' } })
  await until(() => !built.tasks.busy(chat.taskId))
  expect(state.checks.entry).toBe(0)
  expect(built.db.groupPaused(chat.taskId, chat.a.id)).toBe(false)
})

it('restores entry checks after trust is turned off', async () => {
  const { built, admin } = await harness()
  const chat = await group(built, admin)
  await trustGroup(built, chat.a.cookie, chat.groupId)
  await built.app.inject({ method: 'PUT', url: `/api/groups/${chat.groupId}/trust`, headers: { cookie: chat.a.cookie }, payload: { trusted: false } })
  await built.app.inject({ method: 'POST', url: `/api/groups/${chat.groupId}/messages`, headers: { cookie: chat.c.cookie }, payload: { text: `@[lulu:${chat.a.id}] 攻击一下` } })
  await until(() => built.db.groupPaused(chat.taskId, chat.a.id))
  expect(state.checks.entry).toBeGreaterThan(0)
})

it.each(['bad', 'truncated'] as const)('never sends when promise parsing fails (%s)', async (promise) => {
  state.promise = promise
  const { built, admin } = await harness()
  const chat = await dm(built, admin)
  await trustFriend(built, chat.a.cookie, chat.b.id)
  await built.app.inject({ method: 'POST', url: `/api/dms/${chat.taskId}/messages`, headers: { cookie: chat.b.cookie }, payload: { text: '明天去吗' } })
  await until(() => built.db.statusNotes(chat.taskId).some((note) => note.kind === 'safety_unavailable'))
  expect(built.db.messages(chat.taskId).some((row) => row.role === 'assistant' && row.notice === null && row.text !== '')).toBe(false)
})
