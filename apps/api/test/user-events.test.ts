import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { UserEvents, type UserEvent } from '../src/user-events.js'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('UserEvents', () => {
  it('replays changes after the cursor and flags an old cursor as a gap', async () => {
    const events = new UserEvents()
    for (let index = 0; index < 5; index += 1) events.publish('u1', 'tasks', {})
    const seen: UserEvent[] = []
    const sub = events.subscribe('u1', 2, (events) => seen.push(...events))
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
    expect(sub.replay.map((event) => event.seq)).toEqual([3, 4, 5])
    expect(sub.gap).toBe(false)
    events.publish('u1', 'tasks', {})
    await flush()
    expect(seen.map((event) => event.seq)).toEqual([6])
    sub.unsubscribe()
    expect(events.connections('u1')).toBe(0)
  })

  it('drops the oldest user once the process buffer is full', () => {
    const events = new UserEvents()
    for (let index = 0; index < 501; index += 1) events.publish(`u${index}`, 'tasks', {})
    expect(events.subscribe('u0', 0, () => undefined).replay).toEqual([])
    expect(events.subscribe('u500', 0, () => undefined).replay).toHaveLength(1)
  })

  it('keeps only the last 200 hints and asks an old cursor to resync', () => {
    const events = new UserEvents()
    for (let index = 0; index < 205; index += 1) events.publish('u1', 'tasks', {})
    expect(events.subscribe('u1', 1, () => undefined).gap).toBe(true)
    expect(events.subscribe('u1', 200, () => undefined).gap).toBe(false)
  })

  it('never mixes users', () => {
    const events = new UserEvents()
    events.publish('u1', 'contacts', {})
    const sub = events.subscribe('u2', 0, () => undefined)
    expect(sub.replay).toEqual([])
    expect(events.subscribe('u2', events.seq + 1, () => undefined).gap).toBe(true)
  })
})

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-events-'))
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
  return { built, cookie: cookieOf(login.headers['set-cookie']) }
}

/** Reads SSE bytes until `match` appears or the stream closes. */
async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, match: string): Promise<string> {
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes(match)) {
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  return text
}

describe('GET /api/events', () => {
describe('write hooks', () => {
  it('publishes task and agent hints on a status change', async () => {
    const { built } = await harness()
    const user = built.db.userByUsername('admin')!
    const task = built.db.ensureMainTask(user.id)
    const seen: string[] = []
    built.userEvents.subscribe(user.id, 0, (events) => seen.push(...events.map((event) => event.kind)))
    built.db.setTaskStatus(task.id, 'running')
    await vi.waitFor(() => expect(seen).toEqual(expect.arrayContaining(['tasks', 'task', 'agent'])))
  })

  it('evicts the oldest stream beyond the per-user cap', async () => {
    const { built, cookie } = await harness()
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const first = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream' } })
    const reader = first.body!.getReader()
    await readUntil(reader, 'retry: 2000')
    const rest: Response[] = []
    for (let index = 0; index < 64; index += 1) {
      rest.push(await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream' } }))
    }
    const frame = await readUntil(reader, 'event: evicted')
    expect(frame).toContain('event: evicted')
    for (const response of rest) await response.body?.cancel()
  }, 30_000)

  it('sends a restart signal before shutdown closes streams', async () => {
    const { built, cookie } = await harness()
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const response = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream' } })
    const reader = response.body!.getReader()
    await readUntil(reader, 'retry: 2000')
    await built.announceRestart()
    const frame = await readUntil(reader, '"kind":"restart"')
    expect(frame).toContain('"kind":"restart"')
    await reader.cancel()
  })

  it('pushes the restart frame to live task streams without journaling it', async () => {
    const { built, cookie } = await harness()
    const user = built.db.userByUsername('admin')!
    const task = built.db.ensureMainTask(user.id)
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const response = await fetch(`${port}/api/tasks/${task.id}/events`, { headers: { cookie, accept: 'text/event-stream' } })
    const reader = response.body!.getReader()
    await readUntil(reader, 'event: boot')
    await built.announceRestart()
    expect(await readUntil(reader, 'event: server.restarting')).toContain('server.restarting')
    expect((await built.log.history(task.id, 0)).some((event) => event.kind === 'server.restarting')).toBe(false)
    await reader.cancel()
  })

  it('starts a fresh page at the current cursor without replaying the ring', async () => {
    const { built, cookie } = await harness()
    const user = built.db.userByUsername('admin')!
    built.db.addNotification({ id: 'old', userId: user.id, kind: 'task_done', target: { type: 'task', taskId: 't1' }, title: '旧', body: '别重放' })
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const response = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream' } })
    const reader = response.body!.getReader()
    const frame = await readUntil(reader, 'event: boot')
    expect(frame).toContain('event: boot')
    expect(frame).toContain('id: ')
    expect(frame).not.toContain('"kind":"notification"')
    const next = await Promise.race([reader.read(), new Promise<'wait'>((resolve) => setTimeout(() => resolve('wait'), 100))])
    if (next !== 'wait') expect(new TextDecoder().decode(next.value)).not.toContain('"kind":"notification"')
    await reader.cancel()
  })

  it('publishes a bell hint on a notification', async () => {
    const { built } = await harness()
    const user = built.db.userByUsername('admin')!
    const seen: { kind: string; payload: unknown }[] = []
    built.userEvents.subscribe(user.id, 0, (events) => seen.push(...events.map((event) => event)))
    built.db.addNotification({ id: 'n1', userId: user.id, kind: 'friend_request', target: { type: 'contacts' }, title: '加好友', body: '同意吗' })
    await vi.waitFor(() => expect(seen.map((event) => event.kind)).toEqual(['notification', 'contacts']))
  })
})
  it('requires a session', async () => {
    const { built } = await harness()
    const response = await built.app.inject({ method: 'GET', url: '/api/events' })
    expect(response.statusCode).toBe(401)
  })

  it('resyncs a stale generation without replaying old events', async () => {
    const { built, cookie } = await harness()
    const user = built.db.userByUsername('admin')!
    built.db.addNotification({ id: 'old', userId: user.id, kind: 'task_done', target: { type: 'task', taskId: 't1' }, title: '旧', body: '别重放' })
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const response = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream', 'last-event-id': 'old-process:999' } })
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    const head = await readUntil(reader, 'event: resync')
    expect(head).toContain('event: resync')
    expect(head).toContain(`id: ${built.userEvents.generation}:${built.userEvents.seq}`)
    expect(head).not.toContain('"kind":"notification"')
    const next = await Promise.race([reader.read(), new Promise<'wait'>((resolve) => setTimeout(() => resolve('wait'), 100))])
    if (next !== 'wait') expect(new TextDecoder().decode(next.value)).not.toContain('"kind":"notification"')
    await reader.cancel()
  })

  it('pushes a notification and resumes by Last-Event-ID', async () => {
    const { built, cookie } = await harness()
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const first = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream' } })
    expect(first.status).toBe(200)
    const reader = first.body!.getReader()
    await readUntil(reader, 'retry: 2000')

    const user = built.db.userByUsername('admin')!
    built.db.addNotification({ id: 'n1', userId: user.id, kind: 'task_done', target: { type: 'task', taskId: 't1' }, title: '完成', body: '好了' })
    const frame = await readUntil(reader, '"kind":"task_done"')
    expect(frame).toContain('"kind":"notification"')

    const seq = Number(/id: [^:\n]+:(\d+)/.exec(frame)?.[1])
    expect(seq).toBeGreaterThan(0)

    const legacy = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream', 'last-event-id': String(seq - 1) } })
    const legacyReader = legacy.body!.getReader()
    expect(await readUntil(legacyReader, 'event: resync')).toContain('event: resync')
    await legacyReader.cancel()

    const second = await fetch(`${port}/api/events`, {
      headers: { cookie, accept: 'text/event-stream', 'last-event-id': `${built.userEvents.generation}:${seq - 1}` },
    })
    const secondReader = second.body!.getReader()
    const replay = await readUntil(secondReader, '"kind":"task_done"')
    expect(replay).toContain(`id: ${built.userEvents.generation}:${seq}`)
    await secondReader.cancel()
    await reader.cancel()
  })

  it('asks a cursor from before this process to resync', async () => {
    const { built, cookie } = await harness()
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const response = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream', 'last-event-id': '999999' } })
    const reader = response.body!.getReader()
    const text = await readUntil(reader, 'event: resync')
    expect(text).toContain('event: resync')
    await reader.cancel()
  })
})

describe('stream revocation', () => {
  it('closes an open stream when the account is disabled', async () => {
    const { built, cookie } = await harness()
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const reg = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'revoked', password: 'revoked-password-1' } })
    const userId = reg.json().user.id as string
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'revoked', password: 'revoked-password-1' } })
    const memberCookie = cookieOf(login.headers['set-cookie'])
    const response = await fetch(`${port}/api/events`, { headers: { cookie: memberCookie, accept: 'text/event-stream' } })
    const reader = response.body!.getReader()
    await readUntil(reader, 'retry: 2000')
    expect(built.userEvents.connections(userId)).toBe(1)
    const off = await built.app.inject({ method: 'PATCH', url: `/api/admin/users/${userId}`, headers: { cookie }, payload: { disabled: true } })
    expect(off.statusCode).toBe(200)
    await vi.waitFor(() => expect(built.userEvents.connections(userId)).toBe(0))
    const before = await reader.read()
    const after = before.done ? before : await reader.read()
    expect(after.done).toBe(true)
  })
})
