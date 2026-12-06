import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { sweepPreviewCache } from '../src/cache.js'

const dirs: string[] = []

async function cacheDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-cache-'))
  dirs.push(dir)
  return dir
}

/** Age in days, applied to both atime and mtime. */
async function age(file: string, days: number): Promise<void> {
  const seconds = (Date.now() - days * 24 * 60 * 60 * 1000) / 1000
  await utimes(file, seconds, seconds)
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('preview cache sweep', () => {
  it('removes files untouched for seven days but keeps recently read ones', async () => {
    const dir = await cacheDir()
    const old = path.join(dir, 'page-a.png')
    const oldPdf = path.join(dir, 'doc.pdf')
    const recent = path.join(dir, 'page-b.png')
    await writeFile(old, 'old')
    await writeFile(oldPdf, 'old pdf')
    await writeFile(recent, 'new')
    await age(old, 8)
    await age(oldPdf, 9)

    const plans: { expired: number; overflow: number; bytes: number }[] = []
    const result = await sweepPreviewCache(dir, { onPlan: (plan) => plans.push(plan) })

    expect(result).toEqual({ removed: 2, bytes: 10, kept: 1 })
    expect(plans).toEqual([{ expired: 2, overflow: 0, bytes: 10 }])
    expect(await readdir(dir)).toEqual(['page-b.png'])
  })

  it('logs the plan before deleting anything', async () => {
    const dir = await cacheDir()
    const file = path.join(dir, 'page-a.png')
    await writeFile(file, 'xyz')
    await age(file, 30)
    let seen = ''
    await sweepPreviewCache(dir, {
      onPlan: () => {
        seen = 'planned'
      },
    })
    expect(seen).toBe('planned')
    expect(await stat(file).then(() => true, () => false)).toBe(false)
  })

  it('drops the least recently used files when over the byte cap', async () => {
    const dir = await cacheDir()
    const oldest = path.join(dir, 'page-1.png')
    const middle = path.join(dir, 'page-2.png')
    const newest = path.join(dir, 'page-3.png')
    for (const file of [oldest, middle, newest]) await writeFile(file, '12345')
    await age(oldest, 3)
    await age(middle, 2)
    await age(newest, 1)

    const result = await sweepPreviewCache(dir, { maxBytes: 8, maxAgeMs: 365 * 24 * 60 * 60 * 1000 })

    expect(result.removed).toBe(2)
    expect(await readdir(dir)).toEqual(['page-3.png'])
  })

  it('leaves subdirectories and unrelated files alone', async () => {
    const dir = await cacheDir()
    await writeFile(path.join(dir, 'page.png'), 'x')
    await utimes(path.join(dir, 'page.png'), 1, 1)
    await mkdir(path.join(dir, 'nested'))

    const result = await sweepPreviewCache(dir)

    expect(result.removed).toBe(1)
    expect(await readdir(dir)).toEqual(['nested'])
  })

  it('returns zeros for a missing directory', async () => {
    expect(await sweepPreviewCache(path.join(os.tmpdir(), 'atelier-no-such-cache'))).toEqual({ removed: 0, bytes: 0, kept: 0 })
  })
})
