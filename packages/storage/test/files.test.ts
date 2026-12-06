import { mkdir, mkdtemp, readdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { Readable } from 'node:stream'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  listDir,
  listTrash,
  purgeTrash,
  renameEntry,
  restoreTrash,
  searchFiles,
  trashEntry,
  writeFileAtomic,
  zipStream,
} from '../src/files.js'
import { StorageError } from '../src/layout.js'
import { makeStorage, sampleFile } from './helpers.js'

describe('listing', () => {
  it('puts directories first and paginates by cursor', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'work/b.txt', 'bb')
    await sampleFile(dir, 'work/a.txt', 'aa')
    await sampleFile(dir, 'work/sub/c.txt')
    const base = path.join(dir, 'work')
    const first = await listDir(base, base, { limit: 2 })
    expect(first.entries.map((entry) => entry.type)).toEqual(['dir', 'file'])
    expect(first.nextCursor).not.toBeNull()
    const second = await listDir(base, base, { limit: 2, cursor: first.nextCursor ?? undefined })
    expect(second.entries).toHaveLength(1)
    expect(second.nextCursor).toBeNull()
  })

  it('hides dot directories by default', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await mkdir(path.join(dir, '.trash'), { recursive: true })
    const visible = await listDir(dir, dir, {})
    expect(visible.entries.map((entry) => entry.name)).not.toContain('.trash')
    const all = await listDir(dir, dir, { showHidden: true })
    expect(all.entries.map((entry) => entry.name)).toContain('.trash')
  })

  it('searches by name and skips hidden trees', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'notes/report.md')
    await sampleFile(dir, '.versions/report-old.md')
    const hits = await searchFiles(dir, 'report')
    expect(hits.map((entry) => entry.path)).toEqual(['notes/report.md'])
  })
})

describe('writes', () => {
  it('replaces atomically and reports bytes', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const target = path.join(dir, 'a.txt')
    const result = await writeFileAtomic(dir, target, Readable.from([Buffer.from('abc')]), { fileMode: 0o666 })
    expect(result.bytes).toBe(3)
    expect(await readFile(target, 'utf8')).toBe('abc')
  })

  it('refuses to overwrite a rename target unless asked', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const from = await sampleFile(dir, 'a.txt')
    const to = await sampleFile(dir, 'b.txt')
    await expect(renameEntry(dir, from, to, false)).rejects.toThrow()
    await renameEntry(dir, from, to, true)
    expect(await readFile(to, 'utf8')).toBe('hello')
  })
})

describe('trash', () => {
  it('moves entries away, lists them and restores them', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const trash = storage.trash('u1', 't1')
    const target = await sampleFile(dir, 'notes/a.txt')
    const entry = await trashEntry(dir, trash, target)
    expect((await listTrash(trash))[0]?.path).toBe('notes/a.txt')
    const restored = await restoreTrash(dir, trash, entry.id)
    expect(restored.path).toBe('notes/a.txt')
    expect(await readFile(path.join(dir, 'notes/a.txt'), 'utf8')).toBe('hello')
  })

  it('purges entries older than the retention window', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const trash = storage.trash('u1', 't1')
    const target = await sampleFile(dir, 'old.txt')
    await trashEntry(dir, trash, target)
    expect(await purgeTrash(trash, 30)).toBe(0)
    expect(await purgeTrash(trash, -1)).toBe(1)
    expect(await listTrash(trash)).toHaveLength(0)
  })

  it('suffixes a restore when the original name is taken', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const trash = storage.trash('u1', 't1')
    const target = await sampleFile(dir, 'a.txt', 'first')
    const entry = await trashEntry(dir, trash, target)
    await sampleFile(dir, 'a.txt', 'second')
    const restored = await restoreTrashSafe(dir, trash, entry.id)
    expect(restored.path).toBe('a.txt (2)')
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('second')
  })
})

async function restoreTrashSafe(dir: string, trash: string, id: string): Promise<{ path: string }> {
  return restoreTrash(dir, trash, id)
}

describe('zip', () => {
  it('fails the stream instead of crashing when a read stream errors', async () => {
    const base = await realpath('/proc/self')
    const error = await zipStream(base, path.join(base, 'mem')).catch((failure: NodeJS.ErrnoException) => failure)
    expect((error as NodeJS.ErrnoException).code).toBe('EIO')
  })

  it('skips symlinks instead of following them', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'site/index.html', '<h1>hi</h1>')
    const outside = await mkdtemp(path.join(os.tmpdir(), 'zip-outside-'))
    await writeFile(path.join(outside, 'secret.txt'), 'HOST SECRET')
    await symlink(path.join(outside, 'secret.txt'), path.join(dir, 'site/host.txt'))
    await symlink(path.join(outside, 'missing.txt'), path.join(dir, 'site/dangling.txt'))
    const stream = await zipStream(dir, path.join(dir, 'site'))
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer))
    const body = Buffer.concat(chunks).toString('latin1')
    expect(body).toContain('index.html')
    expect(body).not.toContain('host.txt')
    expect(body).not.toContain('dangling.txt')
  })


  it('does not keep one fd open per packed file', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    for (let n = 0; n < 300; n += 1) await sampleFile(dir, `site/f${n}.txt`, String(n))
    const before = (await readdir('/proc/self/fd')).length
    const stream = await zipStream(dir, path.join(dir, 'site'))
    expect((await readdir('/proc/self/fd')).length).toBeLessThanOrEqual(before + 5)
    for await (const _chunk of stream) { /* drain */ }
  })

  it('lists links it could not pack instead of dropping them silently', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'site/index.html', 'x')
    await symlink('/etc/hostname', path.join(dir, 'site/host.txt'))
    const stream = await zipStream(dir, path.join(dir, 'site'))
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer))
    const body = Buffer.concat(chunks)
    expect(body.includes(Buffer.from('链接未打包.txt'))).toBe(true)
  })

  it('streams a zip of a directory', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'site/index.html', '<h1>hi</h1>')
    const stream = await zipStream(dir, path.join(dir, 'site'))
    const chunks: Buffer[] = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer))
    const body = Buffer.concat(chunks)
    expect(body.subarray(0, 2).toString()).toBe('PK')
    expect(body.includes(Buffer.from('index.html'))).toBe(true)
  })
})

describe('errors', () => {
  it('carries a code and status', () => {
    const error = new StorageError('quota_exceeded', 'full')
    expect(error.status).toBe(429)
  })
})
