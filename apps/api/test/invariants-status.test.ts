import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

/** The two status columns the database could not describe before. */

let built: BuiltApp
let dir: string
let userId = ''

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-status-'))
  await writeFile(path.join(dir, 'admin-password'), 'admin-password-1')
  built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: path.join(dir, 'admin-password'),
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  userId = 'status-user'
  built.db.createUser({ id: userId, username: 's', displayName: 's', passwordHash: 'h', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1024, maxCpu: 1, maxMemoryMb: 128 } })
}, 60_000)

afterAll(async () => {
  await built.app.close().catch(() => undefined)
})

describe('task status', () => {
  it('only accepts the shared status set', () => {
    expect(() => built.db.createTask({ id: randomUUID(), userId, title: 't', prompt: 'p', status: 'bogus' as never })).toThrow(/unknown task status/)
    const id = randomUUID()
    built.db.createTask({ id, userId, title: 't', prompt: 'p', status: 'queued' })
    expect(() => built.db.raw.prepare("UPDATE tasks SET status = 'bogus' WHERE id = ?").run(id)).toThrow(/unknown task status/)
    expect(() => built.db.setTaskStatus(id, 'done')).not.toThrow()
  })
})

describe('schedule run status', () => {
  it('only accepts created, error and skipped', () => {
    const schedule = built.db.createSchedule({ id: randomUUID(), userId, title: 's', prompt: 'p', attachments: [], cron: '0 9 * * *', timezone: 'Asia/Shanghai', nextRunAt: Date.now() + 60_000 })
    const insert = built.db.raw.prepare("INSERT INTO schedule_runs (id, schedule_id, scheduled_for, status, trigger, created_at) VALUES (?, ?, 0, ?, 'schedule', 0)")
    expect(() => insert.run(randomUUID(), schedule.id, 'bogus')).toThrow(/unknown schedule run status/)
    expect(() => insert.run(randomUUID(), schedule.id, 'skipped')).not.toThrow()
  })
})
