import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import type { TurnHooks } from '../src/agent.js'

const state = { reported: true }

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async (input: { hooks: TurnHooks }) => {
      input.hooks.setFinished('done')
      await input.hooks.assistantToken('这是一句回答，用来量输出长度。')
      return state.reported
        ? { status: 'done', hitLimit: false, usageReported: true, usage: { inputTokens: 120, outputTokens: 30 } }
        : { status: 'done', hitLimit: false, usageReported: false, usage: { inputTokens: 0, outputTokens: 0 } }
    },
  }
})

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-usage-'))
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
  return { built, cookie: ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? '' }
}

async function run(built: BuiltApp, cookie: string): Promise<void> {
  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '你好' } })
  expect(created.statusCode).toBe(201)
  const taskId = (created.json() as { task: { id: string } }).task.id
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (['done', 'failed'].includes(built.db.task(taskId)?.status ?? '')) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('task did not finish')
}

describe('usage ledger', () => {
  it('records exactly what the gateway reported', async () => {
    state.reported = true
    const { built, cookie } = await harness()
    await run(built, cookie)
    const row = built.db.raw.prepare('SELECT input_tokens, output_tokens, estimated, scope FROM model_usage ORDER BY created_at DESC LIMIT 1').get() as { input_tokens: number; output_tokens: number; estimated: number; scope: string }
    expect(row).toMatchObject({ input_tokens: 120, output_tokens: 30, estimated: 0, scope: 'self' })
  })

  it('estimates input and output when the gateway sends no usage', async () => {
    state.reported = false
    const { built, cookie } = await harness()
    await run(built, cookie)
    const row = built.db.raw.prepare('SELECT input_tokens, output_tokens, estimated FROM model_usage ORDER BY created_at DESC LIMIT 1').get() as { input_tokens: number; output_tokens: number; estimated: number }
    expect(row.estimated).toBe(1)
    expect(row.input_tokens).toBeGreaterThan(0)
    expect(row.output_tokens).toBeGreaterThan(0)
  })

  it('pauses on the repaired count', async () => {
    state.reported = true
    const { built, cookie } = await harness()
    const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user.id as string
    built.db.saveUsageRules(me, '全部: 1点/天 暂停')
    built.db.addUsage({ id: 'u', userId: me, scope: 'self', purpose: 'chat', source: 'platform', inputTokens: 2_000, cachedInputTokens: 0, outputTokens: 0 })
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '第二句' } })
    const taskId = (created.json() as { task: { id: string } }).task.id
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline) {
      if (built.db.task(taskId)?.status === 'failed') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(built.db.task(taskId)?.error_category).toBe('quota_exceeded')
  })
})
