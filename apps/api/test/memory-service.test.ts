import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'
import { containsSecret, memoryBlock, memoryTerms, normalizeMemory, rememberFact, renderMemory } from '../src/memory.js'

const dirs: string[] = []
const dbs: Db[] = []

async function harness(): Promise<{ db: Db; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-memory-service-'))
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

describe('secret detection', () => {
  it('does not take adjacent dates or plain numbers for a card', () => {
    expect(containsSecret('2026-12-16 2026-12-17 上线')).toBe(false)
    expect(containsSecret('订单号 1234567890123456')).toBe(false)
    expect(containsSecret('卡号 4242 4242 4242 4242')).toBe(true)
    expect(containsSecret('卡号 6222 0202 0000 0000 121')).toBe(true)
  })

  it('keeps the phone, key and long mixed token rules', () => {
    expect(containsSecret('电话 13800001111')).toBe(true)
    expect(containsSecret('电话 138-0000-1111')).toBe(true)
    expect(containsSecret('sk-abcdefgh12345678')).toBe(true)
    expect(containsSecret('https://example.com/Abcdefghijklmnop1234567890XyzABCDEFGHIJKL')).toBe(true)
  })
})

describe('memory terms', () => {
  it('keeps two-character ASCII and uses the first and last sentence only', () => {
    const terms = memoryTerms('UI 太亮。中间这句不取。咖啡豆要浅烘')
    expect(terms).toContain('ui')
    expect(terms).toContain('咖啡')
    expect(terms).not.toContain('中间')
    expect(terms.length).toBeLessThanOrEqual(20)
  })

  it('folds width, case, punctuation and spaces', () => {
    expect(normalizeMemory('  周报，每周五交！ ')).toBe(normalizeMemory('周报 每周五交'))
  })
})

describe('rememberFact', () => {
  it('collapses the same fact after folding and refreshes its source', async () => {
    const { db, userId } = await harness()
    const first = rememberFact(db, { userId, taskId: null, messageId: null, text: '周报，每周五交！', scope: 'about_me' })!
    const again = rememberFact(db, { userId, taskId: null, messageId: null, text: '周报 每周五交', scope: 'about_me' })!
    expect(again.created).toBe(false)
    expect(again.row.id).toBe(first.row.id)
    expect(db.memories(userId)).toHaveLength(1)
  })

  it('keeps paraphrases apart and drops empty input', async () => {
    const { db, userId } = await harness()
    rememberFact(db, { userId, taskId: null, messageId: null, text: '周报每周五交', scope: 'about_me' })
    rememberFact(db, { userId, taskId: null, messageId: null, text: '每周五写周报', scope: 'about_me' })
    expect(rememberFact(db, { userId, taskId: null, messageId: null, text: '   ', scope: 'about_me' })).toBeNull()
    expect(db.memories(userId)).toHaveLength(2)
  })
})

describe('temporary facts', () => {
  it('keeps the expiry when the same temporary fact is written again', async () => {
    const { db, userId } = await harness()
    const until = Date.now() + 86_400_000
    const first = rememberFact(db, { userId, taskId: null, messageId: null, text: '明天请假', scope: 'about_me', expiresAt: until })!
    const again = rememberFact(db, { userId, taskId: null, messageId: null, text: '明天请假', scope: 'about_me', expiresAt: until })!
    expect(again.created).toBe(false)
    expect(again.row.id).toBe(first.row.id)
    expect(db.memory(userId, first.row.id)?.expires_at).toBe(until)

    // Restated as a lasting fact: the expiry is cleared.
    rememberFact(db, { userId, taskId: null, messageId: null, text: '明天请假', scope: 'about_me' })
    expect(db.memory(userId, first.row.id)?.expires_at).toBeNull()
  })

  it('stores expiry and hides the fact once it passed', async () => {
    const { db, userId } = await harness()
    const expired = rememberFact(db, { userId, taskId: null, messageId: null, text: '明天请假', scope: 'about_me', expiresAt: Date.now() - 1_000 })!
    rememberFact(db, { userId, taskId: null, messageId: null, text: '常住杭州', scope: 'about_me' })
    expect(expired.row.expires_at).toBeLessThan(Date.now())
    expect(db.memories(userId).map((row) => row.text)).toEqual(['常住杭州'])
  })
})

describe('memory block', () => {
  it('writes the resident section only when forced or changed', async () => {
    const { db, userId } = await harness()
    rememberFact(db, { userId, taskId: null, messageId: null, text: '周报每周五交', scope: 'about_me' })

    const first = memoryBlock(db, userId, '你好', { force: true })
    expect(first.resident.map((one) => one.text)).toEqual(['周报每周五交'])
    const unchanged = memoryBlock(db, userId, '在吗', { force: false, previousHash: first.residentHash })
    expect(unchanged.resident).toEqual([])

    rememberFact(db, { userId, taskId: null, messageId: null, text: '咖啡喝浅烘', scope: 'about_me' })
    const changed = memoryBlock(db, userId, '在吗', { force: false, previousHash: first.residentHash })
    expect(changed.resident.map((one) => one.text)).toEqual(['周报每周五交', '咖啡喝浅烘'])
  })

  it('puts matching rows in related, capped and without resident repeats', async () => {
    const { db, userId } = await harness()
    rememberFact(db, { userId, taskId: null, messageId: null, text: '咖啡豆买浅烘', scope: 'about_me' })
    for (let index = 0; index < 8; index += 1) {
      db.addMemory({ id: `auto-${index}`, userId, text: `咖啡器具 ${index}`, origin: 'auto' })
    }
    const block = memoryBlock(db, userId, '咖啡豆怎么样', { force: true })
    expect(block.resident.map((one) => one.text)).toContain('咖啡豆买浅烘')
    expect(block.related).toHaveLength(5)
    expect(block.related.map((one) => one.id)).not.toContain(block.resident[0]!.id)
  })

  it('shows a heard fact only in the chat that heard it, and everywhere in main', async () => {
    const { db, userId } = await harness()
    const now = Date.now()
    db.raw.prepare("INSERT INTO tasks (id, user_id, kind, title, prompt, status, created_at, updated_at) VALUES ('g1', ?, 'group', '一群', '', 'done', ?, ?), ('g2', ?, 'group', '二群', '', 'done', ?, ?)").run(userId, now, now, userId, now, now)
    db.addMemory({ id: 'heard-1', userId, text: '咖啡豆在 g1', scope: 'heard', origin: 'user_said', sourceTaskId: 'g1' })
    expect(memoryBlock(db, userId, '咖啡豆', { force: true, onlyTask: 'g1' }).related.map((row) => row.id)).toContain('heard-1')
    expect(memoryBlock(db, userId, '咖啡豆', { force: true, onlyTask: 'g2' }).related.map((row) => row.id)).not.toContain('heard-1')
    expect(memoryBlock(db, userId, '咖啡豆', { force: true, onlyTask: null }).related.map((row) => row.id)).toContain('heard-1')
  })

  it('renders headings, snapshot lines and the background footer', () => {
    const text = renderMemory({ resident: [{ id: 'a', text: '周报每周五交' }], related: [{ id: 'b', text: '咖啡浅烘' }] })
    expect(text).toContain('- 周报每周五交')
    expect(text).toContain('- 咖啡浅烘')
    expect(renderMemory({ resident: [], related: [] })).toBe('')
  })
})
