#!/usr/bin/env node
// Deletes every task and home directory of the load-* accounts, then removes
// the account rows and their sessions/notifications/memories. Run after the
// ladder finishes.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'

import { adminPassword, Client, loadAccounts, repoRoot, saveAccounts } from './lib.mjs'

const accounts = loadAccounts().filter((entry) => entry.username.startsWith('load-'))
if (accounts.length === 0) {
  console.log('no load accounts recorded')
  process.exit(0)
}

const dbFile = path.join(repoRoot, 'data/atelier.db')
const userIds = new Set(accounts.map((entry) => entry.id).filter(Boolean))

// Pick up ids recorded only in the database (state file lost, register path).
const known = execFileSync('sqlite3', [dbFile, "select id from users where username like 'load-%'"], { encoding: 'utf8' })
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)
for (const id of known) userIds.add(id)

const apiKey = fs.readFileSync(path.join(repoRoot, 'secrets/api.key'), 'utf8').trim()
const ops = { 'x-api-key': apiKey }

// Delete tasks through the API first: it destroys sandboxes, events and files.
for (const id of userIds) {
  const rows = execFileSync('sqlite3', [dbFile, `select id from tasks where user_id = '${id}'`], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  for (const taskId of rows) {
    const response = await fetch(`http://127.0.0.1:3026/api/tasks/${taskId}`, { method: 'DELETE', headers: ops })
    console.log(`delete task ${taskId}: ${response.status}`)
  }
  const userRoot = path.join(repoRoot, 'data/storage/users', id)
  await rm(userRoot, { recursive: true, force: true })
  console.log(`removed ${userRoot}`)
}

// Disable first so a running API stops using the rows, then delete them.
const admin = new Client('admin')
await admin.login('admin', adminPassword())
for (const entry of accounts) {
  if (!entry.id) continue
  try {
    const disabled = await admin.request(`/api/admin/users/${entry.id}`, { method: 'PATCH', json: { disabled: true } })
    console.log(`disable ${entry.username}: ${disabled.status}`)
  } catch (error) {
    console.log(`disable ${entry.username} skipped: ${error instanceof Error ? error.message : String(error)}`)
  }
}

const quoted = [...userIds].map((id) => `'${id}'`).join(',')
if (quoted) {
  const tables = new Set(
    execFileSync('sqlite3', [dbFile, "select name from sqlite_master where type='table'"], { encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim()),
  )
  const statements = ['PRAGMA foreign_keys = ON;']
  for (const table of ['sessions', 'ba_session', 'ba_account', 'notifications', 'memories']) {
    if (tables.has(table)) statements.push(`delete from ${table} where user_id in (${quoted});`)
  }
  statements.push(`delete from users where id in (${quoted});`)
  statements.push("select count(*) from users where username like 'load-%';")
  execFileSync('sqlite3', [dbFile, statements.join('\n')], { encoding: 'utf8' })
}

for (const entry of accounts) {
  entry.cleanedAt = new Date().toISOString()
  delete entry.password
}
saveAccounts([...loadAccounts().filter((entry) => !entry.username.startsWith('load-')), ...accounts])
console.log('done')
