import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { toSessionUser } from '../src/auth.js'

const state = { rounds: 0, bad: false }

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async (input: { prompt: string; system?: string }) => {
    if (input.system?.includes('入口检查员')) return { text: JSON.stringify({ reason: 'x', level: 'pass' }), totalUsage: { inputTokens: 10, outputTokens: 5 } }
    if (input.system?.includes('出口检查员')) return { text: JSON.stringify({ reason: 'x', hit: false }), totalUsage: { inputTokens: 10, outputTokens: 5 } }
    if (state.bad) return { text: JSON.stringify({ has_new_info: { value: 'yes' }, is_pleasantry_or_waiting: { value: true }, is_looping: { value: false } }), totalUsage: { inputTokens: 10, outputTokens: 5 } }
    state.rounds += 1
    return { text: JSON.stringify({ has_new_info: { value: false }, is_pleasantry_or_waiting: { value: true }, is_looping: { value: false } }), totalUsage: { inputTokens: 10, outputTokens: 5 } }
  },
}))

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  state.rounds = 0
  state.bad = false
})


async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-group-stall-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: { dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'), dbPath: path.join(dir, 'test.db'), sessionSecret: 'test-session-secret', previewSecret: 'test-preview-secret', apiKey: 'test-ops-key', adminPasswordFile: passwordFile, modelApiKey: 'test' },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

async function member(built: BuiltApp, admin: string, username: string): Promise<{ cookie: string; id: string }> {
  expect((await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username, password: 'password-123' } })).statusCode).toBe(201)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { cookie, id: (me.json() as { user: { id: string } }).user.id }
}

/** A group whose two members are both joined, without going through the face flow. */
async function group(built: BuiltApp, admin: string): Promise<{ alice: { id: string }; bob: { id: string }; groupId: string; taskId: string }> {
  const alice = await member(built, admin, 'alice')
  const bob = await member(built, admin, 'bob')
  const created = built.tasks.createGroup(toSessionUser(built.db.user(alice.id)!), '群', [{ id: bob.id }])
  built.db.raw.prepare('UPDATE group_members SET joined = 1 WHERE group_id = ?').run(created.groupId)
  return { alice, bob, ...created }
}

it('mutes the second stall in a row and then shows the line', async () => {
  const { built, admin } = await harness()
  const g = await group(built, admin)
  const task = built.db.task(g.taskId)!
  const groupRow = built.db.groupById(g.groupId)!
  for (const text of ['等主人确认', '等主人确认']) built.db.addMessage({ id: randomUUID(), taskId: g.taskId, role: 'assistant', text, seq: built.db.nextMessageSeq(g.taskId), senderId: g.bob.id })

  const first = await built.tasks.groupStall({ groupId: g.groupId, messageId: randomUUID(), agentUser: built.db.user(g.bob.id)! }, task, randomUUID(), [`lulu:${g.alice.id}`])
  expect(first).toEqual({ muted: false, pleasantry: false })
  const second = await built.tasks.groupStall({ groupId: g.groupId, messageId: randomUUID(), agentUser: built.db.user(g.alice.id)! }, task, randomUUID(), [`lulu:${g.bob.id}`])
  expect(second).toEqual({ muted: true, pleasantry: true })

  const lines = built.db.messages(g.taskId).filter((row) => row.role === 'assistant')
  expect(lines.some((row) => row.text.includes('没有新内容'))).toBe(true)
  expect(lines.at(-1)!.text).not.toContain('[[wake')
  expect(state.rounds).toBe(1)
  expect(groupRow.id).toBe(g.groupId)
})

it('treats an invalid progress verdict as unknown and still records usage', async () => {
  const { built, admin } = await harness()
  const g = await group(built, admin)
  const task = built.db.task(g.taskId)!
  state.bad = true

  const result = await built.tasks.groupStall({ groupId: g.groupId, messageId: randomUUID(), agentUser: built.db.user(g.bob.id)! }, task, randomUUID(), [`lulu:${g.alice.id}`])
  expect(result).toEqual({ muted: true, pleasantry: false })
  expect(built.db.messages(g.taskId).some((row) => row.notice === 'stall_unknown')).toBe(true)
  await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM model_usage WHERE user_id = ? AND purpose = 'check'").get(g.bob.id) as { n: number }).n > 0)
})
