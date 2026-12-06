import { execFile } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vitest'

import { cleanup, harness } from './mint-helpers.js'

const run = promisify(execFile)
const root = path.join(import.meta.dirname, '../../..')

afterEach(cleanup)

async function world(options: { storageRoot?: string } = {}) {
  const built = await harness({ config: { edgeSecret: 'x'.repeat(32) } })
  const admin = built.db.userByUsername('admin')!
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-seed-'))
  const accounts = path.join(dir, 'accounts.txt')
  const edge = path.join(dir, 'edge.key')
  await writeFile(accounts, `admin\t管理员\tadmin-password-1\tadmin\n`)
  await writeFile(edge, `${'x'.repeat(32)}\n`)
  const address = await built.app.listen({ host: '127.0.0.1', port: 0 })
  const seed = (): Promise<string> =>
    run(process.execPath, ['scripts/seed.mjs'], {
      cwd: root,
      env: {
        ...process.env,
        TMPDIR: dir,
        API_BASE: address,
        EDGE_SECRET_FILE: edge,
        ACCOUNTS_FILE: accounts,
        STORAGE_ROOT: options.storageRoot ?? built.config.storageRoot,
      },
    }).then(({ stdout }) => stdout)
  const sessions = (): number => {
    const row = built.db.raw.prepare('SELECT COUNT(*) AS n FROM ba_session WHERE user_id = ?').get(admin.id) as { n: number } | undefined
    return row?.n ?? 0
  }
  return { dir, seed, sessions }
}

describe('seed script', () => {
  it('leaves no admin session behind, including when run twice', async () => {
    const { seed, sessions } = await world()
    await seed()
    expect(sessions()).toBe(0)
    await seed()
    expect(sessions()).toBe(0)
  })

  it('logs out when the run fails halfway', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-seed-file-'))
    const blocker = path.join(dir, 'blocked')
    await writeFile(blocker, '')
    const failing = await world({ storageRoot: blocker })
    await expect(failing.seed()).rejects.toThrow()
    expect(failing.sessions()).toBe(0)
  })
})
