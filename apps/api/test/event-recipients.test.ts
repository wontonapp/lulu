import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; admin: string; adminId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-recipients-'))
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
    built.app.server.closeAllConnections()
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  const adminId = built.db.userByUsername('admin')!.id
  return { built, admin: cookie, adminId }
}

/** Registers a member and returns their id and cookie. */
async function member(built: BuiltApp, name: string): Promise<{ id: string; cookie: string }> {
  const registered = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: name, password: 'member-password-1' } })
  const id = registered.json().user.id as string
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: name, password: 'member-password-1' } })
  return { id, cookie: cookieOf(login.headers['set-cookie']) }
}

const kindsOf = (built: BuiltApp, userId: string): string[] => {
  const seen: string[] = []
  built.userEvents.subscribe(userId, 0, (events) => seen.push(...events.map((event) => event.kind)))
  return seen
}

describe('event recipients', () => {
  it('stops delivering a group task to a member who left', async () => {
    const { built, admin, adminId } = await harness()
    const bob = await member(built, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: admin }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${adminId}/accept`, headers: { cookie: bob.cookie } })
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/groups',
      headers: { cookie: admin },
      payload: { name: '组', memberIds: [bob.id] },
    })
    if (created.statusCode !== 201) throw new Error(created.body)
    const groupId = created.json().groupId as string
    const taskId = created.json().taskId as string
    built.db.raw.prepare('UPDATE group_members SET joined = 1 WHERE group_id = ?').run(groupId)
    const adminSeen = kindsOf(built, adminId)
    const bobSeen = kindsOf(built, bob.id)
    const kickedSeen: string[] = []
    built.userEvents.subscribe(bob.id, built.userEvents.seq, (events) => {
      for (const event of events) if (event.kind === 'group') kickedSeen.push((event.payload as { groupId: string }).groupId)
    })
    const kicked = await built.app.inject({ method: 'DELETE', url: `/api/groups/${groupId}/members/${bob.id}`, headers: { cookie: admin } })
    expect(kicked.statusCode).toBe(200)
    await vi.waitFor(() => expect(kickedSeen).toContain(groupId))
    built.db.setTaskStatus(taskId, 'running')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(adminSeen).toContain('task')
    expect(bobSeen.filter((kind) => kind === 'task')).toHaveLength(0)
  })

  it('tells every joined member about a group change', async () => {
    const { built, admin, adminId } = await harness()
    const bob = await member(built, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: admin }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${adminId}/accept`, headers: { cookie: bob.cookie } })
    const created = await built.app.inject({ method: 'POST', url: '/api/groups', headers: { cookie: admin }, payload: { name: '旧名', memberIds: [bob.id] } })
    const groupId = created.json().groupId as string
    built.db.raw.prepare('UPDATE group_members SET joined = 1 WHERE group_id = ?').run(groupId)
    const seen: string[] = []
    built.userEvents.subscribe(bob.id, 0, (events) => seen.push(...events.map((event) => `${event.kind}:${(event.payload as { groupId?: string }).groupId ?? ''}`)))
    const renamed = await built.app.inject({ method: 'PATCH', url: `/api/groups/${groupId}`, headers: { cookie: admin }, payload: { name: '新名' } })
    expect(renamed.statusCode).toBe(200)
    await vi.waitFor(() => expect(seen).toContain(`group:${groupId}`))
  })

  it('publishes the peer takeover deadline so the UI can expire it', async () => {
    const { built, admin, adminId } = await harness()
    const bob = await member(built, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: admin }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${adminId}/accept`, headers: { cookie: bob.cookie } })
    const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${bob.id}/dm`, headers: { cookie: admin } })
    const { dmId, taskId } = dm.json() as { dmId: string; taskId: string }
    await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/messages`, headers: { cookie: admin }, payload: { text: '在吗' } })
    const view = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: bob.cookie } })
    expect(view.json().dm.peerTakeover).toBe(true)
    expect(view.json().dm.peerTakeoverUntil).toBeGreaterThan(Date.now())
    built.db.setDmTakeover(dmId, adminId, Date.now() - 1)
    const later = await built.app.inject({ method: 'GET', url: `/api/dms/${taskId}`, headers: { cookie: bob.cookie } })
    expect(later.json().dm.peerTakeover).toBe(false)
    expect(later.json().dm.peerTakeoverUntil).toBeLessThanOrEqual(Date.now())
    const adminSeen = kindsOf(built, adminId)
    const bobSeen = kindsOf(built, bob.id)
    const handed = await built.app.inject({ method: 'POST', url: `/api/dms/${taskId}/handback`, headers: { cookie: admin } })
    expect(handed.statusCode).toBe(200)
    await vi.waitFor(() => expect(adminSeen).toContain('dm'))
    await vi.waitFor(() => expect(bobSeen).toContain('dm'))
  })

  it('stops delivering a DM after the friendship is removed', async () => {
    const { built, admin, adminId } = await harness()
    const bob = await member(built, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: admin }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${adminId}/accept`, headers: { cookie: bob.cookie } })
    const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${bob.id}/dm`, headers: { cookie: admin } })
    const taskId = dm.json().taskId as string
    const before = kindsOf(built, bob.id)
    built.db.setTaskStatus(taskId, 'running')
    await vi.waitFor(() => expect(before).toContain('task'))
    built.db.deleteContactPair(adminId, bob.id)
    before.length = 0
    built.db.setTaskStatus(taskId, 'done')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(before).not.toContain('task')
  })

  it('closes an open task stream after the friendship ends', async () => {
    const { built, admin, adminId } = await harness()
    const bob = await member(built, 'bob')
    await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: admin }, payload: { userId: bob.id } })
    await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${adminId}/accept`, headers: { cookie: bob.cookie } })
    const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${bob.id}/dm`, headers: { cookie: admin } })
    const taskId = dm.json().taskId as string
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const response = await fetch(`${port}/api/tasks/${taskId}/events`, { headers: { cookie: bob.cookie, accept: 'text/event-stream' } })
    const reader = response.body!.getReader()
    await reader.read()
    built.db.deleteContactPair(adminId, bob.id)
    const closed = await Promise.race([
      (async () => {
        for (;;) {
          try {
            const next = await reader.read()
            if (next.done) return true
          } catch {
            return true
          }
        }
      })(),
      new Promise((resolve) => setTimeout(() => resolve(false), 25_000)),
    ])
    expect(closed).toBe(true)
  }, 40_000)
})

describe('task stream lifetime', () => {
  it('keeps the readers counted after a round finishes on two tabs', async () => {
    const { built, admin } = await harness()
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '两页在看' } })
    const taskId = created.json().task.id as string
    const address = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const after = await built.log.seq(taskId)
    const open = async (): Promise<{ abort: AbortController; reader: ReadableStreamDefaultReader<Uint8Array> }> => {
      const abort = new AbortController()
      const response = await fetch(`${address}/api/tasks/${taskId}/events?after=${after}`, { headers: { cookie: admin }, signal: abort.signal })
      return { abort, reader: response.body!.getReader() }
    }
    const one = await open()
    const two = await open()
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(built.log.streamOpen(taskId)).toBe(true)
    await built.log.append(taskId, 'round.finished', { taskId, roundId: 'r1', status: 'done', tools: 0, durationMs: 0, ok: true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(built.log.streamOpen(taskId)).toBe(true)
    one.abort.abort()
    await one.reader.cancel().catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(built.log.streamOpen(taskId)).toBe(true)
    two.abort.abort()
    await two.reader.cancel().catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(built.log.streamOpen(taskId)).toBe(false)
  }, 30_000)

  it('does not count a tab that dies before it opens', async () => {
    const { built, admin } = await harness()
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '闪断' } })
    const taskId = created.json().task.id as string
    const address = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const after = await built.log.seq(taskId)
    const controller = new AbortController()
    const live = await fetch(`${address}/api/tasks/${taskId}/events?after=${after}`, { headers: { cookie: admin } })
    const reader = live.body!.getReader()
    await reader.read()
    const dying = new AbortController()
    const gone = fetch(`${address}/api/tasks/${taskId}/events?after=${after}`, { headers: { cookie: admin }, signal: dying.signal })
    dying.abort()
    await gone.catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(built.log.streamOpen(taskId)).toBe(true)
    controller.abort()
    await reader.cancel().catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(built.log.streamOpen(taskId)).toBe(false)
  }, 30_000)

  it('releases a reader that leaves during the replay', async () => {
    const { built, admin } = await harness()
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '长历史' } })
    const taskId = created.json().task.id as string
    for (let index = 0; index < 2_000; index += 1) await built.log.append(taskId, 'log', { level: 'info', message: `${index} ${'x'.repeat(40)}` })
    const address = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const controller = new AbortController()
    const response = await fetch(`${address}/api/tasks/${taskId}/events?after=0`, { headers: { cookie: admin }, signal: controller.signal })
    const reader = response.body!.getReader()
    await reader.read()
    controller.abort()
    await reader.cancel().catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(built.log.streamOpen(taskId)).toBe(false)
  }, 30_000)
})

describe('live hint recipients', () => {
  it('tells existing and new face waiters about members, and only waiters', async () => {
    const { built, admin, adminId } = await harness()
    const bob = await member(built, 'bob')
    const carol = await member(built, 'carol')
    await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: admin }, payload: { code: '2468' } })
    const first: string[] = []
    built.userEvents.subscribe(adminId, 0, (events) => first.push(...events.map((event) => event.kind)))
    const second: string[] = []
    built.userEvents.subscribe(bob.id, 0, (events) => second.push(...events.map((event) => event.kind)))
    const outsider: string[] = []
    built.userEvents.subscribe(carol.id, 0, (events) => outsider.push(...events.map((event) => event.kind)))
    await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: bob.cookie }, payload: { code: '2468' } })
    const entered = await built.app.inject({ method: 'POST', url: '/api/groups/face/2468/enter', headers: { cookie: bob.cookie } })
    expect(entered.statusCode).toBe(200)
    await vi.waitFor(() => expect(first).toContain('face'))
    expect(second).toContain('face')
    expect(outsider).not.toContain('face')
  })

  it('tells only the linked user about link errors and recovery', async () => {
    const { built, adminId } = await harness()
    const bob = await member(built, 'bob')
    const seen: string[] = []
    built.userEvents.subscribe(adminId, 0, (events) => seen.push(...events.map((event) => event.kind)))
    const other: string[] = []
    built.userEvents.subscribe(bob.id, 0, (events) => other.push(...events.map((event) => event.kind)))
    built.wechat.setError(adminId, 'session_expired', '过期', 'expired')
    await vi.waitFor(() => expect(seen).toContain('wechat'))
    built.wechat.clearError(adminId)
    built.wechat.note(adminId, '提示')
    expect(other).not.toContain('wechat')
  })

  it('tells the user on unbind but does not fan out to other channel users', async () => {
    const { built, adminId } = await harness()
    const bob = await member(built, 'bob')
    built.db.raw.prepare("INSERT INTO channel_bindings (channel, app_key, external_user_id, user_id, bound_at) VALUES ('feishu', 'app', 'a', ?, ?)").run(adminId, Date.now())
    built.db.raw.prepare("INSERT INTO channel_bindings (channel, app_key, external_user_id, user_id, bound_at) VALUES ('feishu', 'app', 'b', ?, ?)").run(bob.id, Date.now())
    const seen: string[] = []
    built.userEvents.subscribe(adminId, 0, (events) => seen.push(...events.map((event) => event.kind)))
    const other: string[] = []
    built.userEvents.subscribe(bob.id, 0, (events) => other.push(...events.map((event) => event.kind)))
    built.channels.unbind(adminId, 'feishu')
    await vi.waitFor(() => expect(seen).toContain('channels'))
    expect(other).not.toContain('channels')
  })

  it('tells an online unbound admin about a transport state change', async () => {
    const { built, adminId } = await harness()
    const seen: string[] = []
    built.userEvents.subscribe(adminId, 0, (events) => seen.push(...events.map((event) => event.kind)))
    built.channels.setState('feishu', 'error', 'down')
    await vi.waitFor(() => expect(seen).toContain('channels'))
  })
})
