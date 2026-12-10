import type { DatabaseSync } from 'node:sqlite'

import type { ConnectorCrypto } from '../connectors/crypto.js'

interface KeyRow {
  key_iv: string
  key_tag: string
  key_ciphertext: string
  key_hint: string
  provider_id: string | null
  model: string | null
  vision: number | null
  vision_model: string | null
}

/** The user's gateway key and pick; provider keys live in Magpie. */
export class ModelStore {
  readonly #db: DatabaseSync
  readonly #crypto: ConnectorCrypto

  constructor(db: DatabaseSync, crypto: ConnectorCrypto) {
    this.#db = db
    this.#crypto = crypto
  }

  #row(userId: string): KeyRow | undefined {
    return this.#db.prepare('SELECT * FROM user_magpie WHERE user_id = ?').get(userId) as KeyRow | undefined
  }

  /** The gateway key, or null when the user has none yet. */
  key(userId: string): string | null {
    const row = this.#row(userId)
    if (!row) return null
    return this.#crypto.open({ iv: row.key_iv, tag: row.key_tag, ciphertext: row.key_ciphertext })
  }

  hint(userId: string): string {
    return this.#row(userId)?.key_hint ?? ''
  }

  setKey(userId: string, secret: string): void {
    const sealed = this.#crypto.seal(secret, secret)
    this.#db
      .prepare(
        `INSERT INTO user_magpie (user_id, key_iv, key_tag, key_ciphertext, key_hint, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET key_iv = excluded.key_iv, key_tag = excluded.key_tag, key_ciphertext = excluded.key_ciphertext, key_hint = excluded.key_hint, updated_at = excluded.updated_at`,
      )
      .run(userId, sealed.iv, sealed.tag, sealed.ciphertext, sealed.hint, Date.now())
  }

  choice(userId: string): { providerId: string; model: string } | null {
    const row = this.#row(userId)
    return row?.provider_id && row.model ? { providerId: row.provider_id, model: row.model } : null
  }

  choose(userId: string, providerId: string, model: string): void {
    this.#db.prepare('UPDATE user_magpie SET provider_id = ?, model = ?, vision = NULL, vision_model = NULL, updated_at = ? WHERE user_id = ?').run(providerId, model, Date.now(), userId)
  }

  /** Stored vision answer for the currently picked model. */
  vision(userId: string, model: string): boolean | undefined {
    const row = this.#row(userId)
    if (!row || row.vision === null || row.vision_model !== model) return undefined
    return row.vision === 1
  }

  setVision(userId: string, model: string, value: boolean): void {
    this.#db.prepare('UPDATE user_magpie SET vision = ?, vision_model = ? WHERE user_id = ?').run(value ? 1 : 0, model, userId)
  }

  clearChoice(userId: string): void {
    this.#db.prepare('UPDATE user_magpie SET provider_id = NULL, model = NULL, vision = NULL, vision_model = NULL, updated_at = ? WHERE user_id = ?').run(Date.now(), userId)
  }

  limits(userId: string, providerId: string, model: string): { context_window: number; max_output: number } | undefined {
    return this.#db.prepare('SELECT context_window, max_output FROM model_limits WHERE user_id = ? AND provider_id = ? AND model = ?').get(userId, providerId, model) as never
  }

  setLimits(userId: string, providerId: string, model: string, limits: { contextWindow?: number; maxOutput?: number }): void {
    const current = this.limits(userId, providerId, model)
    this.#db
      .prepare(
        `INSERT INTO model_limits (user_id, provider_id, model, context_window, max_output, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, provider_id, model) DO UPDATE SET context_window = excluded.context_window, max_output = excluded.max_output, updated_at = excluded.updated_at`,
      )
      .run(userId, providerId, model, limits.contextWindow ?? current?.context_window ?? 32_768, limits.maxOutput ?? current?.max_output ?? 4_096, Date.now())
  }

  purge(userId: string): void {
    this.#db.prepare('DELETE FROM user_magpie WHERE user_id = ?').run(userId)
    this.#db.prepare('DELETE FROM model_limits WHERE user_id = ?').run(userId)
  }
}
