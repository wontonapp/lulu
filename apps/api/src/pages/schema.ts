import type { DatabaseSync } from 'node:sqlite'

import type { PageManifest } from './manifest.js'

/**
 * A39b owns `pages`, `page_versions` and `page_shares`; A39c owns the KV and
 * grants tables. `CREATE IF NOT EXISTS` is the same in both branches so either
 * migration may run first and the merge keeps one definition.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS page_kv (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('shared', 'mine')),
  user_id TEXT NOT NULL DEFAULT '',
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, scope, user_id, key)
);

CREATE TABLE IF NOT EXISTS page_grants (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  capability TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, user_id, capability)
);
`

export function ensurePageSchema(db: DatabaseSync): void {
  db.exec(SCHEMA)
}

export interface PageRow {
  id: string
  owner_id: string
  task_id: string | null
  title: string
  current_version: number
  created_at: number
  updated_at: number
  deleted_at: number | null
}

export const EMPTY_MANIFEST: PageManifest = { title: '网页', capabilities: {} }

/** The version on display is the authority: editing the manifest asks again. */
export function manifestForPage(db: DatabaseSync, pageId: string): PageManifest {
  const row = db
    .prepare(
      `SELECT v.manifest_json AS manifest FROM pages p
       JOIN page_versions v ON v.page_id = p.id AND v.version = p.current_version
       WHERE p.id = ? AND p.deleted_at IS NULL`,
    )
    .get(pageId) as { manifest: string | null } | undefined
  if (!row?.manifest) return EMPTY_MANIFEST
  try {
    return JSON.parse(row.manifest) as PageManifest
  } catch {
    return EMPTY_MANIFEST
  }
}

export function livePage(db: DatabaseSync, pageId: string): PageRow | null {
  const row = db.prepare('SELECT * FROM pages WHERE id = ? AND deleted_at IS NULL').get(pageId) as PageRow | undefined
  return row ?? null
}

/** What the viewer's browser may be allowed to connect to. */
export function grantedNetworkOrigins(db: DatabaseSync, pageId: string, userId: string, manifest = manifestForPage(db, pageId)): string[] {
  if (!manifest.capabilities.network) return []
  const row = db.prepare('SELECT 1 FROM page_grants WHERE page_id = ? AND user_id = ? AND capability = ?').get(pageId, userId, 'network')
  return row ? manifest.capabilities.network.origins : []
}

/** Capabilities as booleans for the shell; origins stay server-side until granted. */
export function declaredCapabilities(manifest: PageManifest): { storage: boolean; model: boolean; network: boolean; networkOrigins: string[] } {
  return {
    storage: Boolean(manifest.capabilities.storage),
    model: Boolean(manifest.capabilities.model),
    network: Boolean(manifest.capabilities.network),
    networkOrigins: manifest.capabilities.network?.origins ?? [],
  }
}
