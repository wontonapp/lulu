import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const apps: BuiltApp[] = []
const dirs: string[] = []

async function harness(): Promise<BuiltApp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-side-flags-'))
  dirs.push(dir)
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
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  return built
}

afterEach(async () => {
  for (const built of apps.splice(0)) await built.app.close()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function cookieOf(header: string | string[] | undefined): string {
  return ((Array.isArray(header) ? header[0] : header) ?? '').split(';')[0] ?? ''
}

async function signIn(built: BuiltApp, username = 'sider'): Promise<string> {
  const admin = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const created = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: cookieOf(admin.headers['set-cookie']) },
    payload: { username, password: 'password-123', displayName: username },
  })
  expect(created.statusCode, created.body).toBe(201)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  return cookieOf(login.headers['set-cookie'])
}

describe('pinning and archiving side chats', () => {
  it('lists pinned chats first, leaves archived ones out and serves them on their own', async () => {
    const built = await harness()
    const cookie = await signIn(built)
    const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: Record<string, unknown>) => {
      const response = await built.app.inject({ method, url, headers: { cookie }, ...(payload === undefined ? {} : { payload }) })
      expect(response.statusCode).toBeLessThan(300)
      return response.json() as never
    }
    const ids: string[] = []
    for (let index = 0; index < 3; index++) {
      ids.push(((await call('POST', '/api/agent/chats', {})) as { chat: { id: string } }).chat.id)
      // Rows are ordered by update time in milliseconds.
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const [oldest, middle, newest] = ids as [string, string, string]
    const overview = async () => (await call('GET', '/api/agent')) as { chats: [string, string, string | null, string, string, boolean, string | null, boolean][]; chatCount: number }
    const listed = async () => ((await call('GET', '/api/agent/chats')) as { chats: { id: string; pinned: boolean; archived: boolean }[] }).chats
    const archived = async () => ((await call('GET', '/api/agent/chats?archived=1')) as { chats: { id: string; pinned: boolean; archived: boolean }[] }).chats

    expect((await overview()).chats.map((row) => row[0])).toEqual([newest, middle, oldest])

    await call('PATCH', `/api/tasks/${oldest}`, { pinned: true })
    const pinned = await overview()
    expect(pinned.chats.map((row) => row[0])).toEqual([oldest, newest, middle])
    expect(pinned.chats.map((row) => row[7])).toEqual([true, false, false])
    expect((await listed()).map((row) => row.id)).toEqual([oldest, newest, middle])

    await call('PATCH', `/api/tasks/${newest}`, { archived: true })
    const after = await overview()
    expect(after.chats.map((row) => row[0])).toEqual([oldest, middle])
    expect(after.chatCount).toBe(2)
    expect((await listed()).map((row) => row.id)).toEqual([oldest, middle])
    expect((await archived()).map((row) => [row.id, row.archived])).toEqual([[newest, true]])
    const rest = (await call('GET', '/api/agent/all')) as { chats: [string][] }
    expect(rest.chats.map((row) => row[0])).toEqual([oldest, middle])

    await call('PATCH', `/api/tasks/${newest}`, { archived: false })
    expect((await overview()).chats.map((row) => row[0])).toEqual([oldest, newest, middle])
    expect(await archived()).toEqual([])
  })
  it('puts a chat back where it was when it is unpinned or brought out of the archive', async () => {
    const built = await harness()
    const cookie = await signIn(built)
    const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: Record<string, unknown>) => {
      const response = await built.app.inject({ method, url, headers: { cookie }, ...(payload === undefined ? {} : { payload }) })
      expect(response.statusCode).toBeLessThan(300)
      return response.json() as never
    }
    const ids: string[] = []
    for (let index = 0; index < 3; index++) {
      ids.push(((await call('POST', '/api/agent/chats', {})) as { chat: { id: string } }).chat.id)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    const [oldest, middle, newest] = ids as [string, string, string]
    const order = async () => ((await call('GET', '/api/agent')) as { chats: [string][] }).chats.map((row) => row[0])

    await call('PATCH', `/api/tasks/${oldest}`, { pinned: true })
    await call('PATCH', `/api/tasks/${oldest}`, { pinned: false })
    expect(await order()).toEqual([newest, middle, oldest])

    await call('PATCH', `/api/tasks/${oldest}`, { archived: true })
    expect(await order()).toEqual([newest, middle])
    await call('PATCH', `/api/tasks/${oldest}`, { archived: false })
    expect(await order()).toEqual([newest, middle, oldest])
  })

  it('keeps another account away from a side chat and its archive', async () => {
    const built = await harness()
    const cookie = await signIn(built)
    const other = await signIn(built, 'other')
    const made = await built.app.inject({ method: 'POST', url: '/api/agent/chats', headers: { cookie }, payload: {} })
    const id = (made.json() as { chat: { id: string } }).chat.id
    await built.app.inject({ method: 'PATCH', url: `/api/tasks/${id}`, headers: { cookie }, payload: { archived: true } })

    const theirs = await built.app.inject({ method: 'GET', url: '/api/agent/chats?archived=1', headers: { cookie: other } })
    expect((theirs.json() as { chats: unknown[] }).chats).toEqual([])
    expect((await built.app.inject({ method: 'PATCH', url: `/api/tasks/${id}`, headers: { cookie: other }, payload: { archived: false } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${id}`, headers: { cookie: other } })).statusCode).toBe(404)
    const mine = await built.app.inject({ method: 'GET', url: '/api/agent/chats?archived=1', headers: { cookie } })
    expect((mine.json() as { chats: { id: string }[] }).chats.map((row) => row.id)).toEqual([id])
  })
})
