import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'

import { listDir, searchFiles } from '../src/files.js'
import { makeStorage, sampleFile } from './helpers.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const SORTS = ['name', 'mtime', 'size'] as const

let base: string
let dir: string
let all: string[]

beforeEach(async () => {
  const storage = await makeStorage()
  dir = await storage.createTask('u1', 't1')
  base = dir
  all = Array.from({ length: 20 }, (_, index) => `f${String(index).padStart(2, '0')}.txt`)
  for (const [index, name] of all.entries()) await sampleFile(dir, name, 'x'.repeat(index % 7))
  await sampleFile(dir, 'upload.txt.part', 'partial')
  await sampleFile(dir, '.hidden', 'hidden')
  await mkdir(path.join(dir, '.versions'), { recursive: true })
  await writeFile(path.join(dir, '.versions', 'old.txt'), 'old')
  await mkdir(path.join(dir, 'nested'), { recursive: true })
  await sampleFile(dir, 'nested/deeper.part', 'partial')
  await sampleFile(dir, 'nested/match.txt', 'match')
  all.push('nested', 'public', 'uploads')
})

async function walk(limit: number, sort: (typeof SORTS)[number], direction: 'asc' | 'desc'): Promise<string[]> {
  const seen: string[] = []
  let cursor: string | undefined
  for (let guard = 0; guard < 100; guard += 1) {
    const page = await listDir(base, dir, { limit, sort, direction, cursor })
    expect(page.entries.length).toBeLessThanOrEqual(Math.max(limit, 1))
    seen.push(...page.entries.map((entry) => entry.name))
    if (page.nextCursor === null) return seen
    cursor = page.nextCursor
  }
  throw new Error('pagination did not terminate')
}

describe('directory pages partition the directory', () => {
  it('never duplicates or drops a name for any limit, sort or direction', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 7 }), fc.constantFrom(...SORTS), fc.constantFrom('asc' as const, 'desc' as const), async (limit, sort, direction) => {
        const seen = await walk(limit, sort, direction)
        expect(seen.slice().sort()).toEqual(all.slice().sort())
        expect(new Set(seen).size).toBe(seen.length)
      }),
      { numRuns: Math.max(10, Math.floor(RUNS / 4)) },
    )
  })

  it('hides .part uploads and dot entries from every page', async () => {
    for (const sort of SORTS) {
      const seen = await walk(4, sort, 'asc')
      expect(seen).not.toContain('upload.txt.part')
      expect(seen).not.toContain('.hidden')
      expect(seen).toContain('nested')
    }
  })

  it('directories sort before files regardless of direction', async () => {
    const first = await listDir(base, dir, { limit: 5, sort: 'name', direction: 'desc' })
    expect(first.entries[0]?.type).toBe('dir')
  })

  it('a cursor that disappeared restarts, it does not throw', async () => {
    const page = await listDir(base, dir, { limit: 3 })
    expect(page.nextCursor).not.toBeNull()
    const restarted = await listDir(base, dir, { limit: 3, cursor: 'gone.txt' })
    expect(restarted.entries[0]?.name).toBe('nested')
  })
})

describe('search keeps the same exclusions', () => {
  it('never returns .part files or hidden trees', async () => {
    const hits = await searchFiles(dir, '')
    expect(hits.map((entry) => entry.path)).toContain('nested/match.txt')
    expect(hits.map((entry) => entry.path)).not.toContain('nested/deeper.part')
    expect(hits.some((entry) => entry.path.startsWith('.versions/'))).toBe(false)
  })
})
