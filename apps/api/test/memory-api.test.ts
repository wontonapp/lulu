import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async (input: { hooks: TurnHooks }) => {
      input.hooks.setFinished('done')
      await input.hooks.assistantToken('收到')
      return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
    },
  }
})

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-memory-api-'))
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

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

function dynamicWith(ids: string[]): string {
  return JSON.stringify({ memory: { residentHash: 'h1', resident: ids.map((id) => ({ id, text: `事实 ${id}` })), related: [] } })
}

describe('memory api', () => {
  it('lists heard facts apart from personal memory', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    built.db.addMemory({ id: 'h1', userId: alice.id, text: '群里听来的', scope: 'heard' })
    const listed = await built.app.inject({ method: 'GET', url: '/api/memories?scope=heard', headers: { cookie: alice.cookie } })
    expect(listed.statusCode).toBe(200)
    expect((listed.json() as { memories: { text: string }[] }).memories.map((row) => row.text)).toEqual(['群里听来的'])
    expect((await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me', headers: { cookie: alice.cookie } })).json()).toMatchObject({ memories: [] })
  })

  it('needs a scope and pages by opaque cursor without repeats', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    for (const [index, id] of ['a', 'b', 'c'].entries()) {
      built.db.addMemory({ id, userId: alice.id, text: `事实 ${id}` })
      built.db.raw.prepare('UPDATE memories SET updated_at = ? WHERE id = ?').run(100 - index, id)
    }

    expect((await built.app.inject({ method: 'GET', url: '/api/memories', headers: { cookie: alice.cookie } })).statusCode).toBe(400)

    const first = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me&limit=2', headers: { cookie: alice.cookie } })
    expect(first.statusCode).toBe(200)
    const firstBody = first.json() as { memories: { id: string }[]; next: string; total: number }
    expect(firstBody.memories.map((one) => one.id)).toEqual(['a', 'b'])
    expect(firstBody.total).toBe(3)
    const second = await built.app.inject({ method: 'GET', url: `/api/memories?scope=about_me&limit=2&before=${encodeURIComponent(firstBody.next)}`, headers: { cookie: alice.cookie } })
    const secondBody = second.json() as { memories: { id: string }[]; next: null }
    expect(secondBody.memories.map((one) => one.id)).toEqual(['c'])
    expect(secondBody.next).toBeNull()
  })

  it('returns a source with an openable flag and degrades after the task dies', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    const message = built.db.addMessage({ id: 'msg1', taskId: main.id, role: 'user', text: '记住：周报每周五交，别忘', seq: 1 })
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '周报每周五交', sourceTaskId: main.id, sourceMessageId: message.id })

    const listed = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me', headers: { cookie: alice.cookie } })
    const row = (listed.json() as { memories: { source: { taskKind: string; openable: boolean; snippet: string } }[] }).memories[0]!
    expect(row.source.taskKind).toBe('main')
    expect(row.source.openable).toBe(true)
    expect(row.source.snippet).toContain('周报每周五交')

    built.db.hardDeleteTask(main.id)
    const dead = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me', headers: { cookie: alice.cookie } })
    const after = (dead.json() as { memories: { source: unknown }[] }).memories[0]!
    expect(after.source).toBeNull()
    expect(built.db.memory(alice.id, 'm1')?.source_message_id).toBeNull()
  })

  it('marks a source closed when the reader left the group', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const bob = await user(built, admin, 'bob')
    built.db.createTask({ id: 'gt1', userId: alice.id, kind: 'group', title: 'g', prompt: 'p', status: 'done' })
    built.db.addGroup('g1', 'gt1', 'g', alice.id)
    built.db.addGroupMember('g1', alice.id, 'member', true)
    built.db.addGroupMember('g1', bob.id, 'member', true)
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '群里说的', sourceTaskId: 'gt1' })

    const listed = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me', headers: { cookie: alice.cookie } })
    const source = (listed.json() as { memories: { source: { taskKind: string; openable: boolean } }[] }).memories[0]!.source
    expect(source.taskKind).toBe('group')
    expect(source.openable).toBe(true)

    built.db.raw.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run('g1', alice.id)
    const left = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me', headers: { cookie: alice.cookie } })
    expect((left.json() as { memories: { source: { openable: boolean } }[] }).memories[0]!.source.openable).toBe(false)
  })

  it('strips a deleted memory out of dynamic blocks and invalidates summaries', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '周报每周五交' })
    const message = built.db.addMessage({ id: 'msg1', taskId: main.id, role: 'user', text: '写周报', seq: 1, memoryBlock: dynamicWith(['m1', 'm2']) })
    built.db.addMemory({ id: 'm2', userId: alice.id, text: '别的' })
    built.db.saveSummary({ id: 's1', taskId: main.id, userId: alice.id, text: '摘要', from: 0, to: 1, dataVersion: 1 })

    expect((await built.app.inject({ method: 'DELETE', url: '/api/memories/m1', headers: { cookie: alice.cookie } })).statusCode).toBe(200)

    const dynamic = JSON.parse(built.db.message('msg1')!.memory_block!) as { memory: { residentHash: string; resident: { id: string }[] } }
    expect(dynamic.memory.resident.map((one) => one.id)).toEqual(['m2'])
    expect(dynamic.memory.residentHash).toBe('')
    expect((built.db.raw.prepare('SELECT invalid FROM conversation_summaries WHERE id = ?').get('s1') as { invalid: number }).invalid).toBe(1)
  })

  it('edits strip the id too and promote the fact to user written', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '旧说法', origin: 'auto' })
    built.db.addMessage({ id: 'msg1', taskId: main.id, role: 'user', text: 'x', seq: 1, memoryBlock: dynamicWith(['m1']) })

    const patched = await built.app.inject({ method: 'PATCH', url: '/api/memories/m1', headers: { cookie: alice.cookie }, payload: { text: '新说法' } })
    expect(patched.statusCode).toBe(200)
    expect((patched.json() as { memory: { text: string; origin: string } }).memory).toMatchObject({ text: '新说法', origin: 'user_said' })
    const dynamic = JSON.parse(built.db.message('msg1')!.memory_block!) as { memory: { resident: unknown[] } }
    expect(dynamic.memory.resident).toEqual([])
  })

  it('clears expired rows out of dynamic snapshots too', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    built.db.addMemory({ id: 'dead', userId: alice.id, text: '上周的出差', expiresAt: Date.now() - 1_000 })
    built.db.addMemory({ id: 'live', userId: alice.id, text: '还在的' })
    built.db.addMessage({ id: 'msg1', taskId: main.id, role: 'user', text: 'x', seq: 1, memoryBlock: dynamicWith(['dead', 'live']) })

    expect(built.db.memoryIds(alice.id)).toHaveLength(2)
    expect((await built.app.inject({ method: 'DELETE', url: '/api/memories', headers: { cookie: alice.cookie } })).statusCode).toBe(200)

    const dynamic = JSON.parse(built.db.message('msg1')!.memory_block!) as { memory: { resident: { id: string }[]; residentHash: string } }
    expect(dynamic.memory.resident).toEqual([])
    expect(dynamic.memory.residentHash).toBe('')
  })

  it('clears resident hashes on later hash-only messages too', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '会被删的' })
    built.db.addMessage({ id: 'msg1', taskId: main.id, role: 'user', text: 'x', seq: 1, memoryBlock: dynamicWith(['m1']) })
    built.db.addMessage({ id: 'msg2', taskId: main.id, role: 'user', text: 'y', seq: 2, memoryBlock: JSON.stringify({ memory: { residentHash: 'h1', resident: [], related: [] } }) })
    built.db.addMessage({ id: 'msg3', taskId: main.id, role: 'user', text: 'z', seq: 3, memoryBlock: JSON.stringify({ memory: { residentHash: 'h1', resident: [], related: [] } }) })

    await built.app.inject({ method: 'DELETE', url: '/api/memories/m1', headers: { cookie: alice.cookie } })

    for (const id of ['msg1', 'msg2', 'msg3']) {
      const parsed = JSON.parse(built.db.message(id)!.memory_block!) as { memory: { residentHash: string; resident: unknown[] } }
      expect(parsed.memory.residentHash).toBe('')
      expect(parsed.memory.resident).toEqual([])
    }
  })

  it('returns the unchanged source after an edit', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    built.db.addMessage({ id: 'msg1', taskId: main.id, role: 'user', text: '记住：旧', seq: 1 })
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '旧说法', sourceTaskId: main.id, sourceMessageId: 'msg1' })

    const patched = await built.app.inject({ method: 'PATCH', url: '/api/memories/m1', headers: { cookie: alice.cookie }, payload: { text: '新说法' } })
    expect(patched.statusCode).toBe(200)
    expect((patched.json() as { memory: { source: { taskId: string } } }).memory.source.taskId).toBe(main.id)
  })

  it('exposes the expiry of a temporary fact', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '明天请假', expiresAt: Date.now() + 86_400_000 })
    const listed = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me', headers: { cookie: alice.cookie } })
    expect((listed.json() as { memories: { expiresAt: string }[] }).memories[0]!.expiresAt).not.toBeNull()
  })

  it('keeps different users apart and escapes LIKE wildcards in q', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const bob = await user(built, admin, 'bob')
    built.db.addMemory({ id: 'a1', userId: alice.id, text: '100% 的进度' })
    built.db.addMemory({ id: 'a2', userId: alice.id, text: '1000 的进度' })
    built.db.addMemory({ id: 'b1', userId: bob.id, text: '别人的' })

    const own = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me', headers: { cookie: alice.cookie } })
    expect((own.json() as { memories: unknown[] }).memories).toHaveLength(2)
    const filtered = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me&q=100%25', headers: { cookie: alice.cookie } })
    expect((filtered.json() as { memories: { id: string }[] }).memories.map((one) => one.id)).toEqual(['a1'])

    expect((await built.app.inject({ method: 'DELETE', url: '/api/memories/b1', headers: { cookie: alice.cookie } })).statusCode).toBe(404)
    expect(built.db.memory(bob.id, 'b1')).toBeDefined()
    expect(built.db.memory(alice.id, 'a1')).toBeDefined()
  })

  it('lets only the owner flip memoryOff on a shared task', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const bob = await user(built, admin, 'bob')
    const project = built.db.createProject({ id: 'p1', ownerId: alice.id, name: 'p', description: '', requirements: '', icon: '', color: '' })
    built.db.addProjectMember('p1', bob.id, 'edit')
    const main = built.db.ensureMainTask(alice.id)
    built.db.raw.prepare('UPDATE tasks SET project_id = ? WHERE id = ?').run(project.id, main.id)

    const byBob = await built.app.inject({ method: 'PATCH', url: `/api/tasks/${main.id}`, headers: { cookie: bob.cookie }, payload: { memoryOff: true } })
    expect(byBob.statusCode).toBe(403)
    const byOwner = await built.app.inject({ method: 'PATCH', url: `/api/tasks/${main.id}`, headers: { cookie: alice.cookie }, payload: { memoryOff: true } })
    expect(byOwner.statusCode).toBe(200)

    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie: alice.cookie } })
    expect((detail.json() as { task: { memoryOff: boolean } }).task.memoryOff).toBe(true)
  })
})
