import type { DatabaseSync } from 'node:sqlite'

/**
 * Blind boxes, frames and peer transfers. Kept beside the mint schema;
 * `ensureBlindSchema` is the only hook from db.ts.
 *
 * Prices and odds are data, not code: admins edit machines and entries, and a
 * change only affects later opens.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS blind_machines (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('character', 'transform')),
  category TEXT NOT NULL DEFAULT 'basic' CHECK (category IN ('basic', 'potion', 'theme')),
  color TEXT NOT NULL DEFAULT '#d98e54',
  price INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  ord INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS blind_entries (
  machine_id TEXT NOT NULL REFERENCES blind_machines(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES item_definitions(id),
  tier TEXT NOT NULL CHECK (tier IN ('common', 'rare', 'hidden')),
  manual INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (machine_id, item_id)
);
CREATE INDEX IF NOT EXISTS blind_entries_machine ON blind_entries(machine_id, tier);

CREATE TABLE IF NOT EXISTS blind_pity (
  user_id TEXT NOT NULL,
  machine_id TEXT NOT NULL REFERENCES blind_machines(id) ON DELETE CASCADE,
  since_rare INTEGER NOT NULL DEFAULT 0 CHECK (since_rare >= 0),
  since_hidden INTEGER NOT NULL DEFAULT 0 CHECK (since_hidden >= 0),
  PRIMARY KEY (user_id, machine_id)
);

CREATE TABLE IF NOT EXISTS blind_opens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  machine_id TEXT NOT NULL REFERENCES blind_machines(id),
  entry_item TEXT NOT NULL,
  tier TEXT NOT NULL,
  duplicate INTEGER NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0,
  voucher INTEGER NOT NULL DEFAULT 0,
  idem TEXT NOT NULL,
  pet_id TEXT,
  potion_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS blind_opens_idem ON blind_opens(user_id, idem);
CREATE INDEX IF NOT EXISTS blind_opens_user ON blind_opens(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS avatar_frames (
  user_id TEXT NOT NULL,
  machine_id TEXT NOT NULL REFERENCES blind_machines(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, machine_id)
);

CREATE TABLE IF NOT EXISTS resale_listings (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('pet', 'potion')),
  asset_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price BETWEEN 1 AND 10000),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'sold', 'cancelled')),
  buyer_id TEXT,
  created_at INTEGER NOT NULL,
  sold_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS resale_open_asset ON resale_listings(asset_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS resale_open ON resale_listings(status, created_at DESC);
-- An open listing only means something while the row still is the seller's
-- usable asset: gifting, trading, drinking or freezing cancels it here, so no
-- code path can leave a listing that cannot be bought and blocks a relist.
CREATE TRIGGER IF NOT EXISTS resale_close_moved_pet AFTER UPDATE OF owner_id, status ON pets
WHEN NEW.owner_id IS NOT OLD.owner_id OR NEW.status IS NOT OLD.status
BEGIN
  UPDATE resale_listings SET status = 'cancelled'
  WHERE kind = 'pet' AND asset_id = NEW.id AND status = 'open'
    AND (NEW.owner_id IS NOT OLD.owner_id OR NEW.status <> 'active');
END;
CREATE TRIGGER IF NOT EXISTS resale_close_moved_potion AFTER UPDATE OF holder_id, status ON potions
WHEN NEW.holder_id IS NOT OLD.holder_id OR NEW.status IS NOT OLD.status
BEGIN
  UPDATE resale_listings SET status = 'cancelled'
  WHERE kind = 'potion' AND asset_id = NEW.id AND status = 'open'
    AND (NEW.holder_id IS NOT OLD.holder_id OR NEW.status <> 'unused');
END;

CREATE TABLE IF NOT EXISTS trades (
  id TEXT PRIMARY KEY,
  from_user TEXT NOT NULL,
  to_user TEXT NOT NULL,
  give_kind TEXT NOT NULL CHECK (give_kind IN ('pet', 'potion')),
  give_id TEXT NOT NULL,
  want_kind TEXT NOT NULL CHECK (want_kind IN ('pet', 'potion')),
  want_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'cancelled', 'void')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  CHECK (from_user <> to_user)
);
CREATE INDEX IF NOT EXISTS trades_to ON trades(to_user, status, created_at DESC);
CREATE INDEX IF NOT EXISTS trades_from ON trades(from_user, status, created_at DESC);
-- Both sides of an open trade must stay as they were offered: any ownership or
-- usability change voids the trade before it can be accepted against stale rows.
CREATE TRIGGER IF NOT EXISTS trade_void_moved_pet AFTER UPDATE OF owner_id, status ON pets
WHEN NEW.owner_id IS NOT OLD.owner_id OR NEW.status IS NOT OLD.status
BEGIN
  UPDATE trades SET status = 'void', decided_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
  WHERE status = 'open' AND (give_id = NEW.id OR want_id = NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS trade_void_moved_potion AFTER UPDATE OF holder_id, status ON potions
WHEN NEW.holder_id IS NOT OLD.holder_id OR NEW.status IS NOT OLD.status
BEGIN
  UPDATE trades SET status = 'void', decided_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
  WHERE status = 'open' AND (give_id = NEW.id OR want_id = NEW.id);
END;
`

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

function tableSql(raw: DatabaseSync, table: string): string | undefined {
  return (raw.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').get('table', table) as { sql: string } | undefined)?.sql
}

/** Old tables gain their CHECKs here; fresh installs already have them. */
function migrate(raw: DatabaseSync): void {
  const pity = tableSql(raw, 'blind_pity')
  if (pity && !pity.includes('since_rare >= 0')) {
    rebuild(raw, () => {
      raw.exec(`CREATE TABLE blind_pity_new (
        user_id TEXT NOT NULL, machine_id TEXT NOT NULL REFERENCES blind_machines(id) ON DELETE CASCADE,
        since_rare INTEGER NOT NULL DEFAULT 0 CHECK (since_rare >= 0),
        since_hidden INTEGER NOT NULL DEFAULT 0 CHECK (since_hidden >= 0),
        PRIMARY KEY (user_id, machine_id))`)
      raw.exec('INSERT INTO blind_pity_new SELECT user_id, machine_id, since_rare, since_hidden FROM blind_pity')
      raw.exec('DROP TABLE blind_pity')
      raw.exec('ALTER TABLE blind_pity_new RENAME TO blind_pity')
    })
  }
  const resale = tableSql(raw, 'resale_listings')
  if (resale && !resale.includes('price BETWEEN')) {
    rebuild(raw, () => {
      raw.exec('DROP TRIGGER IF EXISTS resale_close_moved_pet')
      raw.exec('DROP TRIGGER IF EXISTS resale_close_moved_potion')
      raw.exec(`CREATE TABLE resale_listings_new (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('pet', 'potion')), asset_id TEXT NOT NULL,
        seller_id TEXT NOT NULL, price INTEGER NOT NULL CHECK (price BETWEEN 1 AND 10000),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'sold', 'cancelled')),
        buyer_id TEXT, created_at INTEGER NOT NULL, sold_at INTEGER)`)
      raw.exec('INSERT INTO resale_listings_new SELECT id, kind, asset_id, seller_id, price, status, buyer_id, created_at, sold_at FROM resale_listings')
      raw.exec('DROP TABLE resale_listings')
      raw.exec('ALTER TABLE resale_listings_new RENAME TO resale_listings')
      raw.exec("CREATE UNIQUE INDEX IF NOT EXISTS resale_open_asset ON resale_listings(asset_id) WHERE status = 'open'")
      raw.exec('CREATE INDEX IF NOT EXISTS resale_open ON resale_listings(status, created_at DESC)')
      raw.exec(`CREATE TRIGGER IF NOT EXISTS resale_close_moved_pet AFTER UPDATE OF owner_id, status ON pets
        WHEN NEW.owner_id IS NOT OLD.owner_id OR NEW.status IS NOT OLD.status
        BEGIN
          UPDATE resale_listings SET status = 'cancelled'
          WHERE kind = 'pet' AND asset_id = NEW.id AND status = 'open'
            AND (NEW.owner_id IS NOT OLD.owner_id OR NEW.status <> 'active');
        END`)
      raw.exec(`CREATE TRIGGER IF NOT EXISTS resale_close_moved_potion AFTER UPDATE OF holder_id, status ON potions
        WHEN NEW.holder_id IS NOT OLD.holder_id OR NEW.status IS NOT OLD.status
        BEGIN
          UPDATE resale_listings SET status = 'cancelled'
          WHERE kind = 'potion' AND asset_id = NEW.id AND status = 'open'
            AND (NEW.holder_id IS NOT OLD.holder_id OR NEW.status <> 'unused');
        END`)
    })
  }
  const trades = tableSql(raw, 'trades')
  if (trades && !trades.includes('from_user <> to_user')) {
    rebuild(raw, () => {
      raw.exec('DROP TRIGGER IF EXISTS trade_void_moved_pet')
      raw.exec('DROP TRIGGER IF EXISTS trade_void_moved_potion')
      raw.exec(`CREATE TABLE trades_new (
        id TEXT PRIMARY KEY, from_user TEXT NOT NULL, to_user TEXT NOT NULL,
        give_kind TEXT NOT NULL CHECK (give_kind IN ('pet', 'potion')), give_id TEXT NOT NULL,
        want_kind TEXT NOT NULL CHECK (want_kind IN ('pet', 'potion')), want_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'declined', 'cancelled', 'void')),
        created_at INTEGER NOT NULL, decided_at INTEGER, CHECK (from_user <> to_user))`)
      raw.exec('INSERT INTO trades_new SELECT id, from_user, to_user, give_kind, give_id, want_kind, want_id, status, created_at, decided_at FROM trades')
      raw.exec('DROP TABLE trades')
      raw.exec('ALTER TABLE trades_new RENAME TO trades')
      raw.exec('CREATE INDEX IF NOT EXISTS trades_to ON trades(to_user, status, created_at DESC)')
      raw.exec('CREATE INDEX IF NOT EXISTS trades_from ON trades(from_user, status, created_at DESC)')
      // Older databases may already offer one asset twice; the oldest stays open.
      raw.exec(`UPDATE trades SET status = 'void' WHERE status = 'open' AND rowid NOT IN
        (SELECT MIN(rowid) FROM trades WHERE status = 'open' GROUP BY give_id)`)
      raw.exec("CREATE UNIQUE INDEX IF NOT EXISTS trades_open_give ON trades(give_id) WHERE status = 'open'")
      raw.exec(`CREATE TRIGGER IF NOT EXISTS trade_void_moved_pet AFTER UPDATE OF owner_id, status ON pets
        WHEN NEW.owner_id IS NOT OLD.owner_id OR NEW.status IS NOT OLD.status
        BEGIN
          UPDATE trades SET status = 'void', decided_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
          WHERE status = 'open' AND (give_id = NEW.id OR want_id = NEW.id);
        END`)
      raw.exec(`CREATE TRIGGER IF NOT EXISTS trade_void_moved_potion AFTER UPDATE OF holder_id, status ON potions
        WHEN NEW.holder_id IS NOT OLD.holder_id OR NEW.status IS NOT OLD.status
        BEGIN
          UPDATE trades SET status = 'void', decided_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
          WHERE status = 'open' AND (give_id = NEW.id OR want_id = NEW.id);
        END`)
    })
  }
}

export function ensureBlindSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
  migrate(raw)
  // The open-give index is created after migrate: an old table can hold the
  // same asset twice and is de-duplicated there first.
  raw.exec(`UPDATE trades SET status = 'void' WHERE status = 'open' AND rowid NOT IN
    (SELECT MIN(rowid) FROM trades WHERE status = 'open' GROUP BY give_id)`)
  raw.exec("CREATE UNIQUE INDEX IF NOT EXISTS trades_open_give ON trades(give_id) WHERE status = 'open'")
  // Columns added with the gacha rework.
  for (const [table, columns] of [
    ['blind_machines', [
      ['category', "ALTER TABLE blind_machines ADD COLUMN category TEXT NOT NULL DEFAULT 'basic'"],
      ['color', "ALTER TABLE blind_machines ADD COLUMN color TEXT NOT NULL DEFAULT '#d98e54'"],
    ]],
    ['blind_entries', [
      ['manual', 'ALTER TABLE blind_entries ADD COLUMN manual INTEGER NOT NULL DEFAULT 0'],
    ]],
  ] as const) {
    const cols = raw.prepare(`PRAGMA table_info('${table}')`).all() as unknown as { name: string }[]
    for (const [column, ddl] of columns) if (!cols.some((col) => col.name === column)) raw.exec(ddl)
  }
  // Removed 12-06; old databases still carry it.
  raw.exec('DROP TABLE IF EXISTS shard_entries')
}
