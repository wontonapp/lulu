import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import type { SummaryCall } from '../src/context.js'

const SECTIONS = [
  '1. 用户明确说过的约定和边界',
  '2. 话题和进展',
  '3. 文件、网页、临时会话的线索',
  '4. 称呼和说话方式',
  '- 叫老板，先给结论。',
  '5. 已推翻的旧结论',
  '6. 试过但失败的做法',
].join('\n')

const state = { calls: 0, summaries: 0 }

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async (input: { hooks: { setFinished(summary: string): void; signal: AbortSignal } }) => {
    state.calls += 1
    await new Promise((resolve) => setTimeout(resolve, 10))
    if (input.hooks.signal.aborted) throw new Error('aborted')
    input.hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 50_000, outputTokens: 10 } }
  },
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  state.calls = 0
  state.summaries = 0
})

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-r77-trigger-'))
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
      modelContextWindow: 8_192,
      modelMaxOutputTokens: 512,
    },
    logger: false,
    contextSummarizer: async (_call: SummaryCall) => {
      state.summaries += 1
      return { text: SECTIONS, inputTokens: 10, outputTokens: 10 }
    },
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

async function user(built: BuiltApp, admin: string, username: string): Promise<{ cookie: string; id: string }> {
  const created = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username, password: 'password-123' } })
  expect(created.statusCode).toBe(201)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { cookie, id: (me.json() as { user: { id: string } }).user.id }
}

function seed(built: BuiltApp, taskId: string, rounds: number, chars: number): void {
  const rows = built.db.messages(taskId)
  let seq = (rows.at(-1)?.seq ?? 0) + 1
  for (let index = 0; index < rounds; index += 1) {
    const round = `seed-${index}-${seq}`
    built.db.createRound(round, taskId)
    built.db.addMessage({ id: `${round}-u`, taskId, role: 'user', text: `${index}：${'旧'.repeat(chars)}`, roundId: round, seq })
    built.db.addMessage({ id: `${round}-a`, taskId, role: 'assistant', text: '好', roundId: round, seq: seq + 1 })
    seq += 2
  }
}

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

it('does not overflow on the turn that just compressed', async () => {
  const { built, admin } = await harness()
  const alice = await user(built, admin, 'alice')
  built.db.raw.prepare('UPDATE users SET memory_enabled = 1 WHERE id = ?').run(alice.id)
  const task = built.db.ensureMainTask(alice.id)
  seed(built, task.id, 18, 400)
  const hard = built.context.hard({ window: 8_192, output: 512 })
  built.tasks.noteFirstInput(task.id, hard - 40, String(built.config.modelName))
  const before = state.summaries
  const posted = await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie: alice.cookie }, payload: { text: '继续' } })
  expect(posted.statusCode, posted.body).toBe(202)
  await until(() => state.summaries > before && !built.tasks.busy(task.id))
  expect(built.db.task(task.id)?.status).toBe('done')
  expect(built.db.activeSummary(task.id)).toBeDefined()
})

it('keeps one thrash guard per task across runners', async () => {
  const { built } = await harness()
  expect(built.tasks.guard('t1')).toBe(built.tasks.guard('t1'))
  expect(built.tasks.guard('t1')).not.toBe(built.tasks.guard('t2'))
})

it('does not write summary memories when this chat opted out or a non-owner runs the turn', async () => {
  const { built, admin } = await harness()
  const alice = await user(built, admin, 'alice')
  built.db.raw.prepare('UPDATE users SET memory_enabled = 1 WHERE id = ?').run(alice.id)
  const task = built.db.ensureMainTask(alice.id)
  const send = async (who: { cookie?: string; ops?: boolean }, text: string): Promise<void> => {
    seed(built, task.id, 18, 800)
    const before = state.summaries
    const posted = await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: who.ops ? { 'x-api-key': 'test-ops-key' } : { cookie: who.cookie }, payload: { text } })
    expect(posted.statusCode, posted.body).toBe(202)
    await until(() => state.summaries > before && !built.tasks.busy(task.id))
  }

  // 主人自己发，但“这个对话不记”。
  built.db.raw.prepare('UPDATE tasks SET memory_off = 1 WHERE id = ?').run(task.id)
  await send({ cookie: alice.cookie }, '继续')
  expect(built.db.activeSummary(task.id)).toBeDefined()
  expect(built.db.memories(alice.id)).toHaveLength(0)

  // 记忆开关关闭。
  built.db.raw.prepare('UPDATE tasks SET memory_off = 0 WHERE id = ?').run(task.id)
  built.db.raw.prepare('UPDATE users SET memory_enabled = 0 WHERE id = ?').run(alice.id)
  await send({ cookie: alice.cookie }, '再来')
  expect(built.db.memories(alice.id)).toHaveLength(0)

  // 非主人（管理员）触发。
  built.db.raw.prepare('UPDATE users SET memory_enabled = 1 WHERE id = ?').run(alice.id)
  await send({ ops: true }, '运维代发')
  expect(built.db.memories(alice.id)).toHaveLength(0)

  // 主人自己、开关正常时才写。
  await send({ cookie: alice.cookie }, '正常一轮')
  expect(built.db.memories(alice.id).some((row) => row.text.includes('叫老板'))).toBe(true)
})
