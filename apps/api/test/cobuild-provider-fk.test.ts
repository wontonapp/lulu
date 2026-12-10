import { DatabaseSync } from 'node:sqlite'

import { describe, expect, it } from 'vitest'

import { ensureCobuildSchema } from '../src/cobuild/schema.js'

function db(): DatabaseSync {
  const raw = new DatabaseSync(':memory:')
  raw.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE model_providers (id TEXT PRIMARY KEY);
    CREATE TABLE cobuild_models (role TEXT PRIMARY KEY, provider_id TEXT REFERENCES model_providers(id) ON DELETE SET NULL, model TEXT, context_window INTEGER NOT NULL DEFAULT 32768, max_output INTEGER NOT NULL DEFAULT 4096, supports_vision INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at INTEGER NOT NULL);
    CREATE TABLE tasks (id TEXT PRIMARY KEY);
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE users (id TEXT PRIMARY KEY, system_kind TEXT);
    INSERT INTO model_providers VALUES ('p1');
    INSERT INTO cobuild_models VALUES ('review', 'p1', 'm', 1, 2, 0, 'a', 3);
  `)
  return raw
}

describe('cobuild provider reference', () => {
  it('drops the foreign key to the removed provider table and keeps rows', () => {
    const raw = db()
    ensureCobuildSchema(raw)
    expect((raw.prepare("PRAGMA foreign_key_list('cobuild_models')").all() as unknown[]).length).toBe(0)
    expect(raw.prepare('SELECT role, provider_id, model FROM cobuild_models').get()).toEqual({ role: 'review', provider_id: 'p1', model: 'm' })
    raw.close()
  })

  it('renames a lone cobuild_models_old back and keeps its rows', () => {
    const raw = db()
    raw.exec(`
      ALTER TABLE cobuild_models RENAME TO cobuild_models_old;
    `)
    ensureCobuildSchema(raw)
    expect(raw.prepare('SELECT role FROM cobuild_models').get()).toEqual({ role: 'review' })
    raw.close()
  })

  it('finishes after a crash left cobuild_models_old', () => {
    const raw = db()
    raw.exec(`
      ALTER TABLE cobuild_models RENAME TO cobuild_models_old;
      CREATE TABLE cobuild_models (role TEXT PRIMARY KEY, provider_id TEXT, model TEXT, context_window INTEGER NOT NULL DEFAULT 32768, max_output INTEGER NOT NULL DEFAULT 4096, supports_vision INTEGER NOT NULL DEFAULT 0, updated_by TEXT, updated_at INTEGER NOT NULL);
    `)
    ensureCobuildSchema(raw)
    const names = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((row) => row.name)
    expect(names).not.toContain('cobuild_models_old')
    raw.close()
  })
})
