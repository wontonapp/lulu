import { appendFile, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { listTrash, makeDir, purgeTrash, restoreTrash, trashEntry, writeTextFile } from '../src/files.js'
import { DEFAULT_SETTINGS, StorageError } from '../src/layout.js'
import { makeStorage } from './helpers.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const settings = { fileMode: DEFAULT_SETTINGS.fileMode, dirMode: DEFAULT_SETTINGS.dirMode }
const name = fc.stringMatching(/^[a-z][a-z0-9]{0,6}\.txt$/)

let task: string
let trash: string
let outside: string

beforeEach(async () => {
  const storage = await makeStorage()
  task = await storage.createTask('u1', 't1')
  trash = path.join(task, '.trash')
  outside = await mkdtemp(path.join(os.tmpdir(), 'r34-trash-out-'))
  await writeTextFile(task, path.join(task, 'keep.txt'), 'keep', settings)
})

afterEach(async () => {
  await rm(outside, { recursive: true, force: true })
})

describe('trash round trips', () => {
  it('trashed files come back to their old path', async () => {
    await fc.assert(
      fc.asyncProperty(name, fc.string({ maxLength: 100 }), async (file, body) => {
        await writeTextFile(task, path.join(task, file), body, settings)
        const entry = await trashEntry(task, trash, path.join(task, file))
        expect((await listTrash(trash)).map((one) => one.id)).toContain(entry.id)
        const restored = await restoreTrash(task, trash, entry.id)
        expect(restored.path).toBe(file)
        expect(await readdir(task)).toContain(file)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)), seed: 42 },
    )
  })

  it('a name that came back gets a suffix instead of being overwritten', async () => {
    await fc.assert(
      fc.asyncProperty(name, async (file) => {
        await writeTextFile(task, path.join(task, file), 'old', settings)
        const entry = await trashEntry(task, trash, path.join(task, file))
        await writeTextFile(task, path.join(task, file), 'new', settings)
        const restored = await restoreTrash(task, trash, entry.id)
        // Repeated generated names leave earlier suffixes behind, so the next
        // free number is not always 2.
        expect(restored.path.startsWith(`${file} (`)).toBe(true)
        expect(restored.path.endsWith(')')).toBe(true)
        expect(restored.path).not.toBe(file)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)), seed: 42 },
    )
  })

  it('a trashed file behind a symlinked directory is not restored through it', async () => {
    await makeDir(task, path.join(task, 'd'), settings)
    await writeTextFile(task, path.join(task, 'd', 'target.txt'), 'inside', settings)
    const entry = await trashEntry(task, trash, path.join(task, 'd', 'target.txt'))
    await rm(path.join(task, 'd'), { recursive: true })
    await makeDir(outside, path.join(outside, 'd'), settings)
    await writeFile(path.join(outside, 'd', 'target.txt'), 'outside')
    await symlink(outside, path.join(task, 'd'))
    await expect(restoreTrash(task, trash, entry.id)).rejects.toBeInstanceOf(StorageError)
    expect(await readFile(path.join(outside, 'd', 'target.txt'), 'utf8')).toBe('outside')
  })

  it('restore rejects forged ids and paths that climb out', async () => {
    await makeDir(task, path.join(task, 'd'), settings)
    await writeTextFile(task, path.join(task, 'd', 'x.txt'), 'x', settings)
    const entry = await trashEntry(task, trash, path.join(task, 'd', 'x.txt'))
    await expect(restoreTrash(task, trash, '../../etc/passwd')).rejects.toMatchObject({ code: 'invalid_input' })
    await expect(restoreTrash(task, trash, '9999999999999-zzzz')).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('trash purge', () => {
  it('keeps entries younger than the cutoff and drops older ones', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 0, max: 40 }), { maxLength: 8 }), fc.integer({ min: 1, max: 20 }), async (ages, days) => {
        const storage = await makeStorage()
        const taskDir = await storage.createTask('u1', 'p')
        const trashDir = path.join(taskDir, '.trash')
        await makeDir(taskDir, path.join(taskDir, 'p'), settings)
        const ids: string[] = []
        for (const [index, age] of ages.entries()) {
          const file = `p/f${index}.txt`
          await writeTextFile(taskDir, path.join(taskDir, file), 'x', settings)
          const entry = await trashEntry(taskDir, trashDir, path.join(taskDir, file))
          if (age > 0) {
            const row = { ...entry, deletedAt: new Date(Date.now() - age * 86_400_000).toISOString() }
            const raw = (await readFile(path.join(trashDir, '.index.jsonl'), 'utf8')).trim().split('\n')
            raw[raw.length - 1] = JSON.stringify(row)
            await writeFile(path.join(trashDir, '.index.jsonl'), `${raw.join('\n')}\n`)
          }
          ids.push(entry.id)
        }
        const purged = await purgeTrash(trashDir, days)
        const left = (await listTrash(trashDir)).map((one) => one.id)
        expect(purged).toBe(ages.filter((age) => age >= days).length)
        expect(left).toEqual(ids.filter((_, index) => (ages[index] ?? 0) < days).reverse())
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 20)), seed: 42 },
    )
  })

  it('a trash that was never used purges to zero without throwing', async () => {
    expect(await purgeTrash(path.join(task, 'never-used'), 7)).toBe(0)
  })
})

describe('trash index resilience', () => {
  it('keeps valid rows when the index contains junk', async () => {
    await fc.assert(
      fc.asyncProperty(name, fc.string({ maxLength: 40 }), async (file, body) => {
        const storage = await makeStorage()
        const taskDir = await storage.createTask('u1', 'z')
        const trashDir = path.join(taskDir, '.trash')
        await writeTextFile(taskDir, path.join(taskDir, file), body, settings)
        const entry = await trashEntry(taskDir, trashDir, path.join(taskDir, file))
        await appendFile(path.join(trashDir, '.index.jsonl'), 'not json\n{"id":"bad"}\n[]\n')
        expect((await listTrash(trashDir)).map((one) => one.id)).toEqual([entry.id])
        expect((await purgeTrash(trashDir, 0)) + (await listTrash(trashDir)).length).toBeGreaterThanOrEqual(1)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)), seed: 42 },
    )
  })

  it('a restore of a corrupted row reports not_found, not a crash', async () => {
    await makeDir(task, trash, settings)
    await appendFile(path.join(trash, '.index.jsonl'), '{"id":"1234567890123-abc"}\n')
    await expect(restoreTrash(task, trash, '1234567890123-abc')).rejects.toMatchObject({ code: 'not_found' })
  })
})
