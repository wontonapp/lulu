import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, blocks: [] as (() => void)[], pending: [] as string[] }

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async () => ({ text: JSON.stringify({ level: 'pass', reason: 'x', hit: false }), totalUsage: { inputTokens: 10, outputTokens: 5 } }),
}))

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { signal: AbortSignal; setFinished(summary: string): void; takePending(): Promise<unknown[]> } }) => {
    state.calls += 1
    const blocked = Promise.withResolvers<void>()
    state.blocks.push(blocked.resolve)
    hooks.signal.addEventListener('abort', () => blocked.resolve(), { once: true })
    await blocked.promise
    if (hooks.signal.aborted) throw new Error('aborted')
    for (const part of await hooks.takePending()) state.pending.push(JSON.stringify(part))
    hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; admin: string; adminId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-group-parallel-'))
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
  const meBody: { user: { id: string } } = me.json()
  return { built, admin: cookie, adminId: meBody.user.id }
}

async function until(check: () => boolean, ms = 60_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

async function member(built: BuiltApp, admin: string, username: string): Promise<{ cookie: string; id: string }> {
  const created = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username, password: 'password-123' } })
  const createdBody: { user: { id: string } } = created.json()
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  const raw = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']
  return { cookie: (raw ?? '').split(';')[0] ?? '', id: createdBody.user.id }
}

async function pair(built: BuiltApp, admin: string, adminId: string): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string }; c: { cookie: string; id: string }; groupId: string }> {
  const a = await member(built, admin, 'alice')
  const b = await member(built, admin, 'bob')
  const c = await member(built, admin, 'carol')
  // The admin owns the group so both the admin and bob can be mentioned.
  for (const to of [a, b]) {
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: admin }, payload: { userId: to.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${adminId}/accept`, headers: { cookie: to.cookie } })
  }
  const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: admin }, payload: { name: '周五午饭', memberIds: [a.id, b.id] } })
  const body: { groupId: string } = created.json()
  for (const invitee of [a, b]) await built.app.inject({ method: 'POST', url: `/api/groups/${body.groupId}/join`, headers: { cookie: invitee.cookie } })
  return { a, b, c, groupId: body.groupId }
}

function release(): void {
  for (const resolve of state.blocks.splice(0)) resolve()
}

beforeEach(() => {
  state.calls = 0
  state.blocks = []
  state.pending = []
})

afterEach(async () => {
  release()
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('two Agents answer a group message at once', () => {
  it('starts both mentions without waiting for the first turn', { timeout: 120_000 }, async () => {
    const { built, admin, adminId } = await harness()
    const { a, b, groupId } = await pair(built, admin, adminId)
    const taskId = built.db.groupById(groupId)!.task_id
    const sent = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: `@[lulu:${adminId}] @[lulu:${b.id}] 各自说一句` } })
    expect(sent.statusCode).toBe(202)
    await until(() => state.blocks.length === 2, 15_000)
    expect(built.tasks.typingAgents(taskId)).toHaveLength(2)

    // A later line reaches both live turns.
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: '顺便都喝口水' } })
    await until(() => {
      release()
      return built.tasks.busy(taskId) === false
    })
    expect(state.pending.some((part) => part.includes('顺便都喝口水'))).toBe(true)
  })

  it('mute stops every answering Agent', { timeout: 120_000 }, async () => {
    const { built, admin, adminId } = await harness()
    const { a, b, groupId } = await pair(built, admin, adminId)
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: `@[lulu:${adminId}] @[lulu:${b.id}] 各自说一句` } })
    await until(() => state.blocks.length === 2)
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/mute`, headers: { cookie: a.cookie }, payload: { muted: true } })
    await until(() => built.tasks.typingAgents(built.db.groupById(groupId)!.task_id).length === 0)
  })
})
