import { lstat, mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { listVersions, restoreVersion, snapshotTask } from '../src/versions.js'
import { makeStorage, sampleFile } from './helpers.js'

describe('snapshots', () => {
  it('copies the tree without nesting versions or trash', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'a.txt', 'one')
    await sampleFile(dir, '.trash/junk', 'x')
    const info = await snapshotTask(dir, storage.versions('u1', 't1'), 'test', { dirMode: 0o777, retention: 5 })
    expect(info.n).toBe(1)
    const names = await readdir(path.join(storage.versions('u1', 't1'), '1'))
    expect(names.sort()).toEqual(['a.txt', 'public', 'uploads'])
    expect(await readFile(path.join(storage.versions('u1', 't1'), '1', 'a.txt'), 'utf8')).toBe('one')
  })

  it('restores a version after snapshotting the live tree', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'a.txt', 'one')
    await snapshotTask(dir, storage.versions('u1', 't1'), 'first', { dirMode: 0o777, retention: 5 })
    await sampleFile(dir, 'a.txt', 'two')
    await sampleFile(dir, 'extra.txt', 'x')
    const restored = await restoreVersion(dir, storage.versions('u1', 't1'), 1, { dirMode: 0o777, retention: 5 })
    expect(restored.n).toBe(1)
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('one')
    const versions = await listVersions(storage.versions('u1', 't1'))
    expect(versions.map((version) => version.reason)).toContain('before-restore-1')
  })

  it('prunes beyond the retention count', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    for (let n = 0; n < 4; n += 1) {
      await sampleFile(dir, 'a.txt', String(n))
      await snapshotTask(dir, storage.versions('u1', 't1'), 'loop', { dirMode: 0o777, retention: 2 })
    }
    const versions = await listVersions(storage.versions('u1', 't1'))
    expect(versions.map((version) => version.n)).toEqual([4, 3])
    expect(await stat(path.join(storage.versions('u1', 't1'), '1')).catch(() => null)).toBeNull()
  })

  it('fails cleanly on a missing version', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await mkdir(storage.versions('u1', 't1'), { recursive: true })
    await expect(restoreVersion(dir, storage.versions('u1', 't1'), 9, { dirMode: 0o777, retention: 2 })).rejects.toThrow(/does not exist/)
  })
})

describe('snapshot links', () => {
  it('stores versions 0700/0600 regardless of task modes', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'a.txt', 'one')
    await snapshotTask(dir, storage.versions('u1', 't1'), 'private', { dirMode: 0o777, fileMode: 0o666, retention: 5 })
    const copy = path.join(storage.versions('u1', 't1'), '1')
    expect((await stat(copy)).mode & 0o777).toBe(0o700)
    expect((await stat(path.join(copy, 'a.txt'))).mode & 0o777).toBe(0o600)
  })

  it('follows in-task links and skips links out of the task', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'real.txt', 'real')
    const outside = await mkdtemp(path.join(os.tmpdir(), 'atelier-outside-'))
    await writeFile(path.join(outside, 'secret.txt'), 'secret')
    await symlink('real.txt', path.join(dir, 'inside.txt'))
    await symlink(path.join(outside, 'secret.txt'), path.join(dir, 'outside.txt'))
    await snapshotTask(dir, storage.versions('u1', 't1'), 'links', { dirMode: 0o700, retention: 5 })
    const copy = path.join(storage.versions('u1', 't1'), '1')
    expect(await readFile(path.join(copy, 'inside.txt'), 'utf8')).toBe('real')
    expect((await lstat(path.join(copy, 'inside.txt'))).isFile()).toBe(true)
    expect(await readFile(path.join(copy, 'outside.txt'), 'utf8').catch(() => null)).toBeNull()
  })
})
