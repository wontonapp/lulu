// A production database boots through Db(), not just fresh test DBs. These
// cases pin the shape older installs are on, so a SCHEMA statement that needs
// a newer column cannot run before the migration adds it.
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'

const dirs: string[] = []

function newFile(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'atelier-upgrade-'))
  dirs.push(dir)
  return path.join(dir, 'atelier.db')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** messages as it looked before 990d11f6 (no client_id, no later columns). */
function oldMessages(file: string): void {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text TEXT NOT NULL,
    attachments TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    seq INTEGER NOT NULL
  )`)
  db.close()
}

const columns = (db: Db): string[] =>
  (db.raw.prepare("PRAGMA table_info('messages')").all() as unknown as { name: string }[]).map((col) => col.name)

describe('upgrading an older database', () => {
  it('adds client_id and its unique index to a table that predates them', () => {
    const file = newFile()
    oldMessages(file)
    const db = new Db(file)
    try {
      expect(columns(db)).toContain('client_id')
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'messages_client'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })
})

describe('greenfield session storage', () => {
  it('has no legacy sessions table on a fresh database', () => {
    const db = new Db(newFile())
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it('drops the legacy sessions table left by an older database', () => {
    const file = newFile()
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ); CREATE INDEX sessions_user ON sessions(user_id)`)
    old.close()
    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()).toBeUndefined()
    } finally {
      db.close()
    }
  })
})
