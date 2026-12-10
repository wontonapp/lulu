import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { silentText } from '../src/heartbeat.js'

vi.setConfig({ testTimeout: 60_000 })

const state = {
  calls: 0,
  reply: '',
  plain: false,
  lastPrompt: '',
  lastSystem: '',
  lastPrelude: '',
  lastPromptText: '',
  tools: [] as string[],
  gate: null as Promise<void> | null,
  outcome: 'done' as 'done' | 'waiting' | 'interrupted',
}

vi.mock('../src/agent.js', () => {
  const buildTools = () => ({ 'web_search': {}, 'shell_run': {}, 'plan_update': {}, 'task_dispatch': {}, 'ask_user': {}, 'remember': {}, 'deliver': {} })
  return {
    buildTools,
    createToolRegistry: () => ({ build: buildTools, register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  runTurn: async ({ hooks, prelude, prompt, tools }: { hooks: { signal: AbortSignal; assistantToken(text: string): Promise<void>; setFinished(summary: string): void; setWaiting(): void }; prelude?: { content: string | { type: string; text?: string }[] }[]; prompt?: unknown; tools: Record<string, unknown> }) => {
    state.calls += 1
    state.lastPrelude = prelude?.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n') ?? ''
    state.lastPromptText = typeof prompt === 'string' ? prompt : JSON.stringify(prompt)
    state.lastSystem = `${state.lastPrelude}\n${state.lastPromptText}`
    state.lastPrompt = JSON.stringify(prompt)
    state.tools = Object.keys(tools)
    if (state.gate) await state.gate
    if (hooks.signal.aborted) throw new Error('aborted')
    if (state.outcome === 'interrupted') throw new Error('stream timeout')
    if (state.outcome === 'waiting') { hooks.setWaiting(); return { status: 'waiting_user', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } } }
    if (!state.plain) hooks.setFinished('done')
    else hooks.setFinished('')
    if (state.reply) await hooks.assistantToken(state.reply)
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
  }
})

const closers: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  state.calls = 0
  state.plain = false
  state.reply = ''
  state.lastPrompt = ''
  state.lastSystem = ''
  state.lastPrelude = ''
  state.lastPromptText = ''
  state.tools = []
  state.gate = null
  state.outcome = 'done'
})

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-heartbeat-'))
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
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const userId = (me.json() as { user: { id: string } }).user.id
  built.heartbeat.stop()
  built.db.ensureAgent(userId)
  built.db.raw.prepare('UPDATE users SET onboarded_at = ? WHERE id = ?').run(Date.now(), userId)
  built.db.raw.prepare("UPDATE agents SET heartbeat_enabled = 0 WHERE user_id != ?").run(userId)
  built.db.raw.prepare("UPDATE agents SET heartbeat_list = '看看有没有新情况' WHERE user_id = ?").run(userId)
  return { built, cookie, userId }
}

const at = (hour: number): number => Date.parse(`2026-12-04T${String(hour).padStart(2, '0')}:00:00+08:00`)

async function until(check: () => boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timeout')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

const notifyCount = (built: BuiltApp, userId: string): number =>
  (built.db.raw.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = 'agent_check'").get(userId) as { n: number }).n

function connector(built: BuiltApp, userId: string, id: string, name: string, catalogId: string | null, tools: { name: string; description: string; readOnly?: boolean }[]): void {
  built.db.raw.prepare("INSERT INTO connectors (id, user_id, kind, source, catalog_id, name, ref, status, tools_json, created_at, updated_at) VALUES (?, ?, 'mcp_remote', 'url', ?, ?, 'https://x.test/mcp', 'active', ?, 1, 1)")
    .run(id, userId, catalogId, name, JSON.stringify(tools))
}

describe('heartbeat', () => {
  it('writes a bubble and carries roundId for live updates', async () => {
    const { built, userId } = await harness()
    const main = built.db.ensureMainTask(userId).id
    const notices: { roundId?: string }[] = []
    const leave = built.log.subscribe(main, (event) => {
      if (event.kind === 'task.notice') notices.push(event.payload as { roundId?: string })
    })
    state.reply = '有新情况。'
    await built.heartbeat.tick(at(12))
    await until(() => built.db.messages(main).some((row) => row.text.includes('新情况')))
    const round = built.db.messages(main).find((row) => row.text.includes('新情况'))!.round_id!
    expect(built.db.bubbles(round).some((bubble) => bubble.type === 'text' && bubble.text?.includes('新情况'))).toBe(true)
    await until(() => notices.length > 0)
    expect(notices[0]?.roundId).toBe(round)
    leave()
  })

  it('does not wake for background memories alone', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    built.db.addMemory({ id: 'm1', userId, text: '喜欢手冲咖啡', scope: 'about_me' })
    await built.heartbeat.tick(at(12))
    expect(state.calls).toBe(0)
    expect(built.db.taskCards(userId)).toHaveLength(0)
  })

  it('skips a memory when memory is off', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    built.db.raw.prepare('UPDATE users SET memory_enabled = 0 WHERE id = ?').run(userId)
    built.db.addMemory({ id: 'm1', userId, text: '喜欢手冲咖啡', scope: 'about_me' })
    await built.heartbeat.tick(at(12))
    expect(state.calls).toBe(0)
    expect(built.db.taskCards(userId)).toHaveLength(0)
  })

  it('carries each repeating block once: list in L3, memory in the dynamic block', async () => {
    const { built, userId } = await harness()
    built.db.addMemory({ id: 'm1', userId, text: '喜欢手冲咖啡', scope: 'about_me' })
    await built.heartbeat.tick(at(12))
    await until(() => state.calls > 0)
  })

  it('counts a skill connector such as WeCom as a source', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("INSERT INTO connectors (id, user_id, kind, source, catalog_id, name, ref, tools_json, created_at, updated_at) VALUES ('c1', ?, 'mcp_remote', 'catalog', 'wecom', '企业微信', 'x', ?, 1, 1)").run(userId, JSON.stringify([{ name: 'list', description: 'x', readOnly: true }]))
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1)
    expect(state.lastPrompt).toContain('企业微信')
  })

  it('ignores the builtin help skill as a trigger', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    connector(built, userId, 'help', '怎么用噜噜', 'zings-help', [{ name: 'read_help', description: 'x', readOnly: true }])
    await built.heartbeat.tick(at(12))
    expect(state.calls).toBe(0)
    expect(built.db.taskCards(userId)).toHaveLength(0)
  })

  it('wakes when a connector has a read-only tool', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    connector(built, userId, 'mail', '邮箱', null, [{ name: 'list', description: 'x', readOnly: true }])
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1 && built.db.taskCards(userId).length === 0)
  })

  it('sends one message and one notification when there is something', async () => {
    const { built, userId } = await harness()
    const main = built.db.ensureMainTask(userId).id
    state.plain = true
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1 && built.db.taskCards(userId).length === 0)
    state.plain = false
    expect(state.lastSystem).toContain('检查项')
    expect(state.lastSystem).toContain('HEARTBEAT_OK')
    expect(state.tools).not.toContain('shell_run')
    expect(state.tools).not.toContain('task_dispatch')
    expect(state.tools).not.toContain('ask_user')
    expect(state.tools).not.toContain('remember')
    expect(state.tools).not.toContain('deliver')
    state.reply = '邮箱里有 3 封没读的，其中 1 封是发票。'
    await built.heartbeat.tick(at(13))
    await until(() => built.db.messages(main).some((row) => row.text.includes('发票')))
    expect(built.db.messages(main).filter((row) => row.role === 'assistant')).toHaveLength(1)
    expect(notifyCount(built, userId)).toBe(1)

    await built.heartbeat.tick(at(14))
    await until(() => built.db.taskCards(userId).length === 0)
    expect(built.db.messages(main).filter((row) => row.role === 'assistant')).toHaveLength(1)
    expect(notifyCount(built, userId)).toBe(1)
    expect(built.db.ownerRequestsFor(main)).toHaveLength(0)
    expect(built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND type = 'owner_ask'").get(main)).toEqual({ n: 0 })
  })

  it('leaves no card when the model said nothing', async () => {
    const { built, userId } = await harness()
    state.reply = 'HEARTBEAT_OK'
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1 && built.db.taskCards(userId).length === 0)
    expect(notifyCount(built, userId)).toBe(0)
    expect(built.db.messages(built.db.ensureMainTask(userId).id).filter((row) => row.role === 'assistant')).toHaveLength(0)
  })

  it('stays asleep during quiet hours', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_last_at = NULL, quiet_hours = '22:00-08:00' WHERE user_id = ?").run(userId)
    await built.heartbeat.tick(at(23))
    expect(state.calls).toBe(0)
    await built.heartbeat.tick(at(7))
    expect(state.calls).toBe(0)
  })

  it('wakes once after a long stop, not once per missed interval', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_last_at = ?, quiet_hours = '22:00-08:00' WHERE user_id = ?").run(at(9), userId)
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1)
    await built.heartbeat.tick(at(12))
    expect(state.calls).toBe(1)
    await until(() => notifyCount(built, userId) === 1)
    expect(built.db.taskCards(userId)).toHaveLength(0)
  })

  it('does not run twice when two ticks overlap', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_last_at = NULL, quiet_hours = '22:00-08:00' WHERE user_id = ?").run(userId)
    const gate = Promise.withResolvers<void>()
    state.gate = gate.promise
    const first = built.heartbeat.tick(at(12))
    const second = built.heartbeat.tick(at(12))
    await until(() => state.calls === 1)
    gate.resolve()
    state.gate = null
    await Promise.all([first, second])
    await until(() => notifyCount(built, userId) === 1)
    expect(state.calls).toBe(1)
    expect(notifyCount(built, userId)).toBe(1)
  })

  it('drops stale heartbeat cards on restart', async () => {
    const { built, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'stale', userId, kind: 'task', parentId: main.id, agentCheck: true, title: '心跳', prompt: '看', status: 'interrupted' })
    expect(built.db.task('stale')).toBeTruthy()
    built.tasks.recover()
    expect(built.db.task('stale')).toBeUndefined()
  })

  it('carries the persona and the owner name into the wake-up', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET name = '橘子', persona = '说话像熟同事，短句直给', heartbeat_list = '看看我的任务' WHERE user_id = ?").run(userId)
    built.db.raw.prepare("UPDATE users SET pref_name = '阿杰' WHERE id = ?").run(userId)
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1)
    expect(state.lastSystem).toContain('橘子')
    expect(state.lastSystem).toContain('性格和称呼：说话像熟同事，短句直给')
    expect(state.lastSystem).toContain('阿杰')
    expect(state.tools).not.toContain('plan_update')
  })

  it('keeps the quiet rule when the owner asks for detailed replies', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE users SET pref_reply = '详细分点汇报' WHERE id = ?").run(userId)
    state.reply = 'HEARTBEAT_OK'
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1)
    expect(notifyCount(built, userId)).toBe(0)
  })

  it('puts the actual question into a waiting reminder', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'report', userId, kind: 'task', parentId: main.id, depth: 1, title: '月度总结', prompt: 'x', status: 'waiting_user' })
    const roundId = randomUUID()
    built.db.createRound(roundId, 'report')
    built.db.addBubble({ id: 'q', roundId, taskId: 'report', type: 'ask', questionId: 'q', text: '导成 PDF 还是 Word？' })
    await built.heartbeat.tick(at(18))
    await until(() => state.calls === 1)
    expect(state.lastSystem).toContain('导成 PDF 还是 Word？')
  })

  it('folds a multi-line question onto one line', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'report', userId, kind: 'task', parentId: main.id, depth: 1, title: '月度总结', prompt: 'x', status: 'waiting_user' })
    const roundId = randomUUID()
    built.db.createRound(roundId, 'report')
    built.db.addBubble({ id: 'q', roundId, taskId: 'report', type: 'ask', questionId: 'q', text: '导出\nPDF 还是 Word？' })
    await built.heartbeat.tick(at(18))
    await until(() => state.calls === 1)
    expect(state.lastSystem).toContain('导出 PDF 还是 Word？')
    expect(state.lastSystem).not.toContain('导出\nPDF')
  })

  it('hides a question that contains a secret', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'report', userId, kind: 'task', parentId: main.id, depth: 1, title: '月度总结', prompt: 'x', status: 'waiting_user' })
    const roundId = randomUUID()
    built.db.createRound(roundId, 'report')
    built.db.addBubble({ id: 'q', roundId, taskId: 'report', type: 'ask', questionId: 'q', text: 'key 是 sk-abcdefgh12345678，填哪个？' })
    await built.heartbeat.tick(at(18))
    await until(() => state.calls === 1)
    expect(state.lastSystem).toContain('月度总结')
    expect(state.lastSystem).not.toContain('sk-abcdefgh12345678')
    expect(state.lastSystem).not.toContain('填哪个？')
  })

  it('has no colon when a waiting task has no question', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'empty', userId, kind: 'task', parentId: main.id, depth: 1, title: '空等', prompt: 'x', status: 'waiting_user' })
    await built.heartbeat.tick(at(18))
    await until(() => state.calls === 1)
    const line = state.lastSystem.split('\n').find((one) => one.includes('空等')) ?? ''
    expect(line).toContain('「空等」')
    expect(line.endsWith('：')).toBe(false)
  })

  it('cuts a long question at 120 characters', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'long', userId, kind: 'task', parentId: main.id, depth: 1, title: '长问题', prompt: 'x', status: 'waiting_user' })
    const roundId = randomUUID()
    built.db.createRound(roundId, 'long')
    built.db.addBubble({ id: 'q', roundId, taskId: 'long', type: 'ask', questionId: 'q', text: '问'.repeat(200) })
    await built.heartbeat.tick(at(18))
    await until(() => state.calls === 1)
    expect(state.lastSystem).toContain('问'.repeat(120))
    expect(state.lastSystem).not.toContain('问'.repeat(121))
  })

  it("leaves another user's waiting card out", async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare("UPDATE agents SET heartbeat_list = '' WHERE user_id = ?").run(userId)
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'mine', userId, kind: 'task', parentId: main.id, depth: 1, title: '我的卡', prompt: 'x', status: 'waiting_user' })
    built.db.createUser({ id: 'other', username: 'other', displayName: 'other', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    const otherMain = built.db.ensureMainTask('other')
    built.db.createTask({ id: 'theirs', userId: 'other', kind: 'task', parentId: otherMain.id, depth: 1, title: '别人的卡', prompt: 'x', status: 'waiting_user' })
    built.db.createTask({ id: 'friend', userId, kind: 'friend', parentId: main.id, title: '好友卡', prompt: 'x', status: 'waiting_user' })
    built.db.createTask({ id: 'group', userId, kind: 'group', parentId: main.id, title: '群卡', prompt: 'x', status: 'waiting_user' })
    await built.heartbeat.tick(at(18))
    await until(() => state.calls === 1)
    expect(state.lastSystem).not.toContain('别人的卡')
    expect(state.lastSystem).not.toContain('好友卡')
    expect(state.lastSystem).not.toContain('群卡')
  })

  it('filters an already reminded waiting task before calling the model', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare('UPDATE agents SET heartbeat_list = \'\' WHERE user_id = ?').run(userId)
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'taffy', userId, kind: 'task', parentId: main.id, depth: 1, title: 'taffy', prompt: 'x', status: 'waiting_user' })
    state.reply = '「taffy」在等你回答'
    await built.heartbeat.tick(at(18))
    await until(() => notifyCount(built, userId) === 1)
    const calls = state.calls
    state.reply = '「taffy」那件事还在等你回复'
    await built.heartbeat.tick(at(19))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(state.calls).toBe(calls)
    expect(notifyCount(built, userId)).toBe(1)
    built.db.setTaskStatus('taffy', 'cancelled')
    await built.heartbeat.tick(at(20))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(state.calls).toBe(calls)
    expect(notifyCount(built, userId)).toBe(1)
  })

  it('lets new connector content through after an earlier reminder', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare('UPDATE agents SET heartbeat_list = \'\' WHERE user_id = ?').run(userId)
    built.db.raw.prepare("INSERT INTO connectors (id, user_id, kind, source, name, ref, tools_json, created_at, updated_at) VALUES ('mail', ?, 'email', 'catalog', '邮箱', 'a@example.com', ?, ?, ?)").run(userId, JSON.stringify([{ name: 'mail_list', readOnly: true }]), Date.now(), Date.now())
    state.reply = '有封紧急邮件'
    await built.heartbeat.tick(at(18))
    await until(() => notifyCount(built, userId) === 1)
    state.reply = '又来一封紧急邮件'
    await built.heartbeat.tick(at(19))
    await until(() => notifyCount(built, userId) === 2)
  })

  it('lets the same task ask again after a newer question', async () => {
    const { built, userId } = await harness()
    built.db.raw.prepare('UPDATE agents SET heartbeat_list = \'\' WHERE user_id = ?').run(userId)
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'taffy', userId, kind: 'task', parentId: main.id, depth: 1, title: 'taffy', prompt: 'x', status: 'waiting_user' })
    state.reply = '「taffy」在等回答'
    await built.heartbeat.tick(at(18))
    await until(() => notifyCount(built, userId) === 1)
    built.db.raw.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(Date.now() + 1, 'taffy')
    await built.heartbeat.tick(at(19))
    await until(() => notifyCount(built, userId) === 2)
  })

  it('drops the reminder when the waiting task is stopped while the model runs', async () => {
    const { built, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'taffy', userId, kind: 'task', parentId: main.id, depth: 1, title: 'taffy', prompt: 'x', status: 'waiting_user' })
    state.reply = '「taffy」还在等你'
    const gate = Promise.withResolvers<void>()
    state.gate = gate.promise
    await built.heartbeat.tick(at(18))
    await until(() => state.calls === 1)
    built.db.setTaskStatus('taffy', 'cancelled')
    gate.resolve()
    const cards = (): number => (built.db.raw.prepare('SELECT COUNT(*) AS n FROM tasks WHERE user_id = ? AND agent_check = 1').get(userId) as { n: number }).n
    await until(() => cards() === 0)
    expect(notifyCount(built, userId)).toBe(0)
  })

  it('releases busy and deletes the card after waiting_user', async () => {
    const { built, userId } = await harness()
    state.outcome = 'waiting'
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1 && built.db.taskCards(userId).length === 0)
    state.outcome = 'done'
    state.reply = '后来有情况。'
    await built.heartbeat.tick(at(13))
    await until(() => state.calls === 2)
  })

  it('releases busy and deletes the card after an interrupted turn', async () => {
    const { built, userId } = await harness()
    state.outcome = 'interrupted'
    await built.heartbeat.tick(at(12))
    await until(() => state.calls === 1 && built.db.taskCards(userId).length === 0)
    state.outcome = 'done'
    state.reply = '后来有情况。'
    await built.heartbeat.tick(at(13))
    await until(() => state.calls === 2)
  })

  it('keeps heartbeat cards out of task lists and exports', async () => {
    const { built, userId } = await harness()
    const main = built.db.ensureMainTask(userId)
    built.db.createTask({ id: 'hb', userId, kind: 'task', parentId: main.id, agentCheck: true, title: '心跳', prompt: '看', status: 'running' })
    expect(built.db.tasksByUser(userId, { limit: 50 }).map((row) => row.id)).not.toContain('hb')
    expect(built.db.exportTasks(userId).map((row) => row.id)).not.toContain('hb')
  })

  it('drops the daily limit fields and keeps quiet hours editable', async () => {
    const { built, cookie, userId } = await harness()
    const view = await built.app.inject({ method: 'GET', url: '/api/agent/heartbeat', headers: { cookie } })
    expect(view.statusCode).toBe(200)
    expect(view.json()).toMatchObject({ enabled: true, quietHours: '22:00-08:00', intervalMinutes: 30 })
    expect(view.json()).not.toHaveProperty('perDay')
    expect(view.json()).not.toHaveProperty('window')
    const columns = (built.db.raw.prepare("PRAGMA table_info('agents')").all() as unknown as { name: string }[]).map((row) => row.name)
    expect(columns).not.toContain('check_per_day')
    expect(columns).not.toContain('check_enabled')

    const patch = await built.app.inject({ method: 'PATCH', url: '/api/agent/heartbeat', headers: { cookie }, payload: { quietHours: '21:30-07:15', perDay: 9 } })
    expect(patch.statusCode).toBe(200)
    expect(patch.json().quietHours).toBe('21:30-07:15')
    const clear = await built.app.inject({ method: 'PATCH', url: '/api/agent/heartbeat', headers: { cookie }, payload: { list: '' } })
    expect(clear.statusCode).toBe(200)
    expect(clear.json().list).toBe('')
    const bad = await built.app.inject({ method: 'PATCH', url: '/api/agent/heartbeat', headers: { cookie }, payload: { quietHours: '10:00-10:00' } })
    expect(bad.statusCode).toBe(400)

    built.db.raw.prepare('DELETE FROM agents WHERE user_id = ?').run(userId)
    const fresh = built.db.ensureAgent(userId)
    expect(fresh.heartbeat_enabled).toBe(1)
    expect(fresh.quiet_hours).toBe('22:00-08:00')
    expect(fresh.heartbeat_list).toBe('')
    expect(fresh.heartbeat_last_at).toBeNull()
  })
})

describe('heartbeat silence', () => {
  it('treats both tokens as nothing, even with a short note', () => {
    expect(silentText('HEARTBEAT_OK')).toBeNull()
    expect(silentText('NO_REPLY')).toBeNull()
    expect(silentText('HEARTBEAT_OK。邮箱里有 2 封。')).toBeNull()
  })

  it('keeps a long alert and strips the token', () => {
    const text = silentText(`HEARTBEAT_OK ${'详情'.repeat(200)}`)
    expect(text?.startsWith('详情')).toBe(true)
    expect(text).not.toContain('HEARTBEAT_OK')
  })
})
