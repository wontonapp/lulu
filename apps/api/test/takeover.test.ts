import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'

import type { ExecClient } from '../src/exec.js'
import { Takeovers } from '../src/takeover.js'
import { executeTool, type ToolContext } from '../src/tools.js'
import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { signal: AbortSignal; setWaiting(): void } }) => {
    if (!hooks.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 20))
    hooks.setWaiting()
    return { status: 'waiting_user', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []

function cookieOf(header: string | string[] | undefined): string {
  const list = Array.isArray(header) ? header : [header ?? '']
  return list.map((line) => line.split(';')[0] ?? '').filter(Boolean).join('; ')
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('timed out')
}

async function harness(): Promise<{
  built: BuiltApp
  alice: string
  bob: string
  taskId: string
  exec: Record<string, unknown>
  emitFrame: (url?: string, wait?: boolean) => Promise<void>
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-takeover-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const frameCallbacks = new Map<string, (data: string, url: string) => void>()
  const exec = {
    mode: 'sandboxd',
    probe: async () => 'sandboxd',
    startFrames: (taskId: string, callback: (data: string, url: string) => void) => {
      frameCallbacks.set(taskId, callback)
      // The mocked turn parks in waitClear and may finish as soon as handover
      // wakes it; keep the callback so a frame after handover still lands.
      return () => undefined
    },
    destroy: async () => undefined,
    pause: async () => undefined,
    release: async () => undefined,
    browserState: async () => ({ url: 'https://example.com/login' }),
    browserAction: async () => ({ ok: true }),
    sandboxHeaders: () => ({}),
  } as unknown as ExecClient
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
    exec,
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })

  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const admin = cookieOf(login.headers['set-cookie'])
  const create = async (username: string): Promise<string> => {
    const response = await built.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username, password: 'password-123' },
    })
    expect(response.statusCode).toBe(201)
    return cookieOf(response.headers['set-cookie'])
  }
  const alice = await create('alice')
  const bob = await create('bob')

  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '帮我登录' } })
  const taskId = created.json<{ task: { id: string } }>().task.id
  for (let i = 0; i < 100; i += 1) {
    const row = built.db.task(taskId)
    if (row?.status === 'waiting_user') break
    await settle()
  }
  return {
    built,
    alice,
    bob,
    taskId,
    exec: exec as unknown as Record<string, unknown>,
    emitFrame: async (url = 'https://example.com/login', wait = false) => {
      // A fresh turn waits a beat before it starts and registers its frame
      // tap; while the user holds the page there is no turn to wait for.
      if (wait) await vi.waitFor(() => expect(frameCallbacks.has(taskId)).toBe(true), { timeout: 2_000 })
      frameCallbacks.get(taskId)?.('aGk=', url)
      await settle()
    },
  }
}

async function history(built: BuiltApp, cookie: string, taskId: string): Promise<{ kind: string; payload: Record<string, unknown> }[]> {
  const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/events/history`, headers: { cookie } })
  return response.json<{ events: { kind: string; payload: Record<string, unknown> }[] }>().events
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(async () => {
  while (closers.length) await closers.pop()?.()
})

describe('browser takeover', () => {
  it('only the task owner may claim, and only one claimant at a time', async () => {
    const { built, alice, bob, taskId } = await harness()

    const byBob = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/browser/takeover`, headers: { cookie: bob } })
    expect([403, 404]).toContain(byBob.statusCode)

    const byAlice = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/browser/takeover`, headers: { cookie: alice } })
    expect(byAlice.statusCode).toBe(200)
    expect(byAlice.json<{ active: boolean }>().active).toBe(true)

    const state = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/browser/takeover`, headers: { cookie: alice } })
    expect(state.json()).toMatchObject({ active: true, by: expect.stringContaining('alice') })
  })

  it('marks the status, records start/end markers and keeps frames out of the log while held', async () => {
    const { built, alice, taskId, emitFrame } = await harness()
    const before = (await history(built, alice, taskId)).length

    const claimed = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/browser/takeover`, headers: { cookie: alice } })
    expect(claimed.statusCode).toBe(200)
    const status = (await history(built, alice, taskId)).filter((event) => event.kind === 'task.status').at(-1)
    expect(status?.payload.detail).toBe('你在操作浏览器')

    await emitFrame('https://example.com/secret')
    const logged = (await history(built, alice, taskId)).slice(before)
    expect(logged.some((event) => event.kind === 'browser.frame')).toBe(false)
    expect(logged.some((event) => event.kind === 'browser.takeover' && event.payload.state === 'start')).toBe(true)

    const handed = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/browser/handover`,
      headers: { cookie: alice },
      payload: { note: '扫码好了' },
    })
    expect(handed.statusCode).toBe(200)
    await until(async () => (await history(built, alice, taskId)).some((event) => event.kind === 'browser.takeover' && event.payload.state === 'end'))
    const live: string[] = []
    const off = built.log.subscribe(taskId, (event) => {
      if (event.kind === 'browser.frame') live.push(event.payload.url ?? '')
    })
    await emitFrame('https://example.com/after', true)
    await until(async () => live.length > 0)
    off()
    const events = await history(built, alice, taskId)

    const message = events.filter((event) => event.kind === 'message.user').at(-1)
    expect(message?.payload.text).toContain('https://example.com/login')
    expect(message?.payload.text).toContain('扫码好了')
  })

  it('rejects handover by an unrelated user while held', async () => {
    const { built, alice, bob, taskId } = await harness()
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/browser/takeover`, headers: { cookie: alice } })
    const response = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/browser/handover`, headers: { cookie: bob }, payload: {} })
    expect([403, 404]).toContain(response.statusCode)
  })

  it('parks browser tool calls until the handover', async () => {
    const takeovers = new Takeovers()
    takeovers.claim('task-1', 'alice', 'alice')
    let ran = false
    const ctx = {
      taskId: 'task-1',
      userId: 'alice',
      signal: new AbortController().signal,
      takeovers,
      exec: {
        browserAction: async () => {
          ran = true
          return { ok: true }
        },
      },
    } as unknown as ToolContext

    const call = executeTool('browser_open', { url: 'https://example.com', __callId: 'c1' }, ctx)
    await settle()
    expect(ran).toBe(false)
    takeovers.release('task-1')
    await expect(call).resolves.toBeDefined()
    expect(ran).toBe(true)
  })

  it('fails a browser tool when the takeover outlasts the wait', async () => {
    const takeovers = new Takeovers()
    takeovers.claim('task-1', 'alice', 'alice')
    const signal = new AbortController().signal
    const started = Date.now()
    const clear = takeovers.waitClear('task-1', signal, 30)
    expect(await clear).toBe(false)
    expect(Date.now() - started).toBeGreaterThanOrEqual(25)
  })
})

type RelayMessage = { data: Buffer | ArrayBuffer | Buffer[]; binary: boolean }

function messageQueue(socket: WebSocket): () => Promise<RelayMessage> {
  const queued: RelayMessage[] = []
  const waiting: ((value: RelayMessage) => void)[] = []
  socket.on('message', (data, binary) => {
    const item: RelayMessage = { data, binary }
    const next = waiting.shift()
    if (next) next(item)
    else queued.push(item)
  })
  return () => {
    const item = queued.shift()
    if (item) return Promise.resolve(item)
    return new Promise((resolve) => waiting.push(resolve))
  }
}

describe('browser relays', () => {
  it('proxies frames and control text, and only allows input while held', async () => {
    const sandbox = createServer((request, response) => {
      if (request.url?.endsWith('/state')) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ url: 'https://example.com/login' }))
        return
      }
      response.writeHead(426).end()
    })
    const wss = new WebSocketServer({ noServer: true })
    const seen: { path: string; key?: string | string[] }[] = []
    const control: unknown[] = []
    sandbox.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url ?? '/', 'http://x')
      wss.handleUpgrade(request, socket, head, (peer) => {
        peer.on('error', () => undefined)
        seen.push({ path: url.pathname, key: request.headers['x-sandbox-key'] })
        if (url.pathname.endsWith('/screencast')) {
          peer.send(Buffer.from([0xff, 0xd8, 0xff]))
          peer.send(JSON.stringify({ type: 'meta', url: 'https://example.com/login' }))
          peer.on('message', (data) => control.push(JSON.parse(data.toString())))
          return
        }
        peer.on('message', (data) => peer.send(data))
      })
    })
    await new Promise<void>((resolve) => sandbox.listen(0, '127.0.0.1', resolve))
    const sandboxPort = (sandbox.address() as { port: number }).port
    const { built, alice, taskId, exec } = await harness()
    built.config.execUrl = `http://127.0.0.1:${sandboxPort}`
    exec.sandboxHeaders = () => ({ 'x-sandbox-key': 'relay-key' })
    await built.app.listen({ host: '127.0.0.1', port: 0 })
    const port = (built.app.server.address() as { port: number }).port
    const wsUrl = `ws://127.0.0.1:${port}/api/tasks/${taskId}/browser`
    closers.push(async () => {
      for (const client of wss.clients) client.terminate()
      await new Promise<void>((resolve) => sandbox.close(() => resolve()))
    })

    const screen = new WebSocket(`${wsUrl}/screen?quality=high`, { headers: { cookie: alice } })
    const nextScreen = messageQueue(screen)
    const frame = await nextScreen()
    expect(frame.binary).toBe(true)
    expect(Array.from(frame.data as Buffer)).toEqual([0xff, 0xd8, 0xff])
    const meta = await nextScreen()
    expect(JSON.parse(meta.data.toString())).toEqual({ type: 'meta', url: 'https://example.com/login' })
    screen.send(JSON.stringify({ type: 'quality', value: 'smooth' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(control).toContainEqual({ type: 'quality', value: 'smooth' })
    expect(seen[0]).toEqual({ path: `/browser/${taskId}/screencast`, key: 'relay-key' })

    const early = new WebSocket(`${wsUrl}/input`, { headers: { cookie: alice } })
    const closed = await new Promise<number>((resolve) => early.once('close', (code) => resolve(code)))
    expect(closed).toBe(1008)

    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/browser/takeover`, headers: { cookie: alice } })
    const input = new WebSocket(`${wsUrl}/input`, { headers: { cookie: alice } })
    await new Promise((resolve) => input.once('open', resolve))
    const nextInput = messageQueue(input)
    input.send(JSON.stringify({ type: 'text', text: 'hi' }))
    expect(JSON.parse((await nextInput()).data.toString())).toEqual({ type: 'text', text: 'hi' })
    input.close()
    screen.close()
  }, 15_000)
})
