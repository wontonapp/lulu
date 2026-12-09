import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

import { DEFAULT_TAXES } from './constants.js'

/**
 * Mint schema. Kept out of db.ts so the module can be read on its own; the
 * only hook there is `ensureMintSchema`.
 *
 * `credit_entries` and `ledger_events` are append-only by trigger: balances
 * are the running sum and the hash chain is only worth anything if rows never
 * change. A correction is a new entry, never an edit.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS credit_accounts (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'platform', 'issuance', 'burn', 'escrow')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_id TEXT NOT NULL,
  account_id TEXT NOT NULL REFERENCES credit_accounts(id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'grant', 'checkin', 'daily_task', 'activity_reward', 'invite_reward', 'signup_bonus',
    'mint_hold', 'mint_settle', 'mint_extra', 'refund',
    'sale_buy', 'sale_income', 'platform_fee', 'operator_buy', 'operator_sell',
    'bounty_hold', 'bounty_pay', 'bounty_refund', 'bounty_void', 'topup'
  )),
  ref TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS credit_entries_account ON credit_entries(account_id);
CREATE INDEX IF NOT EXISTS credit_entries_tx ON credit_entries(tx_id);

CREATE TRIGGER IF NOT EXISTS credit_entries_no_update BEFORE UPDATE ON credit_entries
BEGIN SELECT RAISE(ABORT, 'credit_entries is append-only'); END;
CREATE TRIGGER IF NOT EXISTS credit_entries_no_delete BEFORE DELETE ON credit_entries
BEGIN SELECT RAISE(ABORT, 'credit_entries is append-only'); END;
-- User money never goes below zero; issuance is the only account that may.
CREATE TRIGGER IF NOT EXISTS credit_entries_user_nonneg AFTER INSERT ON credit_entries
WHEN (SELECT kind FROM credit_accounts WHERE id = NEW.account_id) = 'user'
  AND (SELECT COALESCE(SUM(delta), 0) FROM credit_entries WHERE account_id = NEW.account_id) < 0
BEGIN SELECT RAISE(ABORT, 'user balance would go negative'); END;

CREATE TABLE IF NOT EXISTS mint_counters (
  kind TEXT PRIMARY KEY,
  last INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS item_definitions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('character', 'transform')),
  creator_id TEXT NOT NULL,
  operator_id TEXT NOT NULL,
  operator_since INTEGER NOT NULL,
  edition_size INTEGER CHECK (edition_size IS NULL OR edition_size > 0),
  issued INTEGER NOT NULL DEFAULT 0 CHECK (issued >= 0 AND issued <= edition_size),
  content_hash TEXT NOT NULL,
  embedding TEXT,
  manifest TEXT NOT NULL,
  clips TEXT NOT NULL DEFAULT '[]',
  showcase_pet TEXT,
  price INTEGER CHECK (price IS NULL OR price >= 0),
  author_price INTEGER CHECK (author_price IS NULL OR author_price >= 0),
  listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'retired')),
  version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS item_definitions_shop ON item_definitions(listed, status, kind);
CREATE INDEX IF NOT EXISTS item_definitions_creator ON item_definitions(creator_id);
CREATE INDEX IF NOT EXISTS item_definitions_operator ON item_definitions(operator_id);

CREATE TABLE IF NOT EXISTS pets (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  character_id TEXT NOT NULL REFERENCES item_definitions(id),
  name TEXT NOT NULL,
  via TEXT NOT NULL CHECK (via IN ('mint', 'buy', 'gift', 'activity', 'default')),
  paid_by TEXT,
  source TEXT,
  current_transform TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS pets_owner ON pets(owner_id, created_at);

CREATE TABLE IF NOT EXISTS potions (
  id TEXT PRIMARY KEY,
  transform_id TEXT NOT NULL REFERENCES item_definitions(id),
  holder_id TEXT NOT NULL,
  via TEXT NOT NULL CHECK (via IN ('buy', 'gift', 'activity')),
  paid_by TEXT,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'generating', 'used', 'revoked')),
  used_on_pet TEXT,
  used_at INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (
    (status IN ('unused', 'revoked') AND used_on_pet IS NULL AND used_at IS NULL)
    OR status = 'generating'
    OR (status = 'used' AND used_on_pet IS NOT NULL AND used_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS potions_holder ON potions(holder_id, created_at);

CREATE TABLE IF NOT EXISTS pet_transforms (
  id TEXT PRIMARY KEY,
  pet_id TEXT NOT NULL REFERENCES pets(id),
  transform_id TEXT NOT NULL REFERENCES item_definitions(id),
  potion_id TEXT,
  clips TEXT NOT NULL DEFAULT '[]',
  public INTEGER NOT NULL DEFAULT 0,
  reuse_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS clip_reuse (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL REFERENCES item_definitions(id),
  transform_id TEXT NOT NULL REFERENCES item_definitions(id),
  status TEXT NOT NULL CHECK (status IN ('generating', 'ready', 'stale', 'revoked')),
  source TEXT NOT NULL CHECK (source IN ('drink', 'showcase')),
  potion_id TEXT,
  clips TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mint_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('character', 'transform')),
  request TEXT NOT NULL,
  slots TEXT NOT NULL DEFAULT '[]',
  base_pet_id TEXT,
  held_credits INTEGER NOT NULL CHECK (held_credits >= 0),
  bound_held INTEGER NOT NULL DEFAULT 0 CHECK (bound_held >= 0 AND bound_held <= held_credits),
  voucher_held INTEGER NOT NULL DEFAULT 0 CHECK (voucher_held IN (0, 1)),
  pay_with TEXT NOT NULL DEFAULT 'credits' CHECK (pay_with IN ('credits', 'voucher')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  extra_bound INTEGER NOT NULL DEFAULT 0 CHECK (extra_bound >= 0),
  extra_tradable INTEGER NOT NULL DEFAULT 0 CHECK (extra_tradable >= 0),
  status TEXT NOT NULL DEFAULT 'drafting' CHECK (status IN ('drafting', 'review', 'minted', 'abandoned')),
  definition_id TEXT,
  summary TEXT,
  deadline_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mint_orders_user ON mint_orders(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS mint_order_steps (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES mint_orders(id) ON DELETE CASCADE,
  step TEXT NOT NULL,
  input TEXT,
  output TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mint_order_steps_order ON mint_order_steps(order_id, seq);

CREATE TABLE IF NOT EXISTS mint_drafts (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES mint_orders(id) ON DELETE CASCADE,
  files TEXT NOT NULL,
  embedding TEXT,
  check_result TEXT,
  similar_to TEXT,
  attempt_id TEXT,
  -- portrait once the owner waved a blocked portrait through.
  released_stage TEXT,
  created_at INTEGER NOT NULL

);
CREATE INDEX IF NOT EXISTS mint_drafts_order ON mint_drafts(order_id, created_at);

CREATE TABLE IF NOT EXISTS mint_releases (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES mint_orders(id) ON DELETE CASCADE,
  draft_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  ordinal INTEGER,
  stage TEXT NOT NULL CHECK (stage IN ('portrait', 'video')),
  issues TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mint_releases_order ON mint_releases(order_id);

CREATE TABLE IF NOT EXISTS bounties (
  id TEXT PRIMARY KEY,
  poster_id TEXT NOT NULL,
  title TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK (credits > 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled')),
  deadline_at INTEGER NOT NULL,
  auto_settle_at INTEGER NOT NULL,
  best_delivery_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE INDEX IF NOT EXISTS bounties_open ON bounties(status, created_at DESC);
CREATE INDEX IF NOT EXISTS bounties_settle ON bounties(status, deadline_at);

CREATE TABLE IF NOT EXISTS bounty_takers (
  bounty_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bounty_id, user_id)
);

CREATE TABLE IF NOT EXISTS bounty_deliveries (
  id TEXT PRIMARY KEY,
  bounty_id TEXT NOT NULL,
  taker_id TEXT NOT NULL,
  deliverable_ref TEXT NOT NULL,
  delivered_at INTEGER NOT NULL,
  rejected INTEGER NOT NULL DEFAULT 0 CHECK (rejected IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (bounty_id, taker_id)
);
CREATE INDEX IF NOT EXISTS bounty_deliveries_bounty ON bounty_deliveries(bounty_id, delivered_at);

CREATE TABLE IF NOT EXISTS ledger_events (
  seq INTEGER PRIMARY KEY,
  definition_id TEXT,
  pet_id TEXT,
  potion_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('mint', 'sale', 'drink', 'operator_transfer', 'list', 'delist', 'freeze', 'revoke', 'grant')),
  "from" TEXT,
  "to" TEXT,
  credits INTEGER NOT NULL DEFAULT 0,
  platform_fee INTEGER NOT NULL DEFAULT 0,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  signature TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_events_definition ON ledger_events(definition_id, seq);

CREATE TRIGGER IF NOT EXISTS ledger_events_no_update BEFORE UPDATE ON ledger_events
BEGIN SELECT RAISE(ABORT, 'ledger_events is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ledger_events_no_delete BEFORE DELETE ON ledger_events
BEGIN SELECT RAISE(ABORT, 'ledger_events is append-only'); END;

CREATE TABLE IF NOT EXISTS tax_rates (
  kind TEXT NOT NULL,
  slot INTEGER NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  PRIMARY KEY (kind, slot)
);

CREATE TABLE IF NOT EXISTS tax_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  slot INTEGER NOT NULL,
  old_amount INTEGER NOT NULL,
  new_amount INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  effective_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS item_taxes (
  definition_id TEXT PRIMARY KEY REFERENCES item_definitions(id),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  updated_at INTEGER NOT NULL
);

`

const ITEM_COLUMNS = `id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, embedding,
  manifest, clips, showcase_pet, price, listed, status, version, created_at`

const LEDGER_COLUMNS = `seq, definition_id, pet_id, potion_id, type, "from", "to", credits, platform_fee,
  prev_hash, hash, signature, created_at`

/**
 * SQLite cannot drop NOT NULL or widen a CHECK in place. Both rebuilds keep the
 * table name so existing foreign keys (which spell it out) stay valid, and run
 * with foreign keys off before the swap.
 */
function rebuild(raw: DatabaseSync, work: () => void): void {
  raw.exec('PRAGMA foreign_keys = OFF')
  raw.exec('BEGIN IMMEDIATE')
  try {
    work()
    raw.exec('COMMIT')
  } catch (error) {
    raw.exec('ROLLBACK')
    throw error
  } finally {
    raw.exec('PRAGMA foreign_keys = ON')
  }
}

function migrate(raw: DatabaseSync): void {
  const item = raw.prepare("PRAGMA table_info('item_definitions')").all() as unknown as { name: string; notnull: number }[]
  if (item.find((column) => column.name === 'edition_size')?.notnull === 1) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE item_definitions_new (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('character', 'transform')),
        creator_id TEXT NOT NULL, operator_id TEXT NOT NULL, operator_since INTEGER NOT NULL,
        edition_size INTEGER CHECK (edition_size IS NULL OR edition_size > 0),
        issued INTEGER NOT NULL DEFAULT 0 CHECK (issued >= 0 AND issued <= edition_size),
        content_hash TEXT NOT NULL, embedding TEXT, manifest TEXT NOT NULL, clips TEXT NOT NULL DEFAULT '[]',
        showcase_pet TEXT, price INTEGER CHECK (price IS NULL OR price >= 0),
        author_price INTEGER CHECK (author_price IS NULL OR author_price >= 0),
        listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'retired')),
        version INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`)
      raw.exec(`INSERT INTO item_definitions_new (${ITEM_COLUMNS}) SELECT ${ITEM_COLUMNS} FROM item_definitions`)
      raw.exec('DROP TABLE item_definitions')
      raw.exec('ALTER TABLE item_definitions_new RENAME TO item_definitions')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_shop ON item_definitions(listed, status, kind)')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_creator ON item_definitions(creator_id)')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_operator ON item_definitions(operator_id)')
    })
  }
  const statusSql = (raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'item_definitions'").get() as
    | { sql: string }
    | undefined)?.sql
  if (statusSql && !statusSql.includes("'retired'")) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE item_definitions_new (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('character', 'transform')),
        creator_id TEXT NOT NULL, operator_id TEXT NOT NULL, operator_since INTEGER NOT NULL,
        edition_size INTEGER CHECK (edition_size IS NULL OR edition_size > 0),
        issued INTEGER NOT NULL DEFAULT 0 CHECK (issued >= 0 AND issued <= edition_size),
        content_hash TEXT NOT NULL, embedding TEXT, manifest TEXT NOT NULL, clips TEXT NOT NULL DEFAULT '[]',
        showcase_pet TEXT, price INTEGER CHECK (price IS NULL OR price >= 0),
        author_price INTEGER CHECK (author_price IS NULL OR author_price >= 0),
        listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'retired')),
        version INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`)
      raw.exec(`INSERT INTO item_definitions_new (${ITEM_COLUMNS}) SELECT ${ITEM_COLUMNS} FROM item_definitions`)
      raw.exec('DROP TABLE item_definitions')
      raw.exec('ALTER TABLE item_definitions_new RENAME TO item_definitions')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_shop ON item_definitions(listed, status, kind)')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_creator ON item_definitions(creator_id)')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_operator ON item_definitions(operator_id)')
    })
  }
  const ledger = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ledger_events'").get() as
    | { sql: string }
    | undefined
  if (ledger && !ledger.sql.includes("'grant'")) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE ledger_events_new (
        seq INTEGER PRIMARY KEY, definition_id TEXT, pet_id TEXT, potion_id TEXT,
        type TEXT NOT NULL CHECK (type IN ('mint', 'sale', 'drink', 'operator_transfer', 'list', 'delist', 'freeze', 'revoke', 'grant')),
        "from" TEXT, "to" TEXT, credits INTEGER NOT NULL DEFAULT 0, platform_fee INTEGER NOT NULL DEFAULT 0,
        prev_hash TEXT NOT NULL, hash TEXT NOT NULL, signature TEXT NOT NULL, created_at INTEGER NOT NULL)`)
      raw.exec(`INSERT INTO ledger_events_new (${LEDGER_COLUMNS}) SELECT ${LEDGER_COLUMNS} FROM ledger_events`)
      raw.exec('DROP TABLE ledger_events')
      raw.exec('ALTER TABLE ledger_events_new RENAME TO ledger_events')
      raw.exec('CREATE INDEX IF NOT EXISTS ledger_events_definition ON ledger_events(definition_id, seq)')
      raw.exec(`CREATE TRIGGER IF NOT EXISTS ledger_events_no_update BEFORE UPDATE ON ledger_events
        BEGIN SELECT RAISE(ABORT, 'ledger_events is append-only'); END`)
      raw.exec(`CREATE TRIGGER IF NOT EXISTS ledger_events_no_delete BEFORE DELETE ON ledger_events
        BEGIN SELECT RAISE(ABORT, 'ledger_events is append-only'); END`)
    })
  }
  const potion = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'potions'").get() as
    | { sql: string }
    | undefined
  if (potion && !potion.sql.includes("'generating'")) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE potions_new (
        id TEXT PRIMARY KEY,
        transform_id TEXT NOT NULL REFERENCES item_definitions(id),
        holder_id TEXT NOT NULL,
        via TEXT NOT NULL CHECK (via IN ('buy', 'gift', 'activity')),
        paid_by TEXT,
        source TEXT,
        status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'generating', 'used', 'revoked')),
        used_on_pet TEXT,
        used_at INTEGER,
        created_at INTEGER NOT NULL,
        CHECK (
          (status IN ('unused', 'revoked') AND used_on_pet IS NULL AND used_at IS NULL)
          OR status = 'generating'
          OR (status = 'used' AND used_on_pet IS NOT NULL AND used_at IS NOT NULL)
        ))`)
      raw.exec(`INSERT INTO potions_new (id, transform_id, holder_id, via, paid_by, source, status, used_on_pet, used_at, created_at)
        SELECT id, transform_id, holder_id, via, paid_by, source, status, used_on_pet, used_at, created_at FROM potions`)
      raw.exec('DROP TABLE potions')
      raw.exec('ALTER TABLE potions_new RENAME TO potions')
      raw.exec('CREATE INDEX IF NOT EXISTS potions_holder ON potions(holder_id, created_at)')
    })
  }
  const pet = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pets'").get() as
    | { sql: string }
    | undefined
  if (pet && !pet.sql.includes("'default'")) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE pets_new (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        character_id TEXT NOT NULL REFERENCES item_definitions(id),
        name TEXT NOT NULL,
        via TEXT NOT NULL CHECK (via IN ('mint', 'buy', 'gift', 'activity', 'default')),
        paid_by TEXT,
        source TEXT,
        current_transform TEXT,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
        created_at INTEGER NOT NULL)`)
      const columns = (raw.prepare("PRAGMA table_info('pets')").all() as unknown as { name: string }[])
        .map((column) => column.name)
        .filter((name) => ['id', 'owner_id', 'character_id', 'name', 'via', 'paid_by', 'source', 'current_transform', 'status', 'created_at'].includes(name))
      raw.exec(`INSERT INTO pets_new (${columns.join(', ')}) SELECT ${columns.join(', ')} FROM pets`)
      raw.exec('DROP TABLE pets')
      raw.exec('ALTER TABLE pets_new RENAME TO pets')
      raw.exec('CREATE INDEX IF NOT EXISTS pets_owner ON pets(owner_id, created_at)')
    })
  }
  const petTransforms = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pet_transforms'").get() as
    | { sql: string }
    | undefined
  if (petTransforms && petTransforms.sql.includes('UNIQUE')) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE pet_transforms_new (
        id TEXT PRIMARY KEY,
        pet_id TEXT NOT NULL REFERENCES pets(id),
        transform_id TEXT NOT NULL REFERENCES item_definitions(id),
        potion_id TEXT,
        clips TEXT NOT NULL DEFAULT '[]',
        public INTEGER NOT NULL DEFAULT 0,
        reuse_id TEXT,
        created_at INTEGER NOT NULL)`)
      raw.exec('INSERT INTO pet_transforms_new (id, pet_id, transform_id, potion_id, clips, public, created_at) SELECT id, pet_id, transform_id, potion_id, clips, public, created_at FROM pet_transforms')
      raw.exec('DROP TABLE pet_transforms')
      raw.exec('ALTER TABLE pet_transforms_new RENAME TO pet_transforms')
    })
  }
  for (const [table, column, ddl] of [
    ['pets', 'source', 'ALTER TABLE pets ADD COLUMN source TEXT'],
    ['potions', 'source', 'ALTER TABLE potions ADD COLUMN source TEXT'],
    ['mint_orders', 'bound_held', 'ALTER TABLE mint_orders ADD COLUMN bound_held INTEGER NOT NULL DEFAULT 0'],
    ['mint_orders', 'voucher_held', 'ALTER TABLE mint_orders ADD COLUMN voucher_held INTEGER NOT NULL DEFAULT 0'],
    ['mint_orders', 'pay_with', "ALTER TABLE mint_orders ADD COLUMN pay_with TEXT NOT NULL DEFAULT 'credits'"],
    ['mint_orders', 'summary', 'ALTER TABLE mint_orders ADD COLUMN summary TEXT'],
    ['mint_orders', 'extra_bound', 'ALTER TABLE mint_orders ADD COLUMN extra_bound INTEGER NOT NULL DEFAULT 0'],
    ['mint_orders', 'extra_tradable', 'ALTER TABLE mint_orders ADD COLUMN extra_tradable INTEGER NOT NULL DEFAULT 0'],
    ['mint_drafts', 'attempt_id', 'ALTER TABLE mint_drafts ADD COLUMN attempt_id TEXT'],
    ['mint_drafts', 'released_stage', 'ALTER TABLE mint_drafts ADD COLUMN released_stage TEXT'],
    ['item_definitions', 'author_price', 'ALTER TABLE item_definitions ADD COLUMN author_price INTEGER'],
    ['pet_transforms', 'reuse_id', 'ALTER TABLE pet_transforms ADD COLUMN reuse_id TEXT'],
  ] as const) {
    const cols = raw.prepare(`PRAGMA table_info('${table}')`).all() as unknown as { name: string }[]
    if (!cols.some((col) => col.name === column)) raw.exec(ddl)
  }
  const itemSql = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'item_definitions'").get() as
    | { sql: string }
    | undefined
  if (itemSql && !itemSql.sql.includes('issued >= 0')) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE item_definitions_new (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('character', 'transform')),
        creator_id TEXT NOT NULL, operator_id TEXT NOT NULL, operator_since INTEGER NOT NULL,
        edition_size INTEGER CHECK (edition_size IS NULL OR edition_size > 0),
        issued INTEGER NOT NULL DEFAULT 0 CHECK (issued >= 0 AND issued <= edition_size),
        content_hash TEXT NOT NULL, embedding TEXT, manifest TEXT NOT NULL, clips TEXT NOT NULL DEFAULT '[]',
        showcase_pet TEXT, price INTEGER CHECK (price IS NULL OR price >= 0),
        author_price INTEGER CHECK (author_price IS NULL OR author_price >= 0),
        listed INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen', 'retired')),
        version INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`)
      raw.exec(`INSERT INTO item_definitions_new (${ITEM_COLUMNS}) SELECT ${ITEM_COLUMNS} FROM item_definitions`)
      raw.exec('DROP TABLE item_definitions')
      raw.exec('ALTER TABLE item_definitions_new RENAME TO item_definitions')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_shop ON item_definitions(listed, status, kind)')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_creator ON item_definitions(creator_id)')
      raw.exec('CREATE INDEX IF NOT EXISTS item_definitions_operator ON item_definitions(operator_id)')
    })
  }
  const potionSql = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'potions'").get() as
    | { sql: string }
    | undefined
  if (potionSql && !potionSql.sql.includes('used_on_pet IS NULL')) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE potions_new (
        id TEXT PRIMARY KEY,
        transform_id TEXT NOT NULL REFERENCES item_definitions(id),
        holder_id TEXT NOT NULL,
        via TEXT NOT NULL CHECK (via IN ('buy', 'gift', 'activity')),
        paid_by TEXT,
        source TEXT,
        status TEXT NOT NULL DEFAULT 'unused' CHECK (status IN ('unused', 'generating', 'used', 'revoked')),
        used_on_pet TEXT,
        used_at INTEGER,
        created_at INTEGER NOT NULL,
        CHECK (
          (status IN ('unused', 'revoked') AND used_on_pet IS NULL AND used_at IS NULL)
          OR status = 'generating'
          OR (status = 'used' AND used_on_pet IS NOT NULL AND used_at IS NOT NULL)
        ))`)
      raw.exec(`INSERT INTO potions_new (id, transform_id, holder_id, via, paid_by, source, status, used_on_pet, used_at, created_at)
        SELECT id, transform_id, holder_id, via, paid_by, source, status, used_on_pet, used_at, created_at FROM potions`)
      raw.exec('DROP TABLE potions')
      raw.exec('ALTER TABLE potions_new RENAME TO potions')
      raw.exec('CREATE INDEX IF NOT EXISTS potions_holder ON potions(holder_id, created_at)')
    })
  }
  const orderSql = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'mint_orders'").get() as
    | { sql: string }
    | undefined
  if (orderSql && !orderSql.sql.includes('bound_held <= held_credits')) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE mint_orders_new (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('character', 'transform')),
        request TEXT NOT NULL, slots TEXT NOT NULL DEFAULT '[]', base_pet_id TEXT,
        held_credits INTEGER NOT NULL CHECK (held_credits >= 0),
        bound_held INTEGER NOT NULL DEFAULT 0 CHECK (bound_held >= 0 AND bound_held <= held_credits),
        voucher_held INTEGER NOT NULL DEFAULT 0 CHECK (voucher_held IN (0, 1)),
        pay_with TEXT NOT NULL DEFAULT 'credits' CHECK (pay_with IN ('credits', 'voucher')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        extra_bound INTEGER NOT NULL DEFAULT 0 CHECK (extra_bound >= 0),
        extra_tradable INTEGER NOT NULL DEFAULT 0 CHECK (extra_tradable >= 0),
        status TEXT NOT NULL DEFAULT 'drafting' CHECK (status IN ('drafting', 'review', 'minted', 'abandoned')),
        definition_id TEXT, summary TEXT, deadline_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`)
      raw.exec(`INSERT INTO mint_orders_new (id, user_id, kind, request, slots, base_pet_id, held_credits, bound_held, voucher_held, pay_with, attempts, extra_bound, extra_tradable, status, definition_id, summary, deadline_at, created_at)
        SELECT id, user_id, kind, request, slots, base_pet_id, held_credits, bound_held, voucher_held, pay_with, attempts, extra_bound, extra_tradable, status, definition_id, summary, deadline_at, created_at FROM mint_orders`)
      raw.exec('DROP TABLE mint_orders')
      raw.exec('ALTER TABLE mint_orders_new RENAME TO mint_orders')
      raw.exec('CREATE INDEX IF NOT EXISTS mint_orders_user ON mint_orders(user_id, created_at DESC)')
    })
  }
  for (const table of ['tax_rates', 'item_taxes'] as const) {
    const sql = (raw.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').get('table', table) as { sql: string } | undefined)?.sql
    if (!sql || sql.includes('amount >= 0')) continue
    rebuild(raw, () => {
      if (table === 'tax_rates') {
        raw.exec(`CREATE TABLE tax_rates_new (
          kind TEXT NOT NULL, slot INTEGER NOT NULL, amount INTEGER NOT NULL CHECK (amount >= 0),
          updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY (kind, slot))`)
        raw.exec('INSERT INTO tax_rates_new SELECT kind, slot, amount, updated_at, updated_by FROM tax_rates')
      } else {
        raw.exec(`CREATE TABLE item_taxes_new (
          definition_id TEXT PRIMARY KEY REFERENCES item_definitions(id),
          amount INTEGER NOT NULL CHECK (amount >= 0), updated_at INTEGER NOT NULL)`)
        raw.exec('INSERT INTO item_taxes_new SELECT definition_id, amount, updated_at FROM item_taxes')
      }
      raw.exec(`DROP TABLE ${table}`)
      raw.exec(`ALTER TABLE ${table}_new RENAME TO ${table}`)
    })
  }
  const bountySql = (raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bounties'").get() as { sql: string } | undefined)?.sql
  const bountyDdl = `CREATE TABLE bounties_new (
    id TEXT PRIMARY KEY, poster_id TEXT NOT NULL, title TEXT NOT NULL,
    credits INTEGER NOT NULL CHECK (credits > 0),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled')),
    deadline_at INTEGER NOT NULL, auto_settle_at INTEGER NOT NULL, best_delivery_id TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, settled_at INTEGER)`
  if (bountySql && !bountySql.includes('best_delivery_id')) {
    type OldBounty = {
      id: string; poster_id: string; title: string; credits: number; status: string
      taker_id: string | null; deliverable_ref: string | null; deadline_at: number
      delivered_at?: number | null; auto_confirm_at?: number | null
      created_at: number; updated_at: number
    }
    rebuild(raw, () => {
      const rows = raw.prepare('SELECT * FROM bounties').all() as unknown as OldBounty[]
      raw.exec(bountyDdl)
      const insert = raw.prepare('INSERT INTO bounties_new (id, poster_id, title, credits, status, deadline_at, auto_settle_at, best_delivery_id, created_at, updated_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      const DAY = 86_400_000
      for (const row of rows) {
        const settled = row.status === 'paid'
        const status = row.status === 'cancelled' ? 'cancelled' : settled ? 'settled' : 'open'
        // A delivered legacy row stops taking work at hand-over; its countdown stays the original seven days and is visible from that instant on.
        const handedAt = row.delivered_at ?? row.updated_at
        const deadline = row.status === 'delivered' ? Math.min(row.deadline_at, handedAt) : row.deadline_at
        const auto = row.status === 'delivered' ? Math.max(row.auto_confirm_at ?? handedAt + 7 * DAY, handedAt + 7 * DAY) : deadline + 7 * DAY
        let deliveryId: string | null = null
        if (row.taker_id !== null) {
          raw.prepare('INSERT OR IGNORE INTO bounty_takers (bounty_id, user_id, created_at) VALUES (?, ?, ?)').run(row.id, row.taker_id, row.created_at)
        }
        if (row.taker_id !== null && (row.deliverable_ref !== null || row.status === 'delivered' || settled)) {
          deliveryId = randomUUID()
          raw.prepare('INSERT INTO bounty_deliveries (id, bounty_id, taker_id, deliverable_ref, delivered_at, rejected, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
              .run(deliveryId, row.id, row.taker_id, row.deliverable_ref ?? '旧的交付', handedAt, handedAt)
        }
        insert.run(row.id, row.poster_id, row.title, row.credits, status, deadline, auto, settled ? deliveryId : null, row.created_at, row.updated_at, settled ? row.updated_at : null)
      }
      raw.exec('DROP TABLE bounties')
      raw.exec('ALTER TABLE bounties_new RENAME TO bounties')
      raw.exec('CREATE INDEX IF NOT EXISTS bounties_open ON bounties(status, created_at DESC)')
      raw.exec('CREATE INDEX IF NOT EXISTS bounties_settle ON bounties(status, deadline_at)')
    })
  }
  repairBountyMigratedRows(raw)
  const creditSql = (raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'credit_entries'").get() as { sql: string } | undefined)?.sql
  if (creditSql && (!creditSql.includes('signup_bonus') || !creditSql.includes('bounty_void'))) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE credit_entries_new (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        tx_id TEXT NOT NULL,
        account_id TEXT NOT NULL REFERENCES credit_accounts(id),
        delta INTEGER NOT NULL,
        reason TEXT NOT NULL CHECK (reason IN (
          'grant', 'checkin', 'daily_task', 'activity_reward', 'invite_reward', 'signup_bonus',
          'mint_hold', 'mint_settle', 'mint_extra', 'refund',
          'sale_buy', 'sale_income', 'platform_fee', 'operator_buy', 'operator_sell',
          'bounty_hold', 'bounty_pay', 'bounty_refund', 'bounty_void', 'topup'
        )),
        ref TEXT,
        created_at INTEGER NOT NULL
      )`)
      raw.exec('INSERT INTO credit_entries_new (seq, tx_id, account_id, delta, reason, ref, created_at) SELECT seq, tx_id, account_id, delta, reason, ref, created_at FROM credit_entries')
      raw.exec('DROP TABLE credit_entries')
      raw.exec('ALTER TABLE credit_entries_new RENAME TO credit_entries')
      raw.exec('CREATE INDEX IF NOT EXISTS credit_entries_account ON credit_entries(account_id)')
      raw.exec('CREATE INDEX IF NOT EXISTS credit_entries_tx ON credit_entries(tx_id)')
      raw.exec(`CREATE TRIGGER IF NOT EXISTS credit_entries_no_update BEFORE UPDATE ON credit_entries
BEGIN SELECT RAISE(ABORT, 'credit_entries is append-only'); END`)
      raw.exec(`CREATE TRIGGER IF NOT EXISTS credit_entries_no_delete BEFORE DELETE ON credit_entries
BEGIN SELECT RAISE(ABORT, 'credit_entries is append-only'); END`)
      raw.exec(`CREATE TRIGGER IF NOT EXISTS credit_entries_user_nonneg AFTER INSERT ON credit_entries
WHEN (SELECT kind FROM credit_accounts WHERE id = NEW.account_id) = 'user'
  AND (SELECT COALESCE(SUM(delta), 0) FROM credit_entries WHERE account_id = NEW.account_id) < 0
BEGIN SELECT RAISE(ABORT, 'user balance would go negative'); END`)
    })
  }
  raw.exec('DROP TABLE IF EXISTS credit_grants')
  // Vouchers are gone: a live voucher order counts as prepaid, then the
  // append-only ledger table goes. Order rows keep their old fields for history.
  raw.exec("UPDATE mint_orders SET voucher_held = 0, held_credits = 0, pay_with = 'credits' WHERE voucher_held = 1 AND status IN ('drafting', 'review')")
  raw.exec('DROP TRIGGER IF EXISTS voucher_entries_no_update')
  raw.exec('DROP TRIGGER IF EXISTS voucher_entries_no_delete')
  raw.exec('DROP TABLE IF EXISTS voucher_entries')
}

/** R50c wrote the old confirm deadline into both columns, so a migrated
 * delivery kept its pre-delivery cutoff and only seconds of review time.
 * Runs on every open; only rows still short of seven days from hand-over move. */
export function repairBountyMigratedRows(raw: DatabaseSync): void {
  const DAY = 86_400_000
  const cols = raw.prepare("PRAGMA table_info('bounties')").all() as unknown as { name: string }[]
  if (cols.some((column) => column.name === 'delivered_at' || column.name === 'auto_confirm_at')) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE bounties_new (
        id TEXT PRIMARY KEY, poster_id TEXT NOT NULL, title TEXT NOT NULL,
        credits INTEGER NOT NULL CHECK (credits > 0),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled')),
        deadline_at INTEGER NOT NULL, auto_settle_at INTEGER NOT NULL, best_delivery_id TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, settled_at INTEGER)`)
      raw.exec(`INSERT INTO bounties_new (id, poster_id, title, credits, status, deadline_at, auto_settle_at, best_delivery_id, created_at, updated_at, settled_at)
        SELECT id, poster_id, title, credits, status, deadline_at, auto_settle_at, best_delivery_id, created_at, updated_at, settled_at FROM bounties`)
      raw.exec('DROP TABLE bounties')
      raw.exec('ALTER TABLE bounties_new RENAME TO bounties')
      raw.exec('CREATE INDEX IF NOT EXISTS bounties_open ON bounties(status, created_at DESC)')
      raw.exec('CREATE INDEX IF NOT EXISTS bounties_settle ON bounties(status, deadline_at)')
    })
  }
  const rows = raw.prepare(`SELECT b.id, b.deadline_at, b.auto_settle_at, MIN(d.delivered_at) AS handed_at
    FROM bounties b JOIN bounty_deliveries d ON d.bounty_id = b.id
    WHERE b.status = 'open' GROUP BY b.id`).all() as unknown as { id: string; deadline_at: number; auto_settle_at: number; handed_at: number }[]
  const stale = rows.filter((row) => row.auto_settle_at - row.deadline_at < 7 * DAY)
  if (stale.length === 0) return
  raw.exec('BEGIN IMMEDIATE')
  try {
    const update = raw.prepare('UPDATE bounties SET deadline_at = ?, auto_settle_at = ? WHERE id = ? AND status = \'open\'')
    for (const row of stale) {
      const deadline = Math.min(row.deadline_at, row.handed_at)
      update.run(deadline, Math.max(row.auto_settle_at, deadline + 7 * DAY), row.id)
    }
    raw.exec('COMMIT')
  } catch (error) {
    raw.exec('ROLLBACK')
    throw error
  }
}

export function ensureMintSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
  migrate(raw)
  const now = Date.now()
  for (const rate of DEFAULT_TAXES) {
    raw.prepare('INSERT OR IGNORE INTO tax_rates (kind, slot, amount, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)').run(rate.kind, rate.slot, rate.amount, now, 'system')
  }
  for (const [id, owner, kind] of [
    ['platform', 'platform', 'platform'],
    ['issuance', 'issuance', 'issuance'],
    ['burn', 'burn', 'burn'],
    ['escrow', 'escrow', 'escrow'],
  ] as const) {
    raw.prepare('INSERT OR IGNORE INTO credit_accounts (id, owner, kind, created_at) VALUES (?, ?, ?, ?)').run(id, owner, kind, now)
  }
}
