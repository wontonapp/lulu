import type { DatabaseSync } from 'node:sqlite'

import { SkillCatalog, type SkillToolLike } from '../skills/catalog.js'

/**
 * Connector tables. Kept out of db.ts for locality; only ensureConnectorsSchema
 * is called there. Tokens live encrypted in connector_secrets, never in the
 * connector row, so listing a connector can never leak one.
 *
 * Connectors belong to the user, not a pet: one Agent per user (12-04).
 */
const DDL = `
CREATE TABLE IF NOT EXISTS connectors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mcp_remote', 'mcp_stdio', 'skill', 'email')),
  source TEXT NOT NULL CHECK (source IN ('catalog', 'url', 'npm', 'skill_git', 'skill_zip', 'builtin', 'index')),
  catalog_id TEXT,
  name TEXT NOT NULL,
  -- Where it lives: URL, npm package, skill directory or mail account.
  ref TEXT NOT NULL,
  -- Exact version or commit; NULL only for skill_zip (content hash instead).
  version TEXT,
  content_hash TEXT,
  -- One-line license shown to the user; empty when the repo declares none.
  license TEXT NOT NULL DEFAULT '',
  -- Plugin bundle this row belongs to; NULL for standalone installs.
  bundle_id TEXT,
  declared_domains TEXT NOT NULL DEFAULT '[]',
  env_json TEXT NOT NULL DEFAULT '{}',
  headers_json TEXT NOT NULL DEFAULT '{}',
  args_json TEXT NOT NULL DEFAULT '[]',
  secret_keys_json TEXT NOT NULL DEFAULT '[]',
  tools_json TEXT NOT NULL DEFAULT '[]',
  tools_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'update_available', 'error', 'disconnected')),
  error_category TEXT,
  error_message TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_test_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS connectors_user ON connectors(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS connector_secrets (
  connector_id TEXT PRIMARY KEY REFERENCES connectors(id) ON DELETE CASCADE,
  iv TEXT NOT NULL,
  tag TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
`

/** Prompt catalog for installed skills; rows outlive the connector (soft delete). */
const CATALOG_DDL = `
CREATE TABLE IF NOT EXISTS skill_catalog (
  user_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  keywords TEXT NOT NULL DEFAULT '[]',
  line TEXT NOT NULL,
  original TEXT NOT NULL,
  translated_at INTEGER,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  PRIMARY KEY (user_id, skill_id)
);
CREATE INDEX IF NOT EXISTS skill_catalog_connector ON skill_catalog(connector_id);
`

/** Shared market index. Payload is the upstream record, already trimmed. */
const INDEX_DDL = `
CREATE TABLE IF NOT EXISTS connector_index (
  source TEXT NOT NULL,
  ref TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  verified INTEGER NOT NULL DEFAULT 0,
  license TEXT NOT NULL DEFAULT '',
  repo_url TEXT NOT NULL DEFAULT '',
  docs_url TEXT NOT NULL DEFAULT '',
  icon_url TEXT NOT NULL DEFAULT '',
  version TEXT,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (source, ref)
);
CREATE INDEX IF NOT EXISTS connector_index_updated ON connector_index(source, updated_at DESC);

CREATE TABLE IF NOT EXISTS connector_source_state (
  source TEXT PRIMARY KEY,
  synced_at INTEGER,
  attempt_at INTEGER,
  cursor TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS connector_oauth (
  connector_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  issuer TEXT,
  resource TEXT,
  client_id TEXT,
  state TEXT,
  session_id TEXT,
  auth_url TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  flow_expires_at INTEGER,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS connector_oauth_state ON connector_oauth(state);
CREATE INDEX IF NOT EXISTS connector_oauth_user ON connector_oauth(user_id);
`

/**
 * One recommendation card. The server writes it; a front-end click approves
 * exactly one (source, ref), and install consumes that approval once.
 */
const PROPOSAL_DDL = `
CREATE TABLE IF NOT EXISTS connector_proposals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  items TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  approved_source TEXT,
  approved_ref TEXT,
  approved_at INTEGER,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS connector_proposals_task ON connector_proposals(task_id, expires_at);
`

export function ensureConnectorsSchema(raw: DatabaseSync): void {
  // The ops API key is a synthetic user with no row, so `user_id` cannot be a
  // foreign key. Early tables had one; rebuild them once (no users yet).
  const created = raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'connectors'").get() as
    | { sql: string }
    | undefined
  const fks = raw.prepare('PRAGMA foreign_key_list(connectors)').all()
  if (fks.length > 0 || (created && !created.sql.includes("'index'"))) {
    // No external users yet: rebuild instead of a migration when the CHECK changes.
    raw.exec('PRAGMA foreign_keys = OFF; DROP TABLE IF EXISTS connector_secrets; DROP TABLE IF EXISTS connectors; PRAGMA foreign_keys = ON')
  }
  raw.exec(DDL)
  raw.exec(INDEX_DDL)
  raw.exec(PROPOSAL_DDL)
  raw.exec(CATALOG_DDL)
  // Builtin skills can be switched off, and one early build had the DDL without
  // `error_message`; add either column in place on existing installs.
  for (const [table, column, ddl] of [
    ['connectors', 'args_json', "ALTER TABLE connectors ADD COLUMN args_json TEXT NOT NULL DEFAULT '[]'"],
    ['connectors', 'license', "ALTER TABLE connectors ADD COLUMN license TEXT NOT NULL DEFAULT ''"],
    ['connectors', 'secret_keys_json', "ALTER TABLE connectors ADD COLUMN secret_keys_json TEXT NOT NULL DEFAULT '[]'"],
  ] as const) {
    const cols = raw.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]
    if (cols.length > 0 && !cols.some((entry) => entry.name === column)) raw.exec(ddl)
  }
  const oauthColumns = raw.prepare('PRAGMA table_info(connector_oauth)').all() as unknown as { name: string }[]
  if (oauthColumns.length > 0 && !oauthColumns.some((column) => column.name === 'session_id')) {
    raw.exec('ALTER TABLE connector_oauth ADD COLUMN session_id TEXT')
  }
  const columns = raw.prepare('PRAGMA table_info(connectors)').all() as unknown as { name: string }[]
  if (!columns.some((column) => column.name === 'error_message')) {
    raw.exec('ALTER TABLE connectors ADD COLUMN error_message TEXT')
  }
  if (!columns.some((column) => column.name === 'enabled')) {
    raw.exec('ALTER TABLE connectors ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1')
  }
  if (!columns.some((column) => column.name === 'bundle_id')) {
    raw.exec('ALTER TABLE connectors ADD COLUMN bundle_id TEXT')
  }
  backfillSkillCatalog(raw)
}

/**
 * One-time (idempotent) catalog for skills installed before the table existed.
 * Duplicate tool names inside a user get numeric suffixes, same as a fresh install.
 */
export function backfillSkillCatalog(raw: DatabaseSync): void {
  const rows = raw
    .prepare("SELECT id, user_id, tools_json FROM connectors WHERE kind = 'skill' AND source != 'builtin' ORDER BY created_at, id")
    .all() as unknown as { id: string; user_id: string; tools_json: string }[]
  const catalog = new SkillCatalog(raw)
  for (const row of rows) {
    let tools: SkillToolLike[]
    try {
      tools = JSON.parse(row.tools_json) as SkillToolLike[]
    } catch {
      continue
    }
    for (const tool of tools) {
      if (typeof tool?.name !== 'string' || typeof tool.description !== 'string') continue
      const exists = raw.prepare('SELECT 1 FROM skill_catalog WHERE connector_id = ? AND tool_name = ?').get(row.id, tool.name)
      if (exists) continue
      catalog.install(row.id, row.user_id, [tool])
    }
  }
}
