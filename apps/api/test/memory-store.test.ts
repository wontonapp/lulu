import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'

const dirs: string[] = []
const dbs: Db[] = []

async function harness(): Promise<{ db: Db; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-memory-store-'))
  dirs.push(dir)
  const db = new Db(path.join(dir, 'test.db'))
  dbs.push(db)
  const userId = `u-${Math.random().toString(36).slice(2)}`
  db.createUser({ id: userId, username: userId, displayName: userId, passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 } })
  return { db, userId }
}

afterEach(async () => {
  for (const db of dbs.splice(0)) db.close()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function add(db: Db, userId: string, text: string, extra: { id?: string; scope?: 'about_me' | 'agent'; origin?: 'user_said' | 'auto' | 'onboarding'; expiresAt?: number | null; sourceMessageId?: string | null } = {}): string {
  const id = extra.id ?? `m-${Math.random().toString(36).slice(2)}`
  db.addMemory({
    id,
    userId,
    text,
    scope: extra.scope,
    origin: extra.origin,
    expiresAt: extra.expiresAt,
    sourceMessageId: extra.sourceMessageId,
  })
  return id
}

describe('memory store', () => {
  it('stamps updated_at, keeps source message and expiry', async () => {
    const { db, userId } = await harness()
    db.createTask({ id: 't1', userId, title: 't', prompt: 'p', status: 'done' })
    const message = db.addMessage({ id: 'msg1', taskId: 't1', role: 'user', text: '记住：周五交', seq: 1 })
    const id = add(db, userId, '周五交周报', { sourceMessageId: message.id, expiresAt: 1234 })

    const row = db.memory(userId, id)!
    expect(row.updated_at).toBeGreaterThan(0)
    expect(row.source_message_id).toBe(message.id)
    expect(row.expires_at).toBe(1234)
  })

  it('hides expired rows from lists and search', async () => {
    const { db, userId } = await harness()
    const alive = add(db, userId, '咖啡豆买浅烘')
    add(db, userId, '上周的出差', { expiresAt: Date.now() - 1_000 })

    expect(db.memoriesByScope(userId, 'about_me').map((row) => row.id)).toEqual([alive])
    expect(db.memories(userId).map((row) => row.id)).toEqual([alive])
    expect(db.searchMemories(userId, ['咖啡'], 5).map((row) => row.id)).toEqual([alive])
  })

  it('lists newest updated first, not newest created', async () => {
    const { db, userId } = await harness()
    const old = add(db, userId, '旧事')
    const fresh = add(db, userId, '新事')
    db.raw.prepare('UPDATE memories SET updated_at = 10 WHERE id = ?').run(fresh)
    db.raw.prepare('UPDATE memories SET updated_at = 20 WHERE id = ?').run(old)

    expect(db.memoriesByScope(userId, 'about_me').map((row) => row.id)).toEqual([old, fresh])
  })

  it('resident picks only about_me user_said, newest first then oldest-first output', async () => {
    const { db, userId } = await harness()
    add(db, userId, '自动的', { origin: 'auto' })
    add(db, userId, '笔记', { scope: 'agent' })
    const first = add(db, userId, '一')
    const second = add(db, userId, '二')
    db.raw.prepare('UPDATE memories SET created_at = 10 WHERE id = ?').run(first)
    db.raw.prepare('UPDATE memories SET created_at = 20 WHERE id = ?').run(second)

    expect(db.residentMemories(userId, 12).map((row) => row.id)).toEqual([first, second])
  })

  it('search matches two-character Chinese and ASCII words and escapes wildcards', async () => {
    const { db, userId } = await harness()
    const coffee = add(db, userId, '咖啡豆买浅烘')
    const ui = add(db, userId, 'UI 用深色')
    const percent = add(db, userId, '100% 的进度')
    add(db, userId, '1000 的进度')

    expect(db.searchMemories(userId, ['咖啡'], 5).map((row) => row.id)).toEqual([coffee])
    expect(db.searchMemories(userId, ['UI'], 5).map((row) => row.id)).toEqual([ui])
    expect(db.searchMemories(userId, ['100%'], 5).map((row) => row.id)).toEqual([percent])
  })

  it('prunes past 5000 by least recently updated and drops long-expired rows', async () => {
    const { db, userId } = await harness()
    add(db, userId, '过期很久', { expiresAt: Date.now() - 8 * 86_400_000 })
    for (let index = 0; index < 5_001; index += 1) add(db, userId, `事实 ${index}`, { id: `m${index}` })

    db.pruneMemories(userId)

    const kept = db.raw.prepare('SELECT COUNT(*) AS n FROM memories WHERE user_id = ?').get(userId) as { n: number }
    expect(kept.n).toBe(5_000)
    expect(db.memory(userId, 'm0')).toBeUndefined()
    expect(db.memory(userId, 'm1')).toBeDefined()
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM memories WHERE text = '过期很久'").get()).toEqual({ n: 0 })
  })

  it('clears source ids when the source task is hard deleted', async () => {
    const { db, userId } = await harness()
    db.createTask({ id: 't1', userId, title: 't', prompt: 'p', status: 'done' })
    const message = db.addMessage({ id: 'msg1', taskId: 't1', role: 'user', text: '记住', seq: 1 })
    const id = add(db, userId, '周五交周报', { sourceMessageId: message.id })

    db.hardDeleteTask('t1')

    const row = db.memory(userId, id)!
    expect(row.source_task_id).toBeNull()
    expect(row.source_message_id).toBeNull()
  })

  it('stores the per-chat memory flag', async () => {
    const { db, userId } = await harness()
    db.createTask({ id: 't1', userId, title: 't', prompt: 'p', status: 'done' })
    expect(db.task('t1')?.memory_off).toBe(0)
    db.setTaskFlag('t1', 'memory_off', true)
    expect(db.task('t1')?.memory_off).toBe(1)
    db.memoryExtractedTo('t1', 9)
    expect(db.task('t1')?.memory_extracted_seq).toBe(9)
  })
})
