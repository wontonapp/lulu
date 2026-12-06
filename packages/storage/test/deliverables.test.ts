import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { publishDeliverables, listDeliverables } from '../src/deliverables.js'
import { makeStorage, sampleFile } from './helpers.js'

describe('deliverables', () => {
  it('copies read-only and appends to the manifest on repeat publishes', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await sampleFile(dir, 'report.md', 'final')
    const out = storage.deliverable('t1')
    await publishDeliverables(dir, out, 't1', ['report.md'])
    const second = await publishDeliverables(dir, out, 't1', ['report.md'])
    expect(second.items).toHaveLength(2)
    const items = await listDeliverables(out)
    expect(items.map((item) => item.path)).toEqual(['report.md', 'report (2).md'])
    expect(await readFile(path.join(out, 'report.md'), 'utf8')).toBe('final')
  })


  it('follows an in-task link instead of dropping it', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await mkdir(path.join(dir, 'site'), { recursive: true })
    await writeFile(path.join(dir, 'site/real.css'), 'CSS')
    await symlink('real.css', path.join(dir, 'site/style.css'))
    await publishDeliverables(dir, storage.deliverable('t1'), 't1', ['site'])
    const copied = path.join(storage.deliverable('t1'), 'site')
    expect(await readFile(path.join(copied, 'style.css'), 'utf8')).toBe('CSS')
    expect((await lstat(path.join(copied, 'style.css'))).isFile()).toBe(true)
  })

  it('does not follow links inside a published directory', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const outside = await mkdtemp(path.join(os.tmpdir(), 'atelier-deliverable-dir-'))
    try {
      await mkdir(path.join(dir, 'site'), { recursive: true })
      await writeFile(path.join(outside, 'host.txt'), 'HOST')
      await symlink(path.join(outside, 'host.txt'), path.join(dir, 'site/leak.txt'))
      await symlink(outside, path.join(dir, 'site/outdir'))
      await writeFile(path.join(dir, 'site/index.html'), 'INSIDE')
      await publishDeliverables(dir, storage.deliverable('t1'), 't1', ['site'])
      const copied = path.join(storage.deliverable('t1'), 'site')
      expect((await lstat(path.join(copied, 'index.html'))).isFile()).toBe(true)
      expect(await lstat(path.join(copied, 'leak.txt')).catch(() => null)).toBeNull()
      expect(await lstat(path.join(copied, 'outdir')).catch(() => null)).toBeNull()
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('rejects an empty list', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    await expect(publishDeliverables(dir, storage.deliverable('t1'), 't1', [])).rejects.toThrow(/no deliverable/)
  })

  it('publishes an inside link and skips an outside one', async () => {
    const storage = await makeStorage()
    const dir = await storage.createTask('u1', 't1')
    const outside = await mkdtemp(path.join(os.tmpdir(), 'atelier-deliverable-outside-'))
    try {
      await writeFile(path.join(outside, 'host.txt'), 'HOST')
      await symlink(path.join(outside, 'host.txt'), path.join(dir, 'leak.txt'))
      await writeFile(path.join(dir, 'real.txt'), 'INSIDE')
      await symlink(path.join(dir, 'real.txt'), path.join(dir, 'alias.txt'))
      const manifest = await publishDeliverables(dir, storage.deliverable('t1'), 't1', ['leak.txt', 'alias.txt'])
      expect(manifest.items.map((item) => item.name)).toEqual(['alias.txt'])
      const copied = path.join(storage.deliverable('t1'), 'alias.txt')
      expect((await lstat(copied)).isFile()).toBe(true)
      expect(await readFile(copied, 'utf8')).toBe('INSIDE')
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })
})
