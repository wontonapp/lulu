import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { ensureBlindSchema } from '../src/mint/blind-schema.js'
import { ensureMintSchema, repairBountyMigratedRows } from '../src/mint/schema.js'

/** The database itself refuses rows that break the economy invariants. */

let built: BuiltApp
let dir: string
let user = 'u-1'

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-constraints-'))
  await writeFile(path.join(dir, 'admin-password'), 'admin-password-1')
  built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: path.join(dir, 'admin-password'),
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  built.db.createUser({ id: user, username: 'holder', displayName: 'h', passwordHash: 'h', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1024, maxCpu: 1, maxMemoryMb: 128 } })
  built.db.raw
    .prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, content_hash, manifest, created_at) VALUES ('i-1', 'transform', ?, ?, 0, 'h', '{\"name\":\"x\"}', 0)")
    .run(user, user)
}, 60_000)

afterAll(async () => {
  await built.app.close().catch(() => undefined)
})

describe('credit entries', () => {
  it('refuses to take a user balance below zero', () => {
    built.mint.credits.ensure(`user:${user}`, user, 'user')
    const insert = built.db.raw.prepare("INSERT INTO credit_entries (tx_id, account_id, delta, reason, created_at) VALUES ('t1', ?, ?, 'grant', 0)")
    expect(() => insert.run(`user:${user}`, -5)).toThrow(/go negative/)
    expect(() => insert.run(`user:${user}`, 5)).not.toThrow()
    expect(built.mint.credits.userBalance(user)).toBe(5)
  })
})

describe('items', () => {
  const bad = (sql: string): void => {
    expect(() => built.db.raw.exec(sql)).toThrow()
  }

  it('keeps stock, prices and the listed flag sane', () => {
    bad("UPDATE item_definitions SET issued = -1 WHERE id = 'i-1'")
    bad("UPDATE item_definitions SET edition_size = 0 WHERE id = 'i-1'")
    bad("UPDATE item_definitions SET price = -1 WHERE id = 'i-1'")
    bad("UPDATE item_definitions SET author_price = -1 WHERE id = 'i-1'")
    bad("UPDATE item_definitions SET listed = 2 WHERE id = 'i-1'")
    bad("UPDATE item_definitions SET issued = 2, edition_size = 1 WHERE id = 'i-1'")
  })
})

describe('potions', () => {
  it('ties used_on_pet and used_at to the status', () => {
    const insert = built.db.raw.prepare(
      "INSERT INTO potions (id, transform_id, holder_id, via, status, used_on_pet, used_at, created_at) VALUES (?, 'i-1', ?, 'buy', ?, ?, ?, 0)",
    )
    expect(() => insert.run('p-bad', user, 'used', null, null)).toThrow()
    expect(() => insert.run('p-ok', user, 'used', 'pet-1', 1)).not.toThrow()
    expect(() => insert.run('p-unused', user, 'unused', 'pet-1', 1)).toThrow()
    expect(() => insert.run('p-gen', user, 'generating', null, null)).not.toThrow()
  })
})

describe('mint orders', () => {
  it('keeps the held split ordered', () => {
    const insert = built.db.raw.prepare(
      "INSERT INTO mint_orders (id, user_id, kind, request, held_credits, bound_held, deadline_at, created_at) VALUES (?, ?, 'transform', '{}', ?, ?, 0, 0)",
    )
    expect(() => insert.run('o-bad', user, 5, 6)).toThrow()
    expect(() => insert.run('o-neg', user, -1, 0)).toThrow()
    expect(() => insert.run('o-ok', user, 5, 5)).not.toThrow()
  })
})

describe('taxes', () => {
  it('never go negative', () => {
    expect(() => built.db.raw.exec("UPDATE tax_rates SET amount = -1 WHERE kind = 'transform' AND slot = 4")).toThrow()
    expect(() => built.db.raw.exec("INSERT INTO item_taxes (definition_id, amount, updated_at) VALUES ('i-1', -1, 0)")).toThrow()
  })
})

describe('pity', () => {
  it('never goes negative', () => {
    const machine = built.db.raw.prepare('SELECT id FROM blind_machines LIMIT 1').get() as { id: string } | undefined
    expect(machine).toBeTruthy()
    expect(() =>
      built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare) VALUES (?, ?, -1)').run(user, machine!.id),
    ).toThrow()
  })
})

describe('resale listings', () => {
  it('need a price in the allowed range', () => {
    const insert = built.db.raw.prepare(
      "INSERT INTO resale_listings (id, kind, asset_id, seller_id, price, status, created_at) VALUES (?, 'potion', 'p-x', ?, ?, 'open', 0)",
    )
    expect(() => insert.run('l-zero', user, 0)).toThrow()
    expect(() => insert.run('l-big', user, 10_001)).toThrow()
    expect(() => insert.run('l-ok', user, 1)).not.toThrow()
  })
})

describe('trades', () => {
  it('cannot trade with yourself', () => {
    expect(() =>
      built.db.raw
        .prepare("INSERT INTO trades (id, from_user, to_user, give_kind, give_id, want_kind, want_id, status, created_at) VALUES ('tr-bad', ?, ?, 'pet', 'a', 'pet', 'b', 'open', 0)")
        .run(user, user),
    ).toThrow()
  })
})

describe('bounties', () => {
  it('does not carry the retired single-taker columns', () => {
    const cols = built.db.raw.prepare("PRAGMA table_info('bounties')").all() as unknown as { name: string }[]
    expect(cols.map((column) => column.name)).not.toContain('delivered_at')
    expect(cols.map((column) => column.name)).not.toContain('auto_confirm_at')
  })

  it('only knows open, settled and cancelled', () => {
    const insert = built.db.raw.prepare(
      "INSERT INTO bounties (id, poster_id, title, credits, status, deadline_at, auto_settle_at, created_at, updated_at) VALUES (?, ?, 'b', 1, ?, 0, 0, 0, 0)",
    )
    expect(() => insert.run('b-paid', user, 'paid')).toThrow()
    expect(() => insert.run('b-open', user, 'open')).not.toThrow()
  })
})

describe('old databases', () => {
  it('gain the constraints without losing rows', () => {
    const old = new DatabaseSync(':memory:')
    old.exec(`
      CREATE TABLE item_definitions (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, creator_id TEXT NOT NULL, operator_id TEXT NOT NULL,
        operator_since INTEGER NOT NULL, edition_size INTEGER, issued INTEGER NOT NULL DEFAULT 0 CHECK (issued <= edition_size),
        content_hash TEXT NOT NULL, embedding TEXT, manifest TEXT NOT NULL, clips TEXT NOT NULL DEFAULT '[]',
        showcase_pet TEXT, price INTEGER, listed INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE pets (
        id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, character_id TEXT NOT NULL REFERENCES item_definitions(id),
        name TEXT NOT NULL, via TEXT NOT NULL, paid_by TEXT, source TEXT, current_transform TEXT,
        status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL);
      CREATE TABLE potions (
        id TEXT PRIMARY KEY, transform_id TEXT NOT NULL REFERENCES item_definitions(id), holder_id TEXT NOT NULL,
        via TEXT NOT NULL, paid_by TEXT, source TEXT, status TEXT NOT NULL DEFAULT 'unused', used_on_pet TEXT,
        used_at INTEGER, created_at INTEGER NOT NULL);
      CREATE TABLE pet_transforms (
        id TEXT PRIMARY KEY, pet_id TEXT NOT NULL REFERENCES pets(id), transform_id TEXT NOT NULL REFERENCES item_definitions(id),
        potion_id TEXT, clips TEXT NOT NULL DEFAULT '[]', public INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE mint_orders (
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL, request TEXT NOT NULL, slots TEXT NOT NULL DEFAULT '[]',
        base_pet_id TEXT, held_credits INTEGER NOT NULL, bound_held INTEGER NOT NULL DEFAULT 0,
        voucher_held INTEGER NOT NULL DEFAULT 0, pay_with TEXT NOT NULL DEFAULT 'credits', attempts INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'drafting', definition_id TEXT, summary TEXT, deadline_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE tax_rates (kind TEXT NOT NULL, slot INTEGER NOT NULL, amount INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY (kind, slot));
      CREATE TABLE item_taxes (definition_id TEXT PRIMARY KEY REFERENCES item_definitions(id), amount INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE bounties (
        id TEXT PRIMARY KEY, poster_id TEXT NOT NULL, title TEXT NOT NULL, credits INTEGER NOT NULL CHECK (credits > 0),
        status TEXT NOT NULL DEFAULT 'open', taker_id TEXT, deliverable_ref TEXT, deadline_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE blind_machines (id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL, price INTEGER NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, ord INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
      CREATE TABLE blind_pity (user_id TEXT NOT NULL, machine_id TEXT NOT NULL REFERENCES blind_machines(id) ON DELETE CASCADE, since_rare INTEGER NOT NULL DEFAULT 0, since_hidden INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, machine_id));
      CREATE TABLE resale_listings (id TEXT PRIMARY KEY, kind TEXT NOT NULL, asset_id TEXT NOT NULL, seller_id TEXT NOT NULL, price INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', buyer_id TEXT, created_at INTEGER NOT NULL, sold_at INTEGER);
      CREATE TABLE trades (id TEXT PRIMARY KEY, from_user TEXT NOT NULL, to_user TEXT NOT NULL, give_kind TEXT NOT NULL, give_id TEXT NOT NULL, want_kind TEXT NOT NULL, want_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL, decided_at INTEGER);
      INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, created_at) VALUES ('i', 'transform', 'u', 'u', 0, 5, 1, 'h', '{}', 0);
      INSERT INTO potions (id, transform_id, holder_id, via, created_at) VALUES ('p', 'i', 'u', 'buy', 0);
      INSERT INTO mint_orders (id, user_id, kind, request, held_credits, bound_held, deadline_at, created_at) VALUES ('o', 'u', 'transform', '{}', 3, 1, 0, 0);
      INSERT INTO tax_rates VALUES ('transform', 4, 1, 0, 'system');
      INSERT INTO bounties (id, poster_id, title, credits, deadline_at, created_at, updated_at) VALUES ('b', 'u', 't', 1, 0, 0, 0);
      INSERT INTO bounties (id, poster_id, title, credits, status, taker_id, deadline_at, created_at, updated_at) VALUES ('b-taken', 'u', 't', 1, 'taken', 'v', 0, 0, 0);
      INSERT INTO bounties (id, poster_id, title, credits, status, taker_id, deliverable_ref, deadline_at, created_at, updated_at) VALUES ('b-delivered', 'u', 't', 1, 'delivered', 'v', 'ref', 0, 0, 0);
      INSERT INTO bounties (id, poster_id, title, credits, status, taker_id, deliverable_ref, deadline_at, created_at, updated_at) VALUES ('b-paid', 'u', 't', 1, 'paid', 'v', 'ref', 0, 0, 0);
      INSERT INTO blind_machines VALUES ('m', 't', 'transform', 1, 1, 0, 0);
      INSERT INTO blind_pity VALUES ('u', 'm', 3, 4);
      INSERT INTO resale_listings (id, kind, asset_id, seller_id, price, created_at) VALUES ('l', 'potion', 'p', 'u', 5, 0);
      INSERT INTO trades (id, from_user, to_user, give_kind, give_id, want_kind, want_id, created_at) VALUES ('tr', 'u', 'v', 'potion', 'p', 'potion', 'q', 0);
      INSERT INTO trades (id, from_user, to_user, give_kind, give_id, want_kind, want_id, created_at) VALUES ('tr2', 'u', 'w', 'potion', 'p', 'potion', 'q', 0);
    `)
    ensureMintSchema(old)
    ensureBlindSchema(old)
    expect((old.prepare('SELECT COUNT(*) AS n FROM item_definitions').get() as { n: number }).n).toBe(1)
    expect((old.prepare('SELECT COUNT(*) AS n FROM potions').get() as { n: number }).n).toBe(1)
    expect((old.prepare('SELECT COUNT(*) AS n FROM trades').get() as { n: number }).n).toBe(2)
    expect((old.prepare("SELECT COUNT(*) AS n FROM trades WHERE status = 'open'").get() as { n: number }).n).toBe(1)
    expect(() => old.exec("UPDATE item_definitions SET price = -1")).toThrow()
    expect(() => old.exec("INSERT INTO blind_pity VALUES ('u', 'm', -1, 0)")).toThrow()
    expect((old.prepare("SELECT status FROM bounties WHERE id = 'b'").get() as { status: string }).status).toBe('open')
    expect((old.prepare("SELECT COUNT(*) AS n FROM bounty_takers WHERE bounty_id = 'b-taken'").get() as { n: number }).n).toBe(1)
    expect(old.prepare("SELECT status FROM bounties WHERE id = 'b-delivered'").get()).toMatchObject({ status: 'open' })
    expect((old.prepare("SELECT COUNT(*) AS n FROM bounty_deliveries WHERE bounty_id = 'b-delivered'").get() as { n: number }).n).toBe(1)
    expect((old.prepare("SELECT status, best_delivery_id FROM bounties WHERE id = 'b-paid'").get() as { status: string; best_delivery_id: string | null }).status).toBe('settled')
    expect(old.prepare("SELECT best_delivery_id FROM bounties WHERE id = 'b-paid'").get()).toMatchObject({ best_delivery_id: expect.any(String) })
    const orderCols = old.prepare("PRAGMA table_info('mint_orders')").all() as unknown as { name: string }[]
    expect(orderCols.map((column) => column.name)).toEqual(expect.arrayContaining(['extra_bound', 'extra_tradable']))
    const migrated = old.prepare("SELECT deadline_at, auto_settle_at FROM bounties WHERE id = 'b-delivered'").get() as { deadline_at: number; auto_settle_at: number }
    expect(migrated.deadline_at).toBe(0)
    expect(migrated.auto_settle_at - migrated.deadline_at).toBeGreaterThanOrEqual(7 * 86_400_000)
    old.close()
  })

  it('repairs v6 bounties and drops the retired columns', () => {
    const raw = new DatabaseSync(':memory:')
    raw.exec(`CREATE TABLE bounties (
      id TEXT PRIMARY KEY, poster_id TEXT NOT NULL, title TEXT NOT NULL, credits INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'open', deadline_at INTEGER NOT NULL, auto_settle_at INTEGER NOT NULL,
      best_delivery_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, settled_at INTEGER,
      delivered_at INTEGER, auto_confirm_at INTEGER);
      CREATE TABLE bounty_deliveries (id TEXT PRIMARY KEY, bounty_id TEXT NOT NULL, delivered_at INTEGER NOT NULL);
      INSERT INTO bounties VALUES ('stale', 'p', 't', 10, 'open', 100, 101, NULL, 0, 0, NULL, 50, 101);
      INSERT INTO bounty_deliveries VALUES ('d', 'stale', 50);
      INSERT INTO bounties VALUES ('fresh', 'p', 't', 10, 'open', 10, 604800010, NULL, 0, 0, NULL, 10, 604800010);
      INSERT INTO bounty_deliveries VALUES ('d2', 'fresh', 10);
      INSERT INTO bounties VALUES ('late-cutoff', 'p', 't', 10, 'open', 120, 604800050, NULL, 0, 0, NULL, 50, 604800050);
      INSERT INTO bounty_deliveries VALUES ('d3', 'late-cutoff', 50);`)
    repairBountyMigratedRows(raw)
    const cols = raw.prepare("PRAGMA table_info('bounties')").all() as unknown as { name: string }[]
    expect(cols.map((column) => column.name)).not.toContain('delivered_at')
    expect(cols.map((column) => column.name)).not.toContain('auto_confirm_at')
    expect(raw.prepare("SELECT deadline_at, auto_settle_at FROM bounties WHERE id = 'stale'").get()).toMatchObject({ deadline_at: 50, auto_settle_at: 50 + 7 * 86_400_000 })
    expect(raw.prepare("SELECT deadline_at, auto_settle_at FROM bounties WHERE id = 'fresh'").get()).toMatchObject({ deadline_at: 10, auto_settle_at: 604800010 })
    repairBountyMigratedRows(raw)
    expect(raw.prepare("SELECT deadline_at, auto_settle_at FROM bounties WHERE id = 'late-cutoff'").get()).toMatchObject({ deadline_at: 50, auto_settle_at: 604800050 })
    expect(raw.prepare("SELECT COUNT(*) AS n FROM bounties").get()).toMatchObject({ n: 3 })
    raw.close()
  })
})
