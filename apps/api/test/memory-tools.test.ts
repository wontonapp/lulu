import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import { executeTool, type ToolContext } from '../src/tools.js'
import { toSessionUser } from '../src/auth.js'
import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, runs: {} as Record<string, number>, toolsBy: {} as Record<string, string[]>, lastTools: [] as string[], lastSystem: '', remember: '', rememberTemp: false, rememberResult: '', search: '', searchResult: '' }

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async () => ({ text: JSON.stringify({ level: 'pass', reason: 'x', hit: false }), totalUsage: { inputTokens: 10, outputTokens: 5 } }),
}))

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async (input: { taskId: string; hooks: TurnHooks; systemExtra?: string; prompt?: unknown; tools: Record<string, { execute?: (args: Record<string, unknown>, options: { toolCallId: string }) => Promise<unknown> }> }) => {
      state.calls += 1
      state.runs[input.taskId] = (state.runs[input.taskId] ?? 0) + 1
      state.lastTools = Object.keys(input.tools)
      state.toolsBy[input.taskId] = state.lastTools
      state.lastSystem = (input.systemExtra ?? '') + '\n' + (typeof input.prompt === 'string' ? input.prompt : '')
      if (state.search !== '') {
        const tool = input.tools.search_memory
        if (!tool?.execute) state.searchResult = 'missing'
        else {
          const out = await tool.execute({ query: state.search }, { toolCallId: 'search-1' })
          state.searchResult = JSON.stringify(out)
        }
      }
      if (state.remember !== '') {
        const tool = input.tools.remember
        if (!tool?.execute) state.rememberResult = 'missing'
        else {
          try {
            await tool.execute({ text: state.remember, ...(state.rememberTemp ? { temporary: true } : {}) }, { toolCallId: 'remember-1' })
            state.rememberResult = 'saved'
          } catch (failure) {
            state.rememberResult = (failure as Error).message
          }
        }
      }
      if (input.hooks.signal.aborted) throw new Error('aborted')
      input.hooks.setFinished('done')
      await input.hooks.assistantToken('收到')
      return { status: 'done', hitLimit: false, usage: { inputTokens: 120, outputTokens: 30 } }
    },
  }
})

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-memory-tools-'))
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

async function group(built: BuiltApp, people: { cookie: string }[], code = '2468'): Promise<string> {
  for (const person of people) expect((await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: person.cookie }, payload: { code } })).statusCode).toBe(200)
  let groupId = ''
  for (const person of people) {
    const entered = await built.app.inject({ method: 'POST', url: `/api/groups/face/${code}/enter`, headers: { cookie: person.cookie } })
    expect(entered.statusCode, entered.body).toBe(200)
    groupId = (entered.json() as { groupId: string }).groupId
  }
  return groupId
}

async function pair(built: BuiltApp, admin: string): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string } }> {
  const a = await user(built, admin, 'alice')
  const b = await user(built, admin, 'bob')
  expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })).statusCode).toBe(201)
  expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${a.id}/accept`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
  return { a, b }
}

async function openDm(built: BuiltApp, a: { cookie: string }, b: { id: string }): Promise<string> {
  const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
  expect(opened.statusCode).toBe(201)
  return (opened.json() as { taskId: string }).taskId
}

function visitorContext(built: BuiltApp, taskId: string, userId: string): ToolContext {
  return { visitor: true, taskId, userId, config: {}, signal: AbortSignal.timeout(1_000) } as ToolContext
}

beforeEach(() => {
  state.calls = 0
  state.runs = {}
  state.lastTools = []
  state.toolsBy = {}
  state.lastSystem = ''
  state.remember = ''
  state.rememberTemp = false
  state.rememberResult = ''
  state.search = ''
  state.searchResult = ''
})

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('memory tools', () => {
  it('remembers in a private owner chat and collapses a repeated fact', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const taskId = built.db.ensureMainTask(alice.id).id

    built.db.addMemory({ id: 'before', userId: alice.id, text: '早已记着的事' })
    state.remember = '周报每周五交'
    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice.cookie }, payload: { text: '记住：周报每周五交' } })
    expect(sent.statusCode, sent.body).toBe(202)
    await until(() => (state.runs[taskId] ?? 0) >= 1 && !built.tasks.busy(taskId))

    expect(state.lastTools).toContain('remember')
    expect(state.lastTools).toContain('search_memory')
    expect(state.rememberResult).toBe('saved')
    expect(built.db.memories(alice.id).map((row) => row.text).filter((text) => text === '周报每周五交')).toHaveLength(1)

    state.remember = '周报 每周五交'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice.cookie }, payload: { text: '再说一遍：周报每周五交' } })
    await until(() => (state.runs[taskId] ?? 0) >= 2 && !built.tasks.busy(taskId))
    expect(built.db.memories(alice.id).filter((row) => row.text.includes('周报'))).toHaveLength(1)
    expect(state.lastSystem).toContain('早已记着的事')
  })

  it('stores a one-off fact with an expiry and a lasting one without', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const taskId = built.db.ensureMainTask(alice.id).id

    state.remember = '明天下午请假'
    state.rememberTemp = true
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice.cookie }, payload: { text: '记住：明天下午请假' } })
    await until(() => (state.runs[taskId] ?? 0) >= 1 && !built.tasks.busy(taskId))
    const once = built.db.memories(alice.id).find((row) => row.text.includes('请假'))!
    expect(once.expires_at).toBeGreaterThan(Date.now() + 6 * 86_400_000)
    expect(once.expires_at).toBeLessThan(Date.now() + 8 * 86_400_000)

    state.remember = '常住地址是杭州'
    state.rememberTemp = false
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice.cookie }, payload: { text: '记住：常住地址是杭州' } })
    await until(() => (state.runs[taskId] ?? 0) >= 2 && !built.tasks.busy(taskId))
    expect(built.db.memories(alice.id).find((row) => row.text.includes('杭州'))?.expires_at).toBeNull()
  })

  it('keeps memory tools out of project tasks', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    built.db.addMemory({ id: 'seed', userId: alice.id, text: '早就记着的事' })
    built.db.updateProfile(alice.id, { name: '小艾' })
    const project = await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice.cookie }, payload: { name: '周报', requirements: '' } })
    const projectId = (project.json() as { project: { id: string } }).project.id
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice.cookie }, payload: { prompt: '写周报', projectId } })
    expect(created.statusCode, created.body).toBe(201)
    const taskId = (created.json() as { task: { id: string } }).task.id

    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice.cookie }, payload: { text: '记住：周报每周五交' } })
    expect(sent.statusCode, sent.body).toBe(202)
    await until(() => (state.runs[taskId] ?? 0) >= 1 && !built.tasks.busy(taskId))

    expect(state.lastTools).not.toContain('remember')
    expect(state.lastTools).not.toContain('search_memory')
    expect(state.lastSystem).not.toContain('早就记着的事')
    expect(built.db.memories(alice.id)).toHaveLength(1)
  })

  it('lets the owner search and read remembered facts', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const id = built.db.addMemory({ id: 'm1', userId: alice.id, text: '咖啡豆常买浅烘' }).id
    const main = built.db.ensureMainTask(alice.id)
    state.search = '咖啡豆'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie: alice.cookie }, payload: { text: '咖啡豆呢' } })
    await until(() => (state.runs[main.id] ?? 0) >= 1 && !built.tasks.busy(main.id))

    expect(state.searchResult).toContain('咖啡豆常买浅烘')
    expect(built.db.memory(alice.id, id)?.use_count).toBe(1)
  })
})

describe('memory boundaries', () => {
  async function groupRun(): Promise<void> {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const bob = await user(built, admin, 'bob')
    const groupId = await group(built, [alice, bob])
    const taskId = built.db.groupById(groupId)!.task_id
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: bob.cookie }, payload: { text: `@[lulu:${alice.id}] 你好` } })
    await until(() => (state.runs[taskId] ?? 0) >= 1 && !built.tasks.busy(taskId))
    expect(state.lastTools).toContain('remember')
    expect(state.lastTools).toContain('search_memory')
    await expect(executeTool('remember', { text: 'x' }, visitorContext(built, taskId, alice.id))).rejects.toThrow()
  }

  it('has no tools in a group', groupRun)

  it('has no tools for a friend in a DM', async () => {
    const { built, admin } = await harness()
    const { a, b } = await pair(built, admin)
    const taskId = await openDm(built, a, b)
    await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: b.cookie }, payload: { text: '你好' } })
    await until(() => (state.runs[taskId] ?? 0) >= 1 && !built.tasks.busy(taskId))
    expect(state.lastTools).toContain('remember')
    expect(state.lastTools).toContain('search_memory')
  })

  it('has no tools on a cobuild claim card', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const session = toSessionUser(built.db.user(alice.id)!)
    const card = await built.tasks.create(session, { prompt: '画一张图', kind: 'cobuild', cobuildClaimId: 'c1' })
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '记着的事' })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${card.id}/messages`, headers: { cookie: alice.cookie }, payload: { text: '你好' } })
    await until(() => (state.runs[card.id] ?? 0) >= 1 && !built.tasks.busy(card.id))
    expect(state.lastTools).not.toContain('remember')
    expect(state.lastTools).not.toContain('search_memory')
    expect(state.lastSystem).not.toContain('记着的事')
  })

  it('has no tools for a collaborator in someone else task', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const bob = await user(built, admin, 'bob')
    const project = built.db.createProject({ id: 'p1', ownerId: alice.id, name: 'p', description: '', requirements: '', icon: '', color: '' })
    built.db.addProjectMember('p1', bob.id, 'edit')
    const task = await built.tasks.create(toSessionUser(built.db.user(alice.id)!), { prompt: '一起写', kind: 'side', projectId: 'p1' })
    built.db.addMemory({ id: 'm1', userId: alice.id, text: 'alice 的私事' })

    await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie: bob.cookie }, payload: { text: '我来了' } })
    await until(() => (state.runs[task.id] ?? 0) >= 1 && !built.tasks.busy(task.id))
    expect(state.lastTools).not.toContain('remember')
    expect(state.lastTools).not.toContain('search_memory')
    expect(state.lastSystem).not.toContain('alice 的私事')
  })

  it('has no tools when the chat is set to not remember', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '记着的事' })
    const off = (off: boolean) => built.app.inject({ method: 'PATCH', url: `/api/tasks/${main.id}`, headers: { cookie: alice.cookie }, payload: { memoryOff: off } })
    expect((await off(true)).statusCode).toBe(200)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie: alice.cookie }, payload: { text: '关着时说的' } })
    await until(() => state.toolsBy[main.id] !== undefined && !built.tasks.busy(main.id))
    expect(state.toolsBy[main.id]).not.toContain('remember')
    expect(state.toolsBy[main.id]).not.toContain('search_memory')
    expect(state.lastSystem).not.toContain('记着的事')

    expect((await off(false)).statusCode).toBe(200)
    expect(built.db.task(main.id)?.memory_extracted_seq).toBe(built.db.messages(main.id).at(-1)?.seq)

    const before = state.runs[main.id] ?? 0
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie: alice.cookie }, payload: { text: '你好' } })
    await until(() => (state.runs[main.id] ?? 0) > before && !built.tasks.busy(main.id))
    expect(built.db.task(main.id)?.memory_off).toBe(0)
    expect(state.toolsBy[main.id]).toContain('search_memory')
  })

  it('has no tools when memory is off globally, including heartbeats', async () => {
    const { built, admin } = await harness()
    const alice = await user(built, admin, 'alice')
    const main = built.db.ensureMainTask(alice.id)
    built.db.addMemory({ id: 'm1', userId: alice.id, text: '记着的事' })
    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: alice.cookie }, payload: { memoryEnabled: false } })

    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie: alice.cookie }, payload: { text: '你好' } })
    await until(() => built.db.messages(main.id).some((row) => row.text === '你好') && !built.tasks.busy(main.id))
    expect(state.lastTools).not.toContain('search_memory')

    const session = toSessionUser(built.db.user(alice.id)!)
    const beat = await built.tasks.create(session, { prompt: '看一眼清单', kind: 'task', agentCheck: true })
    await until(() => (state.runs[beat.id] ?? 0) >= 1 && !built.tasks.busy(beat.id))
    expect(state.lastTools).not.toContain('remember')
    expect(state.lastTools).not.toContain('search_memory')
    expect(state.lastSystem).not.toContain('记着的事')
  })
})
