import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { sweepParts, sweepTus } from '../src/upload/cleanup.js'

const dirs: string[] = []
const root = async (): Promise<string> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-sweep-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('upload cleanup', () => {
  it('keeps a user file literally named *.part and only drops atomic temps', async () => {
    const base = await root()
    const userDir = path.join(base, 'users/u1/tasks/t1')
    await mkdir(userDir, { recursive: true })
    const old = new Date(Date.now() - 2 * 3_600_000)
    await writeFile(path.join(userDir, 'notes.part'), 'mine')
    await writeFile(path.join(userDir, 'x.123.456.part'), 'temp')
    for (const file of ['notes.part', 'x.123.456.part']) await utimes(path.join(userDir, file), old, old)
    expect(await sweepParts(base)).toBe(1)
    expect(await readdir(userDir)).toEqual(['notes.part'])
  })

  it('removes tus pairs only when both halves are old', async () => {
    const base = await root()
    const dir = path.join(base, 'tmp/tus')
    await mkdir(dir, { recursive: true })
    const old = new Date(Date.now() - 25 * 3_600_000)
    const fresh = new Date()
    for (const name of ['a', 'a.json', 'b', 'b.json']) await writeFile(path.join(dir, name), 'x')
    await utimes(path.join(dir, 'a'), old, old)
    await utimes(path.join(dir, 'a.json'), fresh, fresh)
    await utimes(path.join(dir, 'b'), old, old)
    await utimes(path.join(dir, 'b.json'), old, old)
    expect(await sweepTus(base)).toBe(1)
    expect((await readdir(dir)).sort()).toEqual(['a', 'a.json'])
  })
})
