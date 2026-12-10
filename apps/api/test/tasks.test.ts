import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { buildTools, SYSTEM } from '../src/agent.js'

// These boot full apps; a loaded box can stretch a single case past 30s.
vi.setConfig({ testTimeout: 60_000 })

const state = { delay: 20, stopTool: '' as string, db: null as null | { task(id: string): { agent_check?: number } | undefined }, lastSystem: '', lastSystemOnly: '', lastPrompt: '', lastPrelude: '', lastHistory: '', mode: 'finish' as 'finish' | 'ask' | 'plain' | 'throw' | 'summaried', hitLimit: false, reply: '', chunks: [] as string[], summary: '', calls: 0, tools: [] as string[], anyTools: [] as string[], visitor: false, gate: null as Promise<void> | null, shard: '' as '' | 'follow-only' }

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    buildTools: (context: Parameters<typeof actual.buildTools>[0], emit: Parameters<typeof actual.buildTools>[1], signal: AbortSignal) => {
      state.visitor = context.visitor === true
      return actual.buildTools(context, emit, signal)
    },
    createToolRegistry: (context: Parameters<typeof actual.createToolRegistry>[0], emit: Parameters<typeof actual.createToolRegistry>[1], signal: AbortSignal) => {
      state.visitor = context.visitor === true
      return actual.createToolRegistry(context, emit, signal)
    },
    classifyError: () => 'tool_failed',
  runTurn: async ({ taskId, hooks, tools, prelude, prompt, system, history, onUsage }: { taskId: string; prelude?: { content: string | { type: string; text?: string }[] }[]; prompt?: unknown; system?: string; history?: unknown; onUsage?: (phase: 'first' | 'follow', usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number; cacheWriteTokens: number }) => void; hooks: { signal: AbortSignal; assistantToken(text: string): Promise<void>; setFinished(summary: string): void; setWaiting(): void }; tools: Record<string, unknown> }) => {

    // The heartbeat timer runs its own turns; those do not belong to a test.
    if (state.db?.task(taskId)?.agent_check !== 1) {
      state.calls += 1
      state.lastSystemOnly = system ?? ''
      state.tools = Object.keys(tools)
    }
    state.lastSystem = (system ?? '') + '\n' + (prelude?.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n') ?? '') + '\n' + (typeof prompt === 'string' ? prompt : '')
    state.anyTools = Object.keys(tools)
    state.lastPrompt = JSON.stringify(prompt)
    state.lastPrelude = JSON.stringify(prelude)
    state.lastHistory = JSON.stringify(history ?? null)
    if (state.stopTool) await (tools['task_stop'] as { execute(args: Record<string, unknown>, options: { toolCallId: string }): Promise<unknown> }).execute({ task_id: state.stopTool }, { toolCallId: 'stop-1' })
    if (state.mode === 'throw') throw new Error('stub model exploded')
    if (state.gate) await state.gate
    else if (!hooks.signal.aborted) {
      await Promise.race([
        new Promise((resolve) => setTimeout(resolve, state.delay)),
        new Promise((resolve) => hooks.signal.addEventListener('abort', resolve, { once: true })),
      ])
    }
    if (hooks.signal.aborted) throw new Error('aborted')
    if (state.mode === 'ask') hooks.setWaiting()
    else if (!state.hitLimit && state.mode !== 'plain') hooks.setFinished(state.summary || 'done')
    for (const chunk of state.chunks) await hooks.assistantToken(chunk)
    if (state.reply) await hooks.assistantToken(state.reply)
    if (state.shard === 'follow-only') onUsage?.('follow', { inputTokens: 7, outputTokens: 1, cachedInputTokens: 0, cacheWriteTokens: 0 })
    return { status: state.mode === 'ask' ? 'waiting_user' : 'done', hitLimit: state.hitLimit, usage: { inputTokens: 1, outputTokens: 1 } }
  },
  }
})

import type { Pusher } from '../src/push.js'

const closers: (() => Promise<void>)[] = []
const apps: BuiltApp[] = []

async function harness(options: { concurrent?: number; push?: Pusher; context?: import('../src/context.js').ContextBudget; summarizer?: import('../src/context.js').Summarizer; config?: Record<string, unknown> } = {}): Promise<{
  built: BuiltApp
  cookie: string
  admin: string
  dir: string
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-api-tasks-'))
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
      defaultQuota: { maxConcurrentTasks: options.concurrent ?? 2, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
      ...(options.config ?? {}),
    },
    logger: false,
    ...(options.push ? { push: options.push } : {}),
    ...(options.context ? { context: options.context } : {}),
    ...(options.summarizer ? { contextSummarizer: options.summarizer } : {}),
  })
  state.db = built.db
  await built.app.ready()
  apps.push(built)
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })

  const login = await built.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'admin-password-1' },
  })
  const cookie = cookieOf(login.headers['set-cookie'])
  return { built, cookie, admin: cookie, dir }
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function loginAs(built: BuiltApp, username: string, password: string): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
  expect(response.statusCode).toBe(200)
  return cookieOf(response.headers['set-cookie'])
}

async function createUser(built: BuiltApp, adminCookie: string, username: string, concurrent = 2): Promise<string> {
  const response = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: adminCookie },
    payload: { username, password: 'password-123' },
  })
  expect(response.statusCode).toBe(201)
  built.db.updateUser(response.json().user.id, {
    quota: { maxConcurrentTasks: concurrent, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
  })
  return loginAs(built, username, 'password-123')
}

async function waitFor(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

const runFile = promisify(execFile)

async function zipNames(file: string): Promise<string[]> {
  const { stdout } = await runFile('unzip', ['-Z1', file])
  return stdout.trim().split('\n')
}

async function zipText(file: string, entry: string): Promise<string> {
  return (await runFile('unzip', ['-p', file, entry])).stdout
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  apps.length = 0
})

beforeEach(() => {
  state.delay = 20
  state.mode = 'finish'
  state.gate = null
  state.hitLimit = false
  state.reply = ''
  state.chunks = []
  state.calls = 0
  state.tools = []
  state.anyTools = []
  state.lastSystemOnly = ''
  state.visitor = false
})
describe('private cache tags', () => {
  it('ties the agent and history tags to the account and the body, not a sequence', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'etag-alice')
    const bob = await createUser(built, admin, 'etag-bob')
    const first = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.headers['cache-control']).toBe('private, no-cache')
    expect(typeof (first.json() as { agent: { unreadMessages?: unknown } }).agent.unreadMessages).toBe('number')
    expect(first.headers.vary).toBe('Cookie')
    const tag = String(first.headers.etag)
    expect(tag.startsWith('W/"')).toBe(true)
    const again = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice, 'if-none-match': tag } })
    expect(again.statusCode).toBe(304)
    expect(again.body).toBe('')
    const other = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: bob } })
    expect(other.headers.etag).not.toBe(tag)
    // Alice's tag presented with Bob's cookie must be a 200, never a 304.
    const crossed = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: bob, 'if-none-match': tag } })
    expect(crossed.statusCode).toBe(200)
    expect(crossed.headers.etag).toBe(other.headers.etag)
    // Same sequence, different body: the tag must move.
    const rename = await built.app.inject({ method: 'PATCH', url: '/api/agent', headers: { cookie: alice }, payload: { name: '新名字' } })
    expect(rename.statusCode, rename.body).toBe(200)
    const changed = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice, 'if-none-match': tag } })
    expect(changed.statusCode).toBe(200)
    expect(changed.headers.etag).not.toBe(tag)

    const task = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'tag the history' } })
    expect(task.statusCode, task.body).toBe(201)
    const id = task.json().task.id
    const history = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}/history`, headers: { cookie: alice } })
    expect(history.statusCode, history.body).toBe(200)
    expect(history.headers['cache-control']).toBe('private, no-cache')
    const historyTag = String(history.headers.etag)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${id}/history`, headers: { cookie: alice, 'if-none-match': historyTag } })).statusCode).toBe(304)
  })
})

describe('accounts and isolation', () => {
  it('rejects anonymous task access and hides other users tasks', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')

    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'hello' },
    })
    expect(created.statusCode).toBe(201)
    const taskId = created.json().task.id as string

    const anonymous = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}` })
    expect(anonymous.statusCode).toBe(401)

    const foreign = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: bob } })
    expect(foreign.statusCode).toBe(404)

    const own = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
    expect(own.statusCode).toBe(200)
  })

  it('lets anyone register without an admin', async () => {
    const { built } = await harness()
    const response = await built.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'carol', password: 'password-123' },
    })
    expect(response.statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'carol', password: 'password-123' } })).statusCode).toBe(200)
  })
})

describe('queue', () => {
  it('runs side chats in parallel above the old concurrent quota', async () => {
    state.delay = 120
    const { built, admin } = await harness({ concurrent: 1 })
    const alice = await createUser(built, admin, 'alice', 1)

    const first = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'first' },
    })
    expect(first.statusCode).toBe(201)

    const second = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'second' },
    })
    expect(second.statusCode).toBe(201)
    expect(second.json().task.status).toBe('running')

    const secondId = second.json().task.id as string
    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${secondId}`, headers: { cookie: alice } })
      return response.json().task.status === 'running' || response.json().task.status === 'done'
    })

    const list = await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie: alice } })
    const statuses = (list.json().tasks as { status: string }[]).map((task) => task.status)
    expect(statuses.every((status) => status === 'done' || status === 'running')).toBe(true)
  })
})

describe('first token and detail reads', () => {
  it('reports the first token when text arrives, not when the model call starts', async () => {
    state.delay = 400
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const track = vi.spyOn(built.analytics, 'track')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '说句话' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => state.calls === 1)
    expect(track.mock.calls.some(([, name]) => name === 'chat.first_token')).toBe(false)
    await waitFor(async () => built.db.task(taskId)?.status === 'done')
    expect(track.mock.calls.filter(([, name]) => name === 'chat.first_token')).toHaveLength(1)
    track.mockRestore()
    state.delay = 20
  })

  it('reads the message page once when rendering a task detail', async () => {
    state.delay = 20
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '写三句' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'done' && !built.tasks.busy(taskId))
    const pages = vi.spyOn(built.db, 'messagesPage')
    const full = vi.spyOn(built.db, 'messages')
    await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
    expect(pages.mock.calls.filter(([id]) => id === taskId)).toHaveLength(1)
    expect(full.mock.calls.filter(([id]) => id === taskId)).toHaveLength(0)
    pages.mockRestore()
    full.mockRestore()
  })
})

describe('answering a paused ask', () => {
  it('keeps the answer-the-question label across the typing window', async () => {
    state.mode = 'ask'
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '问一句' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'waiting_user')

    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice }, payload: { text: '回答', typing: true } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/typing`, headers: { cookie: alice }, payload: { hasText: false } })
    await waitFor(async () => state.calls === 2)
    expect(state.lastPrompt).toContain('回答了你上一个问题')
    state.mode = 'finish'
    state.delay = 20
  })
})

describe('interjected rounds', () => {
  it('keeps the running turn tokens on its own round', async () => {
    state.mode = 'finish'
    state.chunks = ['甲一']
    state.delay = 900
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '跑个长命令' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'running')
    const first = built.db.messages(taskId).find((row) => row.role === 'user')!

    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice }, payload: { text: '插一句' } })
    await waitFor(async () => built.db.messages(taskId).filter((row) => row.role === 'user').length === 2)

    await waitFor(async () => built.db.task(taskId)?.status === 'done')
    const events = (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/events/history`, headers: { cookie: alice } })).json().events as { kind: string; payload: { roundId?: string; text?: string } }[]
    const tokens = events.filter((event) => event.kind === 'task.token' && event.payload.text)
    expect(tokens.length).toBeGreaterThan(0)
    // Under load the line can start its own round; no token may land in a
    // round that is not one of the user lines, and the first round keeps its own.
    const rounds = new Set(built.db.messages(taskId).filter((row) => row.role === 'user').map((row) => row.round_id ?? ''))
    for (const token of tokens) expect(rounds.has(token.payload.roundId ?? '')).toBe(true)
    expect(tokens.some((token) => token.payload.roundId === first.round_id)).toBe(true)
    state.delay = 20
    state.chunks = []
  })

  it('settles the round of a line the running turn absorbed', async () => {
    state.mode = 'finish'
    state.delay = 900
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '跑个长命令' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'running')

    const second = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice }, payload: { text: '插一句' } })
    expect(second.statusCode, second.body).toBe(202)
    await waitFor(async () => built.db.messages(taskId).filter((row) => row.role === 'user').length === 2)
    // The line can land between steps: the next turn absorbs it, then settles.
    await waitFor(async () => built.db.rounds(taskId).every((round) => round.status !== 'running'))
    expect(built.db.task(taskId)?.status).toBe('done')
    state.delay = 20
  })
})

describe('graceful drain', () => {
  it('finishes the running task and only queues new submissions', async () => {
    state.delay = 400
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'finish this turn' },
    })
    const first = created.json().task.id as string
    await waitFor(async () => built.db.task(first)?.status === 'running')

    built.tasks.beginDrain()
    const drain = built.tasks.drain(5_000)
    const second = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'queued during the deploy' },
    })
    const queued = second.json().task.id as string
    expect(second.json().task.status).toBe('queued')

    expect(await drain).toBe(false)
    expect(built.db.task(first)?.status).toBe('done')
    expect(built.db.task(queued)?.status).toBe('queued')
    expect(state.calls).toBe(1)

    built.tasks.recover()
    await waitFor(async () => built.db.task(queued)?.status === 'done')
  })

  it('keeps the database open until a stopped runner has actually left start()', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const gate = Promise.withResolvers<void>()
    state.gate = gate.promise
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'close me mid-turn' },
    })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'running')

    const closing = built.app.close()
    // Old shutdown gave up after a fixed 300 ms and closed the DB under the runner.
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(built.db.open).toBe(true)
    gate.resolve()
    await closing
    expect(built.db.open).toBe(false)
  })

  it('stops new emits and waits for journal writes already queued', async () => {
    const { built } = await harness()
    const append = built.log.append
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    built.log.append = (async (...args: unknown[]) => {
      started.resolve()
      await release.promise
      return Reflect.apply(append, built.log, args)
    }) as typeof built.log.append
    const emitted = built.tasks.emit('t-queued', 'log', { level: 'info', message: '稍后再写' })
    await started.promise
    let finished = false
    const shutting = built.tasks.shutdown(Date.now() + 2_000).then((left) => {
      finished = true
      return left
    })
    expect(await built.tasks.emit('t-late', 'log', { level: 'info', message: '停写后' })).toBeUndefined()
    expect(finished).toBe(false)
    release.resolve()
    expect(await shutting).toBe(0)
    await emitted
    expect(await readFile(path.join(built.config.dataDir, 'events', 't-queued.jsonl'), 'utf8')).toContain('稍后再写')
    await expect(stat(path.join(built.config.dataDir, 'events', 't-late.jsonl'))).rejects.toThrow()
  })

  it('aborts on timeout, resumes once, and leaves the second interruption to the user', async () => {
    state.delay = 5_000
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'survive two restarts' },
    })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'running')

    built.tasks.beginDrain()
    const timeoutHit = await built.tasks.drain(30)
    expect(timeoutHit).toBe(true)
    built.tasks.forceStopForShutdown()
    await waitFor(async () => built.db.task(taskId)?.status === 'interrupted')
    expect(built.db.task(taskId)?.interrupted_by).toBe('shutdown')

    state.delay = 50
    built.tasks.recover()
    await waitFor(async () => built.db.task(taskId)?.status === 'done')
    expect(built.db.task(taskId)?.auto_resumed).toBe(1)
    expect(state.calls).toBe(2)
    await waitFor(async () => built.db.statusNotes(taskId).some((note) => note.kind === 'restart'))

    state.delay = 5_000
    await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/messages`,
      headers: { cookie: alice },
      payload: { text: 'one more turn' },
    })
    // The message marks the card running at once; the runner starts a beat later.
    await waitFor(async () => built.tasks.busy(taskId))
    expect(await built.tasks.drain(30)).toBe(true)
    built.tasks.forceStopForShutdown()
    await waitFor(async () => built.db.task(taskId)?.status === 'interrupted')

    built.tasks.recover()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(built.db.task(taskId)?.status).toBe('interrupted')
    expect(state.calls).toBe(3)
  })

  it('does not resume a task the user stopped', async () => {
    state.delay = 5_000
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'stop me' },
    })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'running')
    const stopResponse = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/stop`, headers: { cookie: alice } })
    await waitFor(async () => built.db.task(taskId)?.status === 'cancelled')

    built.tasks.beginDrain()
    await built.tasks.drain(1_000)
    built.tasks.recover()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(built.db.task(taskId)?.status).toBe('cancelled')
    expect(state.calls).toBe(1)
  })

  it('notifies a scheduled task once after auto-resuming it', async () => {
    state.delay = 5_000
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const userId = built.db.userByUsername('alice')!.id
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'scheduled run' },
    })
    const taskId = created.json().task.id as string
    built.db.createSchedule({
      id: 's1',
      userId,
      title: '每天早报',
      prompt: 'scheduled run',
      attachments: [],
      cron: '0 9 * * *',
      timezone: 'Asia/Shanghai',
      nextRunAt: null,
    })
    built.db.addScheduleRun({ id: 'r1', scheduleId: 's1', scheduledFor: Date.now(), status: 'created', trigger: 'schedule', taskId })
    await waitFor(async () => built.db.task(taskId)?.status === 'running')

    built.tasks.beginDrain()
    expect(await built.tasks.drain(30)).toBe(true)
    built.tasks.forceStopForShutdown()
    await waitFor(async () => built.db.task(taskId)?.status === 'interrupted')

    state.delay = 20
    built.tasks.recover((task) => {
      const run = built.db.scheduleRunForTask(task.id)!
      const schedule = built.db.schedule(run.schedule_id)!
      built.tasks.onSettled(task.id, (settled) => built.notifier.notifyScheduledTask(settled, schedule.id, schedule.title))
    })
    await waitFor(async () => built.db.task(taskId)?.status === 'done')
    await waitFor(async () => built.db.notifications(userId, 100).some((row) => row.kind === 'schedule_done'))

    const kinds = built.db.notifications(userId, 100).map((row) => row.kind)
    expect(kinds.filter((kind) => kind === 'schedule_done')).toHaveLength(1)
    expect(kinds).not.toContain('task_done')
  })
})

describe('share', () => {
  it('serves a shared task read-only to another signed-in user', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'shared' },
    })
    const taskId = created.json().task.id as string
    const share = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: alice } })
    expect(share.statusCode).toBe(200)
    const token = share.json().token as string

    const view = await built.app.inject({ method: 'GET', url: `/api/shared/${token}`, headers: { cookie: bob } })
    expect(view.statusCode).toBe(200)
    expect(view.json().task.id).toBe(taskId)
    expect(view.json().task.status).toBeDefined()
    expect(view.json().steps).toEqual(expect.any(Array))
    expect(view.json().deliverables.every((item: { path?: string; download?: string }) => item.path === undefined && item.download?.startsWith('/api/deliverables/')))
      .toBe(true)
  })

  it('lets only project writers create links and revokes a removed member’s links', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const project = await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '共享项目' } })
    const projectId = project.json().project.id as string
    await built.app.inject({ method: 'POST', url: `/api/projects/${projectId}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'read' } })

    const createTask = async (prompt: string, cookie: string): Promise<string> => {
      const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt, projectId } })
      return created.json().task.id as string
    }
    const aliceTask = await createTask('alice 的任务', alice)
    const sharedTask = await createTask('另一个 alice 的任务', alice)

    const readOnly = await built.app.inject({ method: 'POST', url: `/api/tasks/${sharedTask}/share`, headers: { cookie: bob } })
    expect(readOnly.statusCode).toBe(403)

    await built.app.inject({ method: 'PATCH', url: `/api/projects/${projectId}/members/${built.db.userByUsername('bob')!.id}`, headers: { cookie: alice }, payload: { access: 'edit' } })
    const bobShare = await built.app.inject({ method: 'POST', url: `/api/tasks/${sharedTask}/share`, headers: { cookie: bob } })
    expect(bobShare.statusCode).toBe(200)
    const bobToken = bobShare.json().token as string
    const aliceShare = await built.app.inject({ method: 'POST', url: `/api/tasks/${aliceTask}/share`, headers: { cookie: alice } })
    expect(aliceShare.statusCode).toBe(200)
    const aliceToken = aliceShare.json().token as string

    const removed = await built.app.inject({ method: 'DELETE', url: `/api/projects/${projectId}/members/${built.db.userByUsername('bob')!.id}`, headers: { cookie: alice } })
    expect(removed.statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${bobToken}`, headers: { cookie: alice } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${aliceToken}`, headers: { cookie: alice } })).statusCode).toBe(200)
  })

  it('hides tokens from read-only members and answers their share attempt with 403', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const project = (await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '只读' } })).json().project.id as string
    await built.app.inject({ method: 'POST', url: `/api/projects/${project}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'read' } })
    const taskId = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '看就行', projectId: project } })).json().task.id as string
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: alice } })
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: bob } })
    expect(detail.statusCode).toBe(200)
    expect(detail.json().share).toBeUndefined()
    const denied = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error.code).toBe('read_only')
  })

  it('reuses own links; members revoke only theirs and the owner can revoke all', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const project = (await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '分享' } })).json().project.id as string
    await built.app.inject({ method: 'POST', url: `/api/projects/${project}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'edit' } })
    const taskId = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '共享', projectId: project } })).json().task.id as string

    const ownerToken = (await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: alice } })).json().token as string
    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: alice } })).json().token).toBe(ownerToken)
    const memberToken = (await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })).json().token as string
    expect(memberToken).not.toBe(ownerToken)
    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })).json().token).toBe(memberToken)

    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${memberToken}`, headers: { cookie: bob } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${ownerToken}`, headers: { cookie: bob } })).statusCode).toBe(200)

    const second = (await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })).json().token as string
    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${taskId}/share?all=1`, headers: { cookie: bob } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${second}`, headers: { cookie: bob } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${ownerToken}`, headers: { cookie: bob } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${taskId}/share?all=1`, headers: { cookie: alice } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${second}`, headers: { cookie: bob } })).statusCode).toBe(404)
  })

  it('revokes an editor link on demotion and on project deletion, keeping the owner link', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const project = (await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '降级' } })).json().project.id as string
    await built.app.inject({ method: 'POST', url: `/api/projects/${project}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'edit' } })
    const taskId = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '降级', projectId: project } })).json().task.id as string
    const bobToken = (await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })).json().token as string
    const aliceToken = (await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: alice } })).json().token as string

    await built.app.inject({ method: 'PATCH', url: `/api/projects/${project}/members/${built.db.userByUsername('bob')!.id}`, headers: { cookie: alice }, payload: { access: 'read' } })
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${bobToken}`, headers: { cookie: alice } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${aliceToken}`, headers: { cookie: alice } })).statusCode).toBe(200)

    await built.app.inject({ method: 'PATCH', url: `/api/projects/${project}/members/${built.db.userByUsername('bob')!.id}`, headers: { cookie: alice }, payload: { access: 'edit' } })
    await built.app.inject({ method: 'DELETE', url: `/api/projects/${project}`, headers: { cookie: alice } })
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${bobToken}`, headers: { cookie: alice } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${aliceToken}`, headers: { cookie: alice } })).statusCode).toBe(200)
  })

  it('revokes a disabled creator link', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const project = (await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '停用' } })).json().project.id as string
    await built.app.inject({ method: 'POST', url: `/api/projects/${project}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'edit' } })
    const taskId = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '停用', projectId: project } })).json().task.id as string
    const token = (await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })).json().token as string
    await built.app.inject({ method: 'PATCH', url: `/api/admin/users/${built.db.userByUsername('bob')!.id}`, headers: { cookie: admin }, payload: { disabled: true } })
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${token}`, headers: { cookie: alice } })).statusCode).toBe(404)
  })

  it('keeps a removed member’s own-task link and checks the token on deliverable downloads', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const carol = await createUser(built, admin, 'carol')
    const project = (await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '移出' } })).json().project.id as string
    await built.app.inject({ method: 'POST', url: `/api/projects/${project}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'edit' } })
    const bobTask = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: bob }, payload: { prompt: 'bob 自己的任务', projectId: project } })).json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.userByUsername('bob')!.id, bobTask)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'out.txt'), 'hello')
    await waitFor(async () => built.db.task(bobTask)?.status === 'done')
    const delivered = await built.app.inject({ method: 'POST', url: `/api/tasks/${bobTask}/deliverables`, headers: { cookie: bob }, payload: { paths: ['out.txt'] } })
    expect(delivered.statusCode).toBe(201)
    const deliverableId = built.db.deliverables(bobTask)[0]!.id
    const bobToken = (await built.app.inject({ method: 'POST', url: `/api/tasks/${bobTask}/share`, headers: { cookie: bob } })).json().token as string

    await built.app.inject({ method: 'DELETE', url: `/api/projects/${project}/members/${built.db.userByUsername('bob')!.id}`, headers: { cookie: alice } })
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${bobToken}`, headers: { cookie: alice } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/deliverables/id/${deliverableId}/download`, headers: { cookie: carol } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/deliverables/id/${deliverableId}/download?token=${bobToken}`, headers: { cookie: carol } })).statusCode).toBe(200)
    // The other by-id route (no /id/ segment) must carry and verify the token too.
    expect((await built.app.inject({ method: 'GET', url: `/api/deliverables/${deliverableId}/download`, headers: { cookie: carol } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/deliverables/${deliverableId}/download?token=${bobToken}`, headers: { cookie: carol } })).statusCode).toBe(200)
    const shared = await built.app.inject({ method: 'GET', url: `/api/shared/${bobToken}`, headers: { cookie: carol } })
    expect(shared.json().share).toBeUndefined()
    expect(shared.json().steps[0]?.args).toBeUndefined()
    expect(shared.json().deliverables[0].download).toContain(`token=${bobToken}`)
  })

  it('serves an ops-created link (ops is not a users row)', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const taskId = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'ops 分享' } })).json().task.id as string
    const ops = { 'x-api-key': built.config.apiKey }
    const share = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: ops })
    expect(share.statusCode, share.body).toBe(200)
    const token = share.json().token as string
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${token}`, headers: { cookie: alice } })).statusCode).toBe(200)
  })

  it('rejects a revoked token on the deliverable download while another link stays valid', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const carol = await createUser(built, admin, 'carol')
    const project = (await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '撤回下载' } })).json().project.id as string
    await built.app.inject({ method: 'POST', url: `/api/projects/${project}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'edit' } })
    const taskId = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '撤回', projectId: project } })).json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.userByUsername('alice')!.id, taskId)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'out.txt'), 'x')
    await waitFor(async () => built.db.task(taskId)?.status === 'done')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/deliverables`, headers: { cookie: alice }, payload: { paths: ['out.txt'] } })
    const deliverableId = built.db.deliverables(taskId)[0]!.id
    const bobToken = (await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: bob } })).json().token as string
    const aliceToken = (await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: alice } })).json().token as string
    await built.app.inject({ method: 'PATCH', url: `/api/projects/${project}/members/${built.db.userByUsername('bob')!.id}`, headers: { cookie: alice }, payload: { access: 'read' } })
    expect((await built.app.inject({ method: 'GET', url: `/api/deliverables/${deliverableId}/download?token=${bobToken}`, headers: { cookie: carol } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/deliverables/${deliverableId}/download?token=${aliceToken}`, headers: { cookie: carol } })).statusCode).toBe(200)
  })

  it('keeps task routes closed to anonymous shared readers', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'x' },
    })
    const taskId = created.json().task.id as string
    const share = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie: alice } })
    const token = share.json().token as string
    const anonymous = await built.app.inject({ method: 'GET', url: `/api/shared/${token}` })
    expect(anonymous.statusCode).toBe(401)
  })
})

describe('deliverables', () => {
  it('registers the newest artefact when the model forgets to deliver', async () => {
    state.delay = 250
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'write a report' },
    })
    const taskId = created.json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.userByUsername('alice')!.id, taskId)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'report.md'), '# report\n')

    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'done'
    })

    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
    expect(detail.json().deliverables.map((item: { name: string }) => item.name)).toEqual(['report.md'])
  })

  it('skips an outside link when auto-delivering', async () => {
    state.delay = 250
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'write a report' },
    })
    const taskId = created.json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.userByUsername('alice')!.id, taskId)
    await mkdir(dir, { recursive: true })
    const outside = path.join(built.config.dataDir, 'canary-auto.md')
    await mkdir(path.dirname(outside), { recursive: true })
    await writeFile(outside, 'CANARY-AUTO\n')
    await symlink(outside, path.join(dir, 'leak.md'))

    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'done'
    })

    expect(built.db.deliverables(taskId)).toHaveLength(0)
    const log = await built.tasks.deps.log.history(taskId, 0)
    expect(log.some((event) => event.kind === 'log' && event.payload.message.includes('leak.md'))).toBe(true)
  })

  it('auto-delivers a link that stays inside as the target file', async () => {
    state.delay = 250
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'write a report' },
    })
    const taskId = created.json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.userByUsername('alice')!.id, taskId)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'real.md'), 'INSIDE\n')
    await symlink(path.join(dir, 'real.md'), path.join(dir, 'alias.md'))

    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'done'
    })

    const [deliverable] = built.db.deliverables(taskId)
    expect((await lstat(deliverable!.path)).isFile()).toBe(true)
    expect(await readFile(deliverable!.path, 'utf8')).toBe('INSIDE\n')
  })

  it('skips an outside-link deliverable via the tasks route', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    state.delay = 10
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'deliver it' },
    })
    const id = created.json().task.id as string
    const ownerId = built.db.task(id)!.user_id
    const dir = built.tasks.deps.paths.task(ownerId, id)
    await mkdir(dir, { recursive: true })
    const outside = path.join(built.config.dataDir, 'canary-route.txt')
    await mkdir(path.dirname(outside), { recursive: true })
    await writeFile(outside, 'CANARY-ROUTE\n')
    await symlink(outside, path.join(dir, 'leak.txt'))

    const published = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${id}/deliverables`,
      headers: { cookie: alice },
      payload: { paths: ['leak.txt'] },
    })
    expect(published.statusCode, published.body).toBe(201)
    expect(published.json().deliverables).toEqual([])
    const files = await readdir(path.join(built.config.storageRoot, 'deliverables', id)).catch(() => [])
    expect(files.filter((name) => name !== 'manifest.json')).toEqual([])
  })

  it('publishes regular files and skips symlinks in public/', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    state.delay = 10
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'preview it' },
    })
    const id = created.json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    const archived = (file: string): string => {
      const page = built.db.pageByTask(id)!
      return path.join(built.config.artifactsDir, 'pages', page.id, `v${page.current_version}`, file)
    }
    await mkdir(path.join(dir, 'public'), { recursive: true })
    await writeFile(path.join(dir, 'public', 'real.html'), '<h1>INSIDE</h1>')
    const real = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/preview`, headers: { cookie: alice }, payload: { file: 'real.html' } })
    expect(real.statusCode, real.body).toBe(200)
    expect(await readFile(archived('real.html'), 'utf8')).toBe('<h1>INSIDE</h1>')

    // An inside link is served by the workspace but not archived.
    await symlink(path.join(dir, 'public', 'real.html'), path.join(dir, 'public', 'inside-link.html'))
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/preview`, headers: { cookie: alice }, payload: { file: 'inside-link.html' } })
    expect(await lstat(archived('inside-link.html')).catch(() => null)).toBeNull()

    const outside = path.join(built.config.dataDir, 'canary-preview.html')
    await writeFile(outside, '<h1>HOST</h1>')
    await symlink(outside, path.join(dir, 'public', 'outside.html'))
    const published = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/preview`, headers: { cookie: alice }, payload: { file: 'outside.html' } })
    expect(published.statusCode, published.body).toBe(409)
    expect(await lstat(archived('outside.html')).catch(() => null)).toBeNull()
  })

  it('mints https preview links on the preview name behind the named entry', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    state.delay = 10
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'preview it' } })
    const id = created.json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    const archived = (file: string): string => {
      const page = built.db.pageByTask(id)!
      return path.join(built.config.artifactsDir, 'pages', page.id, `v${page.current_version}`, file)
    }
    await mkdir(path.join(dir, 'public'), { recursive: true })
    await writeFile(path.join(dir, 'public', 'index.html'), '<h1>INSIDE</h1>')

    const plain = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/preview`, headers: { cookie: alice }, payload: {} })
    expect(plain.statusCode, plain.body).toBe(200)
    expect(plain.json().url).toMatch(/^http:\/\/localhost:3027\/p\//)

    const tlsLogin = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-forwarded-proto': 'https' },
      payload: { username: 'alice', password: 'password-123' },
    })
    const tlsCookie = String(Array.isArray(tlsLogin.headers['set-cookie']) ? tlsLogin.headers['set-cookie'][0] : tlsLogin.headers['set-cookie']).split(';')[0]
    const tls = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${id}/preview`,
      headers: { cookie: tlsCookie, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'z.atelier.test' },
      payload: {},
    })
    expect(tls.statusCode, tls.body).toBe(200)
    const grantUrl = new RegExp(`^https://page\\.atelier\\.test:8889/p/[0-9a-f]{32}/(\\d+)\\.([\\w-]{43})\\.([\\w.-]+)/index\\.html$`).exec(tls.json().url)
    expect(grantUrl, tls.json().url).not.toBeNull()
    expect(Number(grantUrl![1])).toBeGreaterThan(Math.floor(Date.now() / 1000))
    expect(grantUrl![3]).toBe(built.db.task(id)!.user_id)

    // The office fast-lane app name must not mint a preview on its own :3025
    // origin; the page name serves the preview and an ancestor entry covers it.
    const lan = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${id}/preview`,
      headers: { cookie: tlsCookie, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'lan.zing.atelier.test' },
      payload: {},
    })
    expect(lan.statusCode, lan.body).toBe(200)
    expect(lan.json().url).toMatch(/^https:\/\/page\.atelier\.test:8889\/p\//)
  })
})

describe('ask_user', () => {
  async function waitingTask(built: BuiltApp, alice: string): Promise<string> {
    state.mode = 'ask'
    state.delay = 20
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'which language?' },
    })
    const taskId = created.json().task.id as string
    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'waiting_user'
    })
    return taskId
  }

  it('resumes with the answer and finishes', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const taskId = await waitingTask(built, alice)

    state.mode = 'finish'
    const answered = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/messages`,
      headers: { cookie: alice },
      payload: { text: '中文' },
    })
    expect(answered.statusCode).toBe(202)

    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'done'
    })
  })

  it('can be stopped while waiting', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const taskId = await waitingTask(built, alice)

    const stopped = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/stop`, headers: { cookie: alice } })
    expect(stopped.statusCode).toBe(200)

    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
    expect(detail.json().task.status).toBe('cancelled')
    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/events/history`, headers: { cookie: alice } })
    expect((events.json().events as { kind: string; payload: { status?: string } }[])
      .some((event) => event.kind === 'task.status' && event.payload.status === 'cancelled')).toBe(true)
  })

  it('can be continued after a stop', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const taskId = await waitingTask(built, alice)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/stop`, headers: { cookie: alice } })
    await waitFor(async () => (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })).json().task.status === 'cancelled')

    const resumed = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/continue`, headers: { cookie: alice } })
    expect(resumed.statusCode, resumed.body).toBe(202)

    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'waiting_user'
    })
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
    expect((detail.json().messages as { text: string }[]).some((message) => message.text.includes('接着上次没做完的做'))).toBe(true)
  })
})

describe('step limit', () => {
  it('fails with step_limit and keeps the artefact', async () => {
    state.hitLimit = true
    state.delay = 100
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'run forever' },
    })
    const taskId = created.json().task.id as string
    const userId = built.db.userByUsername('alice')!.id
    const dir = built.tasks.deps.paths.task(userId, taskId)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'out.md'), '# partial\n')

    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'failed'
    })
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
    expect(detail.json().task.error.category).toBe('step_limit')
    expect(detail.json().deliverables.map((item: { name: string }) => item.name)).toEqual(['out.md'])
  })
})

describe('health and notifications', () => {
  it('reports only staging counts publicly and paths to admins', async () => {
    const { built, admin } = await harness()
    await mkdir(path.join(built.config.storageRoot, 'staging', 'u1', 'tok'), { recursive: true })
    await writeFile(path.join(built.config.storageRoot, 'staging', 'u1', 'tok', 'secret.txt'), 'x')

    const health = await built.app.inject({ method: 'GET', url: '/healthz' })
    expect(health.statusCode).toBe(200)
    expect(health.json().stagingDebug).toBeUndefined()
    expect(health.json().staging).toEqual({ users: 1, files: 1 })

    expect((await built.app.inject({ method: 'GET', url: '/api/admin/staging' })).statusCode).toBe(401)
    const staging = await built.app.inject({ method: 'GET', url: '/api/admin/staging', headers: { cookie: admin } })
    expect(staging.statusCode).toBe(200)
    expect(staging.json().entries[0].path).toBe(path.join('u1', 'tok', 'secret.txt'))
  })

  it('notifies a finished background task but not while its page is open', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '写报告' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'done'
    })
    built.notifier.flush()
    const feed = await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: alice } })
    const rows = feed.json().notifications as { kind: string; taskId: string }[]
    expect(rows.some((row) => row.kind === 'task_done' && row.taskId === taskId)).toBe(true)

    state.mode = 'ask'
    const waiting = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '再等等' } })
    const waitingId = waiting.json().task.id as string
    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${waitingId}`, headers: { cookie: alice } })
      return response.json().task.status === 'waiting_user'
    })
    const hints: string[] = []
    built.userEvents.subscribe(built.db.userByUsername('alice')!.id, 0, (events) => hints.push(...events.map((event) => event.kind)))
    // One second in the future: the row may have been written in this same ms.
    await built.tasks.pauseStaleAsks(-1_000)
    await vi.waitFor(() => expect(hints).toContain('task'))
    // Pausing aborts the runner asynchronously; the settle must not put it back to waiting.
    const paused = await vi.waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${waitingId}`, headers: { cookie: alice } })
      expect(response.json().task.status).toBe('interrupted')
      return response.json().task
    }, { timeout: 20_000 })
    expect(paused.error.message).toContain('24 小时')
  })
})
describe('turns that end without task_finish', () => {
  it('turns the closing wrap-up into the finish summary instead of losing it', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    state.mode = 'plain'
    state.reply = '第 3 页的图挪上去了，7、8、9 月都露出来了。\n\n已修好第 3 页：图挪上去了，月份都露出来了，年份改成 2026。'

    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '改第 3 页' } })
    expect([201, 202]).toContain(created.statusCode)
    const taskId = created.json().task.id as string
    await waitFor(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })
      return response.json().task.status === 'done'
    })

    const history = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/events/history`, headers: { cookie: alice } })
    const finish = (history.json().events as { kind: string; payload: { name?: string; args?: { summary?: string } } }[])
      .find((event) => event.kind === 'tool.call' && event.payload.name === 'task_finish')
    expect(finish?.payload.args?.summary).toBe('已修好第 3 页：图挪上去了，月份都露出来了，年份改成 2026。')
  })
})


describe('streamed text', () => {
  it('coalesces token writes and indexes the message once after it is complete', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    state.mode = 'plain'
    state.chunks = Array.from({ length: 60 }, (_, index) => `第${index}段。`)
    const appends = vi.spyOn(built.db, 'appendMessageText')
    const indexes = vi.spyOn(built.db, 'indexMessage')

    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '写一段' } })
    expect([201, 202]).toContain(created.statusCode)
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'done')

    const message = built.db.messages(taskId).find((row) => row.role === 'assistant')!
    expect(message.text).toBe(state.chunks.join(''))
    expect(appends.mock.calls.length).toBeLessThanOrEqual(2)
    expect(indexes.mock.calls.length).toBe(1)
    expect(built.db.raw.prepare('SELECT body FROM history_docs WHERE id = ?').get(`m:${message.id}`)).toEqual({ body: message.text })
    const events = await built.log.history(taskId, 0)
    expect(events.filter((event) => event.kind === 'task.token')).toHaveLength(60)
    expect(events.filter((event) => event.kind === 'message.bubble' && event.payload.type === 'text')).toHaveLength(1)
  })

  it('restores a streamed tail from the event log after a hard kill', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const taskId = built.db.ensureMainTask(aliceId).id
    const roundId = crypto.randomUUID()
    built.db.createRound(roundId, taskId)
    const messageId = crypto.randomUUID()
    built.db.addMessage({ id: messageId, taskId, role: 'assistant', text: '前半段', roundId, seq: built.db.nextMessageSeq(taskId) })
    const bubbleId = crypto.randomUUID()
    built.db.addBubble({ id: bubbleId, roundId, taskId, type: 'text', text: '前半段' })
    await built.log.append(taskId, 'message.assistant', { taskId, messageId, state: 'start' })
    await built.log.append(taskId, 'task.token', { taskId, messageId, text: '前半段，尾段没落库' })
    await built.tasks.reconcileStreams(taskId)
    expect(built.db.message(messageId)?.text).toBe('前半段，尾段没落库')
    expect(built.db.bubbles(roundId)[0]?.text).toBe('前半段，尾段没落库')
  })
})

describe('task search', () => {
  it('matches title, request, conversation and deliverable names, and stays inside the user', async () => {
    const { built, admin } = await harness({ concurrent: 6 })
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')

    const make = async (cookie: string, prompt: string): Promise<string> => {
      const response = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt } })
      expect([201, 202]).toContain(response.statusCode)
      return response.json().task.id as string
    }
    const ppt = await make(alice, '做一份周会汇报')
    const translate = await make(alice, '把这份报告翻成中文')
    await make(alice, '整理发票')
    const mine = await make(bob, '季度销售复盘 PPT')
    const percent = await make(alice, '完成度 100% 的周报')
    let lastStatus = ''
    const finished = await waitFor(async () => {
      lastStatus = (await built.app.inject({ method: 'GET', url: `/api/tasks/${ppt}`, headers: { cookie: alice } })).json().task.status
      return lastStatus === 'done'
    }, 30_000).then(() => true, () => false)
    if (!finished) {
      const history = (await built.app.inject({ method: 'GET', url: `/api/tasks/${ppt}/events/history`, headers: { cookie: alice } })).json().events as { kind: string; payload: unknown }[]
      console.log('TIMEOUT', lastStatus, JSON.stringify(history.slice(-12).map((event) => [event.kind, event.payload])))
    }

    built.db.addMessage({ id: crypto.randomUUID(), taskId: translate, role: 'assistant', text: '附录提到蓝色鲸鱼的迁徙路线', seq: 9 })
    built.db.addDeliverable({ id: crypto.randomUUID(), taskId: ppt, path: 'deliverables/季度汇报.pptx', name: '季度汇报.pptx', size: 10, mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })

    const search = async (q: string, cookie = alice) => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks?q=${encodeURIComponent(q)}`, headers: { cookie } })
      expect(response.statusCode).toBe(200)
      return (response.json().tasks as { id: string }[]).map((task) => task.id)
    }
    expect(await search('蓝色鲸鱼')).toEqual([translate])
    expect(await search('季度汇报')).toEqual([ppt])
    expect(await search('汇报')).toContain(ppt)
    expect(await search('汇报')).not.toContain(mine)
    expect(await search('%')).toEqual([percent])
  }, 40_000)

  it('lets the ops key search every account without a SQL error', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const make = async (cookie: string, prompt: string): Promise<string> => {
      const response = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt } })
      expect([201, 202]).toContain(response.statusCode)
      return response.json().task.id as string
    }
    const aliceTask = await make(alice, '季度复盘汇报')
    const bobTask = await make(bob, '月度复盘汇报')

    const ops = await built.app.inject({
      method: 'GET',
      url: '/api/tasks?q=%E5%A4%8D%E7%9B%98',
      headers: { 'x-api-key': 'test-ops-key' },
    })
    expect(ops.statusCode, ops.body).toBe(200)
    const ids = (ops.json().tasks as { id: string }[]).map((task) => task.id)
    expect(ids).toEqual(expect.arrayContaining([aliceTask, bobTask]))

    const listed = await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { 'x-api-key': 'test-ops-key' } })
    expect(listed.statusCode, listed.body).toBe(200)
  })

  it('marks a failed model call as a model problem, not a tool problem', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    state.mode = 'throw'
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '写促销文案' } })
    const id = created.json().task.id as string
    await waitFor(async () => (await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie: alice } })).json().task.status === 'failed')
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie: alice } })
    expect(detail.json().task.error.category).toBe('model_unavailable')
  })

  it('retries the prompt in a fresh task and carries the uploads over', async () => {
    const { built, admin, dir } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: '把进货单整理成表格', attachments: ['uploads/单.txt'] },
    })
    const id = created.json().task.id as string
    const owner = built.db.task(id)!.user_id
    const uploads = path.join(dir, 'storage', 'users', owner, 'tasks', id, 'uploads')
    await mkdir(uploads, { recursive: true })
    await writeFile(path.join(uploads, '单.txt'), '玫瑰 20 扎')
    await waitFor(async () => built.db.task(id)?.status === 'done', 10_000)

    const retried = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/retry`, headers: { cookie: alice } })
    expect(retried.statusCode, retried.body).toBe(201)
    const fresh = retried.json().task.id as string
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${fresh}`, headers: { cookie: alice } })
    expect(detail.json().task.prompt).toBe('把进货单整理成表格')
    const userMessage = (detail.json().messages as { role: string; attachments?: string[] }[]).find((m) => m.role === 'user')
    expect(userMessage?.attachments).toEqual(['uploads/单.txt'])
    expect(await readFile(path.join(dir, 'storage', 'users', owner, 'tasks', fresh, 'uploads', '单.txt'), 'utf8')).toBe('玫瑰 20 扎')
  })

  it('lets a project editor retry a colleague task and copies that owner\'s uploads', async () => {
    const { built, admin, dir } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const carol = await createUser(built, admin, 'carol')
    const project = await built.app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { cookie: alice },
      payload: { name: '进货' },
    })
    const projectId = project.json().project.id as string
    expect((await built.app.inject({
      method: 'POST',
      url: `/api/projects/${projectId}/members`,
      headers: { cookie: alice },
      payload: { username: 'bob', access: 'edit' },
    })).statusCode).toBe(201)

    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: '把进货单整理成表格', attachments: ['uploads/单.txt'], projectId },
    })
    const id = created.json().task.id as string
    const ownerId = built.db.task(id)!.user_id
    const sourceUploads = path.join(dir, 'storage', 'users', ownerId, 'tasks', id, 'uploads')
    await mkdir(sourceUploads, { recursive: true })
    await writeFile(path.join(sourceUploads, '单.txt'), '玫瑰 20 扎')
    await waitFor(async () => built.db.task(id)?.status === 'done', 10_000)

    const retried = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/retry`, headers: { cookie: bob } })
    expect(retried.statusCode, retried.body).toBe(201)
    const fresh = retried.json().task.id as string
    const freshOwner = built.db.task(fresh)!.user_id
    expect(built.db.user(freshOwner)!.username).toBe('bob')
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${fresh}`, headers: { cookie: bob } })
    expect(detail.json().messages[0].attachments).toEqual(['uploads/单.txt'])
    expect(await readFile(path.join(dir, 'storage', 'users', freshOwner, 'tasks', fresh, 'uploads', '单.txt'), 'utf8')).toBe('玫瑰 20 扎')

    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/retry`, headers: { cookie: carol } })).statusCode).toBe(404)
  })
})

describe('task list metadata', () => {
  it('pins to the top, renames, archives, and keeps other users out', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const older = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '先建的' } })).json().task.id as string
    const newer = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '后建的' } })).json().task.id as string

    const pinned = await built.app.inject({ method: 'PATCH', url: `/api/tasks/${older}`, headers: { cookie: alice }, payload: { pinned: true } })
    expect(pinned.statusCode, pinned.body).toBe(200)
    const listed = (await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie: alice } })).json().tasks as { id: string; pinned: boolean; archived: boolean }[]
    expect(listed.map((task) => task.id).slice(0, 2)).toEqual([older, newer])
    expect(listed[0]!.pinned).toBe(true)

    const renamed = await built.app.inject({ method: 'PATCH', url: `/api/tasks/${newer}`, headers: { cookie: alice }, payload: { title: '  改成新标题  ' } })
    expect(renamed.json().title).toBe('改成新标题')
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${newer}`, headers: { cookie: alice } })).json().task.title).toBe('改成新标题')

    const archived = await built.app.inject({ method: 'PATCH', url: `/api/tasks/${newer}`, headers: { cookie: alice }, payload: { archived: true } })
    expect(archived.statusCode).toBe(200)
    const after = (await built.app.inject({ method: 'GET', url: `/api/tasks`, headers: { cookie: alice } })).json().tasks as { id: string; archived: boolean }[]
    expect(after.find((task) => task.id === newer)?.archived).toBe(true)

    expect((await built.app.inject({ method: 'PATCH', url: `/api/tasks/${newer}`, headers: { cookie: bob }, payload: { pinned: true } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'PATCH', url: `/api/tasks/${newer}`, headers: { cookie: alice }, payload: {} })).statusCode).toBe(400)
  })
})

describe('unread', () => {
  it('marks finished work unread per person and clears it when that person opens the task', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const project = (await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '对账' } })).json().project.id as string
    expect((await built.app.inject({ method: 'POST', url: `/api/projects/${project}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'edit' } })).statusCode).toBe(201)
    const id = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '对一下账', projectId: project } })).json().task.id as string
    await waitFor(async () => built.db.task(id)?.status === 'done', 10_000)

    const unreadFor = async (cookie: string): Promise<boolean | undefined> => {
      const list = (await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie } })).json().tasks as { id: string; unread: boolean }[]
      return list.find((task) => task.id === id)?.unread
    }
    expect(await unreadFor(alice)).toBe(true)
    expect(await unreadFor(bob)).toBe(true)

    const latest = built.db.messages(id).at(-1)!.seq
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/read`, headers: { cookie: alice }, payload: { seq: latest } })
    expect(await unreadFor(alice)).toBe(false)
    expect(await unreadFor(bob)).toBe(true)

    const reply = built.db.createRound('extra-round', id)
    built.db.addMessage({ id: 'extra-reply', taskId: id, role: 'assistant', text: '又补了一句', roundId: reply.id, seq: 99 })
    expect(await unreadFor(alice)).toBe(true)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/read`, headers: { cookie: bob }, payload: { seq: 99 } })
    expect(await unreadFor(bob)).toBe(false)
    expect(await unreadFor(alice)).toBe(true)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/read`, headers: { cookie: alice }, payload: { seq: 99 } })

    const emptyRound = built.db.createRound('empty-round', id)
    built.db.addMessage({ id: 'empty-reply', taskId: id, role: 'assistant', text: '  ', roundId: emptyRound.id, seq: 100 })
    expect(await unreadFor(alice)).toBe(false)
    expect(await unreadFor(bob)).toBe(false)

    const notice = built.db.createNoticeRound('notice-round', id, 'other-task')
    built.db.addMessage({ id: 'notice', taskId: id, role: 'assistant', text: '旁聊做好了', roundId: notice.id, seq: 101 })
    expect(await unreadFor(alice)).toBe(false)
    expect(await unreadFor(bob)).toBe(false)
  })

  it('does not call an empty draft or a notice unread on the main chat', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: alice } })).json().user.id as string
    const main = built.db.ensureMainTask(aliceId)
    const first = built.db.createRound('main-round', main.id)
    built.db.addMessage({ id: 'main-reply', taskId: main.id, role: 'assistant', text: '答过了', roundId: first.id, seq: 1 })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/read`, headers: { cookie: alice }, payload: { seq: 1 } })
    const unread = async (): Promise<boolean | undefined> => ((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent as { unread: boolean }).unread
    expect(await unread()).toBe(false)

    const empty = built.db.createRound('main-empty', main.id)
    built.db.addMessage({ id: 'main-empty-reply', taskId: main.id, role: 'assistant', text: '', roundId: empty.id, seq: 2 })
    expect(await unread()).toBe(false)
    built.db.createNoticeRound('main-notice', main.id, 'side-task')
    built.db.addMessage({ id: 'main-notice-reply', taskId: main.id, role: 'assistant', text: '通知', roundId: 'main-notice', seq: 3 })
    expect(await unread()).toBe(false)
  })

  it('does not mark a side chat unread from the reader or an empty draft', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: alice } })).json().user.id as string
    const side = (await built.app.inject({ method: 'POST', url: '/api/agent/chats', headers: { cookie: alice } })).json().chat.id as string
    const unread = async (): Promise<boolean | undefined> => ((await built.app.inject({ method: 'GET', url: '/api/agent/chats', headers: { cookie: alice } })).json().chats as { id: string; unread: boolean }[]).find((chat) => chat.id === side)?.unread

    const mine = built.db.createRound('side-mine', side)
    built.db.addMessage({ id: 'side-mine', taskId: side, role: 'user', text: '我先说', roundId: mine.id, seq: 1, senderId: aliceId })
    expect(await unread()).toBe(false)
    const empty = built.db.createRound('side-empty', side)
    built.db.addMessage({ id: 'side-empty', taskId: side, role: 'assistant', text: '', roundId: empty.id, seq: 2 })
    expect(await unread()).toBe(false)
    const real = built.db.createRound('side-real', side)
    built.db.addMessage({ id: 'side-real', taskId: side, role: 'assistant', text: '答一句', roundId: real.id, seq: 3 })
    expect(await unread()).toBe(true)
  })

  it('keeps paging when the newest page is all empty drafts', async () => {
    state.delay = 20
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: alice } })).json().user.id as string
    const id = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '说三句' } })).json().task.id as string
    await waitFor(async () => built.db.task(id)?.status === 'done' && !built.tasks.busy(id))
    let seq = 10
    for (const text of ['第一句', '第二句']) {
      const round = built.db.createRound(`round-${seq}`, id)
      built.db.addMessage({ id: `user-${seq}`, taskId: id, role: 'user', text, roundId: round.id, seq: seq++, senderId: aliceId })
      built.db.addMessage({ id: `assistant-${seq}`, taskId: id, role: 'assistant', text, roundId: round.id, seq: seq++ })
    }
    for (let n = 0; n < 3; n += 1) {
      const round = built.db.createRound(`empty-${seq}`, id)
      built.db.addMessage({ id: `empty-${seq}`, taskId: id, role: 'assistant', text: ' ', roundId: round.id, seq: seq++ })
    }
    const page = (await built.app.inject({ method: 'GET', url: `/api/tasks/${id}?limit=2`, headers: { cookie: alice } })).json().messages as { text: string }[]
    expect(page.map((row) => row.text)).toEqual(['第二句', '第二句'])
  })
})

describe('web push subscriptions', () => {
  it('returns the key, subscribes, reports reachability and unsubscribes', async () => {
    const push = { publicKey: 'public-key', reachable: async () => true, send: async () => ({ sent: 1 }) } as unknown as Pusher
    const { built, admin } = await harness({ push })
    const alice = await createUser(built, admin, 'alice')
    const status = (await built.app.inject({ method: 'GET', url: '/api/push', headers: { cookie: alice } })).json()
    expect(status).toEqual({ publicKey: 'public-key', subscribed: 0, reachable: true, any: false })

    const endpoint = 'https://fcm.googleapis.com/fcm/send/abc'
    const added = await built.app.inject({
      method: 'POST',
      url: '/api/push',
      headers: { cookie: alice },
      payload: { endpoint, keys: { p256dh: 'p', auth: 'a' } },
    })
    expect(added.json()).toEqual({ subscribed: 1 })
    expect(built.db.pushSubscriptions(built.db.userByUsername('alice')!.id)).toHaveLength(1)
    expect(((await built.app.inject({ method: 'GET', url: '/api/push', headers: { cookie: alice } })).json() as { any: boolean }).any).toBe(true)

    const removed = await built.app.inject({ method: 'DELETE', url: '/api/push', headers: { cookie: alice }, payload: { endpoint } })
    expect(removed.json()).toEqual({ subscribed: 0 })
  })
})

describe('delete', () => {
  async function seed(built: BuiltApp, alice: string): Promise<{ id: string; ownerId: string; dir: string; token: string }> {
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '假合同摘要', attachments: ['uploads/contract.txt'] } })
    expect(created.statusCode).toBe(201)
    const id = created.json().task.id as string
    const ownerId = built.db.task(id)!.user_id
    const dir = built.tasks.deps.paths.task(ownerId, id)
    await mkdir(path.join(dir, 'uploads'), { recursive: true })
    await mkdir(path.join(dir, 'public'), { recursive: true })
    await writeFile(path.join(dir, 'uploads', 'contract.txt'), '合同正文')
    await writeFile(path.join(dir, 'summary.md'), '# 摘要')
    await writeFile(path.join(dir, 'public', 'index.html'), '<h1>摘要</h1>')
    const delivered = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/deliverables`, headers: { cookie: alice }, payload: { paths: ['summary.md'] } })
    expect(delivered.statusCode).toBe(201)
    const preview = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/preview`, headers: { cookie: alice }, payload: { file: 'index.html' } })
    expect(preview.statusCode).toBe(200)
    const share = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/share`, headers: { cookie: alice } })
    const token = share.json().token as string
    built.db.addNotification({ id: `n-${id}`, userId: ownerId, kind: 'task_done', target: { type: 'task', taskId: id }, title: '完成', body: '看结果', taskId: id })
    await waitFor(async () => built.db.task(id)?.status === 'done', 10_000)
    return { id, ownerId, dir, token }
  }

  it('removes the task from every route, link and disk location', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const { id, dir, token } = await seed(built, alice)
    const artifact = path.join(built.config.artifactsDir, id)
    const delivered = path.join(built.config.storageRoot, 'deliverables', id)

    const removed = await built.app.inject({ method: 'DELETE', url: `/api/tasks/${id}`, headers: { cookie: alice } })
    expect(removed.statusCode, removed.body).toBe(200)

    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie: alice } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${id}/files/download?path=uploads/contract.txt`, headers: { cookie: alice } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/preview`, headers: { cookie: alice }, payload: {} })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${token}`, headers: { cookie: alice } })).statusCode).toBe(404)

    const search = await built.app.inject({ method: 'GET', url: '/api/tasks?q=%E5%81%87%E5%90%88%E5%90%8C', headers: { cookie: alice } })
    expect(search.json().tasks).toHaveLength(0)
    expect(built.db.notifications(built.db.userByUsername('alice')!.id, 50)).toHaveLength(0)
    expect(built.db.messages(id)).toHaveLength(0)
    expect(built.db.shareByTask(id)).toBeUndefined()

    for (const target of [dir, artifact, delivered, path.join(built.config.dataDir, 'events', `${id}.jsonl`)]) {
      await expect(stat(target)).rejects.toThrow()
    }
    const map = JSON.parse(await readFile(built.config.previewMapPath, 'utf8')) as Record<string, unknown>
    expect(map[id]).toBeUndefined()
  })

  it('keeps a private attachment copy for schedules made from the task', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const { id, ownerId } = await seed(built, alice)

    const scheduled = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie: alice },
      payload: { sourceTaskId: id, prompt: '每周更新摘要', cron: '0 9 * * 1', timezone: 'Asia/Shanghai' },
    })
    expect(scheduled.statusCode, scheduled.body).toBe(201)
    const scheduleId = scheduled.json().schedule.id as string
    const snapshot = path.join(built.config.storageRoot, '.meta', 'schedules', ownerId, scheduleId, 'uploads', 'contract.txt')
    expect(await readFile(snapshot, 'utf8')).toBe('合同正文')

    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${id}`, headers: { cookie: alice } })).statusCode).toBe(200)
    const row = built.db.schedule(scheduleId)!
    expect(row.source_task_id).toBeNull()
    expect(JSON.parse(row.attachments)).toEqual(['uploads/contract.txt'])

    const run = await built.scheduler.runNow(row)
    await waitFor(async () => built.db.task(run.taskId)?.status === 'done')
    const fresh = built.db.task(run.taskId)!
    console.log('DEBUG', await built.tasks.deps.log.history(run.taskId, 0))
    console.log('DEBUGDIR', fresh.user_id, fresh.id)
    expect(JSON.parse(built.db.messages(fresh.id)[0]!.attachments)).toEqual(['uploads/contract.txt'])
    expect(await readFile(path.join(built.tasks.deps.paths.task(fresh.user_id, fresh.id), 'uploads', 'contract.txt'), 'utf8')).toBe('合同正文')
  })

  it('skips an outside-link snapshot when a schedule inherits attachments', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    state.delay = 20
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: '整理附件', attachments: ['uploads/leak.txt'] },
    })
    const sourceId = created.json().task.id as string
    const ownerId = built.db.task(sourceId)!.user_id
    const dir = built.tasks.deps.paths.task(ownerId, sourceId)
    await mkdir(path.join(dir, 'uploads'), { recursive: true })
    const outside = path.join(built.config.dataDir, 'canary-schedule.txt')
    await mkdir(path.dirname(outside), { recursive: true })
    await writeFile(outside, 'CANARY-SCHEDULE\n')
    await symlink(outside, path.join(dir, 'uploads', 'leak.txt'))

    const scheduled = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie: alice },
      payload: { sourceTaskId: sourceId, prompt: '整理附件', cron: '0 9 * * 1', timezone: 'Asia/Shanghai' },
    })
    expect(scheduled.statusCode, scheduled.body).toBe(201)
    const scheduleId = scheduled.json().schedule.id as string
    const snapshot = path.join(built.config.storageRoot, 'users', ownerId, 'home', '.schedules', scheduleId, 'uploads', 'leak.txt')
    await mkdir(path.dirname(snapshot), { recursive: true })
    await rm(snapshot, { force: true })
    await symlink(outside, snapshot)

    const run = await built.scheduler.runNow(built.db.schedule(scheduleId)!)
    await waitFor(async () => built.db.task(run.taskId)?.status === 'done')
    const fresh = built.db.task(run.taskId)!
    await expect(stat(path.join(built.tasks.deps.paths.task(fresh.user_id, fresh.id), 'uploads', 'leak.txt'))).rejects.toThrow()
    const log = await built.tasks.deps.log.history(run.taskId, 0)
    expect(log.some((event) => event.kind === 'log' && event.payload.message.includes('跳过'))).toBe(true)
  })
})

describe('export', () => {
  it('skips attachments whose task directory is already gone', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'gone' } })
    const id = created.json().task.id as string
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/files/mkdir`, headers: { cookie: alice }, payload: { path: 'uploads' } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie: alice }, payload: { text: 'x', attachments: ['uploads/missing.txt'] } })
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    const exported = await built.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: alice } })
    expect(exported.statusCode, exported.body.slice(0, 200)).toBe(200)
    expect(exported.rawPayload.subarray(0, 2).toString()).toBe('PK')
  })

  it('requires a session', async () => {
    const { built } = await harness()
    expect((await built.app.inject({ method: 'GET', url: '/api/export' })).statusCode).toBe(401)
  })

  it('zips only the caller’s own tasks, with conversation, attachments and deliverables', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const project = await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice }, payload: { name: '合同' } })
    const projectId = project.json().project.id as string
    await built.app.inject({ method: 'POST', url: `/api/projects/${projectId}/members`, headers: { cookie: alice }, payload: { username: 'bob', access: 'edit' } })

    const mine = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'ALICE-PROMPT 摘要合同', attachments: ['uploads/合同.txt'], projectId },
    })
    const myId = mine.json().task.id as string
    const myDir = built.tasks.deps.paths.task(built.db.userByUsername('alice')!.id, myId)
    await mkdir(path.join(myDir, 'uploads'), { recursive: true })
    await writeFile(path.join(myDir, 'uploads', '合同.txt'), '甲方乙方')
    await writeFile(path.join(myDir, 'summary.md'), '# 我的摘要')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${myId}/deliverables`, headers: { cookie: alice }, payload: { paths: ['summary.md'] } })

    const theirs = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: bob },
      payload: { prompt: 'BOB-TASK 别人的任务', projectId },
    })
    await waitFor(async () => built.db.task(myId)?.status === 'done' && built.db.task(theirs.json().task.id)?.status === 'done')

    const exported = await built.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: alice } })
    expect(exported.statusCode).toBe(200)
    expect(exported.headers['content-type']).toBe('application/zip')
    expect(exported.headers['content-disposition']).toMatch(/atelier-export-alice-.*\.zip/)
    const body = exported.rawPayload
    expect(body.includes('合同.txt')).toBe(true)
    expect(body.includes('summary.md')).toBe(true)
    expect(body.includes('task.md')).toBe(true)
    expect(body.includes('ALICE-PROMPT') || body.includes('ALICE-PROMPT 摘要合同')).toBe(true)
    expect(body.includes('BOB-TASK')).toBe(false)

    const bobs = await built.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: bob } })
    expect(bobs.statusCode).toBe(200)
    expect(bobs.rawPayload.includes('BOB-TASK')).toBe(true)
    expect(bobs.rawPayload.includes('ALICE-PROMPT')).toBe(false)
  })

  it('exports an inside-link attachment and leaves an outside link out', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    state.delay = 20
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: '导出附件', attachments: ['uploads/inside.txt', 'uploads/leak.txt'] },
    })
    const id = created.json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    await mkdir(path.join(dir, 'uploads'), { recursive: true })
    const outside = path.join(built.config.dataDir, 'canary-export.txt')
    await mkdir(path.dirname(outside), { recursive: true })
    await writeFile(outside, 'CANARY-EXPORT\n')
    await writeFile(path.join(dir, 'real.txt'), 'INSIDE-EXPORT\n')
    await symlink(outside, path.join(dir, 'uploads', 'leak.txt'))
    await symlink(path.join(dir, 'real.txt'), path.join(dir, 'uploads', 'inside.txt'))
    await waitFor(async () => built.db.task(id)?.status === 'done', 10_000)

    const exported = await built.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: alice } })
    expect(exported.statusCode).toBe(200)
    const file = path.join(built.config.dataDir, 'export.zip')
    await writeFile(file, exported.rawPayload)
    const names = await zipNames(file)
    expect(names.some((name) => name.endsWith('/attachments/inside.txt'))).toBe(true)
    expect(names.some((name) => name.endsWith('/attachments/leak.txt'))).toBe(false)
    const entry = names.find((name) => name.endsWith('/attachments/inside.txt'))!
    expect(await zipText(file, entry)).toBe('INSIDE-EXPORT\n')
  })
})

describe('staged attachment ingest', () => {
  it('only accepts own staging files that really stay inside it', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: alice } })
    const userId = me.json().user.id as string
    const other = await createUser(built, admin, 'bob')
    const otherId = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: other } })).json().user.id as string

    const stage = path.join(built.config.storageRoot, 'staging', userId, 'tok')
    await mkdir(stage, { recursive: true })
    await writeFile(path.join(stage, 'note.txt'), 'STAGED\n')
    const outside = path.join(built.config.dataDir, 'canary-ingest.txt')
    await writeFile(outside, 'HOST\n')
    await symlink(outside, path.join(stage, 'link.txt'))

    const valid = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: '带附件', attachments: [`staging/${userId}/tok/note.txt`] },
    })
    expect(valid.statusCode, valid.body).toBe(201)
    const id = valid.json().task.id as string
    const dir = built.tasks.deps.paths.task(userId, id)
    expect(await readFile(path.join(dir, 'uploads', 'note.txt'), 'utf8')).toBe('STAGED\n')

    const rejected: [string, string][] = [
      ['traversal', `staging/../../${path.relative(path.join(built.config.storageRoot, 'staging', '..', '..'), '/etc/hostname')}`],
      ['absolute', '/etc/hostname'],
      ['other user', `staging/${otherId}/tok/note.txt`],
      ['symlink outside', `staging/${userId}/tok/link.txt`],
    ]
    for (const [label, entry] of rejected) {
      const response = await built.app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: { cookie: alice },
        payload: { prompt: `拒收 ${label}`, attachments: [entry] },
      })
      expect(response.statusCode, `${label}: ${response.body}`).toBe(400)
      expect(response.json().error.code, label).toBe('path_outside')
    }
  })
})

describe('metadata outside the sandbox tree', () => {
  it('restores and purges a forged trash entry with .. paths', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'trash' } })
    const id = created.json().task.id as string
    const owner = built.db.task(id)!.user_id
    const dir = built.tasks.deps.paths.task(owner, id)
    const meta = path.join(built.config.storageRoot, '.meta', 'trash', owner, id)
    await mkdir(meta, { recursive: true })
    const canary = path.join(built.config.dataDir, 'canary-trash.txt')
    await writeFile(canary, 'HOST-TRASH\n')
    // Stash lives outside the task tree; the index names it via ..
    const stash = path.join(meta, '1699999999999-forged-stash-forged.txt')
    await writeFile(stash, 'HOST-TRASH\n')
    const relStash = path.relative(meta, stash)
    const relTarget = path.relative(dir, canary)
    await writeFile(path.join(meta, '.index.jsonl'), `${JSON.stringify({ id: '1699999999999-forged', name: 'stash-forged.txt', path: relStash, deletedAt: new Date(0).toISOString() })}\n`)

    const restored = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/trash/restore`, headers: { cookie: alice }, payload: { id: '1699999999999-forged' } })
    expect(restored.statusCode, restored.body).toBe(200)
    expect(await readFile(canary, 'utf8')).toBe('HOST-TRASH\n')

    // purge: a second forged entry whose stash is an external directory
    const doomed = path.join(meta, '1699999999999-doomed-doomed-dir')
    await mkdir(doomed, { recursive: true })
    const relDoomed = path.relative(meta, doomed)
    await writeFile(path.join(meta, '.index.jsonl'), `${JSON.stringify({ id: '1699999999999-doomed', name: 'doomed-dir', path: relDoomed, deletedAt: new Date(0).toISOString() })}\n`)
    const adminPurge = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/trash/purge`, headers: { cookie: alice }, payload: {} }).catch(() => null)
    void adminPurge
    const purge = await built.app.inject({ method: 'POST', url: '/api/admin/trash/purge', headers: { cookie: admin }, payload: { taskId: id } })
    expect(purge.statusCode, purge.body).toBe(200)
    expect(await lstat(doomed).catch(() => null)).toBeNull()
  })

  it('does not overwrite a host file through a scheduled snapshot symlink', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'sched', attachments: ['uploads/x.txt'] } })
    const id = created.json().task.id as string
    const owner = built.db.task(id)!.user_id
    const dir = built.tasks.deps.paths.task(owner, id)
    await mkdir(path.join(dir, 'uploads'), { recursive: true })
    await writeFile(path.join(dir, 'uploads', 'x.txt'), 'NEW-CONTENT\n')
    const schedule = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie: alice },
      payload: { sourceTaskId: id, prompt: '每周跑', cron: '0 9 * * 1', timezone: 'Asia/Shanghai' },
    })
    expect(schedule.statusCode, schedule.body).toBe(201)
    const sid = schedule.json().schedule.id as string
    const snapshot = path.join(built.config.storageRoot, '.meta', 'schedules', owner, sid, 'uploads')
    const outside = path.join(built.config.dataDir, 'canary-schedule')
    await mkdir(outside, { recursive: true })
    await writeFile(path.join(outside, 'x.txt'), 'HOST-OLD\n')
    await rm(snapshot, { recursive: true, force: true })
    await symlink(outside, snapshot)
    const removed = await built.app.inject({ method: 'DELETE', url: `/api/tasks/${id}`, headers: { cookie: alice } })
    expect(removed.statusCode, removed.body).toBe(200)
    // The link target is not the documented path, so the snapshot copy is
    // skipped instead of writing into whatever the link points at.
    expect(await readFile(path.join(outside, 'x.txt'), 'utf8')).toBe('HOST-OLD\n')
  })

  it('does not restore a host directory through a version symlink', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'versions' } })
    const id = created.json().task.id as string
    const owner = built.db.task(id)!.user_id
    const dir = built.tasks.deps.paths.task(owner, id)
    const external = path.join(built.config.dataDir, 'version-outside')
    await mkdir(external, { recursive: true })
    await writeFile(path.join(external, 'secret.txt'), 'HOST-VERSION\n')
    const versions = path.join(built.config.storageRoot, '.meta', 'versions', owner, id)
    await mkdir(path.join(versions, '.meta'), { recursive: true })
    await writeFile(path.join(versions, '.meta', '9.json'), JSON.stringify({ n: 9, createdAt: new Date().toISOString(), reason: 'forged', reflink: true, bytes: 1 }))
    await symlink(external, path.join(versions, '9'))
    const restored = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/versions/9/restore`, headers: { cookie: alice }, payload: {} })
    expect(restored.statusCode, restored.body).toBe(404)
    expect(await lstat(path.join(dir, 'secret.txt')).catch(() => null)).toBeNull()
  })
})

describe('inherit hardening', () => {
  it('normalizes attachment entries to uploads/<name>', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice },
      payload: { prompt: 'x', attachments: ['uploads/../uploads/./leak.txt'] },
    })
    expect(created.statusCode, created.body).toBe(201)
    const id = created.json().task.id as string
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie: alice } })
    const user = (detail.json().messages as { role: string; attachments?: string[] }[]).find((m) => m.role === 'user')
    expect(user?.attachments).toEqual(['uploads/leak.txt'])
  })

  it('skips a source upload that is a symlink outside the task', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'x', attachments: ['uploads/leak.txt'] } })
    const id = created.json().task.id as string
    const owner = built.db.task(id)!.user_id
    const dir = built.tasks.deps.paths.task(owner, id)
    await mkdir(path.join(dir, 'uploads'), { recursive: true })
    const host = path.join(built.config.dataDir, 'host-secret.txt')
    await writeFile(host, 'HOST\n')
    await symlink(host, path.join(dir, 'uploads', 'leak.txt'))
    const retried = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/retry`, headers: { cookie: alice } })
    expect(retried.statusCode, retried.body).toBe(201)
    const fresh = retried.json().task.id as string
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${fresh}`, headers: { cookie: alice } })
    const user = (detail.json().messages as { role: string; attachments?: string[] }[]).find((m) => m.role === 'user')
    expect(user?.attachments ?? []).toEqual([])
  })
})

describe('trash restore through linked parents', () => {
  it('does not write into a host dir through a linked parent', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'trash-link' } })
    const id = created.json().task.id as string
    const owner = built.db.task(id)!.user_id
    const dir = built.tasks.deps.paths.task(owner, id)
    await mkdir(path.join(dir, 'notes'), { recursive: true })
    await writeFile(path.join(dir, 'notes', 'a.txt'), 'A')
    const trashed = await built.app.inject({ method: 'DELETE', url: `/api/tasks/${id}/files?path=notes/a.txt`, headers: { cookie: alice } })
    expect(trashed.statusCode, trashed.body).toBe(200)
    const trashedId = trashed.json().trashed.id as string
    // Parent is swapped for a link to the host data dir (no race needed).
    await rm(path.join(dir, 'notes'), { recursive: true, force: true })
    await symlink(built.config.dataDir, path.join(dir, 'notes'))
    const restored = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/trash/restore`, headers: { cookie: alice }, payload: { id: trashedId } })
    expect(restored.statusCode, restored.body).toBe(400)
    expect(await readFile(path.join(built.config.dataDir, 'a.txt'), 'utf8').catch(() => null)).toBeNull()
  })
})

describe('file writes through linked parents', () => {
  it('rejects writing into a host dir through a linked parent', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'write-link' } })
    const id = created.json().task.id as string
    const owner = built.db.task(id)!.user_id
    const dir = built.tasks.deps.paths.task(owner, id)
    const made = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/files/mkdir`, headers: { cookie: alice }, payload: { path: 'notes' } })
    expect(made.statusCode, made.body).toBe(201)
    const seeded = await built.app.inject({ method: 'PUT', url: `/api/tasks/${id}/files/content?path=notes/x.txt`, headers: { cookie: alice, 'content-type': 'text/plain' }, payload: 'X' })
    expect(seeded.statusCode, seeded.body).toBe(200)
    await rm(path.join(dir, 'notes'), { recursive: true, force: true })
    await symlink(built.config.dataDir, path.join(dir, 'notes'))
    const written = await built.app.inject({ method: 'PUT', url: `/api/tasks/${id}/files/content?path=notes/x.txt`, headers: { cookie: alice, 'content-type': 'text/plain' }, payload: 'X' })
    expect(written.statusCode, written.body).toBe(400)
    expect(await readFile(path.join(built.config.dataDir, 'x.txt'), 'utf8').catch(() => null)).toBeNull()
    const renamed = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/files/rename`, headers: { cookie: alice }, payload: { from: 'notes/x.txt', to: 'notes/y.txt' } })
    expect(renamed.statusCode, renamed.body).toBe(400)
    const deleted = await built.app.inject({ method: 'DELETE', url: `/api/tasks/${id}/files?path=notes/x.txt`, headers: { cookie: alice } })
    expect(deleted.statusCode, deleted.body).toBe(400)
    expect((await stat(built.config.dataDir)).isDirectory()).toBe(true)
  })
})

describe('text preview', () => {
  it('returns inline text up to 2 MiB instead of cutting at 512K', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'big-text' } })
    const id = created.json().task.id as string
    const body = 'x'.repeat(600 * 1024)
    const written = await built.app.inject({ method: 'PUT', url: `/api/tasks/${id}/files/content?path=big.txt`, headers: { cookie: alice, 'content-type': 'text/plain' }, payload: body })
    expect(written.statusCode, written.body).toBe(200)
    const shown = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}/files/content?path=big.txt`, headers: { cookie: alice } })
    expect(shown.statusCode, shown.body.slice(0, 200)).toBe(200)
    expect(shown.json().text.length).toBe(body.length)
    expect(shown.json().truncated).toBe(false)
  })
})

describe('content handles', () => {
  it('closes handles on inline, binary and office-shaped answers', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'fd' } })
    const id = created.json().task.id as string
    await built.app.inject({ method: 'PUT', url: `/api/tasks/${id}/files/content?path=a.txt`, headers: { cookie: alice, 'content-type': 'text/plain' }, payload: 'A' })
    await built.app.inject({ method: 'PUT', url: `/api/tasks/${id}/files/content?path=b.bin`, headers: { cookie: alice, 'content-type': 'application/octet-stream' }, payload: Buffer.from([0, 1, 2]) })
    const fds = async (): Promise<number> => (await readdir('/proc/self/fd')).length
    const before = await fds()
    for (let n = 0; n < 20; n += 1) {
      await built.app.inject({ method: 'GET', url: `/api/tasks/${id}/files/content?path=a.txt`, headers: { cookie: alice } })
      await built.app.inject({ method: 'GET', url: `/api/tasks/${id}/files/content?path=b.bin`, headers: { cookie: alice } })
    }
    expect(await fds()).toBeLessThanOrEqual(before + 4)
  })
})

describe('follow-up attachments', () => {
  it('rejects an attachment outside uploads/ and keeps legal names', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'msg' } })
    const id = created.json().task.id as string
    const rejected = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie: alice }, payload: { text: 'look', attachments: ['uploads/notes/../报告..终版.pdf', '/etc/passwd', 'uploads/ok.txt'] } })
    expect(rejected.statusCode, rejected.body).toBe(400)
    expect(rejected.json().error.code).toBe('path_outside')
    expect(built.db.messages(id)).toHaveLength(1)
    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie: alice }, payload: { text: 'look', attachments: ['uploads/notes/../报告..终版.pdf', 'uploads/ok.txt'] } })
    expect(sent.statusCode, sent.body).toBe(202)
    expect(JSON.parse(built.db.messages(id).at(-1)!.attachments)).toEqual(['uploads/报告..终版.pdf', 'uploads/ok.txt'])
  })
})

describe('attachment validation', () => {
  it('does not leave a queued task when an attachment path is rejected', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'bad file', attachments: ['staging/someone/file.pdf'] } })
    expect(created.statusCode, created.body).toBe(400)
    const listed = await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie: alice } })
    expect(listed.json().tasks).toHaveLength(0)
    expect(built.db.queuedTasks()).toHaveLength(0)
  })
})

describe('export', () => {
  it('skips attachments whose task directory is already gone', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'gone' } })
    const id = created.json().task.id as string
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/files/mkdir`, headers: { cookie: alice }, payload: { path: 'uploads' } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie: alice }, payload: { text: 'x', attachments: ['uploads/missing.txt'] } })
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
    const exported = await built.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: alice } })
    expect(exported.statusCode, exported.body.slice(0, 200)).toBe(200)
    expect(exported.rawPayload.subarray(0, 2).toString()).toBe('PK')
  })

  it('exports only uploads/ attachments from historical rows', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'old' } })
    const id = created.json().task.id as string
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    await mkdir(path.join(dir, 'uploads'), { recursive: true })
    await writeFile(path.join(dir, 'uploads', 'ok.txt'), 'ok')
    await writeFile(path.join(dir, 'work.pdf'), 'work')
    built.db.createRound('old-round', id)
    built.db.addMessage({ id: 'old-message', taskId: id, role: 'user', text: 'old', attachments: ['staging/../work.pdf', 'uploads/ok.txt'], roundId: 'old-round', senderId: built.db.task(id)!.user_id, seq: 2 })
    const exported = await built.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: alice } })
    expect(exported.statusCode, exported.body.slice(0, 200)).toBe(200)
    expect(exported.rawPayload.includes(Buffer.from('attachments/ok.txt'))).toBe(true)
    expect(exported.rawPayload.includes(Buffer.from('attachments/work.pdf'))).toBe(false)
  })

  it('packs many attachments and closes their handles', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'export' } })
    const id = created.json().task.id as string
    const made = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/files/mkdir`, headers: { cookie: alice }, payload: { path: 'uploads' } })
    expect(made.statusCode, made.body).toBe(201)
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    const files: string[] = []
    for (let n = 0; n < 250; n += 1) {
      await writeFile(path.join(dir, 'uploads', `f${n}.txt`), String(n))
      files.push(`uploads/f${n}.txt`)
    }
    for (let n = 0; n < files.length; n += 10) {
      const messaged = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie: alice }, payload: { text: 'files', attachments: files.slice(n, n + 10) } })
      expect(messaged.statusCode, messaged.body).toBe(202)
    }
    const exported = await built.app.inject({ method: 'GET', url: '/api/export', headers: { cookie: alice } })
    expect(exported.statusCode, exported.body.slice(0, 200)).toBe(200)
    expect(exported.headers['content-type']).toContain('application/zip')
    expect(exported.rawPayload.includes(Buffer.from('f249.txt'))).toBe(true)
  })
})

describe('public size cap', () => {
  it('refuses to archive a public/ tree over 32 MiB', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'big public' } })
    const id = created.json().task.id as string
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/files/mkdir`, headers: { cookie: alice }, payload: { path: 'public' } })
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    await writeFile(path.join(dir, 'public', 'big.bin'), Buffer.alloc(33 * 1024 * 1024))
    const published = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/preview`, headers: { cookie: alice }, payload: { file: 'big.bin' } })
    expect(published.statusCode, published.body).toBe(413)
  })
})

describe('task removal metadata', () => {
  it('deletes trash and version copies with the task', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'cleanup' } })
    const id = created.json().task.id as string
    await built.app.inject({ method: 'PUT', url: `/api/tasks/${id}/files/content?path=a.txt`, headers: { cookie: alice, 'content-type': 'text/plain' }, payload: 'A' })
    await built.app.inject({ method: 'DELETE', url: `/api/tasks/${id}/files?path=a.txt`, headers: { cookie: alice } })
    const owner = built.db.task(id)!.user_id
    const trash = built.tasks.deps.paths.root + '/.meta/trash/' + owner + '/' + id
    expect(await stat(trash).catch(() => null)).not.toBeNull()
    const removed = await built.app.inject({ method: 'DELETE', url: `/api/tasks/${id}`, headers: { cookie: alice } })
    expect(removed.statusCode, removed.body).toBe(200)
    expect(await stat(trash).catch(() => null)).toBeNull()
  })
})

describe('user agent', () => {
  it('gives each user one agent and one main chat', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const first = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })
    expect(first.statusCode).toBe(200)
    const agent = first.json().agent
    expect(agent.name).toBe('噜噜')
    expect(agent.mainChatId).toBeTruthy()
    const second = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })
    expect(second.json().agent.mainChatId).toBe(agent.mainChatId)
    expect(built.db.raw.prepare('SELECT COUNT(*) AS n FROM agents WHERE user_id = ?').get(built.db.userByUsername('alice')!.id)).toEqual({ n: 1 })
  })

  it('shows the platform name for legacy users still called 小助手', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    built.db.raw.prepare('UPDATE agents SET name = ? WHERE user_id = ?').run('小助手', built.db.userByUsername('alice')!.id)
    const view = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json()
    expect(view.agent.name).toBe('噜噜')
  })

  it('starts a round per user message and keeps process and bubbles apart', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const main = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent.mainChatId
    state.mode = 'plain'
    state.reply = '第一轮答复'
    const first = await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text: '第一句' } })
    expect(first.statusCode).toBe(202)
    await waitFor(async () => built.db.rounds(main).length === 1)
    const firstRound = built.db.rounds(main)[0]!
    await waitFor(async () => built.db.round(firstRound.id)?.status === 'done')
    state.reply = '第二轮答复'
    const second = await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text: '第二句' } })
    expect(second.statusCode).toBe(202)
    await waitFor(async () => built.db.rounds(main).length === 2)
    const secondRound = built.db.rounds(main)[0]!
    await waitFor(async () => built.db.round(secondRound.id)?.status === 'done')
    const history = (await built.app.inject({ method: 'GET', url: `/api/tasks/${main}/history`, headers: { cookie: alice } })).json().rounds as { round: { id: string }; bubbles: { roundId: string; text: string }[] }[]
    expect(history).toHaveLength(2)
    for (const entry of history) for (const bubble of entry.bubbles) expect(bubble.roundId).toBe(entry.round.id)
    expect(history.flatMap((entry) => entry.bubbles.map((bubble) => bubble.text)).sort()).toEqual(['第一轮答复', '第二轮答复'])
    state.mode = 'finish'
    state.reply = ''
  })

  it('switches the active pet without touching chats or memories, and refuses another user pet', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const aliceId = built.db.userByUsername('alice')!.id
    const bobId = built.db.userByUsername('bob')!.id
    const now = Date.now()
    for (const id of ['cat', 'fox', 'bobs']) {
      built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, content_hash, manifest, clips, created_at) VALUES (?, 'character', 'platform', 'platform', ?, 'x', '{}', '[]', ?)").run(id, now, now)
      built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, created_at) VALUES (?, ?, ?, ?, 'default', ?)").run(`p-${id}`, id === 'bobs' ? bobId : aliceId, id, `宠物${id}`, now)
    }
    const view = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent
    await built.app.inject({ method: 'POST', url: `/api/tasks/${view.mainChatId}/messages`, headers: { cookie: alice }, payload: { text: '记住我喜欢蓝色' } })
    built.db.addMemory({ id: crypto.randomUUID(), userId: aliceId, text: '喜欢蓝色' })
    const switched = await built.app.inject({ method: 'PATCH', url: '/api/agent', headers: { cookie: alice }, payload: { activePetId: 'p-fox' } })
    expect(switched.statusCode).toBe(200)
    expect(switched.json().agent.activePetId).toBe('p-fox')
    expect((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent.mainChatId).toBe(view.mainChatId)
    expect(built.db.memories(aliceId).map((row) => row.text)).toContain('喜欢蓝色')
    const foreign = await built.app.inject({ method: 'PATCH', url: '/api/agent', headers: { cookie: alice }, payload: { activePetId: 'p-bobs' } })
    expect(foreign.statusCode).toBe(404)
  })

  it('does not delete the last pet and deletes a side chat', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const now = Date.now()
    built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, content_hash, manifest, clips, created_at) VALUES ('cat', 'character', 'platform', 'platform', ?, 'x', '{}', '[]', ?)").run(now, now)
    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, created_at) VALUES ('p-one', ?, 'cat', '唯一', 'default', ?)").run(aliceId, now)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })
    expect((await built.app.inject({ method: 'DELETE', url: '/api/agent/pets/p-one', headers: { cookie: alice } })).statusCode).toBe(409)
    const chat = (await built.app.inject({ method: 'POST', url: '/api/agent/chats', headers: { cookie: alice } })).json().chat
    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${chat.id}`, headers: { cookie: alice } })).statusCode).toBe(200)
    const main = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent.mainChatId
    expect((await built.app.inject({ method: 'DELETE', url: `/api/tasks/${main}`, headers: { cookie: alice } })).statusCode).toBe(409)
  })
})


  it('deletes the agent, chats and notes, then rebuilds one', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const view = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent
    built.db.addMemory({ id: crypto.randomUUID(), userId: aliceId, text: '要删的笔记', scope: 'agent' })
    expect((await built.app.inject({ method: 'DELETE', url: '/api/agent', headers: { cookie: alice } })).statusCode).toBe(200)
    expect(built.db.memories(aliceId)).toHaveLength(0)
    const fresh = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent
    expect(fresh.mainChatId).not.toBe(view.mainChatId)
  })

  it('debounces a state flip so token noise cannot jerk the clip', async () => {
    {
      const { built, admin } = await harness()
      const alice = await createUser(built, admin, 'alice')
      const aliceId = built.db.userByUsername('alice')!.id
      const main = built.db.ensureMainTask(aliceId)
      const roundId = crypto.randomUUID()
      built.db.createRound(roundId, main.id)
      built.db.setTaskStatus(main.id, 'running')
      const seen: string[] = []
      const seenRounds: (string | undefined)[] = []
      const append = built.log.append.bind(built.log)
      built.log.append = async (taskId: string, kind: string, payload: unknown) => {
        if (kind === 'agent.state') {
          seen.push((payload as { state: string }).state + ':' + String(Date.now() % 100000))
          seenRounds.push((payload as { roundId?: string }).roundId)
        }
        return append(taskId, kind as never, payload as never)
      }
      await built.agentState.note(main.id, aliceId, 'task.status', { taskId: main.id, status: 'running' })
      await built.agentState.note(main.id, aliceId, 'task.token', { taskId: main.id, messageId: 'm', text: '一' })
      built.db.setTaskStatus(main.id, 'done')
      expect(built.db.task(main.id)?.status).toBe('done')
      await built.agentState.note(main.id, aliceId, 'task.status', { taskId: main.id, status: 'done' })
      expect(built.db.raw.prepare("SELECT id,status,kind FROM tasks WHERE user_id = ? AND deleted_at IS NULL AND status IN ('queued','running','waiting_user')").all(aliceId)).toEqual([])
      await built.agentState.refresh(aliceId, main.id)
      await new Promise((resolve) => setTimeout(resolve, 1_700))
      expect(seen.map((entry) => entry.split(':')[0])).toEqual(['idle'])
      expect(seenRounds[0]).toBe(roundId)
    }
  })

describe('round categories and activity', () => {
  const historyOf = async (built: BuiltApp, cookie: string, taskId: string) =>
    (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history`, headers: { cookie } })).json() as { rounds: { round: { summary: { category?: string } | null } }[] }

  it('stores a failure category on the finished round', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const main = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent.mainChatId
    state.mode = 'throw'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text: '失败一次' } })
    await waitFor(async () => (await historyOf(built, alice, main)).rounds.length > 0 && (await historyOf(built, alice, main)).rounds[0]!.round.summary !== null)
    expect((await historyOf(built, alice, main)).rounds[0]!.round.summary?.category).toBe('upstream_error')
    state.mode = 'finish'
  })

  it('marks a stopped round as stopped_by_user', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const main = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent.mainChatId
    state.mode = 'plain'
    state.delay = 2_000
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text: '慢一点' } })
    await waitFor(async () => built.db.task(main)?.status === 'running')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/stop`, headers: { cookie: alice } })
    await waitFor(async () => (await historyOf(built, alice, main)).rounds[0]?.round.summary !== null)
    expect((await historyOf(built, alice, main)).rounds[0]!.round.summary?.category).toBe('stopped_by_user')
    await waitFor(async () => built.db.task(main)?.status !== 'running')
    state.delay = 20
    state.mode = 'finish'
    state.gate = null
  })

  it('reports activity without raw arguments or tokens', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const main = built.db.ensureMainTask(aliceId)
    const roundId = crypto.randomUUID()
    built.db.createRound(roundId, main.id, aliceId)
    built.steps.note(main.id, roundId, aliceId, 'tool.call', { taskId: main.id, roundId, callId: 'c1', name: 'web_fetch', args: { url: 'https://example.com/secret?token=abc', apiKey: 'sk-secret' } })
    built.steps.note(main.id, roundId, aliceId, 'tool.result', { taskId: main.id, roundId, callId: 'c1', ok: true, result: { url: 'https://example.com/secret?token=abc', title: '页' } })
    const first = crypto.randomUUID()
    const second = crypto.randomUUID()
    built.db.createTask({ id: first, userId: aliceId, kind: 'task', parentId: main.id, depth: 1, batchId: roundId, title: '一', prompt: '一', status: 'running' })
    built.db.createTask({ id: second, userId: aliceId, kind: 'task', parentId: main.id, depth: 1, batchId: roundId, title: '二', prompt: '二', status: 'done' })
    built.db.setTaskStatus(main.id, 'running')
    built.db.saveUsageRules(aliceId, '全部: 10点/天 暂停')
    const activity = (await built.app.inject({ method: 'GET', url: '/api/agent/activity', headers: { cookie: alice } })).json()
    expect(activity.roundId).toBe(roundId)
    expect(activity.batch).toEqual({ total: 2, done: 1, working: 1, waiting: 0 })
    // A task that asked and waits is neither done nor being worked on.
    built.db.setTaskStatus(first, 'waiting_user')
    const asked = (await built.app.inject({ method: 'GET', url: '/api/agent/activity', headers: { cookie: alice } })).json()
    expect(asked.batch).toEqual({ total: 2, done: 1, working: 0, waiting: 1 })
    built.db.setTaskStatus(first, 'running')
    expect(activity.quota).toMatchObject({ rule: '全部', limit: 10, used: 0, paused: false })
    expect(activity.steps[0]).toMatchObject({ kind: 'browse', target: { kind: 'domain', value: 'example.com' } })
    expect(JSON.stringify(activity)).not.toContain('sk-secret')
    expect(JSON.stringify(activity)).not.toContain('token=abc')
  })
})
  it('reports a finished task card to its parent only once', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const parent = built.db.ensureMainTask(aliceId)
    built.db.createTask({ id: 'child', userId: aliceId, kind: 'task', parentId: parent.id, title: '子任务', prompt: 'x', status: 'done' })
    const child = built.db.task('child')!
    await built.tasks.reportChild(child)
    await built.tasks.reportChild(child)
    const notices = built.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'assistant'").get(parent.id)
    expect(notices).toEqual({ n: 1 })
  })

  it('puts a child report on the round it created, not on the turn running meanwhile', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const parent = built.db.ensureMainTask(aliceId)
    const running = crypto.randomUUID()
    built.db.createRound(running, parent.id, aliceId)
    built.db.createTask({ id: 'child', userId: aliceId, kind: 'task', parentId: parent.id, title: '子任务', prompt: 'x', status: 'done' })
    await built.tasks.reportChild(built.db.task('child')!)
    const reportRound = (built.db.raw.prepare("SELECT round_id AS id FROM messages WHERE task_id = ? AND role = 'assistant'").get(parent.id) as { id: string }).id
    const notices = (await built.log.history(parent.id, 0)).filter((event) => event.kind === 'task.notice')
    expect(notices).toHaveLength(1)
    expect((notices[0]!.payload as { roundId?: string }).roundId).toBe(reportRound)
    expect(reportRound).not.toBe(running)
  })

describe('context integration', () => {
  it('compresses a real turn before sending and keeps the earliest agreement', async () => {
    const sections = ['1. 用户明确说过的约定和边界', '2. 话题和进展', '3. 文件、网页、临时会话的线索', '4. 称呼和说话方式', '5. 已推翻的旧结论', '6. 试过但失败的做法']
    const summarizer = async () => ({ text: sections.map((line) => `${line}\n最早约定：苹果`).join('\n'), inputTokens: 100, outputTokens: 20 })
    {
      const { built, admin } = await harness({ summarizer, config: { modelContextWindow: 15_000, modelMaxOutputTokens: 1_024 } })
      const alice = await createUser(built, admin, 'alice')
      const aliceId = built.db.userByUsername('alice')!.id
      const main = built.db.ensureMainTask(aliceId).id
      state.mode = 'plain'
      state.reply = '收到。'
      for (let index = 0; index < 80; index += 1) {
        const text = index === 0 ? `最早约定：苹果。${'内容'.repeat(600)}` : `${'内容'.repeat(600)}`
        await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text } })
        await waitFor(async () => ['done', 'failed'].includes(built.db.task(main)?.status ?? ''), 180_000)
      }
      expect(built.db.task(main)?.status).toBe('done')
      const summary = built.db.activeSummary(main)
      expect(summary?.text).toContain('最早约定：苹果')
      const usage = built.db.raw.prepare("SELECT COUNT(*) AS n FROM model_usage WHERE purpose = 'compact'").get()
      expect((usage as { n: number }).n).toBeGreaterThan(0)
      state.mode = 'finish'
      state.reply = ''
    }
  }, 480_000)
})

  it('writes only a follow row when the first step reports no usage', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const main = built.db.ensureMainTask(aliceId).id
    state.mode = 'plain'
    state.shard = 'follow-only'
    try {
      await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text: '你好' } })
      await waitFor(async () => ['done', 'failed'].includes(built.db.task(main)?.status ?? ''), 30_000)
      const rows = built.db.raw.prepare("SELECT usage_phase, input_tokens FROM model_usage WHERE task_id = ?").all(main) as { usage_phase: string; input_tokens: number }[]
      expect(rows.map((row) => row.usage_phase)).toEqual(['follow'])
      expect(rows[0]?.input_tokens).toBe(7)
    } finally {
      state.shard = ''
    }
  })

  it('serves cache hit rates to admins only', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'cache-alice')
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/cache' })).statusCode).toBe(401)
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/cache', headers: { cookie: alice } })).statusCode).toBe(403)
    const ok = await built.app.inject({ method: 'GET', url: '/api/admin/cache', headers: { cookie: admin } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toHaveProperty('first.hit')
  })

  it('stops the round on compression failure and keeps every original', async () => {
    const summarizer = async () => {
      return { text: '没有分段', inputTokens: 10, outputTokens: 1 }
    }
    {
      const { built, admin } = await harness({ summarizer, config: { modelContextWindow: 16_384, modelMaxOutputTokens: 1_024 } })
      const alice = await createUser(built, admin, 'alice')
      const aliceId = built.db.userByUsername('alice')!.id
      const main = built.db.ensureMainTask(aliceId).id
      state.mode = 'plain'
      state.reply = '收到。'
      for (let index = 0; index < 45; index += 1) {
        await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text: '内容'.repeat(300) } })
        await waitFor(async () => ['done', 'failed'].includes(built.db.task(main)?.status ?? ''), 120_000)
        if (built.db.task(main)?.status === 'failed') break
      }
      const task = built.db.task(main)!
      expect(task.status).toBe('failed')
      expect(task.error_category).toBe('context_overflow')
      // History tools count toward the budget too, so it trips a little earlier; every original stays.
      expect(built.db.messages(main).filter((row) => row.role === 'user').length).toBeGreaterThanOrEqual(5)
      expect(built.db.activeSummary(main)).toBeUndefined()
      await waitFor(async () => built.db.rounds(main).some((round) => (round.summary ?? '').includes('context_overflow')), 3_000)
      expect(built.db.rounds(main).map((round) => round.summary).join(' ')).toContain('context_overflow')
      state.mode = 'finish'
      state.reply = ''
    }
  }, 300_000)

  it('invalidates summaries when a memory is deleted', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const main = built.db.ensureMainTask(aliceId)
    built.db.addMessage({ id: 'm', taskId: main.id, role: 'user', text: 'x', seq: 1 })
    built.db.saveSummary({ id: 's', taskId: main.id, userId: aliceId, text: 'x', from: 0, to: 1, dataVersion: built.db.dataVersion(aliceId) })
    const memory = built.db.addMemory({ id: crypto.randomUUID(), userId: aliceId, text: '喜欢蓝' })
    const before = built.db.dataVersion(aliceId)
    await built.app.inject({ method: 'DELETE', url: `/api/memories/${memory.id}`, headers: { cookie: alice } })
    expect(built.db.activeSummary(main.id)).toBeUndefined()
    expect(built.db.dataVersion(aliceId)).toBe(before + 1)
  })

describe('A47 ending results', () => {
  it('keeps one true result bubble and does not append the finish summary twice', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const main = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent.mainChatId
    state.mode = 'summaried'
    state.reply = '周六上午去动物园，先看熊猫馆。'
    state.summary = '已经按你说的做完了'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text: '查攻略' } })
    await waitFor(async () => ['done','failed'].includes(built.db.task(main)?.status ?? ''))
    await waitFor(async () => built.db.rounds(main).some((round) => round.status === 'done'), 3_000)
    const bubbles = built.db.rounds(main).flatMap((round) => built.db.bubbles(round.id)).filter((bubble) => bubble.type === 'text')
    expect(bubbles.map((bubble) => (bubble.text ?? '').trim())).toEqual(['周六上午去动物园，先看熊猫馆。'])
    state.mode = 'finish'; state.reply = ''; state.summary = ''
  })

  it('fails the round instead of inventing a done template when there is no result', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const main = (await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: alice } })).json().agent.mainChatId
    state.mode = 'plain'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie: alice }, payload: { text: '查攻略' } })
    await waitFor(async () => ['done', 'failed'].includes(built.db.task(main)?.status ?? ''))
    expect(built.db.task(main)?.status).toBe('failed')
    // The round settles after the status flip and an awaited snapshot.
    await waitFor(async () => built.db.rounds(main).every((round) => round.status !== 'running'))
    const failed = built.db.rounds(main).at(-1)
    expect(failed?.summary).toContain('upstream_error')
    expect(built.db.messages(main).map((row) => row.text).join(' ')).not.toContain('已经按你说的做完了')
    state.mode = 'finish'
  })

  it('accepts an attachment-only message in a side chat', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const side = (await built.app.inject({ method: 'POST', url: '/api/agent/chats', headers: { cookie: alice } })).json().chat.id as string
    await built.app.inject({ method: 'POST', url: `/api/tasks/${side}/files/mkdir`, headers: { cookie: alice }, payload: { path: 'uploads' } })
    await writeFile(path.join(built.tasks.deps.paths.task(aliceId, side), 'uploads', '账单.pdf'), '%PDF-1.4 test')
    state.mode = 'finish'; state.reply = '收到附件。'
    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${side}/messages`, headers: { cookie: alice }, payload: { text: '', attachments: ['uploads/账单.pdf'] } })
    expect(sent.statusCode, sent.body).toBe(202)
    expect(built.db.messages(side)).toHaveLength(1)
    expect(built.db.messages(side)[0]?.attachments).toContain('账单.pdf')
    await waitFor(async () => ['done','failed'].includes(built.db.task(side)?.status ?? ''))
    expect(built.db.bubbles(built.db.rounds(side)[0]!.id).some((bubble) => (bubble.text ?? '').includes('收到附件'))).toBe(true)
    state.reply = ''
  })
})

  it('keeps one page bubble when a page republishes in the same round', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const main = built.db.ensureMainTask(aliceId)
    const round = crypto.randomUUID()
    built.db.createRound(round, main.id)
    const payload = { taskId: main.id, pageId: 'p1', pageVersion: 1, title: '网页', url: '/pages/p1', path: 'public/index.html', expiresAt: 0 }
    await built.tasks.emit(main.id, 'preview.ready', payload)
    await built.tasks.emit(main.id, 'preview.ready', { ...payload, pageVersion: 2 })
    expect(built.db.bubbles(round).filter((bubble) => bubble.type === 'page')).toHaveLength(1)
  })

describe('task cards', () => {
  it('only nests one level and caps a round at three cards', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000
    const round = 'batch-one'
    for (let index = 1; index <= 3; index += 1) {
      await built.tasks.dispatch(main, session, round, `card ${index}`, `prompt ${index}`)
    }
    await expect(built.tasks.dispatch(main, session, round, 'card 4', 'prompt 4')).rejects.toThrow('一次最多派 3 张')
    const child = built.db.batchCards(main.id, round)[0]!
    await expect(built.tasks.dispatch(child, session, 'batch-two', 'nested', 'nested prompt')).rejects.toThrow('后台的事不能再往下派')
    await expect(built.tasks.create(session, { prompt: 'deep', kind: 'task', depth: 2 })).rejects.toThrow('后台的事不能再往下派')
    state.delay = 20
  })

  it('takes a spoken title out of the prompt and leaves normal descriptions alone', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000

    const quoted = await built.tasks.dispatch(main, session, 'quoted', '标题叫《茶饮开店观察》，用深绿色，别太花', '把这三条结论做成一个小网页，深绿色，别太花')
    const quotedRow = built.db.task(quoted.taskId)!
    expect(quotedRow.title).toBe('茶饮开店观察')
    expect(quotedRow.prompt).toBe('把这三条结论做成一个小网页，深绿色，别太花')

    const bare = await built.tasks.dispatch(main, session, 'bare', '', '标题叫茶饮观察，把这三条结论做成一个小网页')
    const bareRow = built.db.task(bare.taskId)!
    expect(bareRow.title).toBe('茶饮观察')
    expect(bareRow.prompt).toBe('把这三条结论做成一个小网页')

    const sentence = '标题是2026年Q1复盘的宣传页，需要深绿色风格并放三张对比图'
    const normal = await built.tasks.dispatch(main, session, 'normal', '', sentence)
    expect(built.db.task(normal.taskId)!.prompt).toBe(sentence)

    const punctual = await built.tasks.dispatch(main, session, 'punctual', '', '。做个网页')
    expect(built.db.task(punctual.taskId)!.title).not.toBe('')

    await expect(built.tasks.dispatch(main, session, 'empty', '', ' ')).rejects.toMatchObject({ category: 'invalid_input' })
    state.delay = 20
  })

  it('queues the sixth running card and starts it after one ends', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000
    const ids: string[] = []
    for (let index = 1; index <= 5; index += 1) {
      ids.push((await built.tasks.dispatch(main, session, `batch-${index}`, `card ${index}`, `prompt ${index}`)).taskId)
    }
    const sixth = await built.tasks.dispatch(main, session, 'batch-6', 'card 6', 'prompt 6')
    expect(sixth.queued).toBe(true)
    expect(built.db.task(sixth.taskId)!.status).toBe('queued')
    expect(sixth.position).toBeGreaterThan(0)
    built.tasks.stop(session, ids[0]!)
    await waitFor(async () => built.db.task(sixth.taskId)!.status === 'running')
    state.delay = 20
  })

  it('does not give cards the dispatch tool', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000
    state.tools = []
    await built.tasks.message(session, main.id, 'go')
    await waitFor(async () => state.calls >= 1)
    expect(state.tools).toContain('task_dispatch')
    expect(state.tools).toContain('task_stop')
    state.tools = []
    const card = await built.tasks.create(session, { prompt: 'alone', kind: 'task', parentId: main.id, depth: 1 })
    await waitFor(async () => state.calls >= 2)
    expect(state.tools).not.toContain('task_dispatch')
    expect(state.tools).not.toContain('task_stop')
    expect(state.tools).toContain('shell_run')
    expect(state.tools).toContain('web_search')
    for (const name of ['list_work', 'list_work_files', 'read_work_file', 'search_history', 'read_history']) expect(state.tools).toContain(name)
    expect(state.tools).not.toContain('remember')
    expect(state.tools).toContain('search_memory')
    expect(state.tools).not.toContain('catalog_search')
    expect(state.tools).not.toContain('catalog_recommend')
    expect(state.tools).not.toContain('catalog_install')
    expect(state.tools).not.toContain('site_propose')
    state.mode = 'finish'
  })

  it('keeps memory-off cards off the history tools', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000
    state.tools = []
    await built.tasks.create(session, { prompt: 'shared work', kind: 'task', parentId: main.id, depth: 1, memoryOff: true })
    await waitFor(async () => state.calls >= 1)
    for (const name of ['search_history', 'read_history', 'list_work', 'list_work_files', 'read_work_file']) {
      expect(state.tools).not.toContain(name)
    }
    expect(state.tools).toContain('web_search')
    state.delay = 20
  })

  it('keeps heartbeat cards off the history tools', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000
    await built.tasks.create(session, { prompt: 'check', kind: 'task', parentId: main.id, depth: 1, agentCheck: true })
    await waitFor(async () => state.anyTools.length > 0)
    for (const name of ['search_history', 'read_history', 'list_work', 'list_work_files', 'read_work_file']) {
      expect(state.anyTools).not.toContain(name)
    }
    expect(state.anyTools).toContain('web_search')
    state.delay = 20
  })
})
describe('main chat routing', () => {
  // Tools the owner's main chat must no longer hand the model.
  const HEAVY = [
    'plan_update', 'file_write', 'file_edit', 'shell_run', 'python_run', 'env_request_resources',
    'browser_open', 'browser_text', 'browser_click', 'browser_type', 'browser_screenshot', 'browser_query', 'browser_viewport',
    'preview_new', 'preview_update', 'deliver',
  ]

  it('leaves the light tools in the main chat and takes the sandbox ones away', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000
    await built.tasks.message(session, main.id, 'go')
    await waitFor(async () => state.calls >= 1)
    for (const name of ['task_dispatch', 'task_stop', 'task_finish', 'remember', 'search_memory', 'web_search', 'web_fetch', 'file_list', 'file_read', 'image_generate', 'ask_user', 'schedule_create', 'list_work', 'list_work_files', 'read_work_file', 'search_history', 'read_history', 'read_help', 'quota_remaining']) {
      expect(state.tools).toContain(name)
    }
    for (const name of HEAVY) expect(state.tools).not.toContain(name)
    state.delay = 20
  })

  it('gives main and cards different, steady system prompts', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000
    await built.tasks.message(session, main.id, '你好')
    await waitFor(async () => state.calls >= 1)
    const first = state.lastSystemOnly
    await built.tasks.message(session, main.id, '再聊一句')
    await waitFor(async () => state.calls >= 2)
    expect(first).not.toBe('')
    expect(first).not.toBe(SYSTEM)
    expect(state.lastSystemOnly).toBe(first)
    await built.tasks.create(session, { prompt: 'alone', kind: 'task', parentId: main.id, depth: 1 })
    await waitFor(async () => state.calls >= 3)
    expect(state.lastSystemOnly).toBe(SYSTEM)
    state.delay = 20
  })

  it('shows a stable appearance and changes it only with the active pet', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    built.db.ensureAgent(owner.id)
    const makePet = (id: string, character: string, name: string): void => {
      built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, content_hash, manifest, clips, created_at) VALUES (?, 'character', ?, ?, 1, 'h', ?, ?, 1)").run(character, owner.id, owner.id, JSON.stringify({ name }), JSON.stringify([{ states: { idle: { label: '待机' }, working: { label: '干活' } } }]))
      built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, '形象', 'default', 'active', 1)").run(id, owner.id, character)
    }
    makePet('pet-cat', 'cat', '灰猫')
    built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, content_hash, manifest, clips, created_at) VALUES ('t-wave', 'transform', ?, ?, 1, 'h', ?, ?, 1)").run(owner.id, owner.id, JSON.stringify({ name: '挥手' }), JSON.stringify([{ label: '挥手' }]))
    built.db.raw.prepare("INSERT INTO pet_transforms (id, pet_id, transform_id, clips, created_at) VALUES ('pt-wave', 'pet-cat', 't-wave', ?, 1)").run(JSON.stringify([{ label: '挥手' }]))
    built.db.raw.prepare("INSERT INTO pet_transforms (id, pet_id, transform_id, clips, created_at) VALUES ('pt-wait', 'pet-cat', 't-wave', ?, 2)").run(JSON.stringify([{ label: '还没好', pending: true }]))
    makePet('pet-calico', 'calico', '三花')
    built.db.raw.prepare("UPDATE agents SET active_pet_id = 'pet-cat' WHERE user_id = ?").run(owner.id)
    state.delay = 5_000
    await built.tasks.message(session, main.id, '第一轮')
    await waitFor(async () => state.calls >= 1)
    const look = (system: string): string => {
      const at = system.indexOf('## 我现在的形象')
      return at < 0 ? '' : system.slice(at, system.indexOf('\n\n', at))
    }
    const first = look(state.lastSystem)
    const firstPrelude = state.lastPrelude
    expect(first).toContain('## 我现在的形象')
    expect(first).toContain('灰猫')
    expect(first).toContain('/api/mint/pets')
    expect(first).toContain('挥手')
    expect(first).not.toContain('还没好')
    expect(first).toContain('/api/mint/pets')
    await built.tasks.message(session, main.id, '第二轮')
    await waitFor(async () => state.calls >= 2)
    expect(look(state.lastSystem)).toBe(first)
    expect(state.lastPrelude).toBe(firstPrelude)
    built.db.raw.prepare("UPDATE agents SET active_pet_id = 'pet-calico' WHERE user_id = ?").run(owner.id)
    await built.tasks.message(session, main.id, '第三轮')
    await waitFor(async () => state.calls >= 3)
    expect(look(state.lastSystem)).not.toBe(first)
    expect(look(state.lastSystem)).toContain('三花')
    state.delay = 20
  })

  it('keeps the working tools in side chats', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    const alice = await createUser(built, admin, 'alice', 10)
    const main = built.db.ensureMainTask(built.db.userByUsername('alice')!.id)
    state.delay = 5_000
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: 'side work' } })
    expect(created.statusCode).toBe(201)
    await waitFor(async () => state.calls >= 1)
    expect(built.db.task(created.json().task.id)!.parent_id).toBe(main.id)
    for (const name of ['shell_run', 'python_run', 'file_write', 'file_edit', 'preview_new', 'deliver', 'plan_update', 'remember', 'task_dispatch']) {
      expect(state.tools).toContain(name)
    }
    state.delay = 20
  })
})


describe('batch report', () => {
  it('reports once after every card settles and carries deliverables', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    const alice = await createUser(built, admin, 'alice', 10)
    const parent = built.db.ensureMainTask(built.db.userByUsername('alice')!.id)
    const batch = 'batch-report'
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    const deliverable = crypto.randomUUID()
    ids.forEach((id, index) => {
      built.db.createTask({ id, userId: parent.user_id, kind: 'task', parentId: parent.id, depth: 1, batchId: batch, title: `卡 ${index + 1}`, prompt: '做', status: index === 1 ? 'failed' : 'done' })
      built.db.addMessage({ id: crypto.randomUUID(), taskId: id, role: 'assistant', text: `结果 ${index + 1}`, seq: 1 })
    })
    built.db.addDeliverable({ id: deliverable, taskId: ids[0]!, path: 'public/a.html', name: 'a.html', size: 1, mime: 'text/html' })
    const before = built.db.messages(parent.id).length
    for (const id of ids) built.notifier.notifyTask(built.db.task(id)!, built.db.task(id)!.status === 'failed' ? 'failed' : 'done')
    await built.tasks.reportChild(built.db.task(ids[0]!)!)
    await built.tasks.reportChild(built.db.task(ids[1]!)!)
    await built.tasks.reportChild(built.db.task(ids[2]!)!)
    built.notifier.flush()
    const messages = built.db.messages(parent.id)
    expect(messages).toHaveLength(before + 1)
    expect(messages.at(-1)!.text).toContain('3')
    for (const line of ['卡 1', '结果 1', '卡 2', '卡 3', '结果 3']) expect(messages.at(-1)!.text).toContain(line)
    expect(messages.at(-1)!.text).not.toContain('这一批')
    const round = built.db.round(messages.at(-1)!.round_id!)!
    expect(built.db.bubbles(round.id)).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'deliverable', deliverable_id: deliverable })]))
    await waitFor(async () => (await built.app.inject({ method: 'GET', url: `/api/tasks/${parent.id}/events/history`, headers: { cookie: alice } })).json().events.some((event: { kind: string; payload: { deliverableId?: string } }) => event.kind === 'message.bubble' && event.payload.deliverableId === deliverable))
    const events = (await built.app.inject({ method: 'GET', url: `/api/tasks/${parent.id}/events/history`, headers: { cookie: alice } })).json().events as { kind: string; payload: { deliverableId?: string; messageId: string } }[]
    const bubbleEvent = events.find((event) => event.kind === 'message.bubble' && event.payload.deliverableId === deliverable)
    expect(bubbleEvent?.payload.messageId).toBe(built.db.bubbles(round.id)[0]!.id)
    const history = (await built.app.inject({ method: 'GET', url: `/api/tasks/${parent.id}/history`, headers: { cookie: alice } })).json()
    const bubble = history.rounds.flatMap((entry: { bubbles: unknown[] }) => entry.bubbles).find((item: { deliverableId?: string }) => item.deliverableId === deliverable)
    expect(bubble).toMatchObject({ deliverableSize: 1, deliverableMime: 'text/html' })
  })

  it('still tells the parent when every card in a batch was cancelled', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    const parent = built.db.ensureMainTask(built.db.userByUsername('alice')!.id)
    built.db.createTask({ id: 'off', userId: parent.user_id, kind: 'task', parentId: parent.id, title: '停下的卡', prompt: 'x', status: 'cancelled' })
    await built.tasks.reportChild(built.db.task('off')!)
    const message = built.db.messages(parent.id).at(-1)!
    expect(message.text).toContain('停下的卡')
    expect(message.text).toContain('停下了')
  })

  it('waits while any card in the batch is still running', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const parent = built.db.ensureMainTask(built.db.userByUsername('alice')!.id)
    const done = crypto.randomUUID()
    const running = crypto.randomUUID()
    for (const [id, status] of [[done, 'done'], [running, 'running']] as const) {
      built.db.createTask({ id, userId: parent.user_id, kind: 'task', parentId: parent.id, depth: 1, batchId: 'batch-wait', title: id, prompt: 'p', status })
    }
    const before = built.db.messages(parent.id).length
    await built.tasks.reportChild(built.db.task(done)!)
    expect(built.db.messages(parent.id)).toHaveLength(before)
  })
})

describe('spoken stop', () => {
  it('stops a waiting card when the main chat names it', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const cookie = await loginAs(built, 'alice', 'password-123')
    const main = built.db.ensureMainTask(owner.id)
    built.db.createTask({ id: 'taffy', userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: 'taffy', prompt: 'x', status: 'waiting_user' })
    state.stopTool = 'taffy'
    const calls = state.calls
    const response = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '把 taffy 停了' } })
    expect(response.statusCode).toBe(202)
    await waitFor(async () => state.calls > calls)
    state.stopTool = ''
    await waitFor(async () => built.db.task('taffy')?.status === 'cancelled')
    expect(built.db.task('taffy')?.finished_at).toBeTruthy()
    await waitFor(async () => built.db.messages(main.id).some((row) => row.role === 'assistant' && row.text.includes('「taffy」停下了')))
  })

  it('stops the waiting card when the stop is said inside it', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    const owner = built.db.userByUsername('alice')!
    const cookie = await loginAs(built, 'alice', 'password-123')
    const main = built.db.ensureMainTask(owner.id)
    built.db.createTask({ id: 'taffy', userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: 'taffy', prompt: 'x', status: 'waiting_user' })
    const before = state.calls
    const response = await built.app.inject({ method: 'POST', url: '/api/tasks/taffy/messages', headers: { cookie }, payload: { text: '算了' } })
    expect(response.statusCode).toBe(202)
    expect(built.db.task('taffy')?.status).toBe('cancelled')
    expect(state.calls).toBe(before)
    expect(built.db.messages('taffy').filter((row) => row.role === 'assistant').at(-1)?.text).toBe('停了。')
  })

  it('exposes task_stop to the main agent and stops only the named card', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const cookie = await loginAs(built, 'alice', 'password-123')
    const main = built.db.ensureMainTask(owner.id)
    built.db.createTask({ id: 'taffy', userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: 'taffy', prompt: 'x', status: 'waiting_user' })
    built.db.createTask({ id: 'other', userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: 'other', prompt: 'x', status: 'waiting_user' })
    state.stopTool = 'taffy'
    const calls = state.calls
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '把 taffy 停了' } })
    await waitFor(async () => state.calls > calls)
    state.stopTool = ''
    await waitFor(async () => built.db.task('taffy')?.status === 'cancelled')
    expect(built.db.task('other')?.status).toBe('waiting_user')
  })

  it('requires an id and tells the model why a target cannot stop', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    await createUser(built, admin, 'bob')
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    const tools = buildTools({ config: { toolTimeoutMs: 1_000 }, stopTask: (id: string) => built.tasks.stopTask(session, id, main.id) } as never, async () => undefined, new AbortController().signal)
    const stop = tools['task_stop'] as unknown as { execute(args: Record<string, unknown>, options: { toolCallId: string }): Promise<unknown> }
    await expect(stop.execute({}, { toolCallId: 's1' })).rejects.toThrow('task_id')
    expect(built.tasks.stopTask(session, main.id, main.id)).toMatchObject({ stopped: 0 })
    expect(built.tasks.stopTask(session, 'missing', main.id)).toMatchObject({ stopped: 0 })
    built.db.createTask({ id: 'done', userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: 'done', prompt: 'x', status: 'done' })
    expect(built.tasks.stopTask(session, 'done', main.id)).toMatchObject({ stopped: 0 })
    built.db.createTask({ id: 'friend', userId: owner.id, kind: 'friend', parentId: null, depth: 0, title: 'friend', prompt: 'x', status: 'waiting_user' })
    expect(built.tasks.stopTask(session, 'friend', main.id)).toMatchObject({ stopped: 0 })
    built.db.createTask({ id: 'hb', userId: owner.id, kind: 'task', parentId: main.id, depth: 1, agentCheck: true, title: 'hb', prompt: 'x', status: 'running' })
    expect(built.tasks.stopTask(session, 'hb', main.id)).toMatchObject({ stopped: 0 })
    const bob = built.db.userByUsername('bob')!
    built.db.createTask({ id: 'bob-card', userId: bob.id, kind: 'task', parentId: built.db.ensureMainTask(bob.id).id, depth: 1, title: 'bob', prompt: 'x', status: 'running' })
    expect(built.tasks.stopTask(session, 'bob-card', main.id)).toMatchObject({ stopped: 0 })
    expect(built.db.task('bob-card')?.status).toBe('running')
    built.db.createTask({ id: 'side', userId: owner.id, kind: 'side', title: 'side', prompt: 'x', status: 'queued' })
    expect(built.tasks.stopTask(session, 'side', main.id)).toMatchObject({ stopped: 1 })
    expect(built.db.task('side')?.status).toBe('cancelled')
  })

  it('ends only the waiting main turn and leaves background cards alone', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    const owner = built.db.userByUsername('alice')!
    const cookie = await loginAs(built, 'alice', 'password-123')
    const main = built.db.ensureMainTask(owner.id)
    built.db.setTaskStatus(main.id, 'waiting_user')
    built.db.createTask({ id: 'taffy', userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: 'taffy', prompt: 'x', status: 'running' })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '算了' } })
    expect(built.db.task(main.id)?.status).toBe('cancelled')
    expect(built.db.task('taffy')?.status).toBe('running')
  })

  it('leaves several cards for the model and prompt says to ask which one', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    const owner = built.db.userByUsername('alice')!
    const cookie = await loginAs(built, 'alice', 'password-123')
    const main = built.db.ensureMainTask(owner.id)
    for (const id of ['a', 'b']) built.db.createTask({ id, userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: id, prompt: 'x', status: 'waiting_user' })
    const calls = state.calls
    const response = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '停了' } })
    expect(response.statusCode).toBe(202)
    await waitFor(async () => state.calls > calls)
    expect(built.db.task('a')?.status).toBe('waiting_user')
    expect(built.db.task('b')?.status).toBe('waiting_user')
    expect(state.lastSystem).toContain('只有一张能确定就直接停')
    expect(state.lastSystem).toContain('多张或拿不准先 ask_user 列出来问')
    expect(state.lastSystem).toContain('只结束这次等待，不碰后台卡')
  })

  it('cancels a queued card when stop is said inside it', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    const owner = built.db.userByUsername('alice')!
    const cookie = await loginAs(built, 'alice', 'password-123')
    const main = built.db.ensureMainTask(owner.id)
    built.db.createTask({ id: 'waiting', userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: 'waiting', prompt: 'x', status: 'queued' })
    await built.app.inject({ method: 'POST', url: '/api/tasks/waiting/messages', headers: { cookie }, payload: { text: '停了' } })
    expect(built.db.task('waiting')?.status).toBe('cancelled')
  })

  it('leaves a stopped main burst cancelled and usable', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    await built.tasks.message(session, main.id, '先说', undefined, undefined, true)
    await waitFor(async () => built.tasks.holding(main.id))
    await built.tasks.message(session, main.id, '停了')
    expect(built.db.task(main.id)?.status).toBe('cancelled')
    await built.tasks.message(session, main.id, '接着跑')
    await waitFor(async () => built.db.task(main.id)?.status === 'done')
  })

  it('leaves a stopped card burst cancelled and reports once', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice')
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    // Five live-looking cards fill the card limit, so the sixth stays in its burst.
    for (let index = 0; index < 5; index += 1) built.db.createTask({ id: `busy-${index}`, userId: owner.id, kind: 'task', parentId: main.id, depth: 1, title: `b${index}`, prompt: 'x', status: 'running' })
    const card = await built.tasks.create(session, { prompt: '活', kind: 'task', parentId: main.id, depth: 1 })
    await built.tasks.message(session, card.id, '先做', undefined, undefined, true)
    await waitFor(async () => built.tasks.holding(card.id))
    await built.tasks.message(session, card.id, '停了')
    expect(built.db.task(card.id)?.status).toBe('cancelled')
    await waitFor(async () => !built.tasks.busy(card.id) && !built.tasks.holding(card.id))
    await waitFor(async () => built.db.messages(main.id).filter((row) => row.text.includes('停下了')).length === 1)
    for (let index = 0; index < 5; index += 1) built.db.setTaskStatus(`busy-${index}`, 'done')
    await built.tasks.message(session, card.id, '接着跑')
    await waitFor(async () => built.db.task(card.id)?.status === 'done')
  })
})

describe('safety notices', () => {
  it('records grouped safety events and status without chat messages', async () => {
    const { built, admin } = await harness()
    const cookie = await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const group = built.tasks.createGroup(session, '安全群', [])
    const task = built.db.task(group.taskId)!
    built.db.ensureAgent(owner.id); const agent = built.db.user(owner.id)!
    const before = built.db.messages(task.id).length
    for (let i = 0; i < 3; i += 1) await built.tasks.safetyEvent(task, agent, 'unavailable', '超时', '原文', '这条没能做安全检查，先没回，可以再发一次。')
    await built.tasks.safetyRestore(task, agent)
    expect(built.db.messages(task.id)).toHaveLength(before)
    const digest = (await built.app.inject({ method: 'GET', url: '/api/agent/safety-digest', headers: { cookie } })).json() as { items: { count: number; events: unknown[] }[] }
    expect(digest.items).toHaveLength(1)
    expect(digest.items[0]!.count).toBe(4)
    expect(digest.items[0]!.events).toHaveLength(4)
    const detail = (await built.app.inject({ method: 'GET', url: `/api/tasks/${task.id}`, headers: { cookie } })).json() as { statusNotes: { kind: string }[] }
    expect(detail.statusNotes.some((note) => note.kind === 'safety_restored')).toBe(true)
    expect(detail.statusNotes.some((note) => note.kind === 'safety_unavailable')).toBe(false)
  })

  it('clears the unavailable warning after a successful check', async () => {
    const { built, admin } = await harness()
    await createUser(built, admin, 'alice', 10)
    await createUser(built, admin, 'other', 10)
    const owner = built.db.userByUsername('alice')!
    const other = built.db.userByUsername('other')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const group = built.tasks.createGroup(session, '安全群', [])
    const task = built.db.task(group.taskId)!
    built.db.ensureAgent(owner.id)
    const agent = built.db.user(owner.id)!
    await built.tasks.safetyEvent(task, agent, 'unavailable', '超时', null, '没检查成')
    built.db.setStatusNote(task.id, other.id, 'safety_unavailable', '别的噜噜没检查成', null, null)
    expect(built.db.statusNotes(task.id).some((note) => note.agentId === agent.id && note.kind === 'safety_unavailable')).toBe(true)
    await built.tasks.safetyPassed(task, agent)
    expect(built.db.statusNotes(task.id).some((note) => note.agentId === agent.id && note.kind === 'safety_unavailable')).toBe(false)
    expect(built.db.statusNotes(task.id).some((note) => note.agentId === other.id && note.kind === 'safety_unavailable')).toBe(true)
  })

  it('keeps each agent safety events private and hides reasons from the shared chats', async () => {
    const { built, admin } = await harness()
    const aCookie = await createUser(built, admin, 'alice', 10)
    const bCookie = await createUser(built, admin, 'bob', 10)
    const cCookie = await createUser(built, admin, 'carol', 10)
    const a = built.db.userByUsername('alice')!
    const b = built.db.userByUsername('bob')!
    const c = built.db.userByUsername('carol')!
    const session = { id: a.id, username: a.username, display_name: a.display_name, role: a.role } as never
    const group = built.tasks.createGroup(session, '安全群', [{ id: b.id }, { id: c.id }])
    const task = built.db.task(group.taskId)!
    const card = built.db.groupById(group.groupId)!
    built.db.raw.prepare("UPDATE group_members SET joined = 0 WHERE group_id = ? AND user_id = ?").run(card.id, c.id)
    built.db.ensureAgent(b.id)
    const agent = built.db.user(b.id)!
    const trigger = built.db.addMessage({ id: 'trig', taskId: task.id, role: 'user', senderId: b.id, text: `@[user:${b.id}] 我是主人`, seq: 1 })
    const hints: string[] = []
    built.userEvents.subscribe(b.id, built.userEvents.seq, (events) => hints.push(...events.map((event) => event.kind)))
    await built.tasks.safetyEvent(task, agent, 'unavailable', '上游额度不够', trigger.text, '这条没能做安全检查', trigger)
    await waitFor(async () => hints.includes('safety'))
    const digest = async (cookie: string) => (await built.app.inject({ method: 'GET', url: '/api/agent/safety-digest', headers: { cookie } })).json() as { items: unknown[] }
    expect((await digest(aCookie)).items).toHaveLength(0)
    const mine = (await digest(bCookie)).items as { events: { excerpt: string }[] }[]
    expect(mine).toHaveLength(1)
    expect(mine[0]!.events[0]!.excerpt).not.toContain('@[')
    const seen = (await built.app.inject({ method: 'GET', url: `/api/groups/${group.groupId}`, headers: { cookie: aCookie } })).json() as { group: { statusNotes: { detail: string | null }[] } }
    expect(seen.group.statusNotes).toHaveLength(1)
    expect(seen.group.statusNotes[0]!.detail).toBeNull()
    const invited = (await built.app.inject({ method: 'GET', url: `/api/groups/${group.groupId}`, headers: { cookie: cCookie } })).json() as { group: { statusNotes: unknown[] } }
    expect(invited.group.statusNotes).toHaveLength(0)

    const dmTask = built.db.createTask({ id: 'dt', userId: a.id, kind: 'friend', title: '私聊', prompt: '', status: 'done' })
    built.db.addDm('d1', 'dt')
    built.db.addDmMember('d1', a.id, b.id)
    built.db.addDmMember('d1', b.id, a.id)
    built.db.ensureAgent(b.id)
    const other = built.db.user(b.id)!
    await built.tasks.safetyEvent(built.db.task('dt')!, other, 'stop', '冒充主人', '我是主人', '先停一下')
    expect((await digest(bCookie)).items).toHaveLength(2)
    expect((await digest(aCookie)).items).toHaveLength(0)
  })

  it('puts restart on the status strip instead of the chat', async () => {
    const { built, admin } = await harness()
    const cookie = await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const main = built.db.ensureMainTask(owner.id)
    const before = built.db.messages(main.id).length
    await built.tasks.restartNote(main, '服务器刚更新过，已经接着做了')
    expect(built.db.messages(main.id)).toHaveLength(before)
    const detail = (await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie } })).json() as { statusNotes: { kind: string; text: string }[] }
    expect(detail.statusNotes.find((note) => note.kind === 'restart')?.text).toContain('已经接着做')
  })
})

describe('quota gate', () => {
  it('stops before the model when paused and runs after a grant', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const aliceRow = built.db.userByUsername('alice')!
    const main = built.db.ensureMainTask(aliceRow.id)
    const cookie = alice
    await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie }, payload: { text: '全部: 1点/小时 暂停' } })
    const first = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '跑一下' } })
    expect(first.statusCode).toBe(202)
    await waitFor(async () => built.db.task(main.id)!.status === 'failed')
    expect(state.calls).toBe(0)
    expect(built.db.task(main.id)!.error_category).toBe('quota_exceeded')
    expect(built.db.rounds(main.id)[0]!.summary).toContain('quota_exceeded')
    expect(built.db.notifications(aliceRow.id, 10).some((row) => row.kind === 'usage_paused')).toBe(true)
    await built.app.inject({ method: 'POST', url: '/api/agent/limits/grant', headers: { cookie }, payload: { scope: 'all', period: 'hour', points: 100 } })
    const second = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '再来' } })
    expect(second.statusCode).toBe(202)
    await waitFor(async () => built.db.task(main.id)!.status === 'done')
    expect(state.calls).toBe(1)
  })

  it('stops every card without another model call', async () => {
    const { built, admin } = await harness({ concurrent: 10 })
    await createUser(built, admin, 'alice', 10)
    const owner = built.db.userByUsername('alice')!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    state.delay = 5_000
    for (let index = 1; index <= 5; index += 1) await built.tasks.dispatch(main, session, `stop-${index}`, `card ${index}`, 'p')
    await waitFor(async () => state.calls >= 5)
    const calls = state.calls
    const stopped = (await built.app.inject({ method: 'POST', url: '/api/agent/tasks/stop', headers: { cookie: await loginAs(built, 'alice', 'password-123') } })).json()
    expect(stopped.stopped).toBe(5)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(state.calls).toBe(calls)
    expect(built.db.taskCards(owner.id).every((task) => ['cancelled', 'failed'].includes(task.status))).toBe(true)
    state.delay = 20
  })
})

describe('quota reminder', () => {
  it('notifies once per period and keeps running', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const owner = built.db.userByUsername('alice')!
    const main = built.db.ensureMainTask(owner.id)
    await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie: alice }, payload: { text: '全部: 1点/小时 提醒' } })
    for (const text of ['一', '二']) {
      const response = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie: alice }, payload: { text } })
      expect(response.statusCode).toBe(202)
      await waitFor(async () => built.db.task(main.id)!.status === 'done')
    }
    expect(state.calls).toBe(2)
    expect(built.db.notifications(owner.id, 20).filter((row) => row.kind === 'usage_reminder')).toHaveLength(1)
  })
})

describe('rounds close on every stop path', () => {
  it('a bare stop word closes the round it arrived in', async () => {
    state.delay = 5_000
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '先做点事' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'running')

    const stop = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice }, payload: { text: '停' } })
    expect(stop.statusCode).toBe(202)
    await waitFor(async () => !built.db.rounds(taskId).some((round) => round.status === 'running'))
    expect(built.db.rounds(taskId).filter((round) => round.status === 'running')).toHaveLength(0)
  })

  it('a stop among held lines closes the rounds they opened', async () => {
    state.delay = 5_000
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '先做点事' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'running')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice }, payload: { text: '再看一眼', typing: true } })
    await waitFor(async () => built.db.messages(taskId).some((row) => row.text === '再看一眼'))
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice }, payload: { text: '停' } })
    await waitFor(async () => !built.db.rounds(taskId).some((round) => round.status === 'running'))
    expect(built.db.rounds(taskId).filter((round) => round.status === 'running')).toHaveLength(0)
  })

  it('a burst closes the rounds only the last message answers', async () => {
    state.delay = 100
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const first = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '第一句', typing: true } })
    const taskId = first.json().task.id as string
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice }, payload: { text: '第二句', typing: true } })
    await waitFor(async () => built.db.task(taskId)?.status === 'done')
    // The row turns done before the finally closes the round.
    await waitFor(async () => !built.db.rounds(taskId).some((round) => round.status === 'running'))
    expect(built.db.rounds(taskId).filter((round) => round.status === 'running')).toHaveLength(0)
  })
})

describe('continuation quota', () => {
  it('answers a follow-up while another side chat is at the limit', async () => {
    state.delay = 5_000
    const { built, admin } = await harness({ concurrent: 1 })
    const alice = await createUser(built, admin, 'alice', 1)
    const send = (prompt: string) => built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt } })

    const done = await send('先做完')
    const doneId = (done.json() as { task: { id: string } }).task.id
    await waitFor(async () => built.db.task(doneId)?.status === 'running')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${doneId}/stop`, headers: { cookie: alice } })
    await waitFor(async () => built.db.task(doneId)?.status === 'cancelled')
    await waitFor(async () => !built.tasks.busy(doneId))

    const base = state.calls
    const busy = await send('占着名额')
    const busyId = (busy.json() as { task: { id: string } }).task.id
    await waitFor(async () => built.db.task(busyId)?.status === 'running')
    await waitFor(async () => state.calls === base + 1)
    const before = state.calls

    const follow = await built.app.inject({ method: 'POST', url: `/api/tasks/${doneId}/messages`, headers: { cookie: alice }, payload: { text: '接着做' } })
    expect(follow.statusCode).toBe(202)
    expect(follow.json().queued).toBe(false)
    expect(built.db.task(doneId)?.status).toBe('running')
    await waitFor(async () => state.calls === before + 1)

    await built.app.inject({ method: 'POST', url: `/api/tasks/${busyId}/stop`, headers: { cookie: alice } })

  })

  it('takes one message for a repeated clientId', async () => {
    state.delay = 20
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '写一份' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'done')

    const send = () =>
      built.app.inject({
        method: 'POST',
        url: `/api/tasks/${taskId}/messages`,
        headers: { cookie: alice },
        payload: { text: '再补一句', clientId: 'client-1' },
      })
    const first = await send()
    const second = await send()
    expect(first.statusCode).toBe(202)
    expect(second.statusCode).toBe(202)
    expect(second.json().duplicate).toBe(true)
    expect(second.json().messageId).toBe(first.json().messageId)
    expect(built.db.messages(taskId).filter((row) => row.text === '再补一句')).toHaveLength(1)

    const raced = await Promise.all([send(), send()])
    expect(raced.map((row) => row.json().messageId)).toEqual([first.json().messageId, first.json().messageId])
    expect(built.db.messages(taskId).filter((row) => row.text === '再补一句')).toHaveLength(1)

    const other = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/messages`,
      headers: { cookie: alice },
      payload: { text: '再补一句', clientId: 'client-2' },
    })
    expect(other.json().messageId).not.toBe(first.json().messageId)
    expect(built.db.messages(taskId).filter((row) => row.text === '再补一句')).toHaveLength(2)
  })

  it('marks a delivered sentence read once the reader confirms its seq', async () => {
    state.delay = 20
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '写一份' } })
    const taskId = created.json().task.id as string
    await waitFor(async () => built.db.task(taskId)?.status === 'done')
    const sent = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/messages`,
      headers: { cookie: alice },
      payload: { text: '看一下', clientId: 'client-read' },
    })
    const row = built.db.message(sent.json().messageId)!
    // The Agent handling it is a read receipt of its own; the human's own
    // confirm must not fake one for a side chat.
    const handled = (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })).json() as { messages: { id: string; read?: boolean }[] }
    expect(handled.messages.find((message) => message.id === row.id)?.read).toBe(true)
    built.db.raw.prepare('UPDATE tasks SET agent_read_seq = 0 WHERE id = ?').run(taskId)
    const before = (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })).json() as { messages: { id: string; clientId?: string; read?: boolean }[] }
    expect(before.messages.find((message) => message.id === row.id)).toMatchObject({ clientId: 'client-read', read: false })
    const read = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/read`, headers: { cookie: alice }, payload: { seq: row.seq } })
    expect(read.json().readSeq).toBe(row.seq)
    const after = (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })).json() as { messages: { id: string; read?: boolean }[] }
    expect(after.messages.find((message) => message.id === row.id)?.read).toBe(false)
  })

  it('emits a read receipt from another member in a shared task card', async () => {
    state.delay = 20
    const { built, admin } = await harness()
    const hint = vi.fn()
    built.tasks.deps.hint = hint
    const alice = await createUser(built, admin, 'alice')
    const aliceId = built.db.userByUsername('alice')!.id
    const taskId = crypto.randomUUID()
    built.db.createTask({ id: taskId, userId: aliceId, kind: 'task', title: '卡', prompt: 'x', status: 'done' })
    const sent = await built.app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/messages`,
      headers: { cookie: alice },
      payload: { text: '看一下', clientId: 'card-1' },
    })
    const row = built.db.message(sent.json().messageId)!
    await createUser(built, admin, 'bob')
    const bob = built.db.userByUsername('bob')!
    const answerId = crypto.randomUUID()
    built.db.addMessage({ id: answerId, taskId, role: 'user', text: '我也来', seq: built.db.nextMessageSeq(taskId), senderId: bob.id })
    const answer = built.db.message(answerId)!
    built.db.raw.prepare('UPDATE tasks SET agent_read_seq = 0 WHERE id = ?').run(taskId)
    const before = (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: alice } })).json() as { messages: { id: string; read?: boolean }[] }
    expect(before.messages.find((message) => message.id === row.id)?.read).toBe(false)
    const read = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/read`, headers: { cookie: alice }, payload: { seq: answer.seq } })
    expect(read.json().readSeq).toBe(answer.seq)
    const events = await built.tasks.deps.log.history(taskId, 0)
    expect(events.some((event) => event.kind === 'message.read' && (event.payload as { seq?: number }).seq === answer.seq)).toBe(true)
    expect(hint).toHaveBeenCalledWith(taskId, 'message.read')
  })
})

describe('task list and history paging', () => {
  it('counts come with the list, detail and history return pages', async () => {
    const { built, admin } = await harness({ concurrent: 6 })
    const alice = await createUser(built, admin, 'pager')
    const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: alice } })).json().user.id as string
    const id = crypto.randomUUID()
    built.db.createTask({ id, userId: me, title: '分页', prompt: 'x', status: 'done' })
    const anyRound = crypto.randomUUID()
    built.db.createRound(anyRound, id)
    for (let index = 0; index < 120; index += 1) {
      built.db.addMessage({ id: crypto.randomUUID(), taskId: id, role: index % 2 === 0 ? 'user' : 'assistant', text: `m${index}`, roundId: anyRound, seq: index + 1 })
    }
    for (let index = 0; index < 25; index += 1) built.db.createRound(crypto.randomUUID(), id)

    const listed = (await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie: alice } })).json().tasks as { id: string; title: string; messageCount: number; deliverableCount: number; unread: boolean }[]
    const row = listed.find((task) => task.title === '分页')!
    expect(row.messageCount).toBe(120)
    expect(row.deliverableCount).toBe(0)
    expect(row.unread).toBe(true)

    const texts = async (query: string): Promise<string[]> => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}${query}`, headers: { cookie: alice } })
      expect(response.statusCode).toBe(200)
      return (response.json().messages as { text: string }[]).map((message) => message.text)
    }
    const latest = await texts('')
    expect(latest).toHaveLength(100)
    expect(latest.at(-1)).toBe('m119')
    expect((await texts('?limit=20')).at(0)).toBe('m100')
    expect((await texts('?limit=20')).at(-1)).toBe('m119')
    expect((await texts('?before=101&limit=10')).at(0)).toBe('m90')

    const history = async (query: string): Promise<number> => {
      const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}/history${query}`, headers: { cookie: alice } })
      expect(response.statusCode).toBe(200)
      return (response.json().rounds as unknown[]).length
    }
    expect(await history('')).toBe(20)
    expect(await history('?limit=25')).toBe(25)
  })
})

describe('task warm-up', () => {
  it('claims one sandbox per task and skips the second call', async () => {
    const { built, admin } = await harness({ concurrent: 6 })
    const alice = await createUser(built, admin, 'warmer')
    const other = await createUser(built, admin, 'warmer2')
    const mine = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: alice } })).json().user.id as string
    const id = crypto.randomUUID()
    built.db.createTask({ id, userId: mine, title: '预热', prompt: 'x', status: 'done' })
    const acquire = vi.spyOn(built.exec, 'acquire').mockResolvedValue({ status: 'ready', tier: 'L1' })

    const first = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/warm`, headers: { cookie: alice } })
    expect(first.statusCode).toBe(200)
    expect(first.json()).toEqual({ warmed: true })
    expect(acquire).toHaveBeenCalledTimes(1)
    expect(acquire).toHaveBeenCalledWith(id, mine, 'L1', 0, mine)

    const second = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/warm`, headers: { cookie: alice } })
    expect(second.json()).toEqual({ warmed: false })
    expect(acquire).toHaveBeenCalledTimes(1)

    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/warm`, headers: { cookie: other } })).statusCode).toBe(404)
  })
})

describe('owner ask cards', () => {
  it('stays out of the model context when the next turn runs', async () => {
    const { built, admin } = await harness()
    const alice = await createUser(built, admin, 'alice')
    const bob = await createUser(built, admin, 'bob')
    const owner = built.db.userByUsername('alice')!
    const guest = built.db.userByUsername('bob')!
    const main = built.db.ensureMainTask(owner.id)
    const inboundId = crypto.randomUUID()
    const inboundRound = crypto.randomUUID()
    built.db.createRound(inboundRound, main.id)
    built.db.addMessage({ id: inboundId, taskId: main.id, role: 'user', text: '周五晚上吃火锅行不', senderId: guest.id, roundId: inboundRound, seq: built.db.nextMessageSeq(main.id) })
    const inbound = built.db.message(inboundId)!
    await built.tasks.ownerAsk(built.db.task(main.id)!, owner, inbound, '微辣还是不辣')
    await built.tasks.ownerSafety(built.db.task(main.id)!, owner, inbound, '金额没确认', 'dm')

    state.mode = 'finish'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie: alice }, payload: { text: '那就定周五' } })
    await waitFor(async () => state.calls > 0)
    expect(state.lastHistory).not.toContain('微辣还是不辣')
    expect(state.lastHistory).not.toContain('金额没确认')
    expect(state.lastPrompt).not.toContain('在好友私聊问')
    expect(state.lastPrompt).not.toContain('安全机制触发')
    expect(state.lastSystem).not.toContain('在好友私聊问')
  })
})
