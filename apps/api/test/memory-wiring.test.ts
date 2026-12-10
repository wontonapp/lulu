import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import { buildApp, type BuiltApp } from '../src/app.js'
import { toSessionUser } from '../src/auth.js'

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async (input: { hooks: TurnHooks }) => {
      if (input.hooks.signal.aborted) throw new Error('aborted')
      input.hooks.setFinished('done')
      await input.hooks.assistantToken('收到')
      return { status: 'done', hitLimit: false, usage: { inputTokens: 120, outputTokens: 30 } }
    },
  }
})

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-memory-wiring-'))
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
  return { cookie, id: (me.json() as { user: { id: string } }).user.id }
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('memory wiring', () => {
  it('records the sender on messages sent into a private chat', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie: alice.cookie }, payload: { text: '在吗' } })
    expect(sent.statusCode, sent.body).toBe(202)
    await until(() => built.db.messages(main.id).some((row) => row.role === 'user') && built.db.messages(main.id).some((row) => row.role === 'assistant') && !built.tasks.busy(main.id))

    const rows = built.db.messages(main.id).filter((row) => row.role === 'user')
    expect(rows.map((row) => row.sender_id)).toEqual([alice.id])
  })

  it('records the sender on the first message of a new side chat', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice.cookie }, payload: { prompt: '整理资料' } })
    expect(created.statusCode).toBe(201)
    const taskId = (created.json() as { task: { id: string } }).task.id
    await until(() => built.db.messages(taskId).some((row) => row.role === 'assistant') && !built.tasks.busy(taskId))
    expect(built.db.messages(taskId).find((row) => row.role === 'user')?.sender_id).toBe(alice.id)
  })

  it('gives dispatched cards memory_off when the parent is off or shared', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    const session = toSessionUser(built.db.user(alice.id)!)
    built.db.setTaskFlag(main.id, 'memory_off', true)

    built.db.createRound('r1', main.id)
    const parent = built.db.task(main.id)!
    const off = await built.tasks.dispatch(parent, session, 'r1', '查天气', '查一下天气')
    expect(built.db.task(off.taskId)?.memory_off).toBe(1)

    built.db.setTaskFlag(main.id, 'memory_off', false)
    const project = built.db.createProject({ id: 'p1', ownerId: alice.id, name: 'p', description: '', requirements: '', icon: '', color: '' })
    built.db.raw.prepare('UPDATE tasks SET project_id = ? WHERE id = ?').run(project.id, main.id)
    const shared = await built.tasks.dispatch(built.db.task(main.id)!, session, 'r1', '再查', '再查一下')
    expect(built.db.task(shared.taskId)?.memory_off).toBe(1)

    const cobuild = await built.tasks.create(session, { prompt: '共建', kind: 'cobuild', cobuildClaimId: 'c1' })
    const fromCobuild = await built.tasks.dispatch(cobuild, session, 'r1', '画图', '画一张图')
    expect(built.db.task(fromCobuild.taskId)?.memory_off).toBe(1)
  })
})
