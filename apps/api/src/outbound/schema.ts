import type { DatabaseSync } from 'node:sqlite'

const TABLE = `
CREATE TABLE IF NOT EXISTS outbound_deliveries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  task_id TEXT,
  round_id TEXT,
  message_id TEXT,
  group_key TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel <> ''),
  target TEXT NOT NULL,
  payload TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  client_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  chunk_count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'failed')) DEFAULT 'queued',
  recovered INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  error_category TEXT,
  error_code TEXT,
  error_message TEXT,
  next_retry_at INTEGER,
  server_message_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (channel, user_id, target, idempotency_key)
);`
const CONTEXT = `
CREATE TABLE IF NOT EXISTS outbound_context (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  round_id TEXT,
  text TEXT NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);`
const INDEXES = `
CREATE INDEX IF NOT EXISTS outbound_due ON outbound_deliveries (status, next_retry_at);
CREATE INDEX IF NOT EXISTS outbound_group ON outbound_deliveries (channel, user_id, target, status);
CREATE INDEX IF NOT EXISTS outbound_key ON outbound_deliveries (group_key, chunk_index);
CREATE INDEX IF NOT EXISTS outbound_round ON outbound_deliveries (task_id, round_id);
CREATE INDEX IF NOT EXISTS outbound_message ON outbound_deliveries (message_id);
CREATE INDEX IF NOT EXISTS outbound_context_pending ON outbound_context (task_id, consumed_at);
`
const DDL = TABLE + CONTEXT + INDEXES

/** Deliveries and the origin each message came from. */
export function ensureOutboundSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
  // v36 introduced channels beyond wechat/webhook; an old CHECK has to be
  // rebuilt away before any new channel can be queued.
  const sql = (raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'outbound_deliveries'").get() as { sql: string } | undefined)?.sql ?? ''
  if (sql.includes("'webhook'")) {
    raw.exec('BEGIN IMMEDIATE')
    try {
      raw.exec('ALTER TABLE outbound_deliveries RENAME TO outbound_deliveries_old')
      raw.exec(TABLE)
      raw.exec(`INSERT INTO outbound_deliveries
        (id, user_id, task_id, round_id, message_id, group_key, channel, target, payload, idempotency_key, client_id, chunk_index, chunk_count, status, recovered, attempts, error_category, error_message, next_retry_at, server_message_id, created_at, updated_at)
        SELECT id, user_id, task_id, round_id, message_id, group_key, channel, target, payload, idempotency_key, client_id, chunk_index, chunk_count, status, recovered, attempts, error_category, error_message, next_retry_at, server_message_id, created_at, updated_at FROM outbound_deliveries_old`)
      raw.exec('DROP TABLE outbound_deliveries_old')
      raw.exec(INDEXES)
      raw.exec('COMMIT')
    } catch (error) {
      raw.exec('ROLLBACK')
      throw error
    }
  }
  const cols = raw.prepare('PRAGMA table_info(messages)').all() as unknown as { name: string }[]
  for (const [name, ddl] of [
    ['origin_channel', 'ALTER TABLE messages ADD COLUMN origin_channel TEXT'],
    ['origin_account_id', 'ALTER TABLE messages ADD COLUMN origin_account_id TEXT'],
    ['origin_target', 'ALTER TABLE messages ADD COLUMN origin_target TEXT'],
  ] as const) {
    if (!cols.some((column) => column.name === name)) raw.exec(ddl)
  }
  const deliveryCols = raw.prepare('PRAGMA table_info(outbound_deliveries)').all() as unknown as { name: string }[]
  if (!deliveryCols.some((column) => column.name === 'error_code')) raw.exec('ALTER TABLE outbound_deliveries ADD COLUMN error_code TEXT')
  const bubbleCols = raw.prepare('PRAGMA table_info(bubbles)').all() as unknown as { name: string }[]
  if (!bubbleCols.some((column) => column.name === 'channel')) raw.exec('ALTER TABLE bubbles ADD COLUMN channel TEXT')
}
