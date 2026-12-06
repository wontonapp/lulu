import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { UserEvents, type UserEvent } from '../src/user-events.js'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('UserEvents', () => {
  it('replays changes after the cursor and flags an old cursor as a gap', () => {
    const events = new UserEvents()
    for (let index = 0; index < 5; index += 1) events.publish('u1', 'tasks', {})
    const seen: UserEvent[] = []
    const sub = events.subscribe('u1', 2, (event) => seen.push(event))
    expect(sub.replay.map((event) => event.seq)).toEqual([3, 4, 5])
    expect(sub.gap).toBe(false)
    events.publish('u1', 'tasks', {})
    expect(seen.map((event) => event.seq)).toEqual([6])
    sub.unsubscribe()
    expect(events.connections('u1')).toBe(0)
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
    built.userEvents.subscribe(user.id, 0, (event) => seen.push(event.kind))
    built.db.setTaskStatus(task.id, 'running')
    expect(seen).toEqual(['tasks', 'task', 'agent'])
  })

  it('publishes a bell hint on a notification', async () => {
    const { built } = await harness()
    const user = built.db.userByUsername('admin')!
    const seen: { kind: string; payload: unknown }[] = []
    built.userEvents.subscribe(user.id, 0, (event) => seen.push(event))
    built.db.addNotification({ id: 'n1', userId: user.id, kind: 'friend_request', title: '加好友', body: '同意吗' })
    expect(seen.map((event) => event.kind)).toEqual(['notification', 'contacts'])
  })
})
  it('requires a session', async () => {
    const { built } = await harness()
    const response = await built.app.inject({ method: 'GET', url: '/api/events' })
    expect(response.statusCode).toBe(401)
  })

  it('pushes a notification and resumes by Last-Event-ID', async () => {
    const { built, cookie } = await harness()
    const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
    const first = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream' } })
    expect(first.status).toBe(200)
    const reader = first.body!.getReader()
    await readUntil(reader, 'retry: 2000')

    const user = built.db.userByUsername('admin')!
    built.db.addNotification({ id: 'n1', userId: user.id, kind: 'task_done', title: '完成', body: '好了' })
    const frame = await readUntil(reader, '"kind":"task_done"')
    expect(frame).toContain('"kind":"notification"')

    const seq = Number(/id: (\d+)/.exec(frame)?.[1])
    expect(seq).toBeGreaterThan(0)

    const second = await fetch(`${port}/api/events`, { headers: { cookie, accept: 'text/event-stream', 'last-event-id': String(seq - 1) } })
    const secondReader = second.body!.getReader()
    const replay = await readUntil(secondReader, '"kind":"task_done"')
    expect(replay).toContain(`id: ${seq}`)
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
