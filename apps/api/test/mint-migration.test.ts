import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'
import { ensureGenSchema } from '../src/gen/schema.js'

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('schema migration', () => {
  it('widens old tables in place: nullable editions and the grant ledger type', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-migrate-'))
    dirs.push(dir)
    const file = path.join(dir, 'old.db')
    const old = new DatabaseSync(file)
    old.exec(`
      CREATE TABLE item_definitions (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, creator_id TEXT NOT NULL, operator_id TEXT NOT NULL,
        operator_since INTEGER NOT NULL, edition_size INTEGER NOT NULL,
        issued INTEGER NOT NULL DEFAULT 0 CHECK (issued <= edition_size), content_hash TEXT NOT NULL,
        embedding TEXT, manifest TEXT NOT NULL, clips TEXT NOT NULL DEFAULT '[]', showcase_pet TEXT,
        price INTEGER, listed INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active',
        version INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE ledger_events (
        seq INTEGER PRIMARY KEY, definition_id TEXT, pet_id TEXT, potion_id TEXT,
        type TEXT NOT NULL CHECK (type IN ('mint', 'sale', 'drink', 'operator_transfer', 'list', 'delist', 'freeze', 'revoke')),
        "from" TEXT, "to" TEXT, credits INTEGER NOT NULL DEFAULT 0, platform_fee INTEGER NOT NULL DEFAULT 0,
        prev_hash TEXT NOT NULL, hash TEXT NOT NULL, signature TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE pets (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, character_id TEXT NOT NULL REFERENCES item_definitions(id),
        name TEXT NOT NULL, via TEXT NOT NULL CHECK (via IN ('mint', 'buy', 'gift', 'activity')),
        paid_by TEXT, source TEXT, current_transform TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')), created_at INTEGER NOT NULL);
      CREATE TABLE pet_transforms (
        id TEXT PRIMARY KEY, pet_id TEXT NOT NULL REFERENCES pets(id),
        transform_id TEXT NOT NULL REFERENCES item_definitions(id), potion_id TEXT,
        clips TEXT NOT NULL DEFAULT '[]', public INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
        UNIQUE (pet_id, transform_id));
      CREATE TABLE mint_orders (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, request TEXT NOT NULL, slots TEXT NOT NULL DEFAULT '[]',
        base_pet_id TEXT, held_credits INTEGER NOT NULL, voucher_held INTEGER NOT NULL DEFAULT 0, pay_with TEXT NOT NULL DEFAULT 'credits', attempts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'drafting',
        definition_id TEXT, deadline_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE voucher_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, tx_id TEXT NOT NULL, user_id TEXT NOT NULL, delta INTEGER NOT NULL,
        reason TEXT NOT NULL, ref TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE mint_drafts (
        id TEXT PRIMARY KEY, order_id TEXT NOT NULL, files TEXT NOT NULL, embedding TEXT, check_result TEXT, similar_to TEXT, created_at INTEGER NOT NULL);
      INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, created_at)
        VALUES ('ZING-C-000001', 'character', 'u', 'u', 1, 10, 1, 'h', '{}', 1);
      INSERT INTO pets (id, owner_id, character_id, name, via, created_at) VALUES ('pet-1', 'u', 'ZING-C-000001', '灰猫', 'mint', 1);
      INSERT INTO pet_transforms (id, pet_id, transform_id, created_at) VALUES ('pt-1', 'pet-1', 'ZING-C-000001', 1);
      INSERT INTO mint_orders (id, user_id, kind, request, held_credits, deadline_at, created_at) VALUES ('o1', 'u', 'transform', '{}', 10, 9, 1);
      INSERT INTO mint_orders (id, user_id, kind, request, held_credits, voucher_held, pay_with, status, deadline_at, created_at) VALUES ('o2', 'u', 'character', '{}', 0, 1, 'voucher', 'review', 9, 2);
      INSERT INTO voucher_entries (tx_id, user_id, delta, reason, created_at) VALUES ('t', 'u', 1, 'voucher_use', 2);
      INSERT INTO mint_drafts (id, order_id, files, created_at) VALUES ('d1', 'o1', '[]', 1);
      INSERT INTO ledger_events VALUES (1, 'ZING-C-000001', NULL, NULL, 'mint', NULL, 'u', 20, 0, '', 'h', 's', 1);
    `)
    old.close()

    const db = new Db(file)
    const cols = db.raw.prepare("PRAGMA table_info('item_definitions')").all() as unknown as { name: string; notnull: number }[]
    expect(cols.find((col) => col.name === 'edition_size')?.notnull).toBe(0)
    const item = db.raw.prepare('SELECT issued FROM item_definitions').get() as { issued: number }
    expect(item.issued).toBe(1)
    db.raw.prepare("INSERT INTO ledger_events (seq, type, prev_hash, hash, signature, created_at) VALUES (2, 'grant', 'h', 'h2', 's2', 2)").run()
    const sql = db.raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'ledger_events'").get() as { sql: string }
    expect(sql.sql).toContain("'grant'")
    const pet = db.raw.prepare('SELECT name, via FROM pets WHERE id = ?').get('pet-1') as { name: string; via: string }
    expect(pet).toMatchObject({ name: '灰猫', via: 'mint' })
    db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, created_at) VALUES ('pet-2', 'u', 'ZING-C-000001', '领养', 'default', 2)").run()
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM pet_transforms').get() as { n: number }).n).toBe(1)
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM ledger_events').get() as { n: number }).n).toBe(2)
    expect((db.raw.prepare("PRAGMA table_info('mint_drafts')").all() as unknown as { name: string }[]).some((col) => col.name === 'attempt_id')).toBe(true)
    const live = db.raw.prepare("SELECT voucher_held, held_credits, pay_with FROM mint_orders WHERE id = 'o2'").get() as { voucher_held: number; held_credits: number; pay_with: string }
    expect(live).toEqual({ voucher_held: 0, held_credits: 0, pay_with: 'credits' })
    expect(db.raw.prepare("SELECT held_credits FROM mint_orders WHERE id = 'o1'").get()).toEqual({ held_credits: 10 })
    expect(db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'voucher_entries'").get()).toBeUndefined()
    db.close()
  })
})

describe('generation schema migration', () => {
  it('adds planned and pet_id to an old gen tableset before indexing them', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-gen-migrate-'))
    dirs.push(dir)
    const raw = new DatabaseSync(path.join(dir, 'gen.db'))
    raw.exec(`
      CREATE TABLE gen_files (id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL,
        bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, item_id TEXT, draft_id TEXT, order_id TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE mint_attempts (id TEXT PRIMARY KEY, order_id TEXT, potion_id TEXT, user_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL, run INTEGER NOT NULL DEFAULT 1, plan TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'running', check_result TEXT, result_files TEXT,
        error_category TEXT, error TEXT, created_at INTEGER NOT NULL, finished_at INTEGER);
      CREATE TABLE gen_jobs (id TEXT PRIMARY KEY, attempt_id TEXT NOT NULL, order_id TEXT, pet_id TEXT NOT NULL,
        action_index INTEGER NOT NULL, run INTEGER NOT NULL DEFAULT 1, action_name TEXT NOT NULL, motion TEXT NOT NULL,
        duration_sec REAL NOT NULL, prompt TEXT NOT NULL, seed TEXT NOT NULL, portrait_file TEXT NOT NULL,
        backend_id TEXT, remote_id TEXT, state TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0,
        progress INTEGER NOT NULL DEFAULT 0, eta_seconds INTEGER, error_category TEXT, error TEXT,
        file_id TEXT, preview_file_id TEXT, cover_file_id TEXT, created_at INTEGER NOT NULL,
        dispatched_at INTEGER, started_at INTEGER, finished_at INTEGER);
    `)
    ensureGenSchema(raw)
    const files = raw.prepare("PRAGMA table_info('gen_files')").all() as unknown as { name: string }[]
    const attempts = raw.prepare("PRAGMA table_info('mint_attempts')").all() as unknown as { name: string }[]
    expect(files.some((col) => col.name === 'pet_id')).toBe(true)
    expect(attempts.some((col) => col.name === 'planned')).toBe(true)
    expect(attempts.some((col) => col.name === 'charged_bound')).toBe(true)
    expect(attempts.some((col) => col.name === 'charged_tradable')).toBe(true)
    const index = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'gen_files_pet'").get()
    expect(index).toBeTruthy()
    raw.close()
  })
})
