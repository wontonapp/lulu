#!/usr/bin/env node
// Deploy-time account truth: the DB must match secrets/accounts.txt.
// Runs before the seed so a password changed from somewhere else (an Agent
// guessing, a manual reset) cannot block the deploy. Talks to the DB through
// the API's own module, never through HTTP, and never prints a password.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { hashPassword, verifyPassword } from '../apps/api/src/auth.ts'
import { Db } from '../apps/api/src/db.ts'

const root = path.resolve(import.meta.dirname, '..')
const dbPath = path.resolve(process.env.DB_PATH ?? path.join(root, 'data', 'atelier.db'))
const accountsFile = path.resolve(process.env.ACCOUNTS_FILE ?? path.join(root, 'secrets', 'accounts.txt'))
const defaultQuota = { maxConcurrentTasks: 10, maxStorageBytes: 20 * 1024 ** 3, maxCpu: 4, maxMemoryMb: 4_096 }

const rows = (await readFile(accountsFile, 'utf8'))
  .split('\n')
  .filter((line) => line !== '' && !line.startsWith('#'))
  .map((line) => line.split('\t'))
  .filter((parts) => parts.length >= 4)
  .map(([username, displayName, password, role, id]) => {
    if (role !== 'admin' && role !== 'member') throw new Error(`账号 ${username} 的角色只能是 admin 或 member（现在是 ${role}）`)
    if (password.length < 8) throw new Error(`账号 ${username} 的密码短于 8 位`)
    return { username, displayName, password, role, id }
  })

const db = new Db(dbPath)
const now = new Date().toISOString()
let created = 0
let updated = 0
let passwords = 0

try {
  for (const row of rows) {
    const target = row.id ? db.user(row.id) : db.userByUsername(row.username)
    if (!target) {
      db.createUser({ id: randomUUID(), username: row.username, displayName: row.displayName, passwordHash: hashPassword(row.password), role: row.role, quota: defaultQuota })
      db.raw.prepare('UPDATE users SET created_at_iso = ?, updated_at_iso = ? WHERE username = ?').run(now, now, row.username)
      created += 1
      continue
    }

    const changes = { displayName: row.displayName, role: row.role }
    if (target.display_name !== changes.displayName || target.role !== changes.role) {
      db.updateUser(target.id, changes)
      updated += 1
    }
    if (target.username !== row.username) {
      const taken = db.userByUsername(row.username)
      if (taken && taken.id !== target.id) throw new Error(`用户名 ${row.username} 已被另一个账号占用`)
      db.raw
        .prepare('UPDATE users SET username = ?, display_username = ?, email = ?, updated_at_iso = ? WHERE id = ?')
        .run(row.username, row.username, `${row.username}@atelier.local`, now, target.id)
      updated += 1
    }
    if (!verifyPassword(row.password, target.password_hash)) {
      db.setPassword(target.id, hashPassword(row.password))
      db.deleteUserSessions(target.id)
      passwords += 1
    }
  }
  console.log(`accounts: ${rows.length} rows, ${created} created, ${updated} updated, ${passwords} passwords reset`)
} finally {
  db.close()
}
