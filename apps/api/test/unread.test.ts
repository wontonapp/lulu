import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { Db, SCHEMA_VERSION } from '../src/db.js'

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; admin: string; dbPath: string }> {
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
  return { built, admin: cookieOf(login.headers['set-cookie']), dbPath: path.join(dir, 'test.db') }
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

function setReadSeq(built: BuiltApp, userId: string, taskId: string, seq: number): void {
  built.db.markTaskRead(userId, taskId, seq)
}

/** Adds a message at an explicit clock so same-millisecond cases are controlled. */
function say(built: BuiltApp, taskId: string, input: { id: string; role: 'user' | 'assistant'; senderId?: string; roundId?: string; at: number; text?: string }): void {
  built.db.addMessage({ id: input.id, taskId, role: input.role, text: input.text ?? input.id, seq: built.db.nextMessageSeq(taskId), ...(input.senderId ? { senderId: input.senderId } : {}), ...(input.roundId ? { roundId: input.roundId } : {}) })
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

describe('schema upgrade', () => {
  it('adds read_seq to a database written by the old version', async () => {
    const { built, dbPath } = await harness()
    built.db.raw.exec('DROP INDEX messages_uploads_created; DROP INDEX deliverables_created; PRAGMA user_version = 25')
    const reopened = new Db(dbPath)
    const cols = reopened.raw.prepare('PRAGMA table_info(task_reads)').all() as unknown as { name: string }[]
    expect(cols.some((col) => col.name === 'read_seq')).toBe(true)
    const indexes = reopened.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as unknown as { name: string }[]
    expect(indexes.map((row) => row.name)).toEqual(expect.arrayContaining(['messages_uploads_created', 'deliverables_created']))
    expect((reopened.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    reopened.close()
  })
})

describe('read confirmation', () => {
  it('reads the view without marking it read', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId, taskId } = await groupOf(built, admin)
    setReadSeq(built, a.id, taskId, 0)
    for (let index = 0; index < 3; index += 1) say(built, taskId, { id: `b-${index}`, role: 'user', senderId: b.id, at: 1_000 + index })

    for (let peek = 0; peek < 3; peek += 1) {
      const view = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
      expect((view.json() as { group: { readSeq: number; unread: number } }).group).toMatchObject({ readSeq: 0, unread: 3 })
    }
    // The client's confirmation is the only thing that moves the cursor.
    const confirmed = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/read`, headers: { cookie: a.cookie }, payload: { seq: 2 } })
    expect((confirmed.json() as { readSeq: number }).readSeq).toBe(2)
    const next = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
    expect((next.json() as { group: { unread: number } }).group.unread).toBe(1)
  })

  it('never moves the cursor backwards', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId, taskId } = await groupOf(built, admin)
    for (let index = 0; index < 4; index += 1) say(built, taskId, { id: `m-${index}`, role: 'user', senderId: b.id, at: 1_000 + index })
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/read`, headers: { cookie: a.cookie }, payload: { seq: 4 } })
    const older = await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/read`, headers: { cookie: a.cookie }, payload: { seq: 2 } })
    expect((older.json() as { readSeq: number }).readSeq).toBe(4)
    const view = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
    expect((view.json() as { group: { unread: number } }).group.unread).toBe(0)
  })

  it('separates same-millisecond messages by seq', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId, taskId } = await groupOf(built, admin)
    for (let index = 0; index < 3; index += 1) say(built, taskId, { id: `same-${index}`, role: 'user', senderId: b.id, at: 5_000 })
    await built.app.inject({ method: 'POST', url: `/api/groups/${groupId}/read`, headers: { cookie: a.cookie }, payload: { seq: 1 } })
    const view = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
    const body = view.json() as { group: { unread: number; firstUnreadId: string | null } }
    expect(body.group.unread).toBe(2)
    expect(body.group.firstUnreadId).toBe('same-1')
  })

  it('counts the peer and peer lulu in a dm, not mine or notices', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await friend(built, a, b)
    const opened = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
    const taskId = (opened.json() as { taskId: string }).taskId
    say(built, taskId, { id: 'b-say', role: 'user', senderId: b.id, at: 1 })
    say(built, taskId, { id: 'b-lulu', role: 'assistant', senderId: b.id, at: 2 })
    say(built, taskId, { id: 'a-say', role: 'user', senderId: a.id, at: 3 })
    say(built, taskId, { id: 'a-lulu', role: 'assistant', senderId: a.id, at: 4 })
    say(built, taskId, { id: 'notice', role: 'assistant', at: 5 })
    const view = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })
    const body = view.json() as { dm: { unread: number; firstUnreadId: string | null } }
    expect(body.dm.unread).toBe(2)
    expect(body.dm.firstUnreadId).toBe('b-say')
  })

  it('counts other people and other lulus in a group, not mine, mine lulu or system', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId, taskId } = await groupOf(built, admin)
    const c = await built.db.raw.prepare('SELECT id FROM users WHERE username = ?').get('carol') as { id: string }
    say(built, taskId, { id: 'b-say', role: 'user', senderId: b.id, at: 1 })
    say(built, taskId, { id: 'b-lulu', role: 'assistant', senderId: b.id, at: 2 })
    say(built, taskId, { id: 'a-say', role: 'user', senderId: a.id, at: 3 })
    say(built, taskId, { id: 'a-lulu', role: 'assistant', senderId: a.id, at: 4 })
    say(built, taskId, { id: 'system', role: 'assistant', at: 5 })
    say(built, taskId, { id: 'c-lulu', role: 'assistant', senderId: c.id, at: 6 })
    const view = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
    const body = view.json() as { group: { unread: number; firstUnreadId: string | null } }
    expect(body.group.unread).toBe(4)
    expect(body.group.firstUnreadId).toBe('b-say')
  })
})

describe('unread follows what the conversation renders', () => {
  it('skips empty assistant drafts and system lines in a dm', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await friend(built, a, b)
    const taskId = (await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })).json().taskId as string
    say(built, taskId, { id: 'empty', role: 'assistant', senderId: b.id, at: 1, text: '  ' })
    say(built, taskId, { id: 'newline', role: 'assistant', senderId: b.id, at: 1, text: '\n\t\r' })
    say(built, taskId, { id: 'notice', role: 'assistant', at: 2, text: '停一下' })
    say(built, taskId, { id: 'real', role: 'user', senderId: b.id, at: 3 })
    const view = (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })).json() as { dm: { unread: number; firstUnreadId: string | null } }
    expect(view.dm).toMatchObject({ unread: 1, firstUnreadId: 'real' })
    const list = (await built.app.inject({ method: 'GET', url: '/api/dms', headers: { cookie: a.cookie } })).json() as { dms: { taskId: string; unread: number }[] }
    expect(list.dms.find((row) => row.taskId === taskId)?.unread).toBe(1)
  })

  it('skips empty assistant drafts and system lines in a group', async () => {
    const { built, admin } = await harness()
    const { a, b, groupId, taskId } = await groupOf(built, admin)
    say(built, taskId, { id: 'empty', role: 'assistant', senderId: b.id, at: 1, text: ' ' })
    say(built, taskId, { id: 'newline', role: 'assistant', senderId: b.id, at: 1, text: '\n\t\r' })
    say(built, taskId, { id: 'notice', role: 'assistant', at: 2, text: '停下' })
    say(built, taskId, { id: 'real', role: 'user', senderId: b.id, at: 3 })
    const view = (await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })).json() as { group: { unread: number; firstUnreadId: string | null } }
    expect(view.group).toMatchObject({ unread: 1, firstUnreadId: 'real' })
    const list = (await built.app.inject({ method: 'GET', url: '/api/groups', headers: { cookie: a.cookie } })).json() as { groups: { id: string; unread: number }[] }
    expect(list.groups.find((row) => row.id === groupId)?.unread).toBe(1)
  })

  it('skips empty, system and round-less rows in main', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    const taskId = built.db.ensureMainTask(me.id).id
    built.db.createRound('reply', taskId)
    built.db.createNoticeRound('notice', taskId, 'other')
    say(built, taskId, { id: 'empty', role: 'assistant', roundId: 'reply', at: 1, text: '' })
    say(built, taskId, { id: 'newline', role: 'assistant', roundId: 'reply', at: 1, text: '\n\t' })
    say(built, taskId, { id: 'orphan', role: 'assistant', at: 2 })
    built.db.raw.exec('PRAGMA foreign_keys = OFF')
    say(built, taskId, { id: 'dangling', role: 'assistant', roundId: 'missing-round', at: 2 })
    built.db.raw.exec('PRAGMA foreign_keys = ON')
    say(built, taskId, { id: 'notice', role: 'assistant', roundId: 'notice', at: 2 })
    say(built, taskId, { id: 'real', role: 'assistant', roundId: 'reply', at: 3 })
    const view = (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: me.cookie } })).json() as { unread: number; firstUnreadId: string | null; firstUnreadRoundId: string | null }
    expect(view).toMatchObject({ unread: 1, firstUnreadId: 'real', firstUnreadRoundId: 'reply' })
  })

  it('counts a user message with only an attachment', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await friend(built, a, b)
    const taskId = (await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })).json().taskId as string
    built.db.addMessage({ id: 'file-only', taskId, role: 'user', text: '', attachments: ['file'], seq: built.db.nextMessageSeq(taskId), senderId: b.id })
    const view = (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })).json() as { dm: { unread: number; firstUnreadId: string | null } }
    expect(view.dm).toMatchObject({ unread: 1, firstUnreadId: 'file-only' })
  })

  it('replying in a dm advances the sender read cursor', async () => {
    const { built, admin } = await harness()
    const a = await user(built, admin, 'alice')
    const b = await user(built, admin, 'bob')
    await friend(built, a, b)
    const taskId = (await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })).json().taskId as string
    say(built, taskId, { id: 'incoming', role: 'user', senderId: b.id, at: 1 })
    expect((await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: a.cookie }, payload: { text: '收到' } })).statusCode).toBe(202)
    const view = (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: a.cookie } })).json() as { dm: { unread: number } }
    expect(view.dm.unread).toBe(0)
    const list = (await built.app.inject({ method: 'GET', url: '/api/dms', headers: { cookie: a.cookie } })).json() as { dms: { taskId: string; unread: number }[] }
    expect(list.dms.find((row) => row.taskId === taskId)?.unread).toBe(0)
    const theirView = (await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: b.cookie } })).json() as { dm: { unread: number; firstUnreadId: string | null } }
    expect(theirView.dm.unread).toBe(1)
    expect(theirView.dm.firstUnreadId).not.toBe('incoming')
  })
})

describe('notifications', () => {
  it('fills an empty task title and drops the redundant done line', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    const taskId = 'empty-task'
    built.db.createTask({ id: taskId, userId: me.id, kind: 'side', title: '', prompt: '把周报整理一下\n第二行', status: 'done' })
    built.notifier.notifyTask(built.db.task(taskId)!, 'done')
    built.notifier.flush()
    const feed = await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: me.cookie } })
    const row = (feed.json() as { notifications: { title: string; body: string }[] }).notifications[0]!
    expect(row.title).toContain('把周报整理一下')
    expect(row.title.endsWith('：')).toBe(false)
    expect(row.body).toBe('')
  })

  it('names the peer on a dm notification', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    const peer = await user(built, admin, 'bob')
    built.db.addNotification({ id: 'n1', userId: me.id, kind: 'dm_message', target: { type: 'dm', taskId: 't1' }, title: '来消息了', body: 'hi', actorId: peer.id })
    const feed = await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: me.cookie } })
    const row = (feed.json() as { notifications: { agentName: string }[] }).notifications.find((one) => one.agentName)!
    expect(row.agentName).toBe('bob')
  })
})

describe('system notices', () => {
  it('lists only what no conversation shows, however many messages came after', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    for (const [id, kind] of [['trade', 'mint_trade'], ['potion', 'potion_failed'], ['friend', 'friend_request'], ['removed', 'group_removed'], ['brief', 'owner_brief'], ['askhuman', 'dm_ask_human'], ['usage', 'usage_paused'], ['usageremind', 'usage_reminder']] as const) {
      built.db.addNotification({ id, userId: me.id, kind, target: { type: 'none' }, title: '外面的事', body: '' })
    }
    // Kinds written from a conversation; the ones the page still keeps are listed too.
    const conversation = [
      ['ask', 'owner_ask'], ['safety', 'owner_safety'],
      ['dm', 'dm_message'], ['dmquota', 'dm_quota'], ['dmquotaremind', 'dm_quota_remind'],
      ['gmsg', 'group_message'], ['ginvite', 'group_invite'], ['gjoin', 'group_join'], ['gleave', 'group_leave'],
      ['gowner', 'group_owner'], ['grename', 'group_rename'], ['gmute', 'group_mute'],
      ['gusage', 'usage_paused'], ['gusageremind', 'usage_reminder'],
    ] as const
    for (const [id, kind] of conversation) built.db.addNotification({ id, userId: me.id, kind, target: { type: 'main' }, title: '对话里的事', body: '', ...(id.startsWith('gu') ? { groupId: 'g1' } : {}) })
    const talk = ['dm_message', 'group_message', 'task_done', 'task_failed', 'task_waiting_user', 'schedule_done', 'schedule_failed', 'schedule_skipped', 'agent_check']
    for (let index = 0; index < 60; index += 1) {
      const kind = talk[index % talk.length]!
      built.db.addNotification({ id: `talk-${index}`, userId: me.id, kind, target: { type: 'main' }, title: '有新消息', body: '' })
    }
    const feed = (await built.app.inject({ method: 'GET', url: '/api/notifications?scope=system&limit=50', headers: { cookie: me.cookie } })).json() as { unread: number; notifications: { id: string }[] }
    expect(feed.notifications.map((row) => row.id).sort()).toEqual(['askhuman', 'brief', 'dmquota', 'dmquotaremind', 'friend', 'ginvite', 'gjoin', 'gleave', 'gmute', 'gowner', 'grename', 'gusageremind', 'potion', 'removed', 'trade', 'usage', 'usageremind'])
    expect(feed.unread).toBe(17)
    const everything = (await built.app.inject({ method: 'GET', url: '/api/notifications?limit=200', headers: { cookie: me.cookie } })).json() as { unread: number }
    expect(everything.unread).toBe(82)
  })

  it('marks every system notice read and leaves conversations their own', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    built.db.addNotification({ id: 'trade', userId: me.id, kind: 'mint_trade', target: { type: 'transfers' }, title: '想和你交换', body: '' })
    built.db.addNotification({ id: 'potion', userId: me.id, kind: 'potion_done', target: { type: 'none' }, title: '变身喝好了', body: '' })
    built.db.addNotification({ id: 'paused', userId: me.id, kind: 'usage_paused', target: { type: 'quota' }, title: '额度用完了', body: '', taskId: 't1' })
    built.db.addNotification({ id: 'dm', userId: me.id, kind: 'dm_message', target: { type: 'dm', taskId: 't2' }, title: '来消息了', body: '', dmId: 'd1', taskId: 't2' })
    const done = (await built.app.inject({ method: 'POST', url: '/api/notifications/read', headers: { cookie: me.cookie }, payload: { scope: 'system' } })).json() as { unread: number }
    expect(done.unread).toBe(0)
    const everything = (await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: me.cookie } })).json() as { unread: number; notifications: { id: string; read: boolean }[] }
    expect(everything.unread).toBe(1)
    expect(everything.notifications.find((row) => row.id === 'dm')?.read).toBe(false)
    expect(everything.notifications.find((row) => row.id === 'paused')?.read).toBe(true)
    expect(everything.notifications.find((row) => row.id === 'potion')?.read).toBe(true)
  })
})

describe('task unread output', () => {
  it('counts lulu replies, skips notices and failed rounds without output', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    const taskId = built.db.ensureMainTask(me.id).id
    built.db.createRound('notice', taskId)
    built.db.raw.prepare("UPDATE rounds SET ref_task_id = 'other' WHERE id = 'notice'").run()
    say(built, taskId, { id: 'notice-say', role: 'assistant', roundId: 'notice', at: 1 })
    built.db.createRound('failed', taskId)
    built.db.raw.prepare("UPDATE rounds SET status = 'failed' WHERE id = 'failed'").run()
    built.db.createRound('reply', taskId)
    built.db.addBubble({ id: 'reply-bubble', roundId: 'reply', taskId, type: 'text', text: '好了' })
    say(built, taskId, { id: 'reply-say', role: 'assistant', roundId: 'reply', at: 2 })
    const view = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: me.cookie } })
    const body = view.json() as { unread: number; firstUnreadRoundId: string | null }
    expect(body.unread).toBe(1)
    expect(body.firstUnreadRoundId).toBe('reply')
    // Confirm by message seq; the second view is clear.
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/read`, headers: { cookie: me.cookie }, payload: { seq: 2 } })
    const next = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: me.cookie } })
    expect((next.json() as { unread: number }).unread).toBe(0)
  })

  it('pages history with an id tiebreak when rounds share a millisecond', async () => {
    const { built, admin } = await harness()
    const me = await user(built, admin, 'alice')
    const taskId = built.db.ensureMainTask(me.id).id
    for (let index = 0; index < 5; index += 1) {
      built.db.createRound(`r-${index}`, taskId)
      built.db.raw.prepare('UPDATE rounds SET started_at = ? WHERE id = ?').run(9_000, `r-${index}`)
      built.db.addBubble({ id: `b-${index}`, roundId: `r-${index}`, taskId, type: 'text', text: `${index}` })
    }
    const first = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history?limit=2`, headers: { cookie: me.cookie } })
    const page = first.json() as { rounds: { round: { id: string } }[] }
    expect(page.rounds).toHaveLength(2)
    const cursor = page.rounds[1]!.round.id
    const next = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history?limit=2&before=9000&beforeId=${cursor}`, headers: { cookie: me.cookie } })
    const ids = (next.json() as { rounds: { round: { id: string } }[] }).rounds.map((row) => row.round.id)
    expect(ids).toHaveLength(2)
    expect(ids).not.toContain(page.rounds[0]!.round.id)
    expect(ids).not.toContain(cursor)
  })
})
