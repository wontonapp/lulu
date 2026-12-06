import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, describe, expect, it } from 'vitest'

import { hashPassword, verifyPassword } from '../src/auth.js'
import { Db } from '../src/db.js'

const run = promisify(execFile)
const root = path.join(import.meta.dirname, '../../..')
const script = path.join(root, 'scripts', 'sync-accounts.mjs')
const dirs: string[] = []

async function harness(): Promise<{ dir: string; db: Db; accounts: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-sync-'))
  dirs.push(dir)
  const accounts = path.join(dir, 'accounts.txt')
  return { dir, db: new Db(path.join(dir, 'test.db')), accounts }
}

async function sync(dir: string, db: Db, accounts: string): Promise<string> {
  db.close()
  const { stdout } = await run(process.execPath, ['--import', 'tsx', script], {
    cwd: root,
    env: { ...process.env, TMPDIR: dir, DB_PATH: path.join(dir, 'test.db'), ACCOUNTS_FILE: accounts },
  })
  return stdout
}

function row(username: string, password: string, role = 'member', id = ''): string {
  return `# comment\n${username}\t${username}\t${password}\t${role}${id ? `\t${id}` : ''}\n`
}

function sessions(db: Db, userId: string): number {
  return (db.raw.prepare('SELECT COUNT(*) AS n FROM ba_session WHERE user_id = ?').get(userId) as { n: number }).n
}

function addSession(db: Db, userId: string): void {
  db.raw
    .prepare('INSERT INTO ba_session (id, token, user_id, expires_at) VALUES (?, ?, ?, ?)')
    .run(`session-${Math.random()}`, `token-${Math.random()}`, userId, new Date(Date.now() + 60_000).toISOString())
}

describe('account sync', () => {
  it('sets a differing password, revokes sessions, and leaves a matching one alone', async () => {
    const { dir, db, accounts } = await harness()
    db.createUser({ id: 'bea-id', username: 'bea', displayName: '小贝', passwordHash: hashPassword('old-password'), role: 'member', quota: { maxConcurrentTasks: 10, maxStorageBytes: 1024 ** 3, maxCpu: 4, maxMemoryMb: 1024 } })
    addSession(db, 'bea-id')
    await writeFile(accounts, row('bea', 'new-password'))
    const output = await sync(dir, db, accounts)
    expect(output).not.toContain('new-password')
    const after = new Db(path.join(dir, 'test.db'))
    expect(verifyPassword('new-password', after.user('bea-id')!.password_hash)).toBe(true)
    expect(sessions(after, 'bea-id')).toBe(0)

    addSession(after, 'bea-id')
    await sync(dir, after, accounts)
    const final = new Db(path.join(dir, 'test.db'))
    expect(sessions(final, 'bea-id')).toBe(1)
    final.close()
  })

  it('creates missing accounts and syncs role and username', async () => {
    const { dir, db, accounts } = await harness()
    db.createUser({ id: 'bea-id', username: 'bea', displayName: '小贝', passwordHash: hashPassword('old-password'), role: 'member', quota: { maxConcurrentTasks: 10, maxStorageBytes: 1024 ** 3, maxCpu: 4, maxMemoryMb: 1024 } })
    await writeFile(accounts, `${row('cara', 'cara-password')}${row('bea-2', 'old-password', 'admin', 'bea-id')}`)
    await sync(dir, db, accounts)
    const after = new Db(path.join(dir, 'test.db'))
    expect(after.userByUsername('cara')?.role).toBe('member')
    expect(after.user('bea-id')?.username).toBe('bea-2')
    expect(after.user('bea-id')?.role).toBe('admin')
    expect(after.userByUsername('bea')).toBeUndefined()
    after.close()
  })
})
