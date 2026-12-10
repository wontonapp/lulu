import type { DatabaseSync } from 'node:sqlite'

import type { PageManifest } from './manifest.js'

/**
 * `pages`, `page_versions` and `page_shares` live in `db.ts`; the page store's
 * own tables do too. This file keeps the manifest access and capability views.
 */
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

export const EMPTY_MANIFEST: PageManifest = { capabilities: {} }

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

export interface PageCapabilities {
  db: boolean
  user: boolean
  userScopes: ('profile' | 'email')[]
  sample: boolean
  artifact: boolean
  artifactPublish: boolean
  assets: boolean
  assetsUpload: 'interact' | 'admin'
  downloads: boolean
  permissions: boolean
  comments: boolean
  network: boolean
  networkOrigins: string[]
}

/** Capabilities as booleans for the shell; origins stay server-side until granted. */
export function declaredCapabilities(manifest: PageManifest): PageCapabilities {
  const caps = manifest.capabilities
  return {
    db: Boolean(caps.db),
    user: Boolean(caps.user),
    userScopes: Array.isArray(caps.user?.scopes) ? (caps.user.scopes as ('profile' | 'email')[]) : [],
    sample: Boolean(caps.sample),
    artifact: Boolean(caps.artifact),
    artifactPublish: Boolean(caps.artifact) && caps.artifact?.publish !== false,
    assets: Boolean(caps.assets),
    assetsUpload: caps.assets?.upload === 'interact' ? 'interact' : 'admin',
    downloads: Boolean(caps.downloads),
    permissions: Boolean(caps.permissions),
    comments: Boolean(caps.comments),
    network: Boolean(caps.network),
    networkOrigins: caps.network?.origins ?? [],
  }
}
