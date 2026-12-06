import { mkdtemp, readdir, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { writeTextFile, zipStream } from '../src/files.js'
import { DEFAULT_SETTINGS } from '../src/layout.js'
import { makeStorage } from './helpers.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const settings = { fileMode: DEFAULT_SETTINGS.fileMode, dirMode: DEFAULT_SETTINGS.dirMode }

let base: string
let outside: string

beforeEach(async () => {
  const storage = await makeStorage()
  base = await storage.createTask('u1', 't1')
  outside = await mkdtemp(path.join(os.tmpdir(), 'r34-zip-out-'))
})

afterEach(async () => {
  await rm(outside, { recursive: true, force: true })
})

async function drain(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer))
  return Buffer.concat(chunks)
}

describe('zip downloads', () => {
  it('pack a directory tree with every file name present', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.stringMatching(/^[a-z][a-z0-9]{0,6}\.txt$/), { minLength: 1, maxLength: 5 }), async (files) => {
        const dir = path.join(base, 'notes')
        for (const [index, file] of files.entries()) await writeTextFile(base, path.join(dir, file), `body ${index}`, settings)
        const bytes = await drain(await zipStream(base, dir))
        expect(bytes.subarray(0, 2).toString()).toBe('PK')
        for (const file of files) expect(bytes.includes(Buffer.from(file))).toBe(true)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('a linked file inside the tree is skipped and listed in the manifest', async () => {
    await writeTextFile(base, path.join(base, 'dir', 'real.txt'), 'real', settings)
    await writeTextFile(outside, path.join(outside, 'secret.txt'), 'HOST-ONLY', settings)
    await symlink(path.join(outside, 'secret.txt'), path.join(base, 'dir', 'link.txt'))
    const bytes = await drain(await zipStream(base, path.join(base, 'dir')))
    expect(bytes.includes(Buffer.from('real.txt'))).toBe(true)
    expect(bytes.includes(Buffer.from('link.txt'))).toBe(false)
    expect(bytes.includes(Buffer.from('链接未打包.txt'))).toBe(true)
    expect(bytes.includes(Buffer.from('HOST-ONLY'))).toBe(false)
  })

  it('a directory that is itself a symlink is rejected', async () => {
    await symlink(outside, path.join(base, 'pkg'))
    await expect(zipStream(base, path.join(base, 'pkg'))).rejects.toMatchObject({ code: 'ELOOP' })
  })

  it('missing targets reject instead of streaming an empty zip', async () => {
    await expect(zipStream(base, path.join(base, 'nope'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(base)).toContain('uploads')
  })
})
