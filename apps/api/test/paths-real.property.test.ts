import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { PathEscapeError, resolveRealWithin } from '../src/paths.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const name = fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/)

let base: string
let outside: string

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'r34-paths-base-'))
  outside = await mkdtemp(path.join(os.tmpdir(), 'r34-paths-out-'))
  await mkdir(path.join(base, 'real'), { recursive: true })
  await writeFile(path.join(base, 'real', 'a.txt'), 'file')
  await writeFile(path.join(outside, 'secret.txt'), 'HOST')
  await symlink(outside, path.join(base, 'link'))
  await symlink(path.join(base, 'real'), path.join(base, 'inside'))
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
  await rm(outside, { recursive: true, force: true })
})

const realBase = (): Promise<string> => realpath(base)

describe('API path resolution', () => {
  it('resolved paths always sit below the real base', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(name, { minLength: 1, maxLength: 3 }), async (parts) => {
        const rel = `real/${parts.join('/')}/f.txt`
        const resolved = await resolveRealWithin(base, rel, true)
        expect(resolved.startsWith(`${await realBase()}/`)).toBe(true)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('a symlinked component cannot leave the base', async () => {
    await expect(resolveRealWithin(base, 'link/secret.txt')).rejects.toBeInstanceOf(PathEscapeError)
    await expect(resolveRealWithin(base, 'link', true)).rejects.toBeInstanceOf(PathEscapeError)
  })

  it('an internal symlink is allowed', async () => {
    expect(await resolveRealWithin(base, 'inside/a.txt')).toBe(`${await realBase()}/real/a.txt`)
  })

  it('dot-dot and absolute paths are checked after joining', async () => {
    expect(await resolveRealWithin(base, 'real/../real/a.txt')).toMatch(/real\/a\.txt$/)
    await expect(resolveRealWithin(base, '/etc/passwd')).rejects.toThrow(/does not exist/)
    await expect(resolveRealWithin(base, `../${path.basename(outside)}`)).rejects.toBeInstanceOf(PathEscapeError)
  })

  it('missing tails only pass with allowMissing and still land inside', async () => {
    await expect(resolveRealWithin(base, 'real/new/a.txt')).rejects.toThrow(/does not exist/)
    const resolved = await resolveRealWithin(base, 'real/new/a.txt', true)
    expect(resolved).toBe(`${await realBase()}/real/new/a.txt`)
    await expect(resolveRealWithin(base, 'link/new', true)).rejects.toBeInstanceOf(PathEscapeError)
  })

  it('a base that does not exist reports it', async () => {
    await expect(resolveRealWithin(path.join(base, 'nope'), 'x')).rejects.toThrow(/does not exist/)
  })
})
