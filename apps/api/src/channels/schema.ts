import type { DatabaseSync } from 'node:sqlite'

/** Binding codes are single-use and short-lived; bindings key on the app that saw them. */
const DDL = `
CREATE TABLE IF NOT EXISTS channel_bindings (
  channel TEXT NOT NULL,
  app_key TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  dm_chat_id TEXT,
  user_id TEXT NOT NULL,
  bound_at INTEGER NOT NULL,
  PRIMARY KEY (channel, app_key, external_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS channel_bindings_user ON channel_bindings(channel, user_id);
CREATE INDEX IF NOT EXISTS channel_bindings_user_lookup ON channel_bindings(user_id);
CREATE TABLE IF NOT EXISTS channel_codes (
  code TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS channel_codes_user ON channel_codes(user_id, channel, created_at DESC);
CREATE TABLE IF NOT EXISTS channel_attempts (
  channel TEXT NOT NULL,
  external_user_id TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  window_started_at INTEGER NOT NULL,
  locked_until INTEGER,
  PRIMARY KEY (channel, external_user_id)
);
CREATE TABLE IF NOT EXISTS channel_seen (
  channel TEXT NOT NULL,
  message_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (channel, message_id)
);
`

export function ensureChannelSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
}
