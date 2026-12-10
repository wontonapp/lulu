import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'
import type { ModelMessage } from 'ai'

import { buildApp, type BuiltApp } from '../src/app.js'
import type { SummaryCall } from '../src/context.js'

const SECTIONS = ['1. 用户明确说过的约定和边界', '2. 话题和进展', '3. 文件、网页、临时会话的线索', '4. 称呼和说话方式', '5. 已推翻的旧结论', '6. 试过但失败的做法'].join('\n')

const state = { summaries: 0, prompts: [] as string[], turns: [] as { history: string; prompt: string }[], interject: null as (() => Promise<void>) | null }

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async () => ({ text: JSON.stringify({ level: 'pass', reason: 'x', hit: false }), totalUsage: { inputTokens: 10, outputTokens: 5 } }),
}))

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async (input: { hooks: { setFinished(summary: string): void; signal: AbortSignal }; history: ModelMessage[]; prompt?: unknown }) => {
    state.turns.push({ history: JSON.stringify(input.history), prompt: typeof input.prompt === 'string' ? input.prompt : JSON.stringify(input.prompt) })
    if (state.interject && state.turns.length === 1) { const send = state.interject; state.interject = null; await send() }
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (input.hooks.signal.aborted) throw new Error('aborted')
    input.hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 4_000, outputTokens: 5 } }
  },
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  state.summaries = 0
  state.prompts = []
  state.turns = []
  state.interject = null
})

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-r77-group-'))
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
      modelContextWindow: 17_408,
      modelMaxOutputTokens: 512,
    },
    logger: false,
    contextSummarizer: async (call: SummaryCall) => {
      state.summaries += 1
      state.prompts.push(call.prompt)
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

async function until(check: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

it('compacts group history with speakers, respects covered_to, and serializes two lulus', async () => {
  const { built, admin } = await harness()
  const alice = await user(built, admin, 'alice')
  const bob = await user(built, admin, 'bob')
  const carol = await user(built, admin, 'carol')
  for (const person of [alice, bob, carol]) {
    await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: person.cookie }, payload: { code: '2468' } })
  }
  let groupId = ''
  for (const person of [alice, bob, carol]) {
    const entered = await built.app.inject({ method: 'POST', url: `/api/groups/face/2468/enter`, headers: { cookie: person.cookie } })
    expect(entered.statusCode, entered.body).toBe(200)
    groupId = (entered.json() as { groupId: string }).groupId
  }
  const taskId = { id: built.db.groupById(groupId)!.task_id }
  const send = async (cookie: string, text: string): Promise<void> => {
    const posted = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie }, payload: { text: `@[lulu:${bob.id}] @[lulu:${carol.id}] ${text}` } })
    expect(posted.statusCode, posted.body).toBe(202)
  }

  // 45 条旧消息，越过 40 条上限（直接入库，绕开一分钟 20 条的发送限额）。
  const existing = built.db.messages(taskId.id)
  let seq = (existing.at(-1)?.seq ?? 0) + 1
  for (let index = 0; index < 45; index += 1) {
    const sender = index % 2 === 0 ? alice : bob
    built.db.addMessage({ id: `g${index}`, taskId: taskId.id, role: 'user', senderId: sender.id, text: `第 ${index} 条群消息`, seq })
    seq += 1
  }
  await send(alice.cookie, '开始')
  await until(() => state.summaries > 0 && !built.tasks.busy(taskId.id)).catch((error) => {
    console.error({ turns: state.turns.length, summaries: state.summaries, status: built.db.task(taskId.id)?.status, error: built.db.task(taskId.id)?.error_message, task: taskId.id })
    throw error
  })
  expect(state.summaries).toBe(1)
  // 摘要里带发言者名字，而不是匿名“用户/噜噜”。
  expect(state.prompts.at(-1)).toContain('alice')
  expect(state.prompts.at(-1)).toContain('bob')

  // 并发等锁的第二只也必须用上刚生成的摘要：两只当轮的历史都不含已覆盖旧消息。
  const summary = built.db.activeSummary(taskId.id)!
  const triggerTurns = state.turns.filter((turn) => turn.prompt.includes('开始'))
  expect(triggerTurns).toHaveLength(2)
  for (const turn of triggerTurns) {
    for (const fragment of ['第 0 条群消息', '第 1 条群消息', '第 20 条群消息']) expect(turn.history).not.toContain(fragment)
  }

  // 群聊压缩不写任何人的长期记忆。
  expect(built.db.memories(alice.id)).toHaveLength(0)
  expect(built.db.memories(bob.id)).toHaveLength(0)
  expect(built.db.memories(carol.id)).toHaveLength(0)

  // 后续群轮不再带已覆盖的旧消息。
  const covered = built.db.messages(taskId.id).filter((row) => row.seq <= summary.covered_to).map((row) => row.text.slice(0, 12))
  await send(alice.cookie, '压缩后的一轮')
  await until(() => state.turns.some((turn) => turn.prompt.includes('压缩后的一轮')))
  const turn = state.turns.find((entry) => entry.prompt.includes('压缩后的一轮'))!
  for (const text of covered.slice(0, 5)) expect(turn.history).not.toContain(text)
})
