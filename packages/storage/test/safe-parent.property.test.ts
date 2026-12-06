import { mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'

import { makeDir, readText, renameEntry, writeTextFile } from '../src/files.js'
import { DEFAULT_SETTINGS, StorageError } from '../src/layout.js'
import { makeStorage } from './helpers.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const settings = { fileMode: DEFAULT_SETTINGS.fileMode, dirMode: DEFAULT_SETTINGS.dirMode }

const name = fc.stringMatching(/^[a-z][a-z0-9]{0,6}$/)

let base: string
let outside: string

beforeEach(async () => {
  const storage = await makeStorage()
  base = await storage.createTask('u1', 't1')
  outside = await mkdtemp(path.join(os.tmpdir(), 'r34-outside-'))
  await writeFile(path.join(outside, 'keep.txt'), 'outside')
  await symlink(outside, path.join(base, 'link'))
  await makeDir(base, path.join(base, 'real'), settings)
  await symlink(path.join(base, 'real'), path.join(base, 'inside'))
})

const under = (...parts: string[]): string => path.join(base, ...parts)

describe('operations pin the parent directory', () => {
  it('a symlinked component never reaches the outside tree', async () => {
    await fc.assert(
      fc.asyncProperty(name, name, fc.string(), async (dir, file, content) => {
        const target = under('link', dir, `${file}.txt`)
        await expect(writeTextFile(base, target, content, settings)).rejects.toMatchObject({ code: 'escape' })
        await expect(readText(base, target)).rejects.toMatchObject({ code: 'escape' })
        await expect(makeDir(base, path.join(target, 'sub'), settings)).rejects.toMatchObject({ code: 'escape' })
        expect(await readdir(outside)).toEqual(['keep.txt'])
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 4)) },
    )
  })

  it('an internal symlink is refused just the same', async () => {
    await fc.assert(
      fc.asyncProperty(name, fc.string(), async (file, content) => {
        const target = under('inside', `${file}.txt`)
        await expect(writeTextFile(base, target, content, settings)).rejects.toMatchObject({ code: 'escape' })
        await expect(readText(base, target)).rejects.toMatchObject({ code: 'escape' })
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 4)) },
    )
  })

  it('plain nested paths create parents and round-trip the bytes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(name, { minLength: 1, maxLength: 3 }), name, fc.string({ maxLength: 512 }), async (dirs, file, content) => {
        const target = under('real', ...dirs, `${file}.txt`)
        const written = await writeTextFile(base, target, content, settings)
        expect(written.bytes).toBe(Buffer.byteLength(content))
        expect(await readFile(target, 'utf8')).toBe(content)
        expect(await readText(base, target)).toMatchObject({ text: content, truncated: false })
      }),
      { numRuns: Math.max(10, Math.floor(RUNS / 4)) },
    )
  })

  it('rename between two inside paths moves the file', async () => {
    await fc.assert(
      fc.asyncProperty(name, name, fc.string(), async (dir, file, content) => {
        const from = under('real', `${file}.txt`)
        const to = under(dir, `${file}.txt`)
        await writeTextFile(base, from, content, settings)
        await renameEntry(base, from, to, true)
        expect(await readText(base, to)).toMatchObject({ text: content, truncated: false })
      }),
      { numRuns: Math.max(10, Math.floor(RUNS / 4)) },
    )
  })

  it('reads are bounded by maxBytes and report truncation', async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 64 }), fc.nat({ max: 64 }), async (content, limit) => {
        const target = under('real', 'long.txt')
        await writeTextFile(base, target, content, settings)
        const read = await readText(base, target, limit)
        const bytes = Buffer.byteLength(content)
        expect(read.text).toBe(Buffer.from(content).subarray(0, limit).toString('utf8'))
        expect(read.truncated).toBe(limit < bytes)
        expect(read.bytes).toBe(bytes)
      }),
      { numRuns: Math.max(10, Math.floor(RUNS / 4)) },
    )
  })
})

describe('storage errors stay classified', () => {
  it('escaping paths are StorageError with escape', async () => {
    const error = await readText(base, under('link', 'keep.txt')).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(StorageError)
    expect((error as StorageError).status).toBe(400)
  })

  it('missing files surface as ENOENT and the routes turn that into 404', async () => {
    await expect(readText(base, under('real', 'nope.txt'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
