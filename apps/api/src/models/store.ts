import { randomUUID } from 'node:crypto'

import type { DatabaseSync } from 'node:sqlite'

import { ConnectorCrypto, hintOf } from '../connectors/crypto.js'
import { parseAllowNets } from './guard.js'
import type { ProviderRow, ProviderView } from './types.js'

interface SecretRow {
  iv: string
  tag: string
  ciphertext: string
  hint: string
}

/** BYOK storage: providers, their keys (same crypto as connectors) and the pick. */
export class ModelStore {
  readonly #db: DatabaseSync
  readonly #crypto: ConnectorCrypto

  constructor(db: DatabaseSync, crypto: ConnectorCrypto) {
    this.#db = db
    this.#crypto = crypto
  }

  list(userId: string): ProviderView[] {
    const rows = this.#db.prepare('SELECT * FROM model_providers WHERE user_id = ? ORDER BY created_at').all(userId) as unknown as ProviderRow[]
    return rows.map((row) => this.#view(row))
  }

  #view(row: ProviderRow): ProviderView {
    const secret = this.#db.prepare('SELECT hint FROM model_provider_keys WHERE provider_id = ?').get(row.id) as { hint: string } | undefined
    return { id: row.id, name: row.name, baseUrl: row.base_url, hint: secret?.hint ?? '', createdAt: row.created_at, models: this.models(row.user_id, row.id) }
  }

  models(userId: string, providerId: string): { model: string; contextWindow: number; maxOutput: number }[] {
    return (this.#db.prepare('SELECT model, context_window, max_output FROM model_limits WHERE user_id = ? AND provider_id = ? ORDER BY model').all(userId, providerId) as unknown as { model: string; context_window: number; max_output: number }[])
      .map((row) => ({ model: row.model, contextWindow: row.context_window, maxOutput: row.max_output }))
  }

  setLimits(userId: string, providerId: string, model: string, limits: { contextWindow?: number; maxOutput?: number }): void {
    const current = this.limits(userId, providerId, model)
    const contextWindow = limits.contextWindow ?? current?.context_window ?? 32_768
    const maxOutput = limits.maxOutput ?? current?.max_output ?? 4_096
    this.#db.prepare('INSERT INTO model_limits (user_id, provider_id, model, context_window, max_output, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, provider_id, model) DO UPDATE SET context_window = excluded.context_window, max_output = excluded.max_output, updated_at = excluded.updated_at').run(userId, providerId, model, contextWindow, maxOutput, Date.now())
  }

  limits(userId: string, providerId: string, model: string): { context_window: number; max_output: number } | undefined {
    return this.#db.prepare('SELECT context_window, max_output FROM model_limits WHERE user_id = ? AND provider_id = ? AND model = ?').get(userId, providerId, model) as never
  }

  raw(userId: string, id: string): ProviderRow | undefined {
    return this.#db.prepare('SELECT * FROM model_providers WHERE id = ? AND user_id = ?').get(id, userId) as ProviderRow | undefined
  }

  view(userId: string, id: string): ProviderView | undefined {
    const row = this.raw(userId, id)
    return row ? this.#view(row) : undefined
  }

  create(userId: string, name: string, baseUrl: string, key: string): ProviderView {
    const id = randomUUID()
    const now = Date.now()
    this.#db.prepare('INSERT INTO model_providers (id, user_id, name, base_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, userId, name, baseUrl, now, now)
    this.setKey(id, key)
    return this.view(userId, id) as ProviderView
  }

  setKey(id: string, key: string): void {
    const secret = this.#crypto.seal(key, key)
    this.#db
      .prepare(
        `INSERT INTO model_provider_keys (provider_id, iv, tag, ciphertext, hint, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider_id) DO UPDATE SET iv = excluded.iv, tag = excluded.tag, ciphertext = excluded.ciphertext,
           hint = excluded.hint, updated_at = excluded.updated_at`,
      )
      .run(id, secret.iv, secret.tag, secret.ciphertext, hintOf(key), Date.now())
  }

  key(id: string): string {
    const row = this.#db.prepare('SELECT * FROM model_provider_keys WHERE provider_id = ?').get(id) as SecretRow | undefined
    if (!row) return ''
    return this.#crypto.open(row)
  }

  remove(userId: string, id: string): boolean {
    const result = this.#db.prepare('DELETE FROM model_providers WHERE id = ? AND user_id = ?').run(id, userId)
    this.#db.prepare('DELETE FROM model_provider_keys WHERE provider_id = ?').run(id)
    return result.changes > 0
  }

  choice(userId: string): { providerId: string; model: string } | null {
    const row = this.#db.prepare('SELECT provider_id, model FROM user_model WHERE user_id = ?').get(userId) as
      | { provider_id: string | null; model: string | null }
      | undefined
    if (!row?.provider_id || !row.model) return null
    return { providerId: row.provider_id, model: row.model }
  }

  choose(userId: string, providerId: string, model: string): void {
    this.#db
      .prepare(
        `INSERT INTO user_model (user_id, provider_id, model, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET provider_id = excluded.provider_id, model = excluded.model, updated_at = excluded.updated_at`,
      )
      .run(userId, providerId, model, Date.now())
  }

  choosePlatform(userId: string): void {
    this.#db.prepare('DELETE FROM user_model WHERE user_id = ?').run(userId)
  }

  allowNets(): string[] {
    const row = this.#db.prepare("SELECT value FROM meta WHERE key = 'model_allow_nets'").get() as { value: string } | undefined
    return (row?.value ?? '').split(/[\s,]+/).filter((item) => item !== '')
  }

  setAllowNets(raw: string): { nets: string[]; bad: string[] } {
    const { bad } = parseAllowNets(raw)
    const kept = raw.split(/[\s,]+/).filter((item) => item !== '' && !bad.includes(item))
    this.#db
      .prepare("INSERT INTO meta (key, value) VALUES ('model_allow_nets', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(kept.join('\n'))
    return { nets: kept, bad }
  }
}
