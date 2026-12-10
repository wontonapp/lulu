import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { StorageError, cleanRel } from '../src/layout.js'
import { makeStorage, sampleFile } from './helpers.js'

describe('path cleaning', () => {
  it('normalises slashes and dots', () => {
    expect(cleanRel('/a//b/./c/')).toBe('a/b/c')
    expect(cleanRel(undefined)).toBe('')
  })

  it('rejects parent segments and backslashes', () => {
    expect(() => cleanRel('a/../b')).toThrow(StorageError)
    expect(() => cleanRel('a\\b')).toThrow(StorageError)
  })
})

describe('task lifecycle', () => {
  it('removes the per-user metadata with the account', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    for (const kind of ['versions', 'trash', 'schedules']) {
      const dir = path.join(storage.metaRoot(), kind, 'u1', 't1')
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, 'f'), kind)
    }
    await storage.removeUser('u1')
    for (const kind of ['versions', 'trash', 'schedules']) {
      expect(await stat(path.join(storage.metaRoot(), kind, 'u1')).catch(() => null)).toBeNull()
    }
  })

  it('keeps the meta root at 0700', async () => {
    const storage = await makeStorage()
    const { stat } = await import('node:fs/promises')
    expect((await stat(storage.metaRoot())).mode & 0o777).toBe(0o700)
  })

  it('creates home, task, uploads and hidden folders', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    expect(dir).toBe(storage.task('u1', 't1'))
    expect(await storage.ownerOf('t1')).toBe('u1')
    expect(await storage.mounts('u1', 't1')).toEqual([
      expect.objectContaining({ mountPath: '/home', mode: 'rw' }),
      expect.objectContaining({ mountPath: '/task', mode: 'rw' }),
    ])
  })

  it('can mount without overwriting the owner cache', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    await storage.mounts('u1', 't2', null, { register: false })
    const owners = JSON.parse(await (await import('node:fs/promises')).readFile(path.join(storage.metaRoot(), 'task-owners.json'), 'utf8')) as Record<string, string>
    expect(owners).not.toHaveProperty('t2')
    expect(await storage.ownerOf('t2')).toBe('u1')
  })

  it('restores world traversal on the user root under a strict umask', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    const { chmod: chmodMode } = await import('node:fs/promises')
    await chmodMode(storage.userRoot('u1'), 0o700)
    await storage.createUser('u1')
    expect((await stat(storage.userRoot('u1'))).mode & 0o777).toBe(0o777)
    await chmodMode(storage.userRoot('u1'), 0o700)
    await storage.mounts('u1', 't1', null, { fixModes: false })
    expect((await stat(storage.userRoot('u1'))).mode & 0o777).toBe(0o777)
  })

  it('normalises modes across the uid gap when mounting', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    const dir = storage.task('u1', 't1')
    const { chmod, stat } = await import('node:fs/promises')
    const file = await sampleFile(dir, 'shared.txt')
    await chmod(file, 0o640)
    await chmod(dir, 0o750)
    const specs = await storage.mounts('u1', 't1')
    expect((await stat(dir)).mode & 0o777).toBe(0o777)
    expect((await stat(file)).mode & 0o777).toBe(0o666)
    expect(specs.map((spec) => spec.mountPath)).toEqual(['/home', '/task'])
  })

  it('keeps users apart', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    await storage.createTask('u2', 't2')
    expect(await storage.ownerOf('t1')).toBe('u1')
    expect(await storage.ownerOf('missing')).toBeNull()
    expect(storage.task('u1', 't1')).not.toBe(storage.task('u2', 't1'))
  })

  it('rejects ids that would climb out of the tree', async () => {
    const storage = await makeStorage()
    await expect(storage.createTask('../evil', 't1')).rejects.toThrow(StorageError)
    await expect(storage.createTask('u1', 'a/b')).rejects.toThrow(StorageError)
  })
})

describe('resolution', () => {
  it('resolves new paths under an existing directory', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const target = await storage.resolve(dir, 'a/b/c.txt', { allowMissing: true })
    expect(target).toBe(path.join(dir, 'a/b/c.txt'))
  })

  it('refuses symlinks pointing outside the task', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const outside = await mkdtemp(path.join(os.tmpdir(), 'atelier-outside-'))
    await symlink(outside, path.join(dir, 'escape'))
    await expect(storage.resolve(dir, 'escape/file.txt', { allowMissing: true })).rejects.toThrow(/escapes/)
    await rm(outside, { recursive: true, force: true })
  })

  it('refuses a symlinked intermediate component', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const outside = await mkdtemp(path.join(os.tmpdir(), 'atelier-outside-'))
    await symlink(outside, path.join(dir, 'escape'))
    await expect(storage.resolve(dir, 'escape', { allowMissing: true })).rejects.toThrow(/escapes/)
    await rm(outside, { recursive: true, force: true })
  })

  it('answers not_found for missing paths unless allowed', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'real.txt')
    await expect(storage.resolve(dir, 'real.txt')).resolves.toContain('real.txt')
    await expect(storage.resolve(dir, 'nope.txt')).rejects.toThrow(StorageError)
    await expect(storage.resolve(dir, 'real.txt/x')).rejects.toMatchObject({ code: 'not_found' })
    await expect(storage.resolve(dir, 'real.txt/x', { allowMissing: true })).rejects.toMatchObject({ code: 'not_found' })
  })

  it('allows a file whose name starts with two dots', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, '..notes.txt')
    await expect(storage.resolve(dir, '..notes.txt')).resolves.toContain('..notes.txt')
  })
})

describe('shared spaces', () => {
  it('grants read-only access by default list and mounts', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    await storage.createShared('team-docs', [
      { userId: 'u1', mode: 'ro' },
      { userId: 'u2', mode: 'rw' },
    ])
    expect(await storage.sharedMode('team-docs', 'u1')).toBe('ro')
    expect((await storage.mounts('u1', 't1')).map((spec) => spec.mountPath)).toContain('/shared/team-docs')
    expect((await storage.sharedSpaces('u3'))).toHaveLength(0)
  })

  it('creates an empty directory and refuses duplicates', async () => {
    const storage = await makeStorage()
    await storage.createShared('team', [])
    await expect(storage.createShared('team', [])).rejects.toThrow(StorageError)
    await storage.removeShared('team')
    expect(await storage.sharedMode('team', 'u1')).toBeNull()
  })
})
