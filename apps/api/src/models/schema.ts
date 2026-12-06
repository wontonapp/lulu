import type { DatabaseSync } from 'node:sqlite'

/**
 * BYOK tables. The API key rides in `connector_secrets` under the provider id
 * (AES-256-GCM, same crypto and hint rules as connectors).
 */
const DDL = `
CREATE TABLE IF NOT EXISTS model_providers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS model_providers_user ON model_providers(user_id, created_at);

CREATE TABLE IF NOT EXISTS model_provider_keys (
  provider_id TEXT PRIMARY KEY REFERENCES model_providers(id) ON DELETE CASCADE,
  iv TEXT NOT NULL,
  tag TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  hint TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS user_model (
  user_id TEXT PRIMARY KEY,
  provider_id TEXT REFERENCES model_providers(id) ON DELETE SET NULL,
  model TEXT,
  updated_at INTEGER NOT NULL
);
`

export function ensureModelSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
  const cols = raw.prepare('PRAGMA table_info(tasks)').all() as unknown as { name: string }[]
  if (!cols.some((col) => col.name === 'model_source')) {
    raw.exec("ALTER TABLE tasks ADD COLUMN model_source TEXT NOT NULL DEFAULT 'platform' CHECK (model_source IN ('platform', 'own'))")
  }
}
