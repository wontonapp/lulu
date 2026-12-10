/** General task bounties. Ledger rules stay in mint/credits. */
export const BOUNTY_SCHEMA = `
CREATE TABLE IF NOT EXISTS bounties (
  id TEXT PRIMARY KEY,
  poster_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  desired_form TEXT,
  credits INTEGER NOT NULL CHECK (credits > 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'disputed', 'settled', 'part_settled', 'cancelled', 'expired')),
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
  task_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bounty_id, user_id)
);
CREATE TABLE IF NOT EXISTS bounty_deliveries (
  id TEXT PRIMARY KEY,
  bounty_id TEXT NOT NULL,
  taker_id TEXT NOT NULL,
  note TEXT,
  rejected INTEGER NOT NULL DEFAULT 0 CHECK (rejected IN (0, 1)),
  rejected_reason TEXT,
  delivered_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (bounty_id, taker_id)
);
CREATE INDEX IF NOT EXISTS bounty_deliveries_bounty ON bounty_deliveries(bounty_id, delivered_at);
CREATE TABLE IF NOT EXISTS bounty_delivery_items (
  id TEXT PRIMARY KEY,
  delivery_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'page_version')),
  source_ref TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bounty_items_delivery ON bounty_delivery_items(delivery_id);
CREATE TABLE IF NOT EXISTS bounty_disputes (
  id TEXT PRIMARY KEY,
  bounty_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  opener_id TEXT NOT NULL,
  statement TEXT NOT NULL,
  reply TEXT,
  reply_at INTEGER,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT,
  overdue_notified_at INTEGER,
  outcome TEXT,
  note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS bounty_dispute_active ON bounty_disputes(bounty_id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS bounty_disputes_wait ON bounty_disputes(resolved_at, created_at);
`

/** 51: widen status, add text/note fields and snapshot/dispute tables. */
// BOUNTY_SCHEMA is imported by both db.ts (main DDL) and mint/schema.ts because the
// handle opens with the full DDL check already done by the caller.
export function migrateBountySchema(db: { exec(sql: string): void; prepare(sql: string): { get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[]; run(...args: unknown[]): unknown } }): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='bounties'").get() as { sql?: string } | undefined)?.sql ?? ''
    if (sql !== '' && !sql.includes('disputed')) {
      db.exec(`CREATE TABLE bounties_new (
        id TEXT PRIMARY KEY, poster_id TEXT NOT NULL, title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '', desired_form TEXT,
        credits INTEGER NOT NULL CHECK (credits > 0),
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'disputed', 'settled', 'part_settled', 'cancelled', 'expired')),
        deadline_at INTEGER NOT NULL, auto_settle_at INTEGER NOT NULL, best_delivery_id TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, settled_at INTEGER)`)
      db.exec(`INSERT INTO bounties_new (id, poster_id, title, credits, status, deadline_at, auto_settle_at, best_delivery_id, created_at, updated_at, settled_at)
        SELECT id, poster_id, title, credits, status, deadline_at, auto_settle_at, best_delivery_id, created_at, updated_at, settled_at FROM bounties`)
      db.exec('DROP TABLE bounties')
      db.exec('ALTER TABLE bounties_new RENAME TO bounties')
    }
    const takerCols = (db.prepare("PRAGMA table_info('bounty_takers')").all() as { name: string }[]).map((c) => c.name)
    if (!takerCols.includes('task_id')) db.exec('ALTER TABLE bounty_takers ADD COLUMN task_id TEXT')
    const deliveryCols = (db.prepare("PRAGMA table_info('bounty_deliveries')").all() as { name: string }[]).map((c) => c.name)
    if (deliveryCols.includes('deliverable_ref') || !deliveryCols.includes('note')) {
      const ref = deliveryCols.includes('deliverable_ref') ? 'deliverable_ref' : 'NULL'
      db.exec(`CREATE TABLE bounty_deliveries_new (
        id TEXT PRIMARY KEY, bounty_id TEXT NOT NULL, taker_id TEXT NOT NULL, note TEXT,
        rejected INTEGER NOT NULL DEFAULT 0 CHECK (rejected IN (0, 1)), rejected_reason TEXT,
        delivered_at INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE (bounty_id, taker_id))`)
      db.exec(`INSERT INTO bounty_deliveries_new (id, bounty_id, taker_id, note, rejected, rejected_reason, delivered_at, created_at)
        SELECT id, bounty_id, taker_id, CASE WHEN ${ref} IS NULL THEN NULL ELSE '旧作品编号：' || ${ref} END, rejected, ${deliveryCols.includes('rejected_reason') ? 'rejected_reason' : 'NULL'}, delivered_at, created_at FROM bounty_deliveries`)
      db.exec('DROP TABLE bounty_deliveries')
      db.exec('ALTER TABLE bounty_deliveries_new RENAME TO bounty_deliveries')
    }
    db.exec('CREATE INDEX IF NOT EXISTS bounties_open ON bounties(status, created_at DESC)')
    db.exec('CREATE INDEX IF NOT EXISTS bounties_settle ON bounties(status, deadline_at)')
    db.exec('CREATE INDEX IF NOT EXISTS bounty_deliveries_bounty ON bounty_deliveries(bounty_id, delivered_at)')
    db.exec(`CREATE TABLE IF NOT EXISTS bounty_delivery_items (
      id TEXT PRIMARY KEY, delivery_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('file','page_version')),
      source_ref TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, path TEXT NOT NULL, created_at INTEGER NOT NULL)`)
    db.exec('CREATE INDEX IF NOT EXISTS bounty_items_delivery ON bounty_delivery_items(delivery_id)')
    db.exec(`CREATE TABLE IF NOT EXISTS bounty_disputes (
      id TEXT PRIMARY KEY, bounty_id TEXT NOT NULL, delivery_id TEXT NOT NULL, opener_id TEXT NOT NULL,
      statement TEXT NOT NULL, reply TEXT, reply_at INTEGER, created_at INTEGER NOT NULL,
      resolved_at INTEGER, resolved_by TEXT, overdue_notified_at INTEGER, outcome TEXT, note TEXT)`)
    const disputeCols = (db.prepare("PRAGMA table_info('bounty_disputes')").all() as { name: string }[]).map((c) => c.name)
    if (disputeCols.length > 0 && !disputeCols.includes('overdue_notified_at')) db.exec('ALTER TABLE bounty_disputes ADD COLUMN overdue_notified_at INTEGER')
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS bounty_dispute_active ON bounty_disputes(bounty_id) WHERE resolved_at IS NULL')
    db.exec('CREATE INDEX IF NOT EXISTS bounty_disputes_wait ON bounty_disputes(resolved_at, created_at)')
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
