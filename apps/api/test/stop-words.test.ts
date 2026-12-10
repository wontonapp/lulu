import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, signal: null as AbortSignal | null, startedAt: 0, abortedAt: null as number | null }

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { signal: AbortSignal; setFinished(summary: string): void } }) => {
    state.calls += 1
    state.signal = hooks.signal
    state.startedAt = Date.now()
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(resolve, 30_000)
    hooks.signal.addEventListener('abort', () => {
      state.abortedAt = Date.now() - state.startedAt
      clearTimeout(timer)
      resolve()
    }, { once: true })
    await promise
    if (hooks.signal.aborted) throw new Error('aborted')
    hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-stop-words-'))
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
  return { built, cookie: (raw ?? '').split(';')[0] ?? '' }
}

async function mainChat(built: BuiltApp, cookie: string): Promise<string> {
  const agent = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
  const body: { agent: { mainChatId: string } } = agent.json()
  return body.agent.mainChatId
}

beforeEach(() => {
  state.calls = 0
  state.signal = null
  state.abortedAt = null
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('saying stop', () => {
  it('aborts the running step within a second and says where it stopped', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '慢慢跑' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 4_000 })

    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '停' } })
    await vi.waitFor(() => expect(state.abortedAt).not.toBeNull(), { timeout: 1_500 })
    expect(state.abortedAt!).toBeLessThan(1_000)
    await vi.waitFor(async () => {
      const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${chat}`, headers: { cookie } })
      const body: { task: { status: string } } = detail.json()
      expect(body.task.status).toBe('cancelled')
    }, { timeout: 2_000 })
    const said = built.db.messages(chat).filter((row) => row.role === 'assistant' && row.text.trim() !== '')
    expect(said.length).toBeGreaterThan(0)
  })

  it('does not treat a sentence that only contains 停 as a stop word', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '慢慢跑' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 4_000 })

    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '停车场的图放第一页' } })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(state.signal?.aborted).toBe(false)
  })
})
