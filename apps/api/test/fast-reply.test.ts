import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const state = {
  calls: 0,
  chat: '',
  blocks: [] as (() => void)[],
  pending: [] as string[],
  quick: '[[answered]]\n好，看到了' as string | 'throw' | 'hold',
  quickCalls: 0,
  quickSignal: null as AbortSignal | null,
  quickSystem: '',
  tool: false,
}

vi.mock('../src/agent.js', () => ({
  buildTools: (context: { signal: AbortSignal; onToolCall?(name?: string, args?: Record<string, unknown>): void; onToolSettled?(): void }) => ({
    'shell.run': {
      execute: async () => {
        context.onToolCall?.('shell.run', { command: 'sleep 30' })
        const gate = Promise.withResolvers<void>()
        const timer = setTimeout(gate.resolve, 30_000)
        context.signal.addEventListener('abort', () => {
          clearTimeout(timer)
          gate.resolve()
        }, { once: true })
        await gate.promise
        context.onToolSettled?.()
        return { ok: true }
      },
    },
  }),
  classifyError: () => 'tool_failed',
  quickStream: async (input: { signal: AbortSignal; system: string; onText(text: string): void }) => {
    state.quickCalls += 1
    state.quickSignal = input.signal
    state.quickSystem = input.system
    if (state.quick === 'throw') throw new Error('quick model down')
    const chunks = state.quick === 'hold' ? [] : (state.quick as string).split('\n')
    if (state.quick !== 'hold') {
      const [head, ...rest] = chunks
      input.onText(`${head}\n`)
      for (const part of rest) input.onText(part)
    }
    const blocked = Promise.withResolvers<void>()
    state.blocks.push(blocked.resolve)
    input.signal.addEventListener('abort', () => blocked.resolve(), { once: true })
    await blocked.promise
    return { usage: { inputTokens: 10, outputTokens: 5 } }
  },
  runTurn: async ({ taskId, hooks, tools }: { taskId: string; hooks: { signal: AbortSignal; setFinished(summary: string): void; takePending(): Promise<unknown[]> }; tools: Record<string, { execute(args: unknown, options: { toolCallId: string }): Promise<unknown> }> }) => {
    // The agent-check timer also runs turns on its own tasks; only the chat counts.
    if (taskId === state.chat) state.calls += 1
    if (state.tool && tools['shell.run']) await tools['shell.run'].execute({}, { toolCallId: 'call' })
    if (hooks.signal.aborted) throw new Error('aborted')
    const blocked = Promise.withResolvers<void>()
    state.blocks.push(blocked.resolve)
    hooks.signal.addEventListener('abort', () => blocked.resolve(), { once: true })
    await blocked.promise
    if (hooks.signal.aborted) throw new Error('aborted')
    for (const part of await hooks.takePending()) state.pending.push(JSON.stringify(part))
    hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-fast-reply-'))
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
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: (raw ?? '').split(';')[0] ?? '' } })
  const meBody: { user: { id: string } } = me.json()
  return { built, cookie: (raw ?? '').split(';')[0] ?? '', userId: meBody.user.id }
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

function release(kind: 'all' | 'quick' | 'turn'): void {
  if (kind === 'all') {
    for (const resolve of state.blocks.splice(0)) resolve()
    return
  }
  // Quick replies are pushed last, the turn first.
  const at = kind === 'quick' ? state.blocks.length - 1 : 0
  const [resolve] = state.blocks.splice(at, 1)
  resolve?.()
}

beforeEach(() => {
  state.calls = 0
  state.chat = ''
  state.blocks = []
  state.pending = []
  state.quick = '[[answered]]\n好，看到了'
  state.quickCalls = 0
  state.quickSystem = ''
  state.tool = false
})

afterEach(async () => {
  release('all')
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('the foreground reply', () => {
  it('answers within two seconds while a tool is running, and the loop sees it already answered', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 10_000 })

    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '顺便把标题改了' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    const quick = built.db.messages(chat).filter((row) => row.role === 'assistant' && row.text.includes('看到了'))
    expect(quick).toHaveLength(1)
    // History renders bubbles, so a quick line without one is invisible after a reload.
    expect(built.db.bubbles(quick[0]!.round_id!).some((bubble) => bubble.type === 'text' && (bubble.text ?? '').includes('看到了'))).toBe(true)

    release('quick')
    await delay(100)
    release('turn')
    await delay(100)
    expect(state.pending.some((part) => part.includes('前台已回') || part.includes('前台正在回'))).toBe(true)
  })

  it('keeps the message for the loop when the foreground fails', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 10_000 })

    state.quick = 'throw'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '插一句' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    await delay(100)
    // Only the running turn's own (still empty) message; the failed quick one
    // left no half bubble.
    const said = built.db.messages(chat).filter((row) => row.role === 'assistant')
    expect(said).toHaveLength(1)
    expect(said[0]?.text).toBe('')

    release('turn')
    await delay(100)
    expect(state.pending.some((part) => part.includes('插一句'))).toBe(true)
  })

  it('stops the run when the foreground says stop', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 10_000 })

    state.quick = '[[stop]]\n停在第 2 步，导出还没开始'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '停' } })
    await vi.waitFor(async () => {
      const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${chat}`, headers: { cookie } })
      const body: { task: { status: string } } = detail.json()
      expect(body.task.status).toBe('cancelled')
    }, { timeout: 10_000 })
  })

  it('drops a quick reply that has not said its intent yet when the loop arrives', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 10_000 })

    state.quick = 'hold'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '插一句' } })
    await delay(2_300)
    expect(state.quickSignal?.aborted).toBe(false)
    release('turn')
    await delay(150)
    expect(state.quickSignal?.aborted).toBe(true)
    expect(state.pending.some((part) => part.includes('插一句'))).toBe(true)
    expect(built.db.messages(chat).filter((row) => row.role === 'assistant')).toHaveLength(1)
  })

  it('tells the foreground how long the tool has run and what it is doing', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    state.tool = true
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 10_000 })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '还有多久' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    await delay(200)
    expect(state.quickSystem).toContain('已经跑了')
    expect(state.quickSystem).toMatch(/大概还要 \d+ 秒/)
    expect(state.quickSystem).toContain('别说“已经改好”')
  })

  it('answers two quick lines together', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    state.tool = true
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 10_000 })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '标题改成小林' } })
    await delay(80)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '还有多久' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    await delay(200)
    expect(state.quickCalls).toBe(1)
    expect(state.quickSystem).toContain('标题改成小林')
    expect(state.quickSystem).toContain('还有多久')
  })

  it('says the quota is gone instead of pretending to be busy', async () => {
    const { built, cookie, userId } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 10_000 })
    // This day's single point is already gone; the running turn has not
    // finished, so book it by hand.
    built.db.saveUsageRules(userId, '全部: 1点/天 暂停')
    built.usage.record({ userId, purpose: 'chat', source: 'platform', inputTokens: 5, outputTokens: 5 })

    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '还在吗' } })
    await vi.waitFor(() => {
      const said = built.db.messages(chat).filter((row) => row.role === 'assistant' && row.text !== '')
      expect(said.map((row) => row.text).join('\n')).toContain('额度用完了')
    }, { timeout: 10_000 })
    expect(state.quickCalls).toBe(0)
  })

  it('opens a card when the new line is unrelated work', async () => {
    const { built, cookie, userId } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 10_000 })

    state.quick = '[[new_work]]\n好，这个我也去弄'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '另外帮我订周五的餐厅' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    release('quick')
    await delay(150)
    // The agent-check timer may have opened a card of its own.
    expect(built.db.taskCards(userId).filter((card) => card.agent_check === 0)).toHaveLength(1)
  })
})
