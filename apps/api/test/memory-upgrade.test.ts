import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('memory upgrade', () => {
  it('adds the memory columns and backfills updated_at on an old database', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-memory-upgrade-'))
    dirs.push(dir)
    const file = path.join(dir, 'old.db')
    const fresh = new Db(file)
    fresh.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 } })
    fresh.addMemory({ id: 'm1', userId: 'u1', text: '旧事' })
    fresh.close()

    const old = new DatabaseSync(file)
    old.exec('DROP INDEX memories_user_updated')
    for (const column of ['source_message_id', 'updated_at', 'last_used_at', 'use_count', 'expires_at']) old.exec(`ALTER TABLE memories DROP COLUMN ${column}`)
    for (const column of ['memory_off', 'memory_extracted_seq']) old.exec(`ALTER TABLE tasks DROP COLUMN ${column}`)
    old.exec('ALTER TABLE messages DROP COLUMN memory_block')
    old.exec('UPDATE memories SET created_at = 500 WHERE id = ?'.replace('?', "'m1'"))
    old.exec('PRAGMA user_version = 16')
    old.close()

    const db = new Db(file)
    const columns = (db.raw.prepare("PRAGMA table_info(memories)").all() as unknown as { name: string }[]).map((col) => col.name)
    expect(columns).toEqual(expect.arrayContaining(['source_message_id', 'updated_at', 'last_used_at', 'use_count', 'expires_at']))
    expect((db.raw.prepare("SELECT updated_at FROM memories WHERE id = 'm1'").get() as { updated_at: number }).updated_at).toBe(500)
    expect((db.raw.prepare("PRAGMA table_info(tasks)").all() as unknown as { name: string }[]).map((col) => col.name)).toEqual(expect.arrayContaining(['memory_off', 'memory_extracted_seq']))
    expect((db.raw.prepare("PRAGMA table_info(messages)").all() as unknown as { name: string }[]).map((col) => col.name)).toContain('memory_block')
    db.close()
  })
})
