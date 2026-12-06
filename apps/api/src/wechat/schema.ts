import type { DatabaseSync } from 'node:sqlite'

/**
 * One WeChat account per user. The bot token is sealed with ConnectorCrypto;
 * listing a link never decrypts it. Login sessions are short-lived rows so a
 * server restart can show the last state instead of pretending nothing ran.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS wechat_links (
  user_id TEXT PRIMARY KEY,
  ilink_user_id TEXT NOT NULL,
  ilink_bot_id TEXT NOT NULL,
  base_url TEXT NOT NULL,
  token_iv TEXT NOT NULL,
  token_tag TEXT NOT NULL,
  token_ciphertext TEXT NOT NULL,
  token_hint TEXT NOT NULL DEFAULT '',
  context_token TEXT,
  sync_buf TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'error', 'disconnected')),
  error_category TEXT,
  error_message TEXT,
  notify INTEGER NOT NULL DEFAULT 1,
  notify_agent INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_message_at INTEGER,
  last_error_at INTEGER
);
CREATE TABLE IF NOT EXISTS wechat_logins (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  qrcode TEXT NOT NULL,
  base_url TEXT NOT NULL,
  status TEXT NOT NULL,
  pin_code TEXT,
  error TEXT,
  qr_svg TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS wechat_logins_user ON wechat_logins(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS wechat_seen (
  message_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wechat_strangers (
  sender_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL
);
`

export function ensureWechatSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
  const cols = raw.prepare('PRAGMA table_info(wechat_links)').all() as unknown as { name: string }[]
  if (!cols.some((column) => column.name === 'notify_agent')) raw.exec('ALTER TABLE wechat_links ADD COLUMN notify_agent INTEGER NOT NULL DEFAULT 0')
}
