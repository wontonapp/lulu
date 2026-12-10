import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import type { SessionUser } from '../src/auth.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const state = { block: true }

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { signal: AbortSignal; setWaiting(): void } }) => {
    hooks.setWaiting()
    // Stay inside the run until stopped: the manager's cleanup has not run yet.
    if (state.block && !hooks.signal.aborted) await new Promise((resolve) => hooks.signal.addEventListener('abort', resolve, { once: true }))
    return { status: 'waiting_user', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

let built: BuiltApp
let cookie: string
let dir: string

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function boot(): Promise<void> {
  dir = await mkdtemp(path.join(os.tmpdir(), 'r34-askstop-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  built = await buildApp({
    logger: false,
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
      defaultQuota: { maxConcurrentTasks: 1, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
    },
  })
  await built.app.ready()
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  cookie = cookieOf(login.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  built.db.updateUser(me.json().user.id, { quota: { maxConcurrentTasks: 1, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 } })
}

async function waitFor(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('condition not reached')
}

beforeAll(async () => {
  state.block = true
  await boot()
})

afterAll(async () => {
  await built.app.close()
  await rm(dir, { recursive: true, force: true })
})

describe('stopping a run that settles to waiting', () => {
  it('the task always finishes cancelled, never parked on waiting_user', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 20 }), async () => {
        const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '问题' } })
        const taskId = created.json().task.id as string
        await waitFor(async () => built.db.task(taskId)?.status === 'running')
        expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/stop`, headers: { cookie } })).statusCode).toBe(200)
        await waitFor(async () => ['cancelled', 'failed', 'interrupted', 'done', 'waiting_user'].includes(built.db.task(taskId)?.status ?? ''))
        expect(built.db.task(taskId)?.status).not.toBe('waiting_user')
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(built.db.task(taskId)?.status).not.toBe('waiting_user')
      }),
      { numRuns: 2 },
    )
  })

  it('status only moves forward to a terminal state', async () => {
    state.block = false
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-z]{1,5}$/), async (word) => {
        const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: word } })
        const taskId = created.json().task.id as string
        const rank: Record<string, number> = { queued: 0, running: 1, waiting_user: 2, interrupted: 3, done: 3, failed: 3, cancelled: 3 }
        const seen: string[] = []
        await waitFor(async () => {
          const status = built.db.task(taskId)?.status ?? ''
          if (seen.at(-1) !== status) seen.push(status)
          return ['waiting_user', 'done', 'failed', 'cancelled', 'interrupted'].includes(status)
        })
        expect(seen.length).toBeGreaterThan(0)
        for (let index = 1; index < seen.length; index += 1) {
          expect(rank[seen[index]!]!, seen.join('→')).toBeGreaterThanOrEqual(rank[seen[index - 1]!]!)
        }
        expect(seen.at(-1)).toBe('waiting_user')
      }),
      { numRuns: 3 },
    )
    state.block = true
  })

  it('queued task cards report increasing positions and do not run', async () => {
    state.block = true
    const row = built.db.user((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user.id)!
    const me = { ...row, displayName: row.display_name } as unknown as SessionUser
    const main = built.db.ensureMainTask(me.id)
    // Cards hold the one work slot; a side chat would run regardless of it.
    const dispatch = async (title: string): Promise<string> => {
      const roundId = crypto.randomUUID()
      built.db.createRound(roundId, main.id)
      const card = await built.tasks.dispatch(main, me, roundId, title, title)
      return card.taskId
    }
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), async (extra) => {
        const ids: string[] = [await dispatch('q0')]
        await waitFor(async () => built.db.task(ids[0]!)?.status === 'running')
        for (let index = 1; index <= extra; index += 1) ids.push(await dispatch(`q${index}`))
        for (let index = 1; index <= extra; index += 1) {
          const row = built.db.task(ids[index]!)
          expect(row?.status, JSON.stringify(ids.map((id) => [built.db.task(id)?.status, built.db.task(id)?.queue_position]))).toBe('queued')
          expect(row?.queue_position).toBe(index)
        }
        for (const id of ids) await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/stop`, headers: { cookie } })
        await waitFor(async () => ids.every((id) => built.db.task(id)?.status === 'cancelled'))
      }),
      { numRuns: 3 },
    )
  })
})
