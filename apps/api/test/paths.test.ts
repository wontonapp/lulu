import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { Paths, openRegularInside } from '../src/paths.js'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('openRegularInside', () => {
  it('returns the owning FileHandle so closing it marks the fd as closed', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-paths-'))
    dirs.push(dir)
    await writeFile(path.join(dir, 'a.txt'), 'A')
    const opened = await openRegularInside(dir, 'a.txt')
    await opened.handle.close()
    expect(opened.handle.fd).toBe(-1)
  })
})

describe('workspace permissions', () => {
  it('leaves written files and new directories readable by the sandbox uid', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-paths-'))
    dirs.push(dir)
    const paths = new Paths({ storageRoot: dir } as never)
    await paths.ensure('u', 't')
    await paths.write('u', 't', 'public/deep/index.html', 'hi')
    const file = path.join(dir, 'users', 'u', 'tasks', 't', 'public', 'deep', 'index.html')
    expect((await stat(file)).mode & 0o777).toBe(0o666)
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o777)
    expect((await stat(path.join(path.dirname(path.dirname(file))))).mode & 0o777).toBe(0o777)
  })
})
