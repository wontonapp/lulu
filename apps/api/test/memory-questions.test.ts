import { readFile } from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'
import { memoryBlock, memoryTerms } from '../src/memory.js'

interface Question {
  fact: string | null
  question: string
  answers: string[]
}

const dirs: string[] = []
const dbs: Db[] = []

async function harness(): Promise<{ db: Db; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-memory-questions-'))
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

describe('memory questions', () => {
  it('recalls the wanted fact in the top five for every question', async () => {
    const questions = JSON.parse(await readFile(path.resolve(import.meta.dirname, '../../../e2e/fixtures/memory-questions.json'), 'utf8')) as Question[]
    const { db, userId } = await harness()
    const facts = questions.flatMap((item) => (item.fact === null ? [] : [item.fact]))
    for (let index = 0; index < 5_000; index += 1) {
      const fact = facts[index % facts.length]!
      db.addMemory({ id: `n${index}`, userId, text: `${fact.slice(2, 6)} 备注 ${index}`, origin: 'auto' })
    }
    const ids = new Map<string, string>()
    for (const [index, item] of questions.entries()) {
      if (item.fact === null) continue
      const id = `q${index}`
      ids.set(item.fact, id)
      db.addMemory({ id, userId, text: item.fact, origin: index % 2 === 0 ? 'auto' : 'user_said' })
    }
    const missed: string[] = []
    for (const item of questions) {
      if (item.fact === null) continue
      const block = memoryBlock(db, userId, item.question, { force: true })
      const top = [...block.resident, ...block.related].map((one) => one.id)
      if (!top.includes(ids.get(item.fact)!)) missed.push(item.question)
    }
    expect(missed).toEqual([])
  })

  it('only weakly pulls facts for the unanswered questions', async () => {
    const questions = JSON.parse(await readFile(path.resolve(import.meta.dirname, '../../../e2e/fixtures/memory-questions.json'), 'utf8')) as Question[]
    const { db, userId } = await harness()
    const facts = questions.flatMap((item) => (item.fact === null ? [] : [item.fact]))
    for (let index = 0; index < 5_000; index += 1) {
      const fact = facts[index % facts.length]!
      db.addMemory({ id: `n${index}`, userId, text: `${fact.slice(2, 6)} 备注 ${index}`, origin: 'auto' })
    }
    const targets = new Set<string>()
    for (const [index, item] of questions.entries()) {
      if (item.fact === null) continue
      targets.add(`q${index}`)
      db.addMemory({ id: `q${index}`, userId, text: item.fact })
    }
    const scores: number[] = []
    for (const item of questions) {
      if (item.fact !== null) continue
      const block = memoryBlock(db, userId, item.question, { force: true })
      for (const id of [...block.resident, ...block.related].map((one) => one.id)) {
        if (!targets.has(id)) continue
        scores.push(db.searchMemories(userId, memoryTerms(item.question), 8).find((row) => row.id === id)?.hits ?? 0)
      }
    }
    expect(Math.max(0, ...scores)).toBeLessThanOrEqual(8)
  })
})
