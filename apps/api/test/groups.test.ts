import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import type { ToolContext } from '../src/tools.js'
import { executeTool } from '../src/tools.js'
import { buildApp, type BuiltApp } from '../src/app.js'

const state = {
  spoken: new Set<string>(), calls: 0, groupTasks: new Set<string>(), lastSystem: '', lastTools: [] as string[], prompts: [] as string[], reply: '收到', hold: false, blocks: [] as (() => void)[] }

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async (input: { system?: string }) => ({ text: input.system?.includes('检查员') ? JSON.stringify({ level: 'pass', reason: 'x', hit: false }) : JSON.stringify({ has_new_info: { reason: 'x', value: true }, is_pleasantry_or_waiting: { reason: 'x', value: false }, is_looping: { reason: 'x', value: false } }), totalUsage: { inputTokens: 10, outputTokens: 5 } }),
}))

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async (input: { taskId: string; hooks: TurnHooks; prelude?: { content: string | { type: string; text?: string }[] }[]; tools: Record<string, unknown>; prompt?: unknown }) => {
      // The heartbeat timer also runs turns on its own tasks; only groups count.
      if (state.groupTasks.has(input.taskId)) {
        state.calls += 1
        state.prompts.push(JSON.stringify(input.prompt))
      state.lastSystem = (input.prelude ?? []).map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n')
        state.lastTools = Object.keys(input.tools)
      }
      if (input.hooks.signal.aborted) throw new Error('aborted')
      if (state.hold) {
        const blocked = Promise.withResolvers<void>()
        state.blocks.push(blocked.resolve)
        input.hooks.signal.addEventListener('abort', () => blocked.resolve(), { once: true })
        await blocked.promise
      }
      if (input.hooks.signal.aborted) throw new Error('aborted')
      input.hooks.setFinished('done')
      const said = state.reply
      const codes = [...said.matchAll(/@\[(?:user|lulu):([^\]]+)\]/g)].map((hit) => hit[1])
      const first = !state.spoken.has(said)
      state.spoken.add(said)
      await input.hooks.assistantToken(codes.length > 0 && first ? `${said} [[wake:${codes.map((id) => `lulu:${id}`).join(',')}]]` : said)
      return { status: 'done', hitLimit: false, usage: { inputTokens: 120, outputTokens: 30 } }
    },
  }
})
const closers: (() => Promise<void>)[] = []
const apps: BuiltApp[] = []

async function harness(concurrent = 4): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-groups-'))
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
      defaultQuota: { maxConcurrentTasks: concurrent, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function user(built: BuiltApp, admin: string, username: string): Promise<{ cookie: string; id: string }> {
  const created = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username, password: 'password-123' } })
  expect(created.statusCode).toBe(201)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const body: { user: { id: string } } = me.json()
  return { cookie, id: body.user.id }
}

async function until(check: () => Promise<boolean> | boolean, ms = 20_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

async function friend(built: BuiltApp, from: { cookie: string; id: string }, to: { cookie: string; id: string }): Promise<void> {
  expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: from.cookie }, payload: { userId: to.id } })).statusCode).toBe(201)
  expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${from.id}/accept`, headers: { cookie: to.cookie } })).statusCode).toBe(200)
}

/** Three friends, a group created by a with b and c, both invites accepted. */
async function trio(built: BuiltApp, admin: string, names: [string, string, string] = ['alice', 'bob', 'carol']): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string }; c: { cookie: string; id: string }; groupId: string }> {
  const a = await user(built, admin, names[0])
  const b = await user(built, admin, names[1])
  const c = await user(built, admin, names[2])
  await friend(built, a, b)
  await friend(built, a, c)
  const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '周五午饭', memberIds: [b.id, c.id] } })
  expect(created.statusCode, created.body).toBe(201)
  const groupId = (created.json() as { groupId: string }).groupId
  state.groupTasks.add(built.db.groupById(groupId)!.task_id)
  for (const member of [b, c]) expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: member.cookie } })).statusCode).toBe(200)
  return { a, b, c, groupId }
}

async function say(built: BuiltApp, cookie: string, groupId: string, text: string, expectStatus = 202): Promise<void> {
  state.groupTasks.add(built.db.groupById(groupId)!.task_id)
  const response = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie }, payload: { text } })
  expect(response.statusCode, response.body).toBe(expectStatus)
}

async function idle(built: BuiltApp, groupId: string): Promise<void> {
  const taskId = built.db.groupById(groupId)!.task_id
  // A mention starts after the short burst window; a quiet line starts nothing.
  try {
    await until(() => built.tasks.busy(taskId) || built.tasks.holding(taskId), 1_200)
  } catch {
    return
  }
  await until(() => {
    release()
    return !built.tasks.busy(taskId) && !built.tasks.holding(taskId)
  })
}

function release(): void {
  for (const resolve of state.blocks.splice(0)) resolve()
}

function messages(built: BuiltApp, groupId: string) {
  const taskId = built.db.groupById(groupId)!.task_id
  return built.db.messages(taskId)
}

beforeEach(() => {
  state.spoken = new Set()
  state.calls = 0
  state.lastSystem = ''
  state.prompts = []
  state.lastTools = []
  state.reply = '收到'
  state.hold = false
  state.blocks = []
})

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  apps.length = 0
})

describe('who answers', () => {
  it('lets a member say 算了 without stopping the owner cards', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    built.db.setTaskStatus(built.db.groupById(groupId)!.task_id, 'waiting_user')
    const main = built.db.ensureMainTask(a.id)
    built.db.createTask({ id: 'card-a', userId: a.id, kind: 'task', parentId: main.id, depth: 1, title: '私人活', prompt: 'x', status: 'running' })
    await say(built, b.cookie, groupId, '算了')
    await idle(built, groupId)
    expect(built.db.task('card-a')?.status).toBe('running')
    expect(built.db.task(built.db.groupById(groupId)!.task_id)?.status).not.toBe('cancelled')
  })

  it('stays quiet without a mention and wakes only the mentioned Agents', async () => {
    const { built, admin } = await harness()
    const { a, b, c, groupId } = await trio(built, admin)
    await say(built, a.cookie, groupId, '大家好')
    await idle(built, groupId)
    expect(state.calls).toBe(0)

    await say(built, a.cookie, groupId, '@bob 在吗')
    await idle(built, groupId)
    expect(state.calls).toBe(1)
    expect(state.lastSystem).not.toContain('## 停卡')
    const first = messages(built, groupId)
    expect(first.at(-1)?.sender_id).toBe(b.id)
    const view = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })).json().group
    expect(view.avgPoints).toBeGreaterThan(0)
    expect(view.tiers.length).toBeGreaterThan(0)
    expect(view.tiers.at(-1)).toBeGreaterThanOrEqual(view.avgPoints * 3)

    await say(built, a.cookie, groupId, '@bob @carol 一起看看')
    await idle(built, groupId)
    expect(state.calls).toBe(3)
    const answers = messages(built, groupId).filter((row) => row.role === 'assistant' && row.sender_id !== null)
    // The two mentions answer at the same time; only the set is fixed.
    expect(answers.map((row) => row.sender_id).sort()).toEqual([b.id, b.id, c.id].sort())

    await say(built, a.cookie, groupId, '@bob @carol @alice 都来', 400)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: '@bob @carol @alice 都来' } })).json().error.message).toContain('一次最多叫 2 只噜噜')
  })

  it('accepts a file without text and refuses an empty one', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    const empty = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: '', attachments: [] } })
    expect(empty.statusCode).toBe(400)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: 'hi', attachments: ['../x.txt'] } })).json().error.code).toBe('path_outside')
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: 'hi', attachments: ['uploads/a.txt', 1] } })).json().error.code).toBe('invalid_input')
    const before = messages(built, groupId).length
    const staging = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: '', attachments: ['staging/fake'] } })
    expect(staging.statusCode).toBe(400)
    expect(staging.json().error.code).toBe('path_outside')
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: '', attachments: ['staging/../x'] } })).statusCode).toBe(400)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: 'hi', attachments: '../x' } })).json().error.code).toBe('invalid_input')
    expect(messages(built, groupId)).toHaveLength(before)
    const file = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: '', attachments: ['uploads/../photo.webp'] } })
    expect(file.statusCode).toBe(202)
    expect(JSON.parse(messages(built, groupId).at(-1)!.attachments)).toEqual(['uploads/photo.webp'])
  })

  it('does not let an Agent message with @ wake anyone', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    state.reply = '@carol 你也说说'
    await say(built, a.cookie, groupId, '@bob 先说')
    await idle(built, groupId)
    expect(state.calls).toBe(1)
    expect(messages(built, groupId).at(-1)?.text).toContain('@carol')
    await say(built, a.cookie, groupId, '停一下')
    await idle(built, groupId)
    expect(state.calls).toBe(1)
  })
})

describe('answer cost', () => {
  it('counts cached tokens at a tenth in the per-answer estimate', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    await say(built, a.cookie, groupId, '@bob 在吗')
    await idle(built, groupId)
    for (let index = 0; index < 10; index += 1) {
      built.db.addUsage({ id: `cached-${index}`, userId: a.id, scope: `group:${groupId}`, purpose: 'chat', source: 'platform', inputTokens: 1_000, cachedInputTokens: 900, outputTokens: 100 })
    }
    const view = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })).json().group
    expect(view.avgPoints).toBe(4)
  })
})

describe('mute', () => {
  it('stops the answering Agent and queued turns; @ stays quiet until unmuted', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    state.hold = true
    await say(built, a.cookie, groupId, '@bob @carol 你们都在吗')
    const taskId = built.db.groupById(groupId)!.task_id
    await until(() => state.calls === 2)
    expect(built.tasks.busy(taskId)).toBe(true)
    const muted = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/mute`, headers: { cookie: a.cookie }, payload: { muted: true } })
    expect(muted.statusCode).toBe(200)
    await idle(built, groupId)
    await until(() => messages(built, groupId).some((row) => row.role === 'assistant' && row.sender_id === null && row.text.includes('停下了')))
    expect(state.calls).toBe(2)
    expect(built.tasks.typingAgents(taskId)).toEqual([])

    state.hold = false
    await say(built, a.cookie, groupId, '@bob 现在呢')
    await idle(built, groupId)
    expect(state.calls).toBe(2)

    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/mute`, headers: { cookie: a.cookie }, payload: { muted: false } })
    await say(built, a.cookie, groupId, '@bob 现在呢')
    await idle(built, groupId)
    expect(state.calls).toBe(3)
    const view = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })).json()
    expect(view.group.muted).toBe(false)
  })
})

describe('group visitor mode', () => {
  it('keeps pinned memory but drops private tools for every group turn, even the owner own Agent', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    const taskId = built.db.groupById(groupId)!.task_id
    built.db.setConversationBrief(taskId, b.id, '对外职业')
    built.db.addMemory({ id: 'm1', userId: b.id, text: '私密记忆', scope: 'about_me' })
    built.db.pinNote(taskId, b.id, 'm1')
    await say(built, a.cookie, groupId, '@bob 你好')
    await idle(built, groupId)
    expect(state.lastSystem).toContain('访客模式')
    expect(state.lastSystem).toContain('不要再自报名字')
    expect(state.lastSystem).toContain('不替主人答应')
    expect(state.lastSystem).toContain('对外职业')
    expect(state.lastSystem).not.toContain('## 我现在的形象')
    expect(state.lastSystem).toContain('私密记忆')
    expect(state.lastTools.sort()).toEqual(['ask_owner', 'remember', 'search_memory', 'task_finish', 'web_fetch', 'web_search'])
    const row = built.db.raw.prepare('SELECT scope, user_id FROM model_usage ORDER BY created_at DESC LIMIT 1').get() as { scope: string; user_id: string }
    expect(row.scope).toBe(`group:${groupId}`)
    expect(row.user_id).toBe(b.id)

    const ctx = { visitor: true, taskId: built.db.groupById(groupId)!.task_id, userId: b.id, config: { searxngUrl: 'http://127.0.0.1:1' }, signal: AbortSignal.timeout(1_000) } as ToolContext
    await expect(executeTool('file_write', { path: 'a.txt', content: 'x' }, ctx)).rejects.toThrow('不能用')

    await say(built, a.cookie, groupId, '@alice 自己呢')
    await idle(built, groupId)
    expect(state.lastSystem).toContain('访客模式')
    expect(state.lastTools.sort()).toEqual(['ask_owner', 'remember', 'search_memory', 'task_finish', 'web_fetch', 'web_search'])
  })

  it('relays private chat without committing tools, while the owner WeChat still gets the main tools', async () => {
    const { built, admin } = await harness()
    const { a, b } = await trio(built, admin)

    const quiet = async (taskId: string): Promise<void> => {
      try {
        await until(() => built.tasks.busy(taskId) || built.tasks.holding(taskId), 1_200)
      } catch {
        return
      }
      await until(() => !built.tasks.busy(taskId) && !built.tasks.holding(taskId))
    }
    const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
    const dmTask = (dm.json() as { taskId: string }).taskId
    state.groupTasks.add(dmTask)
    const before = state.calls
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${dmTask}/messages`, headers: { cookie: a.cookie }, payload: { text: '明天 3 点见可以吧' } })).statusCode).toBe(202)
    await quiet(dmTask)
    expect(state.calls).toBe(before + 1)
    expect(state.lastSystem).toContain('不替主人答应')
    expect(state.lastTools.sort()).toEqual(['ask_owner', 'remember', 'search_memory', 'task_finish', 'web_fetch', 'web_search'])

    // The owner themself in WeChat is not a visitor: full tools, no relay lecture.
    const main = built.db.ensureMainTask(b.id)
    state.groupTasks.add(main.id)
    state.lastSystem = ''
  state.prompts = []
    state.lastTools = []
    const ownBefore = state.calls
    await built.tasks.message({ id: b.id, username: 'bob', displayName: 'bob', role: 'member' } as unknown as Parameters<typeof built.tasks.message>[0], main.id, '明天 3 点见可以吧', undefined, undefined, undefined, { channel: 'wechat', accountId: 'bot', target: 'wx' })
    await quiet(main.id)
    expect(state.calls).toBe(ownBefore + 1)
    expect(state.prompts.at(-1)).toContain('你在微信私聊里回复')
    expect(state.lastSystem).not.toContain('你在微信私聊里回复')
    expect(state.lastSystem).not.toContain('不替主人答应')
    expect(state.lastTools).toContain('schedule_create')
    expect(state.lastTools).toContain('task_dispatch')
    expect(state.lastTools).not.toContain('shell_run')
  })
})

describe('group quota', () => {
  it('pauses only that group once per rule and notifies the owner once per window', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    const other = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '别的群', memberIds: [b.id] } })
    const otherId = (other.json() as { groupId: string }).groupId
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${otherId}/join`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    built.db.saveUsageRules(b.id, '群:周五午饭: 1点/天 暂停')
    built.db.addUsage({ id: 'u1', userId: b.id, scope: `group:${groupId}`, purpose: 'chat', source: 'platform', inputTokens: 2_000, cachedInputTokens: 0, outputTokens: 0 })

    await say(built, a.cookie, groupId, '@bob 额度还有吗')
    await idle(built, groupId)
    await until(() => messages(built, groupId).some((row) => row.text.includes('额度用完了')))
    expect(state.calls).toBe(0)
    const line = messages(built, groupId).find((row) => row.text.includes('额度用完了'))!
    expect(line.sender_id).toBeNull()
    expect(line.text).toContain(built.db.user(b.id)!.display_name)
    expect(line.text).toMatch(/(\d\d:\d\d|明天 0:00|月 \d+ 日（周.）\d\d:\d\d) 后/)
    expect(line.text).not.toContain('（周五午饭：周五午饭')
    expect(line.text).not.toMatch(/\d\/\d/)
    expect(built.db.notifications(b.id, 20).filter((row) => row.kind === 'usage_paused')).toHaveLength(1)

    await say(built, a.cookie, groupId, '@bob 再试一次')
    await idle(built, groupId)
    expect(state.calls).toBe(0)
    expect(messages(built, groupId).filter((row) => row.text.includes('额度用完了'))).toHaveLength(2)
    expect(built.db.notifications(b.id, 20).filter((row) => row.kind === 'usage_paused')).toHaveLength(1)

    await say(built, a.cookie, otherId, '@bob 这里呢')
    await idle(built, otherId)
    expect(state.calls).toBe(1)

    // A DM is outside every group scope and keeps working.
    const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
    const dmTask = (dm.json() as { taskId: string }).taskId
    state.groupTasks.add(dmTask)
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${dmTask}/messages`, headers: { cookie: a.cookie }, payload: { text: '私聊还好吗' } })).statusCode).toBe(202)
    await until(() => !built.tasks.busy(dmTask) && !built.tasks.holding(dmTask))
    expect(state.calls).toBe(2)
  })

  it('keeps an all-account quota reminder on the notice page when hit in a group', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    built.db.saveUsageRules(b.id, '全部: 1点/天 暂停')
    built.db.addUsage({ id: 'u3', userId: b.id, scope: 'all', purpose: 'chat', source: 'platform', inputTokens: 2_000, cachedInputTokens: 0, outputTokens: 0 })
    await say(built, a.cookie, groupId, '@bob 在吗')
    await idle(built, groupId)
    const page = (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: b.cookie } })).json() as { notifications: { kind: string }[] }
    expect(page.notifications.some((row) => row.kind === 'usage_paused')).toBe(true)
  })

  it('falls back to 所有群', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    built.db.saveUsageRules(b.id, '所有群: 1点/天 暂停')
    built.db.addUsage({ id: 'u2', userId: b.id, scope: 'group:somewhere', purpose: 'chat', source: 'platform', inputTokens: 2_000, cachedInputTokens: 0, outputTokens: 0 })
    await say(built, a.cookie, groupId, '@bob 在吗')
    await idle(built, groupId)
    expect(state.calls).toBe(0)
    expect(built.db.notifications(b.id, 10).filter((row) => row.kind === 'usage_paused')).toHaveLength(1)
  })
})

describe('membership', () => {
  it('needs consent and a join before reading or sending', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const stranger = await user(built, admin, 'dave')
    await friend(built, a, b)
    expect((await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '带:冒号', memberIds: [b.id] } })).statusCode).toBe(400)
    expect((await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '小群', memberIds: [stranger.id] } })).statusCode).toBe(403)
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '小群', memberIds: [b.id] } })
    const groupId = (created.json() as { groupId: string }).groupId
    const pending = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: b.cookie } })
    expect(pending.statusCode).toBe(200)
    expect(pending.json().group.joined).toBe(false)
    expect(pending.json().group.messages).toEqual([])
    await say(built, a.cookie, groupId, '还没进群看不到吧')
    await idle(built, groupId)
    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: b.cookie } })).json().group.messages).toEqual([])
    await say(built, b.cookie, groupId, '让我说', 403)
  })

  it('hands the group to the earliest joined member and dissolves when the last leaves', async () => {
    const { built, admin } = await harness()
    const { a, b, c, groupId } = await trio(built, admin)
    const left = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/leave`, headers: { cookie: a.cookie } })
    expect(left.statusCode).toBe(200)
    const view = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: b.cookie } })).json()
    expect(view.group.ownerId).toBe(b.id)
    expect(view.group.members.find((row: { userId: string }) => row.userId === b.id).owner).toBe(true)
    expect(built.db.notifications(b.id, 10).some((row) => row.kind === 'group_owner')).toBe(true)
    expect((await built.app.inject({ method: 'PATCH', url: `/api/groups/${groupId}`, headers: { cookie: b.cookie }, payload: { name: '改名了' } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/leave`, headers: { cookie: c.cookie } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/leave`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: b.cookie } })).statusCode).toBe(404)
  })

  it('keeps the owner in place and only lets the owner add or remove', async () => {
    const { built, admin } = await harness()
    const { a, b, c, groupId } = await trio(built, admin)
    const dave = await user(built, admin, 'dave')
    await friend(built, a, dave)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/members`, headers: { cookie: b.cookie }, payload: { userId: dave.id } })).statusCode).toBe(403)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/members`, headers: { cookie: a.cookie }, payload: { userId: dave.id } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/groups/${groupId}/members/${c.id}`, headers: { cookie: a.cookie } })).statusCode).toBe(200)
    const view = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })).json() as { group: { members: { userId: string; joined: boolean; agentName: string }[] } }
    expect(view.group.members.some((row) => row.userId === c.id)).toBe(false)
    expect(view.group.members.some((row) => row.userId === dave.id && !row.joined)).toBe(true)
    expect(view.group.members.find((row) => row.userId === b.id)!.agentName).toBe(`${built.db.user(b.id)!.username}的噜噜`)
  })

  it('invites a colleague while the friend request is still pending, but not a stranger', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    const erin = await user(built, admin, 'erin')
    expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: erin.id } })).statusCode).toBe(201)
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '新群', memberIds: [erin.id] } })
    expect(created.statusCode, created.body).toBe(201)
    const invited = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/members`, headers: { cookie: a.cookie }, payload: { userId: erin.id } })
    expect(invited.statusCode, invited.body).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: erin.cookie } })).statusCode).toBe(200)

    const stranger = await user(built, admin, 'stranger')
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/members`, headers: { cookie: a.cookie }, payload: { userId: stranger.id } })).statusCode).toBe(403)
  })
})

describe('owner handover', () => {
  it('transfers explicitly and accepts a chosen owner when leaving', async () => {
    const { built, admin } = await harness()
    const { a, b, c, groupId } = await trio(built, admin)
    const transferred = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/owner`, headers: { cookie: a.cookie }, payload: { userId: b.id } })
    expect(transferred.statusCode, transferred.body).toBe(200)
    expect(built.db.groupById(groupId)?.owner_id).toBe(b.id)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/owner`, headers: { cookie: a.cookie }, payload: { userId: c.id } })).statusCode).toBe(403)

    const left = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/leave`, headers: { cookie: b.cookie }, payload: { newOwnerId: c.id } })
    expect(left.statusCode, left.body).toBe(200)
    expect(built.db.groupById(groupId)?.owner_id).toBe(c.id)
    expect(built.db.groupMember(groupId, c.id)?.role).toBe('owner')
    expect(built.db.notifications(c.id, 10).some((row) => row.kind === 'group_owner')).toBe(true)
  })
})

describe('per-group cap slider', () => {
  it('syncs both ways with the 群: line and only browser sessions write', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    const put = (points: number | null, cookie = a.cookie) => built.app.inject({ method: 'PUT', url: `/api/groups/${groupId}/limits`, headers: { cookie }, payload: { points } })

    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}/limits`, headers: { cookie: a.cookie } })).json()).toMatchObject({ points: null })
    expect((await put(30)).json()).toMatchObject({ points: 30, action: 'pause' })
    expect(built.db.usageRules(a.id)!.text).toContain('群: 周五午饭: 30点/天 暂停')

    // A second save replaces the same day segment instead of stacking one.
    for (const points of [6, 15, 8]) {
      const saved = await put(points)
      expect(saved.statusCode, saved.body).toBe(200)
      expect(built.db.usageRules(a.id)!.text.match(/点\/天/g)).toHaveLength(1)
    }
    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}/limits`, headers: { cookie: a.cookie } })).json()).toMatchObject({ points: 8 })
    expect(built.db.usageRules(a.id)!.text).toContain('群: 周五午饭: 8点/天 暂停')

    // The rule editor wins too: the slider reads the edited text back.
    // eslint-disable-next-line no-await-in-loop
    expect((await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie: a.cookie }, payload: { text: '群: 周五午饭: 40点/天 暂停', confirm: true } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}/limits`, headers: { cookie: a.cookie } })).json()).toMatchObject({ points: 40 })

    // A day above the same rule's week is refused with the parser wording.
    await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie: a.cookie }, payload: { text: '群: 周五午饭: 100点/周 暂停', confirm: true } })
    const conflict = await put(200)
    expect(conflict.statusCode).toBe(400)
    expect(conflict.json().error.message).toContain('比每周的还高')

    expect((await put(0)).statusCode).toBe(400)
    expect((await put(null)).json()).toMatchObject({ points: null })
    expect(built.db.usageRules(a.id)!.text).not.toContain('点/天')

    const ops = await built.app.inject({ method: 'PUT', url: `/api/groups/${groupId}/limits`, headers: { 'x-api-key': 'test-ops-key' }, payload: { points: 12 } })
    expect(ops.statusCode).toBe(403)
  })

  it('sets friend and group caps from the usage page on the same lines', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    const stranger = await user(built, admin, 'dave')
    const rule = (scope: string, name: string, points: number | null, cookie = a.cookie) =>
      built.app.inject({ method: 'PUT', url: '/api/agent/limits/rule', headers: { cookie }, payload: { scope, name, points } })

    expect((await rule('friend', b.id, 12)).statusCode).toBe(200)
    expect(built.db.usageRules(a.id)!.text).toContain(`好友: ${b.id}: 12点/天 暂停`)
    expect((await rule('friend', b.id, 20)).statusCode).toBe(200)
    expect(built.db.usageRules(a.id)!.text.match(/点\/天/g)).toHaveLength(1)

    expect((await rule('group', groupId, 30)).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}/limits`, headers: { cookie: a.cookie } })).json()).toMatchObject({ points: 30 })
    expect((await rule('group', groupId, 9)).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}/limits`, headers: { cookie: a.cookie } })).json()).toMatchObject({ points: 9 })

    expect((await rule('friend', stranger.id, 5)).statusCode).toBe(400)
    expect((await rule('group', groupId, null)).statusCode).toBe(200)
    expect(built.db.usageRules(a.id)!.text).not.toContain('群: 周五午饭: 9点/天')

    const ops = await built.app.inject({ method: 'PUT', url: '/api/agent/limits/rule', headers: { 'x-api-key': 'test-ops-key' }, payload: { scope: 'friend', name: b.id, points: 3 } })
    expect(ops.statusCode).toBe(403)
  })

  it('carries the rule over when the group is renamed', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    expect((await built.app.inject({ method: 'PUT', url: `/api/groups/${groupId}/limits`, headers: { cookie: b.cookie }, payload: { points: 25 } })).statusCode).toBe(200)
    const labels = async (): Promise<string[]> => {
      const json = (await built.app.inject({ method: 'GET', url: '/api/agent/limits', headers: { cookie: b.cookie } })).json() as { checks: { label: string }[] }
      return json.checks.map((check) => check.label)
    }
    expect(await labels()).toContain('周五午饭')
    expect((await built.app.inject({ method: 'PATCH', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie }, payload: { name: '改过的名字' } })).statusCode).toBe(200)
    expect(built.db.usageRules(b.id)!.text).toContain('群: 改过的名字: 25点/天 暂停')
    expect(built.db.usageRules(b.id)!.text).not.toContain('周五午饭')
    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}/limits`, headers: { cookie: b.cookie } })).json()).toMatchObject({ points: 25 })
    expect(await labels()).toContain('改过的名字')
    expect(await labels()).not.toContain('周五午饭')
  })

  it('refreshes an unjoined invitee and keeps the invite title current', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await friend(built, a, b)
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '周五午饭', memberIds: [b.id] } })
    const groupId = (created.json() as { groupId: string }).groupId
    expect(built.db.groupMember(groupId, b.id)?.joined).toBe(0)
    const seen: string[] = []
    built.userEvents.subscribe(b.id, built.userEvents.seq, (events) => seen.push(...events.map((event) => event.kind)))
    expect((await built.app.inject({ method: 'PATCH', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie }, payload: { name: '改过的名字' } })).statusCode).toBe(200)
    expect(seen).toContain('notification')
    const rows = (await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: b.cookie } })).json().notifications as { kind: string; title: string }[]
    expect(rows.find((row) => row.kind === 'group_invite')!.title).toContain('「改过的名字」')
    expect(rows.some((row) => row.kind === 'group_rename')).toBe(false)
  })

  it('shows the current group name without rewriting quoted lines or older renames', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    const group = built.db.groupById(groupId)!
    built.db.addNotification({ id: 'line', userId: b.id, kind: 'group_message', target: { type: 'group', groupId }, title: '「小明」 在「周五午饭」里说话', body: '这里说的是「周五午饭」的菜单', taskId: group.task_id, groupId })
    built.db.addNotification({ id: 'usage', userId: b.id, kind: 'usage_paused', target: { type: 'group_settings', groupId }, title: '「小明」 在这个群的额度用完了', body: '在「周五午饭」里，到了 60 点。', taskId: group.task_id, groupId })
    built.db.addNotification({ id: 'mute', userId: b.id, kind: 'group_mute', target: { type: 'group_settings', groupId }, title: `「${group.name}」静音了`, body: '', taskId: group.task_id, groupId })
    const seen: string[] = []
    built.userEvents.subscribe(a.id, built.userEvents.seq, (events) => seen.push(...events.map((event) => event.kind)))
    const notices = async (): Promise<{ kind: string; title: string; body: string }[]> => {
      const json = (await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: b.cookie } })).json() as { notifications: { kind: string; title: string; body: string }[] }
      return json.notifications
    }
    const before = seen.filter((kind) => kind === 'notification').length
    expect((await built.app.inject({ method: 'PATCH', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie }, payload: { name: '改过的名字' } })).statusCode).toBe(200)
    expect(seen.filter((kind) => kind === 'notification').length).toBeGreaterThan(before)
    const once = await notices()
    expect(once.find((row) => row.kind === 'group_message')).toMatchObject({ title: '「小明」 在「改过的名字」里说话', body: '这里说的是「周五午饭」的菜单' })
    expect(once.find((row) => row.kind === 'usage_paused')).toMatchObject({ title: '「小明」 在这个群的额度用完了', body: '在「改过的名字」里，到了 60 点。' })
    expect(once.find((row) => row.kind === 'group_mute')).toMatchObject({ title: '「改过的名字」静音了' })
    expect((await built.app.inject({ method: 'PATCH', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie }, payload: { name: '$& 名字' } })).statusCode).toBe(200)
    const twice = (await notices()).map((row) => `${row.kind} ${row.title} ${row.body}`).join('\n')
    expect(twice).toContain('群名改成了「改过的名字」')
    expect(twice).toContain('群名改成了「$& 名字」')

    expect((await built.app.inject({ method: 'DELETE', url: `/api/groups/${groupId}/members/${b.id}`, headers: { cookie: a.cookie } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'PATCH', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie }, payload: { name: '走后改的' } })).statusCode).toBe(200)
    const gone = await notices()
    expect(gone.find((row) => row.kind === 'group_removed')!.title).toContain('「$& 名字」')
    expect(gone.find((row) => row.kind === 'group_removed')!.title).not.toContain('走后改的')
  })

  it('clears the brief reminder when the owner writes a purpose', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    const group = built.db.groupById(groupId)!
    expect((await built.app.inject({ method: 'POST', url: '/api/notifications/read', headers: { cookie: a.cookie }, payload: { scope: 'system' } })).statusCode).toBe(200)
    built.db.addNotification({ id: 'brief', userId: a.id, kind: 'owner_brief', target: { type: 'group_settings', groupId }, title: `去写「${group.name}」是做什么的`, body: '去写用途', taskId: group.task_id, groupId })
    const page = (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: a.cookie } })).json() as { unread: number; notifications: { id: string; kind: string }[] }
    expect(page.unread).toBe(1)
    expect(page.notifications.some((row) => row.kind === 'owner_brief')).toBe(true)
    const seen: string[] = []
    built.userEvents.subscribe(a.id, built.userEvents.seq, (events) => seen.push(...events.map((event) => event.kind)))
    const before = seen.filter((kind) => kind === 'notification').length
    expect((await built.app.inject({ method: 'PUT', url: `/api/tasks/${group.task_id}/brief`, headers: { cookie: a.cookie }, payload: { text: '只聊午饭' } })).statusCode).toBe(200)
    expect(seen.filter((kind) => kind === 'notification').length).toBeGreaterThan(before)
    expect((await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: a.cookie } })).json().unread).toBe(0)
    const json = (await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: a.cookie } })).json() as { notifications: { kind: string; title: string; body: string; read: boolean }[] }
    expect(json.notifications.find((row) => row.kind === 'owner_brief')).toMatchObject({ title: `群「${group.name}」的用途`, body: '只聊午饭', read: true })
  })
})

describe('limits', () => {
  it('caps one message and one person per minute', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    await say(built, a.cookie, groupId, 'x'.repeat(2_001), 400)
    for (let index = 0; index < 20; index += 1) await say(built, a.cookie, groupId, `第 ${index} 条`)
    await say(built, a.cookie, groupId, '第 21 条', 429)
  })

  it('reminds the owner once per window and keeps answering', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    built.db.saveUsageRules(b.id, '群:周五午饭: 1点/天 提醒')
    built.db.addUsage({ id: 'u3', userId: b.id, scope: `group:${groupId}`, purpose: 'chat', source: 'platform', inputTokens: 2_000, cachedInputTokens: 0, outputTokens: 0 })
    await say(built, a.cookie, groupId, '@bob 提醒一次')
    await idle(built, groupId)
    expect(state.calls).toBe(1)
    await say(built, a.cookie, groupId, '@bob 再提醒一次')
    await idle(built, groupId)
    expect(state.calls).toBe(2)
    expect(built.db.notifications(b.id, 20).filter((row) => row.kind === 'usage_reminder')).toHaveLength(1)
  })
})

describe('rounds, quota and restart', () => {
  it('keeps one running round per answering Agent in a multi-mention', async () => {
    const { built, admin } = await harness()
    const { a, b, c, groupId } = await trio(built, admin)
    const taskId = built.db.groupById(groupId)!.task_id
    state.hold = true
    await say(built, a.cookie, groupId, '@bob @carol 都在吗')
    await until(() => state.blocks.length === 2)
    const running = () => built.db.raw.prepare("SELECT agent_user_id FROM rounds WHERE task_id = ? AND status = 'running'").all(taskId) as { agent_user_id: string | null }[]
    expect(running().map((row) => row.agent_user_id).sort()).toEqual([b.id, c.id].sort())

    release()
    await idle(built, groupId)
    expect(running()).toEqual([])
  })

  it('starts a mention even when the owner is at the work limit', async () => {
    const { built, admin } = await harness(1)
    const { a, b, groupId } = await trio(built, admin)
    const taskId = built.db.groupById(groupId)!.task_id
    state.hold = true
    const filler = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: a.cookie }, payload: { prompt: '占着名额' } })
    const fillerBody: { task: { id: string } } = filler.json()
    state.groupTasks.add(fillerBody.task.id)
    await until(() => built.db.task(fillerBody.task.id)?.status === 'running')
    await until(() => state.calls === 1)

    await say(built, a.cookie, groupId, '@bob 在吗')
    await until(() => state.calls === 2)
    expect(built.db.task(taskId)?.status).toBe('running')

    state.hold = false
    release()
    release()
    await idle(built, groupId)
    expect(built.db.task(taskId)?.status).toBe('done')
  })

  it('uses the default daily group cap when the called owner set none', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    const threshold = built.config.defaultGroupPoints * built.config.quotaTokensPerPoint + 1_000
    built.db.addUsage({ id: 'u-default', userId: b.id, scope: `group:${groupId}`, purpose: 'chat', source: 'platform', inputTokens: threshold, cachedInputTokens: 0, outputTokens: 0 })
    await say(built, a.cookie, groupId, '@bob 还有额度吗')
    await idle(built, groupId)
    const taskId = built.db.groupById(groupId)!.task_id
    await until(() => built.db.messages(taskId).some((row) => row.text.includes('额度用完了')))
    expect(state.calls).toBe(0)
    expect(built.db.notifications(b.id, 20).filter((row) => row.kind === 'usage_paused')).toHaveLength(1)
  })

  it('leaves a group interrupted by a restart for the next mention', async () => {
    const { built, admin } = await harness()
    const { groupId } = await trio(built, admin)
    const taskId = built.db.groupById(groupId)!.task_id
    built.db.setTaskStatus(taskId, 'running')
    built.tasks.recover()
    expect(built.db.task(taskId)?.status).toBe('interrupted')
    expect(built.db.task(taskId)?.auto_resumed).toBe(0)
    expect(state.calls).toBe(0)
  })
})

describe('group retries', () => {
  it('takes one message for a repeated clientId', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    const send = () =>
      built.app.inject({
        method: 'POST',
        url: `/api/groups/${groupId}/messages`,
        headers: { cookie: a.cookie },
        payload: { text: '都看到了吗', clientId: 'group-1' },
      })
    const first = await send()
    const second = await send()
    expect(first.statusCode).toBe(202)
    expect(second.json().duplicate).toBe(true)
    const raced = await Promise.all([send(), send()])
    expect(raced.every((row) => row.json().duplicate === true)).toBe(true)
    const taskId = built.db.groupById(groupId)!.task_id
    expect(built.db.messages(taskId).filter((row) => row.text === '都看到了吗')).toHaveLength(1)
  })
})

describe('a group that is already answering', () => {
  it('answers a second mention in a follow-up turn instead of twice at once', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    state.hold = true
    await say(built, a.cookie, groupId, '@bob 第一句')
    await until(() => state.calls === 1)

    await say(built, a.cookie, groupId, '@bob 第二句')
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(state.calls).toBe(1)
    release()
    await until(() => state.calls === 2)
    release()
    await idle(built, groupId)
    expect(messages(built, groupId).filter((row) => row.role === 'assistant')).toHaveLength(2)
    expect(messages(built, groupId).filter((row) => row.role === 'user')).toHaveLength(2)
  })

  it('starts a newly mentioned idle Agent while another is still answering', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    state.hold = true
    await say(built, a.cookie, groupId, '@bob 第一句')
    await until(() => state.calls === 1)

    await say(built, a.cookie, groupId, '@carol 你也来')
    await until(() => state.calls === 2)
    release()
    await idle(built, groupId)
  })

  it('keeps the group and its sandbox alive when one Agent runs out of quota', async () => {
    const { built, admin } = await harness()
    const { a, b, c, groupId } = await trio(built, admin)
    const groupTask = built.db.groupById(groupId)!.task_id
    built.db.saveUsageRules(b.id, `群:${groupId}: 1点/天 暂停`)
    built.db.addUsage({ id: 'u9', userId: b.id, scope: `group:${groupId}`, purpose: 'chat', source: 'platform', inputTokens: 5_000, cachedInputTokens: 0, outputTokens: 0 })
    expect(built.exec).toBe(built.tasks.deps.exec)
    const destroyed = vi.spyOn(built.exec, 'destroy')
    state.hold = true

    await say(built, a.cookie, groupId, '@bob @carol 都来看看')
    await until(() => messages(built, groupId).some((row) => row.text.includes('额度用完了')))
    await until(() => state.calls === 1)
    // bob's failure must not close the task while carol still answers.
    expect(built.db.task(groupTask)?.status).toBe('running')
    expect(destroyed).not.toHaveBeenCalled()

    release()
    await idle(built, groupId)
    expect(messages(built, groupId).some((row) => row.role === 'assistant' && row.text.includes('收到'))).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(destroyed).toHaveBeenCalledTimes(1)
    expect(built.db.task(groupTask)?.status).toBe('done')
    destroyed.mockRestore()
  })

  it('stops on a bare 停, not only when someone is mentioned', async () => {
    const { built, admin } = await harness()
    const { a, groupId } = await trio(built, admin)
    state.hold = true
    await say(built, a.cookie, groupId, '@bob 跑个长的')
    await until(() => state.calls === 1)

    await say(built, a.cookie, groupId, '停')
    await until(() => messages(built, groupId).some((row) => row.role === 'assistant' && row.text.includes('停')))
    await idle(built, groupId)
    expect(messages(built, groupId).filter((row) => row.role === 'user')).toHaveLength(2)
  })
  it('does not clear the mentionee unread when their Agent starts, and accepts their read', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    const taskId = built.db.groupById(groupId)!.task_id
    const noticePage = async (): Promise<{ unread: number; notifications: { id: string; kind: string }[] }> =>
      (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system', headers: { cookie: b.cookie } })).json() as { unread: number; notifications: { id: string; kind: string }[] }
    const pageBefore = await noticePage()
    const sent = await built.app.inject({
      method: 'POST',
      url: `/api/groups/${groupId}/messages`,
      headers: { cookie: a.cookie },
      payload: { text: '@bob 在吗', clientId: 'group-unread' },
    })
    expect(sent.statusCode).toBe(202)
    await idle(built, groupId)
    const before = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: b.cookie } })
    expect(before.json().group.unread).toBeGreaterThan(0)
    const pageAfter = await noticePage()
    expect(pageAfter.notifications.some((row) => row.kind === 'group_message')).toBe(false)
    const beforeIds = new Set(pageBefore.notifications.map((row) => row.id))
    const added = pageAfter.notifications.filter((row) => !beforeIds.has(row.id)).map((row) => row.kind)
    expect(added.every((kind) => kind === 'owner_brief')).toBe(true)
    const row = built.db.message(sent.json().messageId)!
    expect(before.json().group.messages.find((message: { id: string }) => message.id === row.id).read).toBe(false)
    const listMention = async (): Promise<string | null> => {
      const list = (await built.app.inject({ method: 'GET', url: '/api/groups', headers: { cookie: b.cookie } })).json() as { groups: { id: string; mentionId: string | null }[] }
      return list.groups.find((group) => group.id === groupId)!.mentionId
    }
    expect(await listMention()).toBe(row.id)

    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/read`, headers: { cookie: b.cookie }, payload: { seq: row.seq } })).statusCode).toBe(200)
    expect(await listMention()).toBeNull()
    const other = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie: a.cookie }, payload: { text: '@carol 你看呢' } })
    await idle(built, groupId)
    const otherRow = built.db.message(other.json().messageId)!
    const list = (await built.app.inject({ method: 'GET', url: '/api/groups', headers: { cookie: b.cookie } })).json() as { groups: { id: string; unread: number; mentionId: string | null }[] }
    expect(list.groups.find((group) => group.id === groupId)!.unread).toBeGreaterThan(0)
    expect(await listMention()).toBeNull()
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/read`, headers: { cookie: b.cookie }, payload: { seq: otherRow.seq } })
    expect(await listMention()).toBeNull()
    const after = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
    expect(after.json().group.messages.find((message: { id: string }) => message.id === row.id).read).toBe(true)
    const events = await built.tasks.deps.log.history(taskId, 0)
    expect(events.some((event) => event.kind === 'message.read' && (event.payload as { readerId?: string }).readerId === b.id)).toBe(true)
  })

})

describe('group list preview', () => {
  it('uses the latest renderable line, including attachment-only lines', async () => {
    const { built, admin } = await harness()
    const { b, groupId } = await trio(built, admin)
    const taskId = built.db.groupById(groupId)!.task_id
    built.db.createRound('group-old', taskId)
    built.db.addMessage({ id: 'group-old', taskId, role: 'user', text: '先说', roundId: 'group-old', seq: 1, senderId: b.id })
    built.db.createRound('group-photo', taskId)
    const photoAt = Date.now() + 10
    built.db.raw.prepare("INSERT INTO messages (id, task_id, role, text, attachments, round_id, created_at, seq, sender_id, indexed) VALUES ('group-photo', ?, 'user', '', '[\"photo.png\"]', 'group-photo', ?, 2, ?, 0)").run(taskId, photoAt, b.id)
    const list = (await built.app.inject({ method: 'GET', url: '/api/groups', headers: { cookie: b.cookie } })).json().groups as { id: string; lastMessage: string | null; updatedAt: string }[]
    const row = list.find((one) => one.id === groupId)!
    expect(row.lastMessage).toBeNull()
    expect(row.updatedAt).toBe(new Date(photoAt).toISOString())

    for (let n = 0; n < 3; n += 1) {
      built.db.createRound(`group-empty-${n}`, taskId)
      built.db.addMessage({ id: `group-empty-${n}`, taskId, role: 'assistant', text: ' ', roundId: `group-empty-${n}`, seq: 3 + n })
    }
    const page = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}/messages?limit=2`, headers: { cookie: b.cookie } })).json().messages as { text: string }[]
    expect(page).toHaveLength(2)
    expect(page.map((one) => one.text)).toEqual(['先说', ''])
  })
})
