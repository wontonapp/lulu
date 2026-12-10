import { createHash, randomUUID } from 'node:crypto'

import type { DatabaseSync } from 'node:sqlite'

import type { ConnectorCrypto } from './crypto.js'
import type { ConnectorTool } from '@cellar/shared'
import { HELP_TOOLS } from './builtin.js'
import type {
  ConnectorErrorCategory,
  ConnectorKind,
  ConnectorSecret,
  ConnectorSource,
  ConnectorStatus,
  ConnectorView,
} from './types.js'

interface SecretRow {
  connector_id: string
  iv: string
  tag: string
  ciphertext: string
  hint: string
  updated_at: number
}

export interface NewConnector {
  id?: string
  userId: string
  kind: ConnectorKind
  source: ConnectorSource
  catalogId: string | null
  name: string
  ref: string
  version: string | null
  contentHash: string | null
  license?: string
  domains: string[]
  env: Record<string, string>
  headers: Record<string, string>
  args?: string[]
  secretKeys?: string[]
  tools: ConnectorTool[]
  bundleId?: string | null
}

/** Canonical JSON so the hash only moves when the contract does. */
export function toolsHash(tools: ConnectorTool[]): string {
  const canonical = tools
    .map((tool) => [tool.name, tool.description, tool.title ?? ''])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

function parse<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

export class ConnectorStore {
  readonly #db: DatabaseSync
  readonly #crypto: ConnectorCrypto

  constructor(db: DatabaseSync, crypto: ConnectorCrypto) {
    this.#db = db
    this.#crypto = crypto
  }

  /** The index cache shares this database. */
  get db(): DatabaseSync {
    return this.#db
  }

  get crypto(): ConnectorCrypto {
    return this.#crypto
  }

  list(userId: string): ConnectorView[] {
    const rows = this.#db
      .prepare('SELECT * FROM connectors WHERE user_id = ? ORDER BY created_at DESC')
      .all(userId) as unknown as Record<string, string | number | null>[]
    return rows.map((row) => this.#view(row))
  }

  view(userId: string, id: string): ConnectorView | undefined {
    const row = this.#row(userId, id)
    return row ? this.#view(row as unknown as Record<string, string | number | null>) : undefined
  }

  #view(row: Record<string, string | number | null>): ConnectorView {
    const secret = this.#db.prepare('SELECT hint FROM connector_secrets WHERE connector_id = ?').get(String(row.id)) as
      | { hint: string }
      | undefined
    return {
      id: String(row.id),
      kind: row.kind as ConnectorKind,
      source: row.source as ConnectorSource,
      catalogId: (row.catalog_id as string | null) ?? null,
      name: String(row.name),
      ref: String(row.ref),
      version: (row.version as string | null) ?? null,
      license: String(row.license ?? ''),
      domains: parse(String(row.declared_domains), []),
      tools: parse(String(row.tools_json), []),
      enabled: row.enabled === 1,
      status: row.status as ConnectorStatus,
      error: row.error_category
        ? { category: row.error_category as ConnectorErrorCategory, message: String(row.error_message ?? '') }
        : null,
      hint: secret?.hint ?? '',
      lastTestAt: (row.last_test_at as number | null) ?? null,
      createdAt: Number(row.created_at),
    }
  }

  #row(userId: string, id: string): Record<string, unknown> | undefined {
    return this.#db.prepare('SELECT * FROM connectors WHERE id = ? AND user_id = ?').get(id, userId) as
      | Record<string, unknown>
      | undefined
  }

  get(userId: string, id: string): ConnectorView | undefined {
    return this.view(userId, id)
  }

  /** Internal read for the runtime; other users' rows come back undefined. */
  raw(userId: string, id: string): Record<string, unknown> | undefined {
    return this.#row(userId, id)
  }

  create(input: NewConnector, secret: ConnectorSecret, hint = hintFor(secret)): ConnectorView {
    const id = input.id ?? randomUUID()
    const now = Date.now()
    this.#db
      .prepare(
        `INSERT INTO connectors
          (id, user_id, kind, source, catalog_id, name, ref, version, content_hash, license, declared_domains,
           env_json, headers_json, args_json, secret_keys_json, tools_json, tools_hash, status, bundle_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run(
        id,
        input.userId,
        input.kind,
        input.source,
        input.catalogId,
        input.name,
        input.ref,
        input.version,
        input.contentHash,
        input.license ?? '',
        JSON.stringify(input.domains),
        JSON.stringify(input.env),
        JSON.stringify(input.headers),
        JSON.stringify(input.args ?? []),
        JSON.stringify(input.secretKeys ?? []),
        JSON.stringify(input.tools),
        toolsHash(input.tools),
        input.bundleId ?? null,
        now,
        now,
      )
    this.setSecret(id, secret, hint)
    return this.view(input.userId, id) as ConnectorView
  }

  setSecret(id: string, secret: ConnectorSecret, hint = hintFor(secret)): void {
    const sealed = this.#crypto.seal(JSON.stringify(secret), hint)
    this.#db
      .prepare(
        `INSERT INTO connector_secrets (connector_id, iv, tag, ciphertext, hint, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(connector_id) DO UPDATE SET iv = excluded.iv, tag = excluded.tag,
           ciphertext = excluded.ciphertext, hint = excluded.hint, updated_at = excluded.updated_at`,
      )
      .run(id, sealed.iv, sealed.tag, sealed.ciphertext, sealed.hint, Date.now())
  }

  secret(id: string): ConnectorSecret {
    const row = this.#db.prepare('SELECT * FROM connector_secrets WHERE connector_id = ?').get(id) as
      | SecretRow
      | undefined
    if (!row) return { values: {} }
    try {
      return JSON.parse(this.#crypto.open(row)) as ConnectorSecret
    } catch {
      throw new Error('connector secret cannot be decrypted; replace the token')
    }
  }

  remove(userId: string, id: string): boolean {
    const result = this.#db.prepare('DELETE FROM connectors WHERE id = ? AND user_id = ?').run(id, userId)
    return result.changes > 0
  }

  updateContract(
    id: string,
    input: { license?: string; domains: string[]; env: Record<string, string>; headers: Record<string, string>; args?: string[]; secretKeys?: string[]; tools: ConnectorTool[]; version?: string | null },
  ): void {
    this.#db
      .prepare(
        `UPDATE connectors SET license = COALESCE(?, license), declared_domains = ?, env_json = ?, headers_json = ?, args_json = ?, secret_keys_json = ?, tools_json = ?,
           tools_hash = ?, version = COALESCE(?, version), status = 'active', error_category = NULL,
           error_message = NULL, updated_at = ? WHERE id = ?`,
      )
      .run(
        input.license ?? null,
        JSON.stringify(input.domains),
        JSON.stringify(input.env),
        JSON.stringify(input.headers),
        JSON.stringify(input.args ?? []),
        JSON.stringify(input.secretKeys ?? []),
        JSON.stringify(input.tools),
        toolsHash(input.tools),
        input.version ?? null,
        Date.now(),
        id,
      )
  }

  setStatus(id: string, status: ConnectorStatus, error?: { category: string; message: string }): void {
    this.#db
      .prepare('UPDATE connectors SET status = ?, error_category = ?, error_message = ?, updated_at = ? WHERE id = ?')
      .run(status, error?.category ?? null, error?.message ?? null, Date.now(), id)
  }

  setEnabled(id: string, enabled: boolean): void {
    this.#db.prepare('UPDATE connectors SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled ? 1 : 0, Date.now(), id)
  }

  setTested(id: string): void {
    this.#db.prepare('UPDATE connectors SET last_test_at = ?, updated_at = ? WHERE id = ?').run(Date.now(), Date.now(), id)
  }

  setDomains(id: string, domains: string[]): void {
    this.#db.prepare('UPDATE connectors SET declared_domains = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(domains), Date.now(), id)
  }

  /** The user's live connectors, in install order; disabled and disconnected stay out. */
  forUser(userId: string): ConnectorView[] {
    const rows = this.#db
      .prepare("SELECT * FROM connectors WHERE user_id = ? AND kind != 'skill' AND status != 'disconnected' AND enabled = 1 AND source != 'builtin' ORDER BY created_at, id")
      .all(userId) as unknown as Record<string, string | number | null>[]
    return rows.map((row) => this.#view(row))
  }

  /**
   * The builtin help skill is one row per user, created on first look or first
   * turn. Its id is deterministic so it can never be installed twice.
   */
  ensureBuiltin(userId: string): void {
    this.#db
      .prepare(
        `INSERT INTO connectors
           (id, user_id, kind, source, catalog_id, name, ref, version, declared_domains, env_json, headers_json, tools_json, tools_hash, status, created_at, updated_at)
        VALUES (?, ?, 'skill', 'builtin', 'zings-help', '怎么用噜噜', 'builtin:zings-help', '1', '[]', '{}', '{}', ?, ?, 'active', ?, ?)
         ON CONFLICT(id) DO UPDATE SET tools_json = excluded.tools_json, tools_hash = excluded.tools_hash,
           name = excluded.name, version = excluded.version, updated_at = excluded.updated_at`,
      )
      .run(`builtin-zings-help:${userId}`, userId, JSON.stringify(HELP_TOOLS), toolsHash(HELP_TOOLS), Date.now(), Date.now())
  }
}

export function hintFor(secret: ConnectorSecret): string {
  const first = Object.values(secret.values).find((value) => value.trim() !== '')
  if (!first) return ''
  return first.trim().length <= 4 ? '••••' : `••••${first.trim().slice(-4)}`
}
