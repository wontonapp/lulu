import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import type { ToolContext } from '../src/tools.js'
import { executeTool } from '../src/tools.js'
import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, groupTasks: new Set<string>(), lastSystem: '', lastTools: [] as string[], reply: '收到', hold: false, blocks: [] as (() => void)[] }

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async (input: { taskId: string; hooks: TurnHooks; systemExtra?: string; tools: Record<string, unknown> }) => {
      // The agent-check timer also runs turns on its own tasks; only groups count.
      if (state.groupTasks.has(input.taskId)) {
        state.calls += 1
        state.lastSystem = input.systemExtra ?? ''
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
      await input.hooks.assistantToken(state.reply)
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
  await until(() => !built.tasks.busy(taskId) && !built.tasks.holding(taskId))
}

function release(): void {
  for (const resolve of state.blocks.splice(0)) resolve()
}

function messages(built: BuiltApp, groupId: string) {
  const taskId = built.db.groupById(groupId)!.task_id
  return built.db.messages(taskId)
}

beforeEach(() => {
  state.calls = 0
  state.lastSystem = ''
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
  it('stays quiet without a mention and wakes only the mentioned Agents', async () => {
    const { built, admin } = await harness()
    const { a, b, c, groupId } = await trio(built, admin)
    await say(built, a.cookie, groupId, '大家好')
    await idle(built, groupId)
    expect(state.calls).toBe(0)

    await say(built, a.cookie, groupId, '@bob 在吗')
    await idle(built, groupId)
    expect(state.calls).toBe(1)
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
  it('drops personal data and private tools for every group turn, even the owner own Agent', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId } = await trio(built, admin)
    built.db.updateProfile(b.id, { occupation: '秘密职业' })
    built.db.addMemory({ id: 'm1', userId: b.id, text: '私密记忆', scope: 'about_me' })
    await say(built, a.cookie, groupId, '@bob 你好')
    await idle(built, groupId)
    expect(state.lastSystem).toContain('访客模式')
    expect(state.lastSystem).toContain('同事群聊')
    expect(state.lastSystem).toContain('不要再自报名字')
    expect(state.lastSystem).not.toContain('私密记忆')
    expect(state.lastTools.sort()).toEqual(['ask.user', 'plan.update', 'task.finish', 'web.fetch', 'web.search'])
    const row = built.db.raw.prepare('SELECT scope, user_id FROM model_usage ORDER BY created_at DESC LIMIT 1').get() as { scope: string; user_id: string }
    expect(row.scope).toBe(`group:${groupId}`)
    expect(row.user_id).toBe(b.id)

    const ctx = { visitor: true, taskId: built.db.groupById(groupId)!.task_id, userId: b.id, config: { searxngUrl: 'http://127.0.0.1:1' }, signal: AbortSignal.timeout(1_000) } as ToolContext
    await expect(executeTool('remember', { text: 'x' }, ctx)).rejects.toThrow('不能用')
    await expect(executeTool('file.write', { path: 'a.txt', content: 'x' }, ctx)).rejects.toThrow('不能用')

    await say(built, a.cookie, groupId, '@alice 自己呢')
    await idle(built, groupId)
    expect(state.lastSystem).toContain('访客模式')
    expect(state.lastTools.sort()).toEqual(['ask.user', 'plan.update', 'task.finish', 'web.fetch', 'web.search'])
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
    expect(messages(built, groupId).filter((row) => row.text.includes('额度用完了'))).toHaveLength(1)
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
