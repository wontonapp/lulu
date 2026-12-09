import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it } from 'vitest'

import { Pool } from '../src/pool.js'

const dirs: string[] = []
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }) })

it('reports container paths against the real storage root when the root is a symlink', async () => {
  const real = await mkdtemp(path.join(os.tmpdir(), 'atelier-pool-real-'))
  const alias = await mkdtemp(path.join(os.tmpdir(), 'atelier-pool-alias-'))
  dirs.push(real, alias)
  const link = path.join(alias, 'storage')
  await symlink(real, link)
  const task = path.join(real, 'users', 'u1', 'tasks', 't1')
  await mkdir(task, { recursive: true })
  const pool = new Pool({ storageRoot: link, instance: 'test' } as never, {} as never)
  expect(await pool.fixCwd('u1', 't1', path.join(link, 'users', 'u1', 'tasks', 't1'))).toBe('/task')
})
