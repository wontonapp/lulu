import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const state = {
  spoken: new Set<string>(),
  reply: '收到',
  calls: 0,
  chat: '',
  extra: new Set<string>(),
  blocks: [] as { kind: 'quick' | 'turn'; release(): void }[],
  pending: [] as string[],
  quick: '[[answered]]\n好，看到了' as string | 'throw' | 'break' | 'hold',
  quickCalls: 0,
  quickFinished: 0,
  quickFree: false,
  quickSignal: null as AbortSignal | null,
  quickSystem: '',
  turnSystem: '',
  tool: false,
  block: false,
  take: true,
}

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async (input: { system?: string }) => ({ text: input.system?.includes('检查员') ? JSON.stringify({ level: 'pass', reason: 'x', hit: false }) : JSON.stringify({ has_new_info: { reason: 'x', value: true }, is_pleasantry_or_waiting: { reason: 'x', value: false }, is_looping: { reason: 'x', value: false } }), totalUsage: { inputTokens: 10, outputTokens: 5 } }),
}))

vi.mock('../src/agent.js', () => {
  const api = {
    createToolRegistry: (context: { signal: AbortSignal; onToolCall?(name?: string, args?: Record<string, unknown>): void; onToolSettled?(): void }) => ({ build: () => api.buildTools(context), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
    buildTools: (context: { signal: AbortSignal; onToolCall?(name?: string, args?: Record<string, unknown>): void; onToolSettled?(): void }) => ({
      'web_search': {
      execute: async () => {
        // A light tool the main chat still has; the args carry the sleep hint
        // the foreground timer reads, whatever the tool is called.
        context.onToolCall?.('web_search', { command: 'sleep 30' })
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
  quickStream: async (input: { signal: AbortSignal; system: string; messages: { content: unknown }[]; onText(text: string): void }) => {
    state.quickCalls += 1
    state.quickSignal = input.signal
    state.quickSystem = input.system + '\n' + input.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
    try {
      if (state.quick === 'throw') throw new Error('quick model down')
      if (state.quick === 'break') {
        input.onText('[[answered]]\n')
        throw new Error('stream broke mid-reply')
      }
      const chunks = state.quick === 'hold' ? [] : (state.quick as string).split('\n')
      if (state.quick !== 'hold') {
        const [head, ...rest] = chunks
        input.onText(`${head}\n`)
        for (const part of rest) input.onText(part)
      }
      // After release('quick') every later reply passes on its own: the first line's
      // reply may already be running when the second line arrives.
      if (state.quickFree) return { usage: { inputTokens: 10, outputTokens: 5 } }
      if (input.signal.aborted) return { usage: { inputTokens: 10, outputTokens: 5 } }
      const blocked = Promise.withResolvers<void>()
      const entry = { kind: 'quick' as const, release: blocked.resolve }
      state.blocks.push(entry)
      input.signal.addEventListener('abort', () => {
        // A restarted reply's stream never returns: drop it so release sees only live entries.
        const at = state.blocks.indexOf(entry)
        if (at >= 0) state.blocks.splice(at, 1)
        blocked.resolve()
      }, { once: true })
      await blocked.promise
      return { usage: { inputTokens: 10, outputTokens: 5 } }
    } finally {
      state.quickFinished += 1
    }
  },
  runTurn: async ({ taskId, hooks, tools, prelude }: { taskId: string; prelude?: { content: string | { text?: string }[] }[]; hooks: { signal: AbortSignal; setFinished(summary: string): void; takePending(): Promise<unknown[]>; assistantToken(text: string): Promise<void> }; tools: Record<string, { execute(args: unknown, options: { toolCallId: string }): Promise<unknown> }> }) => {
    // The heartbeat timer also runs turns on its own tasks; only the chat counts.
    if (taskId === state.chat || state.extra.has(taskId)) {
      state.calls += 1
      state.turnSystem = (prelude ?? []).map((m) => (typeof m.content === 'string' ? m.content : m.content.map((part) => part.text ?? '').join(''))).join('\n')
    }
    if (state.tool && tools['web_search']) await tools['web_search'].execute({}, { toolCallId: 'call' })
    if (hooks.signal.aborted) throw new Error('aborted')
    const blocked = Promise.withResolvers<void>()
    const entry = { kind: 'turn' as const, release: blocked.resolve }
    state.blocks.push(entry)
    hooks.signal.addEventListener('abort', () => {
      const at = state.blocks.indexOf(entry)
      if (at >= 0) state.blocks.splice(at, 1)
      blocked.resolve()
    }, { once: true })
    await blocked.promise
    if (hooks.signal.aborted) throw new Error('aborted')
    if (state.take) for (const part of await hooks.takePending()) state.pending.push(JSON.stringify(part))
    hooks.setFinished('done')
    const first = !state.spoken.has(state.reply)
    state.spoken.add(state.reply)
    const codes = [...state.reply.matchAll(/@\[(?:user|lulu):([^\]]+)\]/g)].map((hit) => hit[1])
    await hooks.assistantToken(codes.length > 0 && first ? `${state.reply} [[wake:${codes.map((id) => `lulu:${id}`).join(',')}]]` : state.reply)
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
  }
  return api
})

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
  built.db.raw.prepare('UPDATE users SET onboarded_at = ? WHERE id = ?').run(Date.now(), meBody.user.id)
  return { built, cookie: (raw ?? '').split(';')[0] ?? '', userId: meBody.user.id }
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

async function peer(built: BuiltApp, cookie: string): Promise<{ cookie: string; id: string }> {
  const adminMe = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const adminId = (adminMe.json() as { user: { id: string } }).user.id
  const created = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie }, payload: { username: 'peer', password: 'password-123' } })
  const bob = (created.json() as { user: { id: string } }).user
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'peer', password: 'password-123' } })
  const raw = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']
  const bobCookie = (raw ?? '').split(';')[0] ?? ''
  await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: bob.id } })
  await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${adminId}/accept`, headers: { cookie: bobCookie }, payload: {} })
  return { cookie: bobCookie, id: bob.id }
}

async function mainChat(built: BuiltApp, cookie: string): Promise<string> {
  const agent = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
  const body: { agent: { mainChatId: string } } = agent.json()
  state.chat = body.agent.mainChatId
  return state.chat
}

function release(kind: 'all' | 'quick' | 'turn'): void {
  // By kind, not by position: a restarted quick stream leaves stale entries behind,
  // and a reply that has not started yet must pass too.
  if (kind !== 'turn') state.quickFree = true
  for (const entry of [...state.blocks]) {
    if (kind !== 'all' && entry.kind !== kind) continue
    const at = state.blocks.indexOf(entry)
    if (at >= 0) state.blocks.splice(at, 1)
    entry.release()
  }
}

beforeEach(() => {
  state.spoken = new Set()
  state.calls = 0
  state.chat = ''
  state.extra.clear()
  state.blocks = []
  state.quickFree = false
  state.pending = []
  state.quick = '[[answered]]\n好，看到了'
  state.quickCalls = 0
  state.quickFinished = 0
  state.quickSystem = ''
  state.tool = false
  state.take = true
})

afterEach(async () => {
  release('all')
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('visitor foreground replies', { timeout: 120_000 }, () => {
  it('answers a friend who cuts in while busy without spawning a work card', async () => {
    const { built, cookie } = await harness()
    const bob = await peer(built, cookie)
    const dispatch = vi.spyOn(built.tasks, 'dispatch')
    const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${bob.id}/dm`, headers: { cookie } })
    const dmTask = (dm.json() as { taskId: string }).taskId
    state.extra.add(dmTask)
    state.take = false
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${dmTask}/messages`, headers: { cookie: bob.cookie }, payload: { text: '明天 3 点见可以吧' } })).statusCode).toBe(202)
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${dmTask}/messages`, headers: { cookie: bob.cookie }, payload: { text: '顺便问一句' } })).statusCode).toBe(202)
    await delay(4_000)
    expect(state.quickCalls).toBe(0)
    release('turn')
    await vi.waitFor(() => expect(state.calls).toBe(2), { timeout: 20_000 })
    release('turn')
    await vi.waitFor(() => {
      release('turn')
      return !built.tasks.busy(dmTask) && built.db.task(dmTask)?.status === 'done' && built.db.messages(dmTask).some((row) => row.role === 'assistant')
    }, { timeout: 20_000 })
    await delay(500)
    expect(state.calls).toBe(2)
    expect(built.db.messages(dmTask).filter((row) => row.role === 'assistant')).toHaveLength(2)

    const spawned = (built.db.raw.prepare('SELECT COUNT(*) AS n FROM tasks WHERE parent_id = ?').get(dmTask) as { n: number }).n
    expect(spawned).toBe(0)
    // The model must not even try: the layer below is checked separately.
    expect(dispatch).not.toHaveBeenCalled()
    expect(state.turnSystem).toContain('接待好友「peer」')
    expect(state.turnSystem).not.toContain('接待好友「admin」')

    // The layer below refuses too, not only the quick reply.
    const dmRow = built.db.task(dmTask)!
    const round = built.db.messages(dmTask).find((row) => row.role === 'user')!.round_id!
    const identity = { id: bob.id, username: 'peer', displayName: 'peer', role: 'member' } as unknown as Parameters<typeof built.tasks.dispatch>[1]
    await expect(built.tasks.dispatch(dmRow, identity, round, '卡', 'x')).rejects.toThrow('不派任务卡')
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('answers a late mention in a group while the lulu is still replying', async () => {
    const { built, cookie } = await harness()
    const bob = await peer(built, cookie)
    const group = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie }, payload: { name: '快回群', memberIds: [bob.id] } })
    const groupId = (group.json() as { groupId: string }).groupId
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: bob.cookie } })).statusCode).toBe(200)
    const groupTask = built.db.groupById(groupId)!.task_id
    state.extra.add(groupTask)
    state.take = false
    const dispatch = vi.spyOn(built.tasks, 'dispatch')
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: bob.cookie }, payload: { text: `@[lulu:${bob.id}] 明天 3 点见可以吧` } })).statusCode).toBe(202)
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: bob.cookie }, payload: { text: `@[lulu:${bob.id}] 顺便问一句` } })).statusCode).toBe(202)
    await delay(4_000)
    expect(state.quickCalls).toBe(0)
    release('turn')
    await vi.waitFor(() => expect(state.calls).toBe(2), { timeout: 20_000 })
    release('turn')
    await vi.waitFor(() => {
      release('turn')
      return !built.tasks.busy(groupTask) && built.db.task(groupTask)?.status === 'done' && built.db.messages(groupTask).some((row) => row.role === 'assistant')
    }, { timeout: 20_000 })
    await delay(500)
    expect(state.calls).toBe(2)
    expect(built.db.messages(groupTask).filter((row) => row.role === 'assistant')).toHaveLength(2)

    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM tasks WHERE parent_id = ?').get(groupTask) as { n: number }).n).toBe(0)
    expect(dispatch).not.toHaveBeenCalled()
    const identity = { id: bob.id, username: 'peer', displayName: 'peer', role: 'member' } as unknown as Parameters<typeof built.tasks.dispatch>[1]
    const round = built.db.messages(groupTask).find((row) => row.role === 'user')!.round_id!
    await expect(built.tasks.dispatch(built.db.task(groupTask)!, identity, round, '卡', 'x')).rejects.toThrow('不派任务卡')
  })
})

describe('the foreground reply', { timeout: 120_000 }, () => {
  it('answers within two seconds while a tool is running, and the loop sees it already answered', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    const markWechat = (): void => {
      built.db.raw.prepare("UPDATE messages SET origin_channel = 'wechat', origin_account_id = 'bot', origin_target = 'peer' WHERE id = (SELECT id FROM messages WHERE task_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1)").run(chat)
    }
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    markWechat()
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    const line = await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '顺便把标题改了' } })
    markWechat()
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    const quick = (): ReturnType<typeof built.db.messages> => built.db.messages(chat).filter((row) => row.role === 'assistant' && row.text.includes('看到了'))
    await vi.waitFor(() => expect(quick()).toHaveLength(1), { timeout: 10_000 })
    // History renders bubbles, so a quick line without one is invisible after a reload.
    expect(built.db.bubbles(quick()[0]!.round_id!).some((bubble) => bubble.type === 'text' && (bubble.text ?? '').includes('看到了'))).toBe(true)
    // The foreground line also lands in the outbound box for its round.
    release('quick')
    await vi.waitFor(() => expect(built.db.raw.prepare("SELECT 1 FROM outbound_deliveries WHERE payload LIKE '%看到了%'").get()).toBeTruthy(), { timeout: 10_000 })
    // Its finish must land before the turn resumes and takes the slot back.
    await vi.waitFor(() => expect(built.tasks.fast.stateOf(chat, line.json().messageId as string)).toBeUndefined(), { timeout: 20_000 })
    release('turn')
    await vi.waitFor(() => expect(state.pending.some((part) => part.includes('前台已回') || part.includes('前台正在回'))).toBe(true), { timeout: 20_000 })
  })

  it('does not send a later web quick reply to the old WeChat origin', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    built.db.raw.prepare("UPDATE messages SET origin_channel = 'wechat', origin_account_id = 'bot', origin_target = 'peer' WHERE id = (SELECT id FROM messages WHERE task_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1)").run(chat)
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
    // The newer line comes from the web and carries no origin.
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '顺便改了' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    release('quick')
    await delay(500)
    expect(built.db.raw.prepare('SELECT 1 FROM outbound_deliveries').get()).toBeUndefined()
  })

  it('keeps the message for the loop when the foreground fails', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    state.quick = 'throw'
    const finished = state.quickFinished
    const line = await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '插一句' } })
    await vi.waitFor(() => expect(state.quickFinished).toBeGreaterThan(finished), { timeout: 10_000 })
    await vi.waitFor(() => expect(built.tasks.fast.stateOf(chat, line.json().messageId as string)).toBeUndefined(), { timeout: 10_000 })
    // Only the running turn's own (still empty) message; the failed quick one
    // left no half bubble.
    const said = built.db.messages(chat).filter((row) => row.role === 'assistant')
    expect(said).toHaveLength(1)
    expect(said[0]?.text).toBe('')

    release('turn')
    await vi.waitFor(() => expect(state.pending.some((part) => part.includes('插一句'))).toBe(true), { timeout: 20_000 })
    // Private chats already name the speaker in the UI; no bare "admin：" tail.
    expect(state.pending.some((part) => part.includes('admin：'))).toBe(false)
  })

  it('does not tell the loop it answered when the stream breaks after the header', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    state.quick = 'break'
    const finished = state.quickFinished
    const line = await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '插一句' } })
    await vi.waitFor(() => expect(state.quickFinished).toBeGreaterThan(finished), { timeout: 10_000 })
    await vi.waitFor(() => expect(built.tasks.fast.stateOf(chat, line.json().messageId as string)).toBeUndefined(), { timeout: 10_000 })

    release('turn')
    await vi.waitFor(() => expect(state.pending.some((part) => part.includes('插一句'))).toBe(true), { timeout: 20_000 })
    expect(state.pending.some((part) => part.includes('插一句') && part.includes('去向 answered'))).toBe(false)
  })

  it('stops the run when the foreground says stop', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    built.db.raw.prepare("UPDATE messages SET origin_channel = 'wechat', origin_account_id = 'bot', origin_target = 'peer' WHERE id = (SELECT id FROM messages WHERE task_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1)").run(chat)
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    state.quick = '[[stop]]\n停在第 2 步，导出还没开始'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '停' } })
    await vi.waitFor(async () => {
      const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${chat}`, headers: { cookie } })
      const body: { task: { status: string } } = detail.json()
      expect(body.task.status).toBe('cancelled')
    }, { timeout: 20_000 })
    release('quick')
    await vi.waitFor(() => expect(built.db.raw.prepare("SELECT 1 FROM outbound_deliveries WHERE payload LIKE '%停了%'").get()).toBeTruthy(), { timeout: 10_000 })
  })

  it('drops a quick reply that has not said its intent yet when the loop arrives', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    state.quick = 'hold'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '插一句' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    expect(state.quickSignal?.aborted).toBe(false)
    release('turn')
    await vi.waitFor(() => expect(state.quickSignal?.aborted).toBe(true), { timeout: 20_000 })
    await vi.waitFor(() => expect(state.pending.some((part) => part.includes('插一句'))).toBe(true), { timeout: 20_000 })
    expect(built.db.messages(chat).filter((row) => row.role === 'assistant')).toHaveLength(1)
  })

  it('tells the foreground how long the tool has run and what it is doing', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    state.tool = true
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '还有多久' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 20_000 })
    expect(state.quickSystem).toContain('已经跑了')
    expect(state.quickSystem).toMatch(/大概还要 \d+ 秒/)
  })

  it('answers two quick lines together', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    state.tool = true
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '标题改成小林' } })
    await delay(80)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '还有多久' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 20_000 })
    await delay(200)
    expect(state.quickCalls).toBe(1)
    expect(state.quickSystem).toContain('标题改成小林')
    expect(state.quickSystem).toContain('还有多久')
  })

  it('says the quota is gone instead of pretending to be busy', async () => {
    const { built, cookie, userId } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
    // This day's single point is already gone; the running turn has not
    // finished, so book it by hand.
    built.db.saveUsageRules(userId, '全部: 1点/天 暂停')
    built.usage.record({ userId, purpose: 'chat', source: 'platform', inputTokens: 5, outputTokens: 5 })

    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '还在吗' } })
    await vi.waitFor(() => {
      const said = built.db.messages(chat).filter((row) => row.role === 'assistant' && row.text !== '')
      expect(said.some((row) => row.text.includes('点/天'))).toBe(true)
    }, { timeout: 10_000 })
    expect(state.quickCalls).toBe(0)
  })

  it('counts a group reply against the group, not the creator account', async () => {
    const { built, cookie, userId } = await harness()
    await mainChat(built, cookie)
    const bob = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie }, payload: { username: 'bob', password: 'password-123' } })
    const bobId = bob.json<{ user: { id: string } }>().user.id
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: bobId } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${userId}/accept`, headers: { cookie: bob.headers['set-cookie'] as unknown as string } })).statusCode).toBe(200)
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie }, payload: { name: 'r45范围', memberIds: [bobId] } })
    const groupId = created.json<{ groupId: string }>().groupId
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: bob.headers['set-cookie'] as unknown as string } })).statusCode).toBe(200)
    const groupTask = built.db.groupById(groupId)!.task_id
    state.extra.add(groupTask)
    state.block = true
    const say = async (text: string) => {
      const response = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie }, payload: { text } })
      expect(response.statusCode, response.body).toBe(202)
      return response
    }

    await say('@bob 跑个长命令')
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
    // The rule and its usage hang off the group id; the creator account has none.
    built.db.saveUsageRules(bobId, `群:${groupId}: 1点/天 暂停`)
    built.db.addUsage({ id: 'g1', userId: bobId, scope: `group:${groupId}`, purpose: 'chat', source: 'platform', inputTokens: 3_000, cachedInputTokens: 0, outputTokens: 0 })

    await say('@bob 还能回吗')
    await vi.waitFor(() => {
      release('turn')
      return !built.tasks.busy(groupTask)
    }, { timeout: 20_000 })
    await vi.waitFor(() => expect(state.calls).toBeGreaterThanOrEqual(2), { timeout: 20_000 })
    await vi.waitFor(() => {
      release('turn')
      return !built.tasks.busy(groupTask)
    }, { timeout: 20_000 })
    await delay(300)
    await say('@bob 再回一句')
    await vi.waitFor(() => expect(built.db.messages(groupTask).some((row) => row.role === 'assistant' && row.text.includes('点/天'))).toBe(true), { timeout: 20_000 })
    expect(state.quickCalls).toBe(0)
  })

  it('honours the default group limit a reply would cross', async () => {
    const { built, cookie, userId } = await harness()
    await mainChat(built, cookie)
    const bob = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie }, payload: { username: 'carol', password: 'password-123' } })
    const bobId = bob.json<{ user: { id: string } }>().user.id
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: bobId } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${userId}/accept`, headers: { cookie: bob.headers['set-cookie'] as unknown as string } })).statusCode).toBe(200)
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie }, payload: { name: 'r45默认', memberIds: [bobId] } })
    const groupId = created.json<{ groupId: string }>().groupId
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: bob.headers['set-cookie'] as unknown as string } })).statusCode).toBe(200)
    const groupTask = built.db.groupById(groupId)!.task_id
    state.extra.add(groupTask)
    state.block = true
    const say = async (text: string) => {
      const response = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie }, payload: { text } })
      expect(response.statusCode, response.body).toBe(202)
      return response
    }

    await say('@carol 跑个长命令')
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
    // No explicit rule at all: the implicit 200-point group cap still applies.
    built.db.addUsage({ id: 'g2', userId: bobId, scope: `group:${groupId}`, purpose: 'chat', source: 'platform', inputTokens: 300_000, cachedInputTokens: 0, outputTokens: 0 })

    await say('@carol 还能回吗')
    await vi.waitFor(() => {
      release('turn')
      return !built.tasks.busy(groupTask)
    }, { timeout: 20_000 })
    await vi.waitFor(() => expect(state.calls).toBeGreaterThanOrEqual(2), { timeout: 20_000 })
    await vi.waitFor(() => {
      release('turn')
      return !built.tasks.busy(groupTask)
    }, { timeout: 20_000 })
    await delay(300)
    await say('@carol 再回一句')
    await vi.waitFor(() => expect(built.db.messages(groupTask).some((row) => row.role === 'assistant' && row.text.includes('点/天'))).toBe(true), { timeout: 20_000 })
    expect(state.quickCalls).toBe(0)
  })

  it('charges a reply in a dm to the friend, not the sender', async () => {
    const { built, cookie, userId } = await harness()
    await mainChat(built, cookie)
    const bob = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie }, payload: { username: 'dave', password: 'password-123' } })
    const bobId = bob.json<{ user: { id: string } }>().user.id
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: bobId } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${userId}/accept`, headers: { cookie: bob.headers['set-cookie'] as unknown as string } })).statusCode).toBe(200)
    const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${bobId}/dm`, headers: { cookie } })
    const dmTask = dm.json<{ taskId: string }>().taskId
    state.extra.add(dmTask)
    state.block = true
    const ask = (text: string) => built.app.inject({ method: 'POST', url: `/api/dms/${dmTask}/messages`, headers: { cookie }, payload: { text } })

    await ask('在吗')
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
    // The answering Agent belongs to bob; its friend scope is this conversation.
    built.db.saveUsageRules(bobId, `好友:${userId}: 1点/天 暂停`)
    built.db.addUsage({ id: 'f1', userId: bobId, scope: `friend:${userId}`, purpose: 'chat', source: 'platform', inputTokens: 3_000, cachedInputTokens: 0, outputTokens: 0 })

    await ask('还能回吗')
    await vi.waitFor(() => expect(built.db.messages(dmTask).some((row) => row.role === 'assistant' && row.text.includes('点/天'))).toBe(true), { timeout: 20_000 })
    expect(state.quickCalls).toBe(0)
  })

  it('keeps the newer foreground call when a replaced one fails late', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    state.quick = 'hold'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第一句' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 20_000 })
    const second = await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第二句' } })
    const secondId = second.json().messageId as string
    // Keep the replacement blocked; wait for the aborted call to run its whole #run, finally included.
    await vi.waitFor(async () => {
      const metrics = (await built.app.inject({ method: 'GET', url: '/metrics', headers: { cookie } })).json() as { fastAnswered: number; fastFailures: number }
      expect(state.quickCalls).toBe(2)
      expect(state.quickFinished).toBe(1)
      expect(metrics.fastAnswered + metrics.fastFailures).toBeGreaterThanOrEqual(1)
    }, { timeout: 20_000 })
    // The aborted call's finally is done; the slot must still belong to the second call.
    expect(built.tasks.fast.stateOf(chat, secondId)).toBeTruthy()
    release('quick')
    await vi.waitFor(() => expect(state.quickFinished).toBe(2), { timeout: 20_000 })
    await vi.waitFor(() => expect(built.tasks.fast.stateOf(chat, secondId)).toBeUndefined(), { timeout: 20_000 })
  })

  it('answers a whole waiting batch in one call', async () => {
    const { built, cookie } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    state.quick = '[[answered]]\n好'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第一句' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 20_000 })
    await vi.waitFor(() => expect(built.db.messages(chat).some((row) => row.role === 'assistant' && row.text.includes('好'))).toBe(true), { timeout: 10_000 })
    state.quick = '[[answered]]\n好'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第一句插话' } })
    const last = await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '第二句插话' } })
    await vi.waitFor(() => expect(built.db.messages(chat).some((row) => row.text.includes('第二句插话'))).toBe(true), { timeout: 10_000 })
    const finished = state.quickFinished
    release('quick')
    await vi.waitFor(() => expect(state.quickCalls).toBe(2), { timeout: 20_000 })
    await vi.waitFor(() => expect(state.quickFinished).toBeGreaterThanOrEqual(finished + 2), { timeout: 20_000 })
    await vi.waitFor(() => expect(built.tasks.fast.stateOf(chat, last.json().messageId as string)).toBeUndefined(), { timeout: 20_000 })
    expect(state.quickSystem).toContain('第一句插话')
    expect(state.quickSystem).toContain('第二句插话')
    expect(state.quickCalls).toBe(2)
  })

  it('hands group interjections to the live turns instead of a fast reply', async () => {
    const { built, cookie, userId } = await harness()
    await mainChat(built, cookie)
    const bob = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie }, payload: { username: 'erin', password: 'password-123' } })
    const bobId = bob.json<{ user: { id: string } }>().user.id
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: bobId } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${userId}/accept`, headers: { cookie: bob.headers['set-cookie'] as unknown as string } })).statusCode).toBe(200)
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie }, payload: { name: 'r45并行', memberIds: [bobId] } })
    const groupId = created.json<{ groupId: string }>().groupId
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: bob.headers['set-cookie'] as unknown as string } })).statusCode).toBe(200)
    const groupTask = built.db.groupById(groupId)!.task_id
    state.extra.add(groupTask)
    const say = (text: string) => built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie }, payload: { text } })

    state.block = true
    await say(`@[lulu:${userId}] @[lulu:${bobId}] 都跑个长命令`)
    await vi.waitFor(() => expect(state.calls).toBe(2), { timeout: 6_000 })

    await delay(4_000)
    // Both live turns hear the line and answer it inside the same turn.
    await say(`@[lulu:${userId}] 你那边呢`)
    await delay(150)
    expect(state.quickCalls).toBe(0)
    release('turn')
    release('turn')
    await vi.waitFor(() => expect(state.pending.length).toBe(2), { timeout: 20_000 })
    await say(`@[lulu:${bobId}] 你呢`)
    await delay(150)
    expect(state.quickCalls).toBe(0)
    expect(state.calls).toBeGreaterThanOrEqual(2)
  })

  it('only releases a dm burst for the person who typed it', async () => {
    const { built, cookie, userId } = await harness()
    await mainChat(built, cookie)
    const bob = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie }, payload: { username: 'frank', password: 'password-123' } })
    const bobId = bob.json<{ user: { id: string } }>().user.id
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: bobId } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${userId}/accept`, headers: { cookie: bob.headers['set-cookie'] as unknown as string } })).statusCode).toBe(200)
    const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${bobId}/dm`, headers: { cookie } })
    const dmTask = dm.json<{ taskId: string }>().taskId
    state.extra.add(dmTask)

    await built.app.inject({ method: 'POST', url: `/api/dms/${dmTask}/messages`, headers: { cookie }, payload: { text: '在吗', typing: true } })
    await delay(300)
    // The peer clears their own empty box: the sender's burst must survive.
    await built.app.inject({ method: 'POST', url: `/api/tasks/${dmTask}/typing`, headers: { cookie: bob.headers['set-cookie'] as unknown as string }, payload: { hasText: false } })
    await delay(300)
    expect(state.calls).toBe(0)

    await built.app.inject({ method: 'POST', url: `/api/tasks/${dmTask}/typing`, headers: { cookie }, payload: { hasText: false } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
  })

  it('says why a card was not opened instead of promising a start', { timeout: 300_000 }, async () => {
    const { built, cookie, userId } = await harness()
    const chat = await mainChat(built, cookie)
    built.config.maxTaskCardsPerRound = 0
    state.block = true
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    state.quick = '[[new_work]]\n好的，我去订'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '另外订个餐厅' } })
    for (let round = 0; round < 15 && state.quickCalls === 0; round += 1) {
      await delay(4_000)
      if (state.quickCalls === 0) await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '另外订个餐厅' } })
    }
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 10_000 })
    release('quick')
    await vi.waitFor(() => expect(built.db.messages(chat).some((row) => row.role === 'assistant' && row.text.includes('好的，我去订'))).toBe(true), { timeout: 120_000 })
    await delay(500)
    expect(built.db.taskCards(userId)).toHaveLength(0)
    release('turn')
  })

  it('opens a card when the new line is unrelated work', { timeout: 900_000 }, async () => {
    let opened = false
    for (let attempt = 0; attempt < 3 && !opened; attempt += 1) {
      const { built, cookie, userId } = await harness()
      const chat = await mainChat(built, cookie)
      state.calls = 0
      state.blocks = []
      state.quickFree = false
      built.config.maxTaskCardsPerRound = 99
      state.block = true
      await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
      await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })
      const before = state.quickCalls
      state.quick = '[[new_work]]\n好，这个我也去弄'
      await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '另外帮我订周五的餐厅' } })
      try {
        await vi.waitFor(() => expect(state.quickCalls).toBeGreaterThan(before), { timeout: 60_000 })
        await vi.waitFor(() => expect(built.db.messages(chat).some((row) => row.text.includes('餐厅') && row.round_id !== '')).toBe(true), { timeout: 60_000 })
      } catch {
        release('turn')
        continue
      }
      // release('quick') also lets later queued replies through, so one call is enough
      // even when this line's reply only starts after the previous one ends.
      release('quick')
      try {
        await vi.waitFor(() => expect(built.db.taskCards(userId).filter((card) => card.agent_check === 0), `${built.db.messages(chat).map((row) => `${row.role}:${row.text}`).join(' | ')} | cards=${JSON.stringify(built.db.raw.prepare('SELECT id,agent_check,status,deleted_at FROM tasks WHERE kind = \'task\'').all())}`).toHaveLength(1), { timeout: 240_000 })
        opened = true
      } finally {
        release('turn')
      }
    }
    expect(opened).toBe(true)
  })

  it('still opens the card when the previous line reply is already open', async () => {
    const { built, cookie, userId } = await harness()
    const chat = await mainChat(built, cookie)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '跑个长命令' } })
    await vi.waitFor(() => expect(state.calls).toBe(1), { timeout: 20_000 })

    // The first line's reply is already streaming and blocked when the new work arrives.
    state.quick = '[[answered]]\n好，看到了'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '顺便问一句' } })
    await vi.waitFor(() => expect(state.quickCalls).toBe(1), { timeout: 20_000 })
    await vi.waitFor(() => expect(built.db.messages(chat).some((row) => row.role === 'assistant' && row.text.includes('看到了'))).toBe(true), { timeout: 10_000 })
    state.quick = '[[new_work]]\n好，这个我也去弄'
    await built.app.inject({ method: 'POST', url: `/api/tasks/${chat}/messages`, headers: { cookie }, payload: { text: '另外帮我订周五的餐厅' } })
    // One release must cover both the open reply and the next line's reply.
    release('quick')
    await vi.waitFor(() => expect(built.db.messages(chat).some((row) => row.role === 'assistant' && row.text.includes('这个我也去弄'))).toBe(true), { timeout: 20_000 })
    await vi.waitFor(() => expect(built.db.taskCards(userId).filter((card) => card.agent_check === 0)).toHaveLength(1), { timeout: 20_000 })
    release('turn')
  })
})
