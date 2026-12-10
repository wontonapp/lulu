import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { executeTool } from '../src/tools.js'
import type { ToolContext } from '../src/tools.js'

const state: { seen: (string | undefined)[]; mode: 'finish' | 'ask' } = { seen: [], mode: 'finish' }

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async (input: { hooks: { signal: AbortSignal; setFinished(summary: string): void; setWaiting(): void }; prelude?: { content: string | { type: string; text?: string }[] }[]; prompt?: unknown }) => {
    state.seen.push((input.prelude?.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((part) => part.text ?? '').join(''))).join('\n') ?? '') + '\n' + (typeof input.prompt === 'string' ? input.prompt : ''))
    await new Promise((resolve) => setTimeout(resolve, 10))
    if (input.hooks.signal.aborted) throw new Error('aborted')
    if (state.mode === 'ask') input.hooks.setWaiting()
    else input.hooks.setFinished('done')
    return { status: state.mode, hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const apps: BuiltApp[] = []
let dir = ''

async function harness(): Promise<BuiltApp> {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-profile-'))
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
      defaultQuota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  return built
}

function cookiesOf(header: string | string[] | undefined): string {
  return (Array.isArray(header) ? header : [String(header ?? '')]).map((line) => line.split(';')[0] ?? '').join('; ')
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function login(built: BuiltApp, username: string, password = 'password-123'): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
  expect(response.statusCode, response.body).toBe(200)
  return cookieOf(response.headers['set-cookie'])
}

async function user(built: BuiltApp, username: string): Promise<string> {
  const adminCookie = await login(built, 'admin', 'admin-password-1')
  const created = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: adminCookie },
    payload: { username, password: 'password-123', displayName: username },
  })
  expect(created.statusCode, created.body).toBe(201)
  return login(built, username)
}

async function waitFor(check: () => boolean, ms = 2_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('condition not reached')
}

beforeEach(() => {
  state.seen = []
  state.mode = 'finish'
})

afterEach(async () => {
  for (const built of apps.splice(0)) {
    // A task still running at close keeps emitting into the closed DB.
    await waitFor(() => {
      const rows = built.db.raw.prepare('SELECT id FROM tasks').all() as { id: string }[]
      return rows.every((row) => !built.tasks.busy(row.id))
    }, 5_000).catch(() => undefined)
    await built.app.close().catch(() => undefined)
  }
  await rm(dir, { recursive: true, force: true })
})
describe('session cookie over TLS', () => {
  it('uses a __Host- name with Secure on https and the plain name on http', async () => {
    const built = await harness()
    await user(built, 'alice')

    const plain = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'password-123' } })
    expect(plain.statusCode, plain.body).toBe(200)
    const plainCookie = String(plain.headers['set-cookie'])
    expect(plainCookie).toMatch(/^atelier\.session_token=/)
    expect(plainCookie).not.toContain('Secure')

    const tls = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-proto': 'https' },
      payload: { username: 'alice', password: 'password-123' },
    })
    expect(tls.statusCode, tls.body).toBe(200)
    const setCookie = tls.headers['set-cookie']
    expect(Array.isArray(setCookie) ? setCookie.length : 1).toBe(1)
    expect(String(setCookie)).toMatch(/^__Host-atelier\.session_token=/)
    expect(String(setCookie)).toMatch(/; Secure(;|$)/)

    const tlsCookie = cookiesOf(setCookie)
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: tlsCookie, 'x-forwarded-proto': 'https' } })).statusCode).toBe(200)
    // The plain cookie is not a login on https, and the host cookie is not one on http.
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookiesOf(plain.headers['set-cookie']), 'x-forwarded-proto': 'https' } })).statusCode).toBe(401)
    expect((await built.app.inject({ method: 'GET' as never, url: '/api/auth/me', headers: { cookie: tlsCookie } } as never)).statusCode).toBe(401)
  })
})


describe('personal profile and memories', () => {
  it('injects each user own preferences before the project requirements', async () => {
    const built = await harness()
    const alice = await user(built, 'alice')
    const bob = await user(built, 'bob')

    expect((await built.app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers: { cookie: alice },
      payload: { name: '小艾', occupation: '市场部', reply: '结论先行，表格用 Excel' },
    })).statusCode).toBe(200)
    expect((await built.app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers: { cookie: bob },
      payload: { name: '小波', reply: '先给背景' },
    })).statusCode).toBe(200)

    const project = await built.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: alice },
      payload: { name: '周报', requirements: '只写三点' },
    })
    const projectId = project.json().project.id as string

    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: '写这周市场周报', projectId },
    })
    expect(created.statusCode).toBe(201)
    await waitFor(() => state.seen.length === 1)
    const alicePrompt = state.seen[0] ?? ''
    expect(alicePrompt).toContain('称呼用户：小艾')
    expect(alicePrompt).toContain('回复偏好：结论先行')
    expect(alicePrompt).toContain('## 项目空间')
    expect(alicePrompt).toContain('只写三点')
    expect(alicePrompt).toContain('以项目要求为准')

    const bobTask = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: bob }, payload: { prompt: '随便写点' } })
    expect(bobTask.statusCode).toBe(201)
    await waitFor(() => state.seen.length === 2)
    const bobPrompt = state.seen[1] ?? ''
    expect(bobPrompt).toContain('称呼用户：小波')
    expect(bobPrompt).toContain('先给背景')
    expect(bobPrompt).not.toContain('小艾')
    expect(bobPrompt).not.toContain('## 项目空间')
  })

  it('writes the user local date at the top of the system prompt', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-12-02T17:40:00Z'))
    try {
      const built = await harness()
      const alice = await user(built, 'alice')
      const bob = await user(built, 'bob')

      const patched = await built.app.inject({
        method: 'PATCH',
        url: '/api/profile',
        headers: { cookie: alice },
        payload: { timezone: 'Asia/Shanghai' },
      })
      expect(patched.statusCode).toBe(200)
      expect(patched.json().profile.timezone).toBe('Asia/Shanghai')
      expect(patched.json().profile.defaultTimezone).toBe('Asia/Shanghai')

      const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '今天几号？' } })
      expect(created.statusCode).toBe(201)
      await waitFor(() => state.seen.length === 1)
      expect(state.seen[0]).toContain('现在是 2026-12-03 星期四 01:40（北京时间，UTC+8）')

      // No personal choice: the platform default applies.
      await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: bob }, payload: { prompt: '现在几点？' } })
      await waitFor(() => state.seen.length === 2)
      expect(state.seen[1]).toContain('2026-12-03 星期四 01:40（北京时间，UTC+8）')

      const invalid = await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: alice }, payload: { timezone: 'Mars/Olympus' } })
      expect(invalid.statusCode).toBe(400)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stores experiments per user, merges them and keeps unknown kinds out', async () => {
    const built = await harness()
    const alice = await user(built, 'alice')
    const bob = await user(built, 'bob')

    const me = (cookie: string) => built.app.inject({ method: 'GET', url: '/api/auth/me?optional=1', headers: { cookie } })
    expect((await me(alice)).json().user.experiments).toEqual({})

    const patched = await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: alice }, payload: { experiments: { 'read-water': true, nope: true } } })
    expect(patched.statusCode).toBe(200)
    expect(patched.json().profile.experiments).toEqual({ 'read-water': true })

    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: alice }, payload: { experiments: { other: true, 'read-water': 'yes' } } })
    const kept = (await built.app.inject({ method: 'GET', url: '/api/profile', headers: { cookie: alice } })).json().profile.experiments
    expect(kept).toEqual({ 'read-water': true })
    expect((await me(alice)).json().user.experiments).toEqual({ 'read-water': true })
    // A fresh login and a self PATCH must echo the switch back, not `{}`.
    const relogin = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'password-123' } })
    expect(relogin.json().user.experiments).toEqual({ 'read-water': true })
    const renamed = await built.app.inject({ method: 'PATCH', url: '/api/auth/me', headers: { cookie: alice }, payload: { displayName: 'Alice' } })
    expect(renamed.json().user.experiments).toEqual({ 'read-water': true })

    expect((await me(bob)).json().user.experiments).toEqual({})
    expect((await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: alice }, payload: { experiments: [] } })).statusCode).toBe(400)
  })

  it('injects memories only while enabled and caps the list', async () => {

    const built = await harness()
    const alice = await user(built, 'alice')
    const userId = built.db.userByUsername('alice')!.id
    for (let index = 0; index < 25; index += 1) {
      built.db.addMemory({ id: `m${index}`, userId, text: `事实 ${index}` })
    }

    await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '任务一' } })
    await waitFor(() => state.seen.length === 1)
    const enabledPrompt = state.seen[0] ?? ''
    expect(enabledPrompt).toContain('## 记得的事')
    expect(enabledPrompt.match(/^- 事实 /gm)?.length).toBe(20)
    expect(enabledPrompt).not.toContain('事实 0')

    const list = await built.app.inject({ method: 'GET', url: '/api/memories?scope=about_me', headers: { cookie: alice } })
    expect(list.json().enabled).toBe(true)
    expect(list.json().memories.length).toBe(25)

    expect((await built.app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers: { cookie: alice },
      payload: { memoryEnabled: false },
    })).statusCode).toBe(200)

    await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '任务二' } })
    await waitFor(() => state.seen.length === 2)
    expect(state.seen[1] ?? '').not.toContain('## 记得的事')
  })

  it('edits, deletes and clears memories; missing rows are 404', async () => {
    const built = await harness()
    const alice = await user(built, 'alice')
    const userId = built.db.userByUsername('alice')!.id
    built.db.addMemory({ id: 'm1', userId, text: '周报每周五交' })

    const edited = await built.app.inject({ method: 'PATCH', url: '/api/memories/m1', headers: { cookie: alice }, payload: { text: '周报每周四交' } })
    expect(edited.statusCode).toBe(200)
    expect(edited.json().memory.text).toBe('周报每周四交')
    expect((await built.app.inject({ method: 'PATCH', url: '/api/memories/nope', headers: { cookie: alice }, payload: { text: 'x' } })).statusCode).toBe(404)

    expect((await built.app.inject({ method: 'DELETE', url: '/api/memories/m1', headers: { cookie: alice } })).statusCode).toBe(200)
    expect(built.db.memories(userId).length).toBe(0)

    built.db.addMemory({ id: 'm2', userId, text: 'a' })
    built.db.addMemory({ id: 'm3', userId, text: 'b' })
    expect((await built.app.inject({ method: 'DELETE', url: '/api/memories?scope=about_me', headers: { cookie: alice } })).statusCode).toBe(200)
    expect(built.db.memories(userId).length).toBe(0)
  })

  it('does not carry a cleared memory into the next task prompt', async () => {
    const built = await harness()
    const alice = await user(built, 'alice')
    const userId = built.db.userByUsername('alice')!.id
    built.db.addMemory({ id: 'old', userId, text: '旧记忆：每周五交周报' })

    expect((await built.app.inject({ method: 'DELETE', url: '/api/memories?scope=about_me', headers: { cookie: alice } })).statusCode).toBe(200)
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '写周报' } })
    expect(created.statusCode).toBe(201)
    await waitFor(() => state.seen.length === 1)
    expect(state.seen[0] ?? '').not.toContain('旧记忆')
  })

  it('no longer exposes the pet sound field', async () => {
    const built = await harness()
    const alice = await user(built, 'alice')
    const before = await built.app.inject({ method: 'GET', url: '/api/profile', headers: { cookie: alice } })
    expect(before.json().profile).not.toHaveProperty('petSound')
    const patched = await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie: alice }, payload: { petSound: false } })
    expect(patched.statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/profile', headers: { cookie: alice } })).json().profile).not.toHaveProperty('petSound')
  })
})

describe('ask options', () => {
  const baseContext = (): ToolContext => {
    const asked: { question: string; options?: string[] }[] = []
    return {
      taskId: 't1',
      userId: 'u1',
      timezone: 'Asia/Shanghai',
      config: {} as ToolContext['config'],
      paths: {} as ToolContext['paths'],
      exec: {} as ToolContext['exec'],
      preview: {} as ToolContext['preview'],
      signal: new AbortController().signal,
      publish: async () => undefined,
      plan: { replace: async () => undefined, update: async () => undefined },
      ask: async (question, options) => {
        asked.push({ question, ...(options ? { options } : {}) })
        return { asked }
      },
      remember: async () => ({ saved: true }),
      finish: async () => undefined,
      recordDeliverable: () => undefined,
      ...{ asked },
    } as ToolContext & { asked: { question: string; options?: string[] }[] }
  }

  it('passes 2-4 options and rejects a single one', async () => {
    const context = baseContext()
    const asked = (context as ToolContext & { asked: { question: string; options?: string[] }[] }).asked
    await executeTool('ask_user', { question: '选哪个？', options: ['甲', '乙', '丙', '丁', '戊'] }, context)
    expect(asked[0]?.options).toEqual(['甲', '乙', '丙', '丁'])
    await executeTool('ask_user', { question: '还有呢？' }, context)
    expect(asked[1]?.options).toBeUndefined()
    await expect(executeTool('ask_user', { question: '只有一个？', options: ['甲'] }, context)).rejects.toThrow('2-4')
  })
})
