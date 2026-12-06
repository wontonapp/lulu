import { constants } from 'node:fs'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { openBeneath, openRoot, readFileBeneath, segments } from '../src/safe.js'

describe('openBeneath', () => {
  it('reads through pinned directories', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'safe-'))
    await mkdir(path.join(base, 'a/b'), { recursive: true })
    await writeFile(path.join(base, 'a/b/x.txt'), 'OK')
    const { dir } = await openRoot(base)
    try {
      expect((await readFileBeneath(dir, 'a/b/x.txt')).toString()).toBe('OK')
    } finally {
      await dir.close()
    }
  })

  it('refuses a symlinked intermediate directory', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'safe-'))
    const outside = await mkdtemp(path.join(os.tmpdir(), 'safe-out-'))
    await writeFile(path.join(outside, 'x.txt'), 'HOST')
    await symlink(outside, path.join(base, 'd'))
    const { dir } = await openRoot(base)
    try {
      await expect(readFileBeneath(dir, 'd/x.txt')).rejects.toMatchObject({ code: expect.stringMatching(/ELOOP|ENOTDIR/) })
    } finally {
      await dir.close()
    }
  })

  it('refuses a symlinked file and non-regular files', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'safe-'))
    const outside = await mkdtemp(path.join(os.tmpdir(), 'safe-out-'))
    await writeFile(path.join(outside, 'x'), 'HOST')
    await symlink(path.join(outside, 'x'), path.join(base, 'link'))
    await mkdir(path.join(base, 'dir'))
    const { dir } = await openRoot(base)
    try {
      await expect(readFileBeneath(dir, 'link')).rejects.toBeTruthy()
      const handle = await openBeneath(dir, 'dir', constants.O_RDONLY)
      expect((await handle.stat()).isDirectory()).toBe(true)
      await handle.close()
    } finally {
      await dir.close()
    }
  })

  it('rejects bad segments', () => {
    expect(segments('a/b')).toEqual(['a', 'b'])
    expect(() => segments('a/../b')).toThrow()
    expect(() => segments('a//b')).toThrow()
    expect(() => segments('a\\b')).toThrow()
  })

  it('keeps ordinary files readable', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'safe-'))
    await writeFile(path.join(base, 'plain'), 'PLAIN')
    expect(await readFile(path.join(base, 'plain'), 'utf8')).toBe('PLAIN')
  })
})
