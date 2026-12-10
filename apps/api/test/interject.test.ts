import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, take: false, release: [] as (() => void)[], pending: [] as unknown[] }

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { setFinished(summary: string): void; takePending(): Promise<unknown[]> } }) => {
    state.calls += 1
    const gate = Promise.withResolvers<void>()
    state.release.push(gate.resolve)
    await gate.promise
    if (state.take) state.pending = await hooks.takePending()
    hooks.setFinished(`turn ${state.calls}`)
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-interject-'))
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
      defaultQuota: { maxConcurrentTasks: 2, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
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
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  return { built, cookie }
}


beforeEach(() => {
  state.calls = 0
  state.take = false
  state.release = []
  state.pending = []
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('a message that lands while the runner ends', () => {
  it('starts another turn instead of being swallowed', async () => {
    const { built, cookie } = await harness()
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: 'first' } })
    expect(created.statusCode).toBe(201)
    const id = created.json().task.id as string
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 4_000 })

    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie }, payload: { text: 'second' } })
    expect(sent.statusCode).toBe(202)
    state.release.shift()?.()

    await vi.waitFor(() => expect(state.calls).toBe(2), { timeout: 4_000 })
    state.release.shift()?.()
    await vi.waitFor(async () => {
      const current = (await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })).json()
      expect(current.task.status).toBe('done')
    }, { timeout: 4_000 })

    const detail = (await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })).json()
    expect(detail.messages.filter((message: { role: string }) => message.role === 'user').map((message: { text: string }) => message.text)).toEqual(['first', 'second'])
    expect(detail.messages.filter((message: { role: string }) => message.role === 'assistant')).toHaveLength(2)
  })

  it('hands an interjected attachment to the running turn instead of dropping it', async () => {
    const { built, cookie } = await harness()
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: 'first' } })
    const id = created.json().task.id as string
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 4_000 })
    const written = await built.app.inject({ method: 'PUT', url: `/api/tasks/${id}/files/content?path=uploads/pack.zip`, headers: { cookie, 'content-type': 'text/plain' }, payload: 'PK' })
    expect(written.statusCode, written.body).toBe(200)

    state.take = true
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie }, payload: { text: '看图', attachments: ['uploads/pack.zip'] } })
    state.release.shift()?.()

    await vi.waitFor(() => expect(state.pending).toHaveLength(1), { timeout: 4_000 })
    const body = JSON.stringify(state.pending)
    expect(body).toContain('uploads/pack.zip')
    expect(body).toContain('看图')
    expect(body).not.toContain('<G-')
    expect(body).not.toContain('别人')
  })
})
