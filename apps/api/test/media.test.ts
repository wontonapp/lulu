import { copyFile, mkdtemp, readdir, rm, utimes } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { heicPreview } from '../src/media.js'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('HEIC preview cache', () => {
  it('converts once and reuses the JPEG until the source changes', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-heic-'))
    dirs.push(dir)
    const source = path.join(dir, 'iphone.heic')
    await copyFile(path.join(import.meta.dirname, 'fixtures', 'iphone-photo.heic'), source)
    const cache = path.join(dir, 'cache')

    const first = await heicPreview(source, cache)
    expect(first?.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
    const second = await heicPreview(source, cache)
    expect(second).toEqual(first)
    expect(await readdir(cache)).toHaveLength(1)

    const later = new Date(Date.now() + 5_000)
    await utimes(source, later, later)
    await heicPreview(source, cache)
    expect(await readdir(cache)).toHaveLength(2)
  }, 20_000)
})
