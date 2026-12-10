import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, chat: '', pending: [] as string[], parts: [] as string[], system: '', prompt: '' }

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ taskId, hooks, prelude, prompt }: { taskId: string; prompt?: string; hooks: { signal: AbortSignal; setFinished(summary: string): void; takePending(): Promise<unknown[]> }; prelude?: { content: string | { type: string; text?: string }[] }[] }) => {
    // The heartbeat timer also runs turns on its own tasks; only the chat counts.
    if (taskId === state.chat) state.calls += 1
    state.system = (prelude?.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n') ?? '') + '\n' + (typeof prompt === 'string' ? prompt : '')
    state.prompt = typeof prompt === 'string' ? prompt : ''
    state.parts.push(...(await hooks.takePending()).map((part) => JSON.stringify(part)))
    if (hooks.signal.aborted) throw new Error('aborted')
    hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string; base: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-chat-signals-'))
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
  await built.app.listen({ port: 0, host: '127.0.0.1' })
  const address = built.app.server.address()
  if (address === null || typeof address === 'string') throw new Error('no port')
  const base = `http://127.0.0.1:${address.port}`
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const raw = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']
  const cookie = (raw ?? '').split(';')[0] ?? ''
  return { built, cookie, base }
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

async function mainChat(built: BuiltApp, cookie: string): Promise<string> {
  const agent = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
  const body: { agent: { mainChatId: string } } = agent.json()
  state.chat = body.agent.mainChatId
  return state.chat
}

/** Reads the live stream until `kind` shows up; returns the matching frame. */
async function readUntil(base: string, cookie: string, taskId: string, kind: string, timeoutMs: number): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  void (async () => {
    try {
      const response = await fetch(`${base}/api/tasks/${taskId}/events`, { headers: { cookie }, signal: controller.signal })
      let buffer = ''
      for await (const chunk of response.body!) {
        buffer += new TextDecoder().decode(chunk, { stream: true })
        const at = buffer.indexOf(`"kind":"${kind}"`)
        if (at >= 0) {
          resolve(buffer.slice(Math.max(0, at - 40), at + 200))
          return
        }
      }
      reject(new Error(`stream ended before ${kind}`))
    } catch (error) {
      reject(error)
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  })()
  return promise
}

beforeEach(() => {
  state.calls = 0
  state.chat = ''
  state.parts = []
  state.system = ''
  state.prompt = ''
  state.pending = []
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('chat signals', () => {
  it('marks a message as seen while a turn is already running', async () => {
    const { built, cookie, base } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '先做点事' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 4_000 })

    const seen = readUntil(base, cookie, chat, 'message.seen', 1_000)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '插一句' } })
    const frame = await seen
    expect(frame).toContain('"kind":"message.seen"')
  })

  it('streams the typing state with the sender and whether text is left', async () => {
    const { built, cookie, base } = await harness()
    const chat = await mainChat(built, cookie)
    const typing = readUntil(base, cookie, chat, 'chat.typing', 1_000)
    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/typing`, headers: { cookie }, payload: { hasText: true } })
    expect(sent.statusCode).toBe(200)
    const frame = await typing
    expect(frame).toContain('"hasText":true')
  })

  // Real clocks: the burst window is the behaviour, and the held timer lives
  // inside the app where fake timers would also freeze injected requests.
  it('holds a new turn while the user is still typing and starts it when the box empties', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第一句', typing: true } })
    await delay(1_200)
    expect(state.calls).toBe(0)

    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第二句', typing: true } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/typing`, headers: { cookie }, payload: { hasText: false } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 2_000 })
    const rows = built.db.messages(chat).filter((row) => row.role === 'user')
    expect(rows).toHaveLength(2)
  })

  it('answers a whole typed burst in one turn when the box empties', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第一句', typing: true } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第二句', typing: true } })
    await delay(300)
    expect(state.calls).toBe(0)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/typing`, headers: { cookie }, payload: { hasText: false } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 2_000 })
    expect(state.parts.join('\n')).toContain('第一句')
    expect(state.prompt).toContain('第二句')
    await delay(200)
    expect(state.calls).toBe(1)
  })

  it('starts after four seconds even if the box never empties', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '一直没停', typing: true } })
    await delay(1_500)
    expect(state.calls).toBe(0)
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 4_000 })
  })
})
