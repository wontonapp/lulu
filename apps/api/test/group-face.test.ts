import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TurnHooks } from '../src/agent.js'
import { buildApp, type BuiltApp } from '../src/app.js'

const state = { calls: 0, groupTasks: new Set<string>(), lastSystem: '', lastPrompt: '', replies: [] as string[], hold: false, blocks: [] as (() => void)[] }

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async (input: { taskId: string; hooks: TurnHooks; systemExtra?: string; prompt: unknown }) => {
      // The agent-check timer also runs turns on its own tasks; only groups count.
      if (state.groupTasks.has(input.taskId)) {
        state.calls += 1
        state.lastSystem = input.systemExtra ?? ''
        state.lastPrompt = JSON.stringify(input.prompt)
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
      await input.hooks.assistantToken(state.replies.shift() ?? '收到')
      return { status: 'done', hitLimit: false, usage: { inputTokens: 120, outputTokens: 30 } }
    },
  }
})
const closers: (() => Promise<void>)[] = []
const apps: BuiltApp[] = []

async function harness(concurrent = 4): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-group-face-'))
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

async function until(check: () => Promise<boolean> | boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

async function say(built: BuiltApp, cookie: string, groupId: string, text: string, expectStatus = 202): Promise<void> {
  state.groupTasks.add(built.db.groupById(groupId)!.task_id)
  const response = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: { cookie }, payload: { text } })
  expect(response.statusCode, response.body).toBe(expectStatus)
}

type Person = { cookie: string; id: string }

function messages(built: BuiltApp, groupId: string) {
  const taskId = built.db.groupById(groupId)!.task_id
  return built.db.messages(taskId)
}

function idle(built: BuiltApp, groupId: string): Promise<void> {
  const taskId = built.db.groupById(groupId)!.task_id
  return until(() => !built.tasks.busy(taskId) && built.tasks.typingAgents(taskId).length === 0)
}

async function enter(built: BuiltApp, person: Person, code: string): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: `/api/groups/face/${code}/enter`, headers: { cookie: person.cookie } })
  expect(response.statusCode, response.body).toBe(200)
  const body = response.json() as { groupId: string }
  return body.groupId
}

/** Everyone types the code, then presses 进入 in order. */
async function faceGroup(built: BuiltApp, people: Person[], code = '1234'): Promise<string> {
  for (const person of people) expect((await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: person.cookie }, payload: { code } })).statusCode).toBe(200)
  let groupId = ''
  for (const person of people) groupId = await enter(built, person, code)
  return groupId
}

async function setAgentName(built: BuiltApp, person: Person, name: string): Promise<void> {
  expect((await built.app.inject({ method: 'PATCH', url: '/api/agent', headers: { cookie: person.cookie }, payload: { name } })).statusCode).toBe(200)
}

beforeEach(() => {
  state.calls = 0
  state.lastSystem = ''
  state.lastPrompt = ''
  state.replies = []
  state.hold = false
  state.blocks = []
})

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  apps.length = 0
})

describe('face to face', () => {
  it('creates on the first enter and joins the rest without friendship', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const c = await user(built, admin, 'carol')

    const seen = await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: a.cookie }, payload: { code: '0420' } })
    expect(seen.statusCode, seen.body).toBe(200)
    expect(seen.json()).toMatchObject({ code: '0420', groupId: null, full: false })
    const groupId = await enter(built, a, '0420')
    expect(built.db.groupById(groupId)?.owner_id).toBe(a.id)

    const waiting = (await built.app.inject({ method: 'GET', url: '/api/groups/face/0420', headers: { cookie: b.cookie } })).json() as { groupId: string; members: { userId: string }[] }
    expect(waiting.groupId).toBe(groupId)
    expect(waiting.members.map((row) => row.userId)).toEqual([a.id])
    for (const person of [b, c]) {
      expect((await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: person.cookie }, payload: { code: '0420' } })).statusCode).toBe(200)
    }
    const list = (await built.app.inject({ method: 'GET', url: '/api/groups/face/0420', headers: { cookie: b.cookie } })).json() as { members: { userId: string; me: boolean }[]; groupId: string; full: boolean }
    expect(list.groupId).toBe(groupId)
    expect(list.members.map((row) => row.userId).sort()).toEqual([a.id, b.id, c.id].sort())
    expect(list.members.find((row) => row.userId === b.id)?.me).toBe(true)
    expect(await enter(built, b, '0420')).toBe(groupId)
    expect(await enter(built, c, '0420')).toBe(groupId)
    expect(built.db.groupMembers(groupId, true).map((row) => row.user_id).sort()).toEqual([a.id, b.id, c.id].sort())
    expect((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: c.cookie } })).json().group.joined).toBe(true)
  })

  it('is a fresh wait after ten minutes and leaves the old group alone', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const oldId = await faceGroup(built, [a, b], '5150')
    built.db.raw.prepare('UPDATE group_codes SET expires_at = ? WHERE code = ?').run(Date.now() - 1, '5150')
    expect((await built.app.inject({ method: 'GET', url: '/api/groups/face/5150', headers: { cookie: a.cookie } })).statusCode).toBe(404)

    expect((await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: a.cookie }, payload: { code: '5150' } })).json()).toMatchObject({ groupId: null })
    const freshId = await enter(built, a, '5150')
    expect(freshId).not.toBe(oldId)
    expect(built.db.groupById(oldId)).toBeDefined()
    expect(built.db.groupMembers(freshId, true).map((row) => row.user_id)).toEqual([a.id])
  })

  it('stops at ten members and says the group is full', async () => {
    const { built, admin } = await harness()
    const people: Person[] = []
    for (let index = 0; index < 11; index += 1) people.push(await user(built, admin, `face${index}`))
    const groupId = await faceGroup(built, people.slice(0, 10))
    expect(built.db.groupMembers(groupId, true)).toHaveLength(10)

    const late = people[10]!
    const seen = await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: late.cookie }, payload: { code: '1234' } })
    expect(seen.statusCode).toBe(200)
    expect(seen.json()).toMatchObject({ full: true, groupId })
    const rejected = await built.app.inject({ method: 'POST', url: '/api/groups/face/1234/enter', headers: { cookie: late.cookie } })
    expect(rejected.statusCode).toBe(400)
    const rejectedBody = rejected.json() as { error: { code: string; message: string } }
    expect(rejectedBody.error.code).toBe('group_full')
    expect(rejectedBody.error.message).toContain('群满')
  })

  it('rejects the eleventh distinct code within ten minutes but lets a known one through', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const codes = ['1001', '1002', '1003', '1004', '1005', '1006', '1007', '1008', '1009', '1010']
    for (const code of codes) {
      expect((await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: a.cookie }, payload: { code } })).statusCode).toBe(200)
    }
    const again = await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: a.cookie }, payload: { code: '1001' } })
    expect(again.statusCode).toBe(200)
    const blocked = await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: a.cookie }, payload: { code: '1011' } })
    expect(blocked.statusCode).toBe(400)
    const blockedBody = blocked.json() as { error: { code: string } }
    expect(blockedBody.error.code).toBe('invalid_input')
    const invalid = await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: a.cookie }, payload: { code: '12' } })
    expect(invalid.statusCode).toBe(400)
  })
})

describe('codes in group messages', () => {
  it('stores lulu codes and renders the current owner and lulu names', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const groupId = await faceGroup(built, [a, b])
    await setAgentName(built, b, '小白')
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 你好`)
    await idle(built, groupId)
    expect(state.lastPrompt).toContain(`@[lulu:${b.id}]`)
    expect(state.lastPrompt).toContain(`lulu:${b.id}`)
    expect(state.lastSystem).toContain(`lulu:${b.id}`)
    expect(state.lastSystem).toContain(`user:${b.id}`)

    expect((await built.app.inject({ method: 'PATCH', url: '/api/auth/me', headers: { cookie: b.cookie }, payload: { displayName: '阿木' } })).statusCode).toBe(200)
    const view = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })).json().group
    const sent = view.messages.find((row: { text: string }) => row.text.includes(`@[lulu:${b.id}]`))
    expect(sent.mentions).toEqual([{ token: `lulu:${b.id}`, name: '阿木的小白', agent: true, gone: false }])
    const answer = view.messages.at(-1)
    expect(answer.sender.agentName).toBe('阿木的小白')
    expect(view.members.find((row: { userId: string }) => row.userId === b.id).agentName).toBe('阿木的小白')

    const callsBefore = state.calls
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 再问一句`)
    await idle(built, groupId)
    expect(state.calls).toBe(callsBefore + 1)
    expect(messages(built, groupId).at(-1)?.sender_id).toBe(b.id)
  })

  it('shows an unnamed lulu as 噜噜 and greys a code whose owner left', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const groupId = await faceGroup(built, [a, b])
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 在吗`)
    await idle(built, groupId)
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/leave`, headers: { cookie: b.cookie } })).statusCode).toBe(200)
    const view = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })).json().group
    const sent = view.messages.find((row: { text: string }) => row.text.includes(`@[lulu:${b.id}]`))
    expect(sent.mentions).toEqual([{ token: `lulu:${b.id}`, name: 'bob的噜噜', agent: true, gone: true }])
  })

  it('ignores codes that are not in the group and wakes nobody', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const c = await user(built, admin, 'carol')
    const groupId = await faceGroup(built, [a, b])
    state.replies = [`@[lulu:${c.id}] 你来`, '@[user:missing] 还有你']
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 你好`)
    await idle(built, groupId)
    expect(state.calls).toBe(1)
    expect(messages(built, groupId).at(-1)?.text).toContain(`@[lulu:${c.id}]`)
  })

  it('adds the code when someone types a plain name by hand', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const groupId = await faceGroup(built, [a, b])
    await say(built, a.cookie, groupId, '@bob 你好')
    await idle(built, groupId)
    expect(state.calls).toBe(1)
    expect(state.lastPrompt).toContain(`lulu:${b.id}`)
    expect(messages(built, groupId).at(-1)?.sender_id).toBe(b.id)
  })
})

describe('lulu to lulu', () => {
  it('wakes the mentioned lulu and stops after three rounds until a human speaks', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const c = await user(built, admin, 'carol')
    const groupId = await faceGroup(built, [a, b, c])
    state.replies = [`@[lulu:${c.id}] 你好`, `@[lulu:${a.id}] 你好`, `@[lulu:${c.id}] 继续`, `@[lulu:${b.id}] 第五次`]
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 打个招呼`)
    await idle(built, groupId)
    expect(state.calls).toBe(4)
    const speakers = messages(built, groupId).filter((row) => row.role === 'assistant' && row.sender_id !== null).map((row) => row.sender_id)
    expect(speakers).toEqual([b.id, c.id, a.id, c.id])
    expect(built.tasks.typingAgents(built.db.groupById(groupId)!.task_id)).toEqual([])

    state.replies = ['我来了']
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 再开一轮`)
    await idle(built, groupId)
    expect(state.calls).toBe(5)
    expect(messages(built, groupId).at(-1)?.sender_id).toBe(b.id)
  })

  it('only wakes the first two codes in one lulu reply', async () => {
    const { built, admin } = await harness()
    const people: Person[] = []
    for (const name of ['alice', 'bob', 'carol', 'dave']) people.push(await user(built, admin, name))
    const [a, b, c, d] = people as [Person, Person, Person, Person]
    const groupId = await faceGroup(built, [a, b, c, d])
    state.replies = [`@[lulu:${c.id}] @[lulu:${d.id}] @[lulu:${c.id}] 都来`, '收到']
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 叫人`)
    await idle(built, groupId)
    expect(state.calls).toBe(3)
    const said = messages(built, groupId).filter((row) => row.role === 'assistant' && row.sender_id !== null).map((row) => row.sender_id)
    expect(said.sort()).toEqual([b.id, c.id, d.id].sort())
  })

  it('stays quiet while the group is muted', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const c = await user(built, admin, 'carol')
    const groupId = await faceGroup(built, [a, b, c])
    expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/mute`, headers: { cookie: a.cookie }, payload: { muted: true } })).statusCode).toBe(200)
    state.replies = [`@[lulu:${c.id}] 你来`]
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 在吗`)
    await idle(built, groupId)
    expect(state.calls).toBe(0)

    // A reply already running when the mute flips must not wake the next lulu.
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/mute`, headers: { cookie: a.cookie }, payload: { muted: false } })
    state.hold = true
    state.replies = [`@[lulu:${c.id}] 你来`]
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 先答`)
    await until(() => state.calls === 1)
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/mute`, headers: { cookie: a.cookie }, payload: { muted: true } })
    state.hold = false
    for (const resolve of state.blocks.splice(0)) resolve()
    await idle(built, groupId)
    expect(state.calls).toBe(1)
  })
})

describe('group cap', () => {
  it('uses the owner rule instead of stacking the implicit default on top', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const groupId = await faceGroup(built, [a, b])
    const name = built.db.groupById(groupId)!.name
    built.db.saveUsageRules(b.id, `群: ${name}: 500点/天 暂停`)
    built.db.addUsage({
      id: 'over-default',
      userId: b.id,
      scope: `group:${groupId}`,
      purpose: 'chat',
      source: 'platform',
      inputTokens: 250 * built.config.quotaTokensPerPoint,
      cachedInputTokens: 0,
      outputTokens: 0,
    })
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 还有额度吗`)
    await idle(built, groupId)
    expect(state.calls).toBe(1)
    expect(messages(built, groupId).some((row) => row.text.includes('额度用完了'))).toBe(false)
  })
})

describe('visitor isolation', () => {
  it('keeps the about-me block and memories out of a face group', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    const groupId = await faceGroup(built, [a, b])
    built.db.updateProfile(b.id, { occupation: '秘密职业' })
    built.db.addMemory({ id: 'm1', userId: b.id, text: '私密记忆', scope: 'about_me' })
    await say(built, a.cookie, groupId, `@[lulu:${b.id}] 你好`)
    await idle(built, groupId)
    expect(state.lastSystem).toContain('访客模式')
    expect(state.lastSystem).not.toContain('私密记忆')
    expect(state.lastSystem).toContain(`lulu:${b.id}`)
    expect(state.lastSystem).toContain(`user:${b.id}`)
  })
})
