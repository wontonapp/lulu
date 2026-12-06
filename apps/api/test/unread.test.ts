import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-unread-'))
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
      defaultQuota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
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

async function friend(built: BuiltApp, from: { cookie: string; id: string }, to: { cookie: string; id: string }): Promise<void> {
  expect((await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: from.cookie }, payload: { userId: to.id } })).statusCode).toBe(201)
  expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${from.id}/accept`, headers: { cookie: to.cookie } })).statusCode).toBe(200)
}

function setRead(built: BuiltApp, userId: string, taskId: string, at: number): void {
  built.db.raw
    .prepare('INSERT INTO task_reads (user_id, task_id, read_at) VALUES (?, ?, ?) ON CONFLICT(user_id, task_id) DO UPDATE SET read_at = excluded.read_at')
    .run(userId, taskId, at)
}

/** Adds a message at an explicit clock so the boundary is unambiguous. */
function say(built: BuiltApp, taskId: string, input: { id: string; role: 'user' | 'assistant'; senderId?: string; roundId?: string; at: number }): void {
  built.db.addMessage({ id: input.id, taskId, role: input.role, text: input.id, seq: built.db.nextMessageSeq(taskId), ...(input.senderId ? { senderId: input.senderId } : {}), ...(input.roundId ? { roundId: input.roundId } : {}) })
  built.db.raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(input.at, input.id)
}

async function groupOf(built: BuiltApp, admin: string): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string }; groupId: string; taskId: string }> {
  const a = await user(built, admin, 'alice')
  const b = await user(built, admin, 'bob')
  const c = await user(built, admin, 'carol')
  await friend(built, a, b)
  await friend(built, a, c)
  const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: a.cookie }, payload: { name: '周五午饭', memberIds: [b.id, c.id] } })
  expect(created.statusCode, created.body).toBe(201)
  const groupId = (created.json() as { groupId: string }).groupId
  for (const member of [b, c]) expect((await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: { cookie: member.cookie } })).statusCode).toBe(200)
  return { a, b, groupId, taskId: built.db.groupById(groupId)!.task_id }
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('unread boundary', () => {
  it('group view counts others since the boundary and survives opening', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId, taskId } = await groupOf(built, admin)
    const now = Date.now()
    const boundary = now - 60_000
    setRead(built, a.id, taskId, boundary)
    for (let index = 0; index < 5; index += 1) say(built, taskId, { id: `b-${index}`, role: 'user', senderId: b.id, at: boundary + 1_000 + index })

    // Peeking reports the boundary without moving it.
    for (let peek = 0; peek < 2; peek += 1) {
      const peep = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}?peek=1`, headers: { cookie: a.cookie } })
      expect((peep.json() as { group: { readAt: number; unread: number } }).group).toMatchObject({ readAt: boundary, unread: 5 })
    }
    const first = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
    expect(first.statusCode).toBe(200)
    const view = first.json() as { group: { readAt: number; unread: number; firstUnreadId: string | null; messages: { id: string }[] } }
    expect(view.group.readAt).toBe(boundary)
    expect(view.group.unread).toBe(5)
    expect(view.group.firstUnreadId).toBe('b-0')

    // My own line does not count, even after the boundary.
    say(built, taskId, { id: 'mine', role: 'user', senderId: a.id, at: boundary + 2_000 })
    const again = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}?since=${boundary}`, headers: { cookie: a.cookie } })
    expect((again.json() as { group: { unread: number; firstUnreadId: string | null } }).group).toMatchObject({ unread: 5, firstUnreadId: 'b-0' })

    // Opening marks read; the passed boundary still finds the old split.
    const plain = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
    expect((plain.json() as { group: { unread: number } }).group.unread).toBe(0)
    const kept = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}?since=${boundary}`, headers: { cookie: a.cookie } })
    expect((kept.json() as { group: { unread: number } }).group.unread).toBe(5)
  })

  it('group messages page back to a first unread that fell out of the window', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId, taskId } = await groupOf(built, admin)
    const boundary = Date.now() - 60_000
    setRead(built, a.id, taskId, boundary)
    say(built, taskId, { id: 'first-unread', role: 'user', senderId: b.id, at: boundary + 1 })
    for (let index = 0; index < 250; index += 1) say(built, taskId, { id: `later-${index}`, role: 'assistant', senderId: b.id, at: boundary + 10 + index })

    const view = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}?since=${boundary}`, headers: { cookie: a.cookie } })
    const body = view.json() as { group: { unread: number; firstUnreadId: string | null; messages: { id: string; seq: number }[] } }
    expect(body.group.unread).toBe(251)
    expect(body.group.messages).toHaveLength(200)
    expect(body.group.messages.some((row) => row.id === 'first-unread')).toBe(false)

    const oldest = body.group.messages[0]!.seq
    const page = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}/messages?before=${oldest}&limit=200`, headers: { cookie: a.cookie } })
    const older = page.json() as { messages: { id: string }[] }
    expect(older.messages.some((row) => row.id === 'first-unread')).toBe(true)
  })

  it('dm view counts the peer and the peer agent, not my side', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await friend(built, a, b)
    const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
    const taskId = (opened.json() as { taskId: string }).taskId
    const boundary = Date.now() - 60_000
    setRead(built, a.id, taskId, boundary)
    for (let index = 0; index < 4; index += 1) say(built, taskId, { id: `b-${index}`, role: 'user', senderId: b.id, at: boundary + 1_000 + index })
    say(built, taskId, { id: 'b-agent', role: 'assistant', senderId: b.id, at: boundary + 2_000 })
    say(built, taskId, { id: 'a-agent', role: 'assistant', senderId: a.id, at: boundary + 3_000 })

    const first = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })
    const view = first.json() as { dm: { readAt: number; unread: number; firstUnreadId: string | null } }
    expect(view.dm.readAt).toBe(boundary)
    expect(view.dm.unread).toBe(5)
    expect(view.dm.firstUnreadId).toBe('b-0')

    const kept = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}?since=${boundary}`, headers: { cookie: a.cookie } })
    expect((kept.json() as { dm: { unread: number; firstUnreadId: string | null } }).dm).toMatchObject({ unread: 5, firstUnreadId: 'b-0' })
  })

  it('dm messages page back to the first unread', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await friend(built, a, b)
    const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
    const taskId = (opened.json() as { taskId: string }).taskId
    const boundary = Date.now() - 60_000
    setRead(built, a.id, taskId, boundary)
    say(built, taskId, { id: 'first-unread', role: 'user', senderId: b.id, at: boundary + 1 })
    for (let index = 0; index < 240; index += 1) say(built, taskId, { id: `later-${index}`, role: 'assistant', senderId: b.id, at: boundary + 10 + index })

    const view = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}?since=${boundary}`, headers: { cookie: a.cookie } })
    const body = view.json() as { dm: { unread: number; messages: { id: string; seq: number }[] } }
    expect(body.dm.unread).toBe(241)
    expect(body.dm.messages).toHaveLength(200)
    const page = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}/messages?before=${body.dm.messages[0]!.seq}&limit=200`, headers: { cookie: a.cookie } })
    expect((page.json() as { messages: { id: string }[] }).messages.some((row) => row.id === 'first-unread')).toBe(true)
  })

  it('main chat counts assistant replies only and keeps the open boundary', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    const taskId = built.db.ensureMainTask(me.id).id
    const boundary = Date.now() - 60_000
    setRead(built, me.id, taskId, boundary)
    for (let index = 0; index < 5; index += 1) {
      built.db.createRound(`round-${index}`, taskId)
      built.db.raw.prepare('UPDATE rounds SET started_at = ? WHERE id = ?').run(boundary + 1_000 + index, `round-${index}`)
      built.db.addBubble({ id: `bubble-${index}`, roundId: `round-${index}`, taskId, type: 'text', text: `回复 ${index}` })
      say(built, taskId, { id: `a-${index}`, role: 'assistant', roundId: `round-${index}`, at: boundary + 1_000 + index })
    }
    for (let index = 0; index < 2; index += 1) say(built, taskId, { id: `mine-${index}`, role: 'user', senderId: me.id, at: boundary + 2_000 + index })

    const first = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: me.cookie } })
    const detail = first.json() as { readAt: number; unread: number; firstUnreadRoundId: string | null; messages: { id: string }[] }
    expect(detail.readAt).toBe(boundary)
    expect(detail.unread).toBe(5)
    expect(detail.firstUnreadRoundId).toBe('round-0')
    expect(detail.messages.some((row) => row.id === 'mine-0')).toBe(true)

    const kept = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}?since=${boundary}`, headers: { cookie: me.cookie } })
    expect((kept.json() as { unread: number; firstUnreadRoundId: string | null }).unread).toBe(5)
    expect((kept.json() as { firstUnreadRoundId: string | null }).firstUnreadRoundId).toBe('round-0')
  })

  it('task history pages back to the first unread round', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    const taskId = built.db.ensureMainTask(me.id).id
    const boundary = Date.now() - 60_000
    setRead(built, me.id, taskId, boundary)
    built.db.createRound('first-unread', taskId)
    built.db.raw.prepare('UPDATE rounds SET started_at = ? WHERE id = ?').run(boundary + 1, 'first-unread')
    built.db.addBubble({ id: 'first-bubble', roundId: 'first-unread', taskId, type: 'text', text: '第一条' })
    say(built, taskId, { id: 'first-message', role: 'assistant', roundId: 'first-unread', at: boundary + 1 })
    for (let index = 0; index < 150; index += 1) {
      built.db.createRound(`later-${index}`, taskId)
      built.db.raw.prepare('UPDATE rounds SET started_at = ? WHERE id = ?').run(boundary + 10 + index, `later-${index}`)
      say(built, taskId, { id: `later-${index}`, role: 'assistant', roundId: `later-${index}`, at: boundary + 10 + index })
    }

    const view = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}?since=${boundary}`, headers: { cookie: me.cookie } })
    expect((view.json() as { firstUnreadRoundId: string | null }).firstUnreadRoundId).toBe('first-unread')

    const page = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history?limit=100`, headers: { cookie: me.cookie } })
    const rounds = (page.json() as { rounds: { round: { id: string; startedAt: string } }[] }).rounds
    expect(rounds.some((row) => row.round.id === 'first-unread')).toBe(false)
    let cursor = Date.parse(rounds[0]!.round.startedAt)
    let found = false
    for (let page = 0; page < 4 && !found; page += 1) {
      const older = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history?limit=100&before=${cursor}`, headers: { cookie: me.cookie } })
      const olderRounds = (older.json() as { rounds: { round: { id: string; startedAt: string } }[] }).rounds
      found = olderRounds.some((row) => row.round.id === 'first-unread')
      if (olderRounds.length === 0) break
      cursor = Date.parse(olderRounds[olderRounds.length - 1]!.round.startedAt)
    }
    expect(found).toBe(true)
  })
})
