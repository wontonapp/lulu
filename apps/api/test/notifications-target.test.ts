import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { Db, SCHEMA_VERSION } from '../src/db.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const apps: BuiltApp[] = []
const dirs: string[] = []
let built: BuiltApp
let cookie: string
let userId: string
const pushes: { url: string }[] = []

async function task(kind: 'main' | 'side' | 'task', status = 'done'): Promise<string> {
  const id = `t-${kind}-${Math.random().toString(16).slice(2)}`
  built.db.raw
    .prepare("INSERT INTO tasks (id, user_id, title, prompt, status, kind, created_at, updated_at) VALUES (?, ?, 't', 'p', ?, ?, 0, 0)")
    .run(id, userId, status, kind)
  return id
}

beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notifications-target-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      testDefaults: true,
      appPublicOrigin: 'https://app.example.com',
      previewPublicOrigin: 'https://app.example.com',
    },
    push: { send: async (_userId: string, payload: { url: string }) => { pushes.push(payload) }, reachable: async () => true, publicKey: 'k' } as never,
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const res = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'alice', password: 'password-123' } })
  cookie = String(res.headers['set-cookie']).split(';')[0]!
  userId = res.json().user.id as string
})

afterAll(async () => {
  for (const app of apps) await app.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('notification targets', () => {
  it('lands task kinds on their own shells and pushes the same path', async () => {
    for (const kind of ['main', 'side', 'task'] as const) {
      const id = await task(kind)
      const row = built.db.task(id)!
      const before = pushes.length
      built.notifier.notifyTask(row, 'done')
      built.notifier.flush()
      await vi.waitFor(() => expect(pushes.length).toBeGreaterThan(before), { timeout: 3_000 })
      // 同一毫秒的多条通知在 created_at 上并列，按本轮任务 id 取才不会串到上一轮。
      const stored = built.db.raw.prepare('SELECT target_type, target_id FROM notifications WHERE task_id = ? ORDER BY rowid DESC LIMIT 1').get(id) as { target_type: string; target_id: string | null }
      expect(stored.target_type).toBe(kind === 'main' ? 'main' : kind)
      expect(stored.target_id).toBe(kind === 'main' ? null : id)
      expect(new URL(pushes.at(-1)!.url).pathname).toBe(kind === 'main' ? '/' : kind === 'side' ? `/side/${id}` : `/t/${id}`)
    }
  })

  it('pushes detail pages for mint, pet and schedule targets', async () => {
    const main = (built.db.raw.prepare("SELECT id FROM tasks WHERE user_id = ? AND kind = 'main' LIMIT 1").get(userId) as { id: string }).id
    built.notifier.notifyScheduleSkipped({ id: 's1', user_id: userId, title: 't', prompt: 'p' } as never, '满了')
    built.notifier.notifyScheduledTask(built.db.task(main)!, 's1', 't')
    await vi.waitFor(() => expect(pushes.length).toBeGreaterThanOrEqual(4))
    expect(new URL(pushes.at(-1)!.url).pathname).toBe(`/t/${main}`)
  })

  it('stores the contacts target for a friend request', async () => {
    const bob = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'bob', password: 'password-123' } })
    const bobCookie = String(bob.headers['set-cookie']).split(';')[0]!
    const bobId = bob.json().user.id as string
    const req = await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie }, payload: { userId: bobId } })
    expect(req.statusCode, req.body).toBe(201)
    const stored = built.db.raw.prepare("SELECT target_type FROM notifications WHERE user_id = ? AND kind = 'friend_request'").get(bobId) as { target_type: string }
    expect(stored.target_type).toBe('contacts')
    const feed = await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: bobCookie } })
    expect((feed.json() as { notifications: { target: { type: string } }[] }).notifications.some((row) => row.target.type === 'contacts')).toBe(true)
  })

  it('returns the target from the API', async () => {
    const feed = await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } })
    const rows = (feed.json() as { notifications: { target: { type: string } }[] }).notifications
    expect(rows.some((row) => row.target.type === 'main')).toBe(true)
  })

  it('backfills old rows from their columns and leaves the rest on the list', async () => {
    const insert = "INSERT INTO notifications (id, user_id, kind, title, body, task_id, dm_id, group_id, schedule_id, created_at) VALUES (?, ?, ?, 't', 'b', ?, ?, ?, ?, 0)"
    const main = (built.db.raw.prepare("SELECT id FROM tasks WHERE user_id = ? AND kind = 'main' LIMIT 1").get(userId) as { id: string }).id
    const side = await task('side')
    built.db.raw.prepare(insert).run('legacy-dm', userId, 'dm_message', 't1', 'd1', null, null)
    built.db.raw.prepare(insert).run('legacy-group', userId, 'group_message', main, null, 'g1', null)
    built.db.raw.prepare(insert).run('legacy-task', userId, 'task_done', side, null, null, null)
    built.db.raw.prepare(insert).run('legacy-removed', userId, 'group_removed', main, null, 'g1', null)
    built.db.raw.prepare(insert).run('legacy-mint', userId, 'mint_draft', null, null, null, null)
    built.db.raw.prepare(insert).run('legacy-quota', userId, 'dm_quota', main, 'd1', null, null)
    built.db.raw.prepare(insert).run('legacy-potion', userId, 'potion_failed', null, null, null, null)
    built.db.raw.prepare(insert).run('legacy-skip', userId, 'schedule_skipped', null, null, null, 's9')
    built.db.backfillNotificationTargets()
    const rows = built.db.raw.prepare("SELECT id, target_type, target_id FROM notifications WHERE id LIKE 'legacy-%'").all() as { id: string; target_type: string; target_id: string | null }[]
    const by = Object.fromEntries(rows.map((row) => [row.id, `${row.target_type}:${row.target_id ?? ''}`]))
    expect(by['legacy-dm']).toBe('dm:t1')
    expect(by['legacy-group']).toBe('group:g1')
    expect(by['legacy-task']).toBe(`side:${side}`)
    expect(by['legacy-removed']).toBe('messages:')
    expect(by['legacy-quota']).toBe('quota:')
    expect(by['legacy-potion']).toBe('potions:')
    expect(by['legacy-mint']).toBe('none:')
    expect(by['legacy-skip']).toBe('schedule:s9')
  })
})


describe('old databases', () => {
  it('fills targets from the columns it has when the schema upgrades', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'notifications-legacy-'))
    const file = path.join(dir, 'old.db')
    try {
      await writeFile(path.join(dir, 'pw'), 'admin-password-1')
      const app = await buildApp({
        config: { dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 's'), artifactsDir: path.join(dir, 'a'), dbPath: file, sessionSecret: 's', previewSecret: 'p', adminPasswordFile: path.join(dir, 'pw'), modelApiKey: 't', testDefaults: true },
        logger: false,
      })
      await app.app.ready()
      const user = app.db.userByUsername('admin')!
      const main = app.db.ensureMainTask(user.id)
      const side = `t-${Date.now()}`
      app.db.raw.prepare("INSERT INTO tasks (id, user_id, title, prompt, status, kind, created_at, updated_at) VALUES (?, ?, 't', 'p', 'done', 'side', 0, 0)").run(side, user.id)
      app.db.addNotification({ id: 'keep', userId: user.id, kind: 'friend_request', target: { type: 'contacts' }, title: 't', body: 'b' })
      await app.app.close()
      const raw = new Db(file)
      // Pretend this database predates the columns.
      raw.raw.exec('ALTER TABLE notifications DROP COLUMN target_type; ALTER TABLE notifications DROP COLUMN target_id')
      const insert = "INSERT INTO notifications (id, user_id, kind, title, body, task_id, dm_id, group_id, schedule_id, created_at) VALUES (?, ?, ?, 't', 'b', ?, ?, ?, ?, 0)"
      raw.raw.prepare(insert).run('dm', user.id, 'dm_message', side, 'd1', null, null)
      raw.raw.prepare(insert).run('task', user.id, 'task_done', side, null, null, null)
      raw.raw.prepare(insert).run('mint', user.id, 'mint_draft', null, null, null, null)
      raw.raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
      raw.close()
      const upgraded = new Db(file)
      const rows = upgraded.raw.prepare("SELECT id, target_type, target_id FROM notifications ORDER BY id").all() as { id: string; target_type: string; target_id: string | null }[]
      const by = Object.fromEntries(rows.map((row) => [row.id, `${row.target_type}:${row.target_id ?? ''}`]))
      expect(by.dm).toBe(`dm:${side}`)
      expect(by.task).toBe(`side:${side}`)
      expect(by.mint).toBe('none:')
      expect(by.keep).toBe('contacts:')
      expect(upgraded.task(main.id)).toBeTruthy()
      upgraded.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})


describe('very old databases', () => {
  it('upgrades a database from before tasks.kind and dm/group columns', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'notifications-ancient-'))
    const file = path.join(dir, 'old.db')
    try {
      await writeFile(path.join(dir, 'pw'), 'admin-password-1')
      const app = await buildApp({
        config: { dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 's'), artifactsDir: path.join(dir, 'a'), dbPath: file, sessionSecret: 's', previewSecret: 'p', adminPasswordFile: path.join(dir, 'pw'), modelApiKey: 't', testDefaults: true },
        logger: false,
      })
      await app.app.ready()
      const user = app.db.userByUsername('admin')!
      const main = app.db.ensureMainTask(user.id)
      await app.app.close()
      const raw = new Db(file)
      raw.raw.exec('ALTER TABLE notifications DROP COLUMN target_type; ALTER TABLE notifications DROP COLUMN target_id')
      raw.raw.exec('ALTER TABLE notifications DROP COLUMN dm_id; ALTER TABLE notifications DROP COLUMN group_id')
      for (const index of raw.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tasks' AND sql LIKE '%kind%'").all() as { name: string }[]) {
        raw.raw.exec(`DROP INDEX ${index.name}`)
      }
      raw.raw.exec('ALTER TABLE tasks DROP COLUMN kind')
      raw.raw.prepare("INSERT INTO notifications (id, user_id, kind, title, body, task_id, created_at) VALUES ('old', ?, 'task_done', 't', 'b', ?, 0)").run(user.id, main.id)
      raw.raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
      raw.close()
      const upgraded = new Db(file)
      const row = upgraded.raw.prepare("SELECT target_type, target_id FROM notifications WHERE id = 'old'").get() as { target_type: string; target_id: string | null }
      expect(row.target_type).toBe('side')
      expect(row.target_id).toBe(main.id)
      upgraded.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
