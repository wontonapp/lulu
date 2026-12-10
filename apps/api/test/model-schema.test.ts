import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it } from 'vitest'

import { ensureModelSchema } from '../src/models/schema.js'

const OLD = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE model_providers (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, base_url TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE model_limits (user_id TEXT NOT NULL, provider_id TEXT NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE, model TEXT NOT NULL, context_window INTEGER NOT NULL DEFAULT 32768, max_output INTEGER NOT NULL DEFAULT 4096, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, provider_id, model));
  CREATE TABLE user_model (user_id TEXT PRIMARY KEY, provider_id TEXT, model TEXT, updated_at INTEGER NOT NULL);
  CREATE TABLE tasks (id TEXT PRIMARY KEY);
`

describe('model schema move', () => {
  it('stops instead of dropping a non-empty provider table', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(OLD)
    db.exec("INSERT INTO model_providers VALUES ('p1', 'u1', 'x', 'https://x', 1, 1)")
    expect(() => ensureModelSchema(db)).toThrow(/model_providers/)
    expect((db.prepare('SELECT count(*) AS n FROM model_providers').get() as { n: number }).n).toBe(1)
    db.close()
  })

  it('drops the empty old tables in one piece', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(OLD)
    ensureModelSchema(db)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name)
    expect(tables).not.toContain('model_providers')
    expect(tables).not.toContain('user_model')
    expect(tables).toContain('user_magpie')
    expect((db.prepare("PRAGMA foreign_key_list('model_limits')").all() as unknown[]).length).toBe(0)
    db.close()
  })

  it('finishes after a crash left *_old tables', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(OLD)
    db.exec(`
      ALTER TABLE model_limits RENAME TO model_limits_old;
      CREATE TABLE model_limits (user_id TEXT NOT NULL, provider_id TEXT NOT NULL, model TEXT NOT NULL, context_window INTEGER NOT NULL DEFAULT 32768, max_output INTEGER NOT NULL DEFAULT 4096, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, provider_id, model));
    `)
    ensureModelSchema(db)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name)
    expect(tables.filter((name) => name.endsWith('_old'))).toEqual([])
    db.close()
  })

  it('renames a lone *_old back instead of dropping it', () => {
    const db = new DatabaseSync(':memory:')
    db.exec(OLD)
    db.exec(`
      CREATE TABLE user_magpie (user_id TEXT PRIMARY KEY, key_iv TEXT NOT NULL, key_tag TEXT NOT NULL, key_ciphertext TEXT NOT NULL, key_hint TEXT NOT NULL, provider_id TEXT, model TEXT, updated_at INTEGER NOT NULL);
      INSERT INTO user_magpie VALUES ('u1', 'i', 't', 'c', 'h', NULL, NULL, 1);
      ALTER TABLE user_magpie RENAME TO user_magpie_old;
    `)
    ensureModelSchema(db)
    expect(db.prepare('SELECT user_id FROM user_magpie').get()).toEqual({ user_id: 'u1' })
    db.close()
  })

  it('runs twice', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY)')
    ensureModelSchema(db)
    ensureModelSchema(db)
    expect(db.prepare('SELECT count(*) AS n FROM user_magpie').get()).toEqual({ n: 0 })
    db.close()
  })
})
