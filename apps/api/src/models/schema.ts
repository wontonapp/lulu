import type { DatabaseSync } from 'node:sqlite'

/**
 * BYOK state. Magpie keeps the provider keys; here is only the user's gateway
 * key (AES-256-GCM, as connectors), their pick, and any hand-set limits.
 * Magpie's model names are `provider/model`, so no local provider table is
 * needed.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS user_magpie (
  user_id TEXT PRIMARY KEY,
  key_iv TEXT NOT NULL,
  key_tag TEXT NOT NULL,
  key_ciphertext TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  provider_id TEXT,
  model TEXT,
  vision INTEGER,
  vision_model TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_limits (
  user_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  context_window INTEGER NOT NULL DEFAULT 32768,
  max_output INTEGER NOT NULL DEFAULT 4096,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider_id, model)
);
`

const LIMITS = `CREATE TABLE model_limits (
  user_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT NOT NULL,
  context_window INTEGER NOT NULL DEFAULT 32768,
  max_output INTEGER NOT NULL DEFAULT 4096,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider_id, model)
)`

const USER_MAGPIE = `CREATE TABLE user_magpie (
  user_id TEXT PRIMARY KEY,
  key_iv TEXT NOT NULL,
  key_tag TEXT NOT NULL,
  key_ciphertext TEXT NOT NULL,
  key_hint TEXT NOT NULL,
  provider_id TEXT,
  model TEXT,
  updated_at INTEGER NOT NULL
)`

function has(raw: DatabaseSync, table: string): boolean {
  return raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined
}

/** A rename cannot run in autocommit; a crash must leave the old table whole. */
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

export function ensureModelSchema(raw: DatabaseSync): void {
  // A half-run migration leaves these. With the new table there, the copy is
  // redundant; without it, the old one is the only copy: rename it back.
  for (const table of ['user_magpie', 'model_limits']) {
    const old = `${table}_old`
    if (!has(raw, old)) continue
    if (has(raw, table)) raw.exec(`DROP TABLE "${old}"`)
    else raw.exec(`ALTER TABLE "${old}" RENAME TO "${table}"`)
  }

  // Providers that live only in the old table cannot be mapped; refuse rather
  // than drop them unseen.
  if (has(raw, 'model_providers')) {
    const row = raw.prepare('SELECT count(*) AS n FROM model_providers').get() as { n: number }
    if (row.n > 0) throw new Error(`model_providers 还有 ${row.n} 行，先把服务商迁到 Magpie 再启动`)
  }

  // model_limits used to point at model_providers, which is gone.
  if (has(raw, 'model_limits') && (raw.prepare("PRAGMA foreign_key_list('model_limits')").all() as unknown[]).length > 0) {
    rebuild(raw, () => {
      raw.exec('ALTER TABLE model_limits RENAME TO model_limits_old')
      raw.exec(LIMITS)
      raw.exec('INSERT OR IGNORE INTO model_limits SELECT user_id, provider_id, model, context_window, max_output, updated_at FROM model_limits_old')
      raw.exec('DROP TABLE model_limits_old')
    })
  }

  // user_magpie has no users row for the platform-owned providers.
  if (has(raw, 'user_magpie') && (raw.prepare("PRAGMA foreign_key_list('user_magpie')").all() as unknown[]).length > 0) {
    rebuild(raw, () => {
      raw.exec('ALTER TABLE user_magpie RENAME TO user_magpie_old')
      raw.exec(USER_MAGPIE)
      raw.exec('INSERT OR IGNORE INTO user_magpie (user_id, key_iv, key_tag, key_ciphertext, key_hint, provider_id, model, updated_at) SELECT user_id, key_iv, key_tag, key_ciphertext, key_hint, provider_id, model, updated_at FROM user_magpie_old')
      raw.exec('DROP TABLE user_magpie_old')
    })
  }

  raw.exec(DDL)
  // Old limit rows name old provider ids; without a mapping they are orphaned.
  if (has(raw, 'model_providers')) raw.exec('DELETE FROM model_limits')
  raw.exec('DROP TABLE IF EXISTS user_model; DROP TABLE IF EXISTS model_provider_keys; DROP TABLE IF EXISTS model_providers;')
  const userCols = raw.prepare('PRAGMA table_info(user_magpie)').all() as unknown as { name: string }[]
  if (!userCols.some((col) => col.name === 'vision')) raw.exec('ALTER TABLE user_magpie ADD COLUMN vision INTEGER')
  if (!userCols.some((col) => col.name === 'vision_model')) raw.exec('ALTER TABLE user_magpie ADD COLUMN vision_model TEXT')
  const cols = raw.prepare('PRAGMA table_info(tasks)').all() as unknown as { name: string }[]
  if (!cols.some((col) => col.name === 'model_source')) {
    raw.exec("ALTER TABLE tasks ADD COLUMN model_source TEXT NOT NULL DEFAULT 'platform' CHECK (model_source IN ('platform', 'own'))")
  }
}
