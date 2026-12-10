import { randomInt } from 'node:crypto'

import type { Db } from '../db.js'
import { ChannelError, type BindingRow, type ChannelName, type CodeRow } from './types.js'

export const CODE_TTL_MS = 10 * 60_000
const CODE_LENGTH = 6
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const ATTEMPTS = 8
const FAILURE_WINDOW_MS = 10 * 60_000
const MAX_FAILURES = 5
const LOCK_MS = 10 * 60_000

function generate(): string {
  let code = ''
  for (let index = 0; index < CODE_LENGTH; index += 1) code += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)]
  return code
}

export function normalizeCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export type BindResult = { status: 'bound'; userId: string } | { status: 'taken' } | { status: 'invalid' } | { status: 'locked' }

interface AttemptRow {
  failures: number
  window_started_at: number
  locked_until: number | null
}

export class ChannelBindings {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  binding(channel: ChannelName, appKey: string, externalUserId: string): BindingRow | undefined {
    return this.#db.raw
      .prepare('SELECT * FROM channel_bindings WHERE channel = ? AND app_key = ? AND external_user_id = ?')
      .get(channel, appKey, externalUserId) as unknown as BindingRow | undefined
  }

  byUser(userId: string, channel: ChannelName): BindingRow | undefined {
    return this.#db.raw.prepare('SELECT * FROM channel_bindings WHERE user_id = ? AND channel = ?').get(userId, channel) as unknown as BindingRow | undefined
  }

  /** A reload must not leave the previous code alive. */
  issue(userId: string, channel: ChannelName): CodeRow {
    const now = Date.now()
    this.#db.raw.prepare("DELETE FROM channel_codes WHERE expires_at <= ? OR (used_at IS NOT NULL AND used_at <= ?)").run(now, now - 86_400_000)
    this.#db.raw.prepare('DELETE FROM channel_codes WHERE user_id = ? AND channel = ? AND used_at IS NULL').run(userId, channel)
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const code = generate()
      const expires = now + CODE_TTL_MS
      if (this.#db.raw.prepare('INSERT OR IGNORE INTO channel_codes (code, user_id, channel, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, NULL)').run(code, userId, channel, now, expires).changes === 1) {
        return { code, user_id: userId, channel, created_at: now, expires_at: expires, used_at: null }
      }
    }
    throw new ChannelError('upstream', '绑定码生成不了，再试一次')
  }

  liveCode(userId: string, channel: ChannelName): CodeRow | undefined {
    return this.#db.raw
      .prepare('SELECT * FROM channel_codes WHERE user_id = ? AND channel = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1')
      .get(userId, channel, Date.now()) as unknown as CodeRow | undefined
  }

  locked(channel: ChannelName, externalUserId: string, now = Date.now()): boolean {
    const row = this.#db.raw.prepare('SELECT locked_until FROM channel_attempts WHERE channel = ? AND external_user_id = ?').get(channel, externalUserId) as { locked_until: number | null } | undefined
    return row?.locked_until != null && row.locked_until > now
  }

  #failed(channel: ChannelName, externalUserId: string): void {
    const now = Date.now()
    const row = this.#db.raw.prepare('SELECT * FROM channel_attempts WHERE channel = ? AND external_user_id = ?').get(channel, externalUserId) as unknown as AttemptRow | undefined
    const stale = row === undefined || now - row.window_started_at > FAILURE_WINDOW_MS
    const failures = stale ? 1 : row.failures + 1
    const lockedUntil = failures >= MAX_FAILURES ? now + LOCK_MS : null
    this.#db.raw
      .prepare('INSERT INTO channel_attempts (channel, external_user_id, failures, window_started_at, locked_until) VALUES (?, ?, ?, ?, ?) ON CONFLICT(channel, external_user_id) DO UPDATE SET failures = excluded.failures, window_started_at = excluded.window_started_at, locked_until = excluded.locked_until')
      .run(channel, externalUserId, failures, stale ? now : row.window_started_at, lockedUntil)
  }

  /**
   * Consumes a code and writes the binding in one transaction. A wrong code
   * counts toward the sender's lock; `taken` leaves the code usable.
   */
  bind(channel: ChannelName, appKey: string, externalUserId: string, chatId: string, rawCode: string): BindResult {
    const now = Date.now()
    if (this.locked(channel, externalUserId, now)) return { status: 'locked' }
    const raw = this.#db.raw
    raw.exec('BEGIN IMMEDIATE')
    try {
      const code = normalizeCode(rawCode)
      const row = raw.prepare('SELECT * FROM channel_codes WHERE code = ? AND channel = ? AND used_at IS NULL AND expires_at > ?').get(code, channel, now) as unknown as CodeRow | undefined
      if (!row) {
        this.#failed(channel, externalUserId)
        const lock = this.locked(channel, externalUserId)
        raw.exec('COMMIT')
        return { status: lock ? 'locked' : 'invalid' }
      }
      const account = this.binding(channel, appKey, externalUserId)
      const owner = this.byUser(row.user_id, channel)
      if (account && account.user_id !== row.user_id) {
        raw.exec('COMMIT')
        return { status: 'taken' }
      }
      // A new app key means the old app can no longer receive; the same owner
      // keeping the same account replaces the row instead of forcing an unbind.
      const rotate = owner !== undefined && owner.user_id === row.user_id && owner.app_key !== appKey
      if (owner && !rotate) {
        raw.exec('COMMIT')
        return { status: 'taken' }
      }
      raw.prepare('UPDATE channel_codes SET used_at = ? WHERE code = ? AND used_at IS NULL').run(now, code)
      if (rotate) raw.prepare('DELETE FROM channel_bindings WHERE channel = ? AND user_id = ?').run(channel, row.user_id)
      raw.prepare('INSERT INTO channel_bindings (channel, app_key, external_user_id, dm_chat_id, user_id, bound_at) VALUES (?, ?, ?, ?, ?, ?)').run(channel, appKey, externalUserId, chatId, row.user_id, now)
      raw.prepare('DELETE FROM channel_attempts WHERE channel = ? AND external_user_id = ?').run(channel, externalUserId)
      raw.exec('COMMIT')
      return { status: 'bound', userId: row.user_id }
    } catch (error) {
      try {
        raw.exec('ROLLBACK')
      } catch {
        // The transaction may already be closed by the failed COMMIT.
      }
      throw error
    }
  }

  unbind(userId: string, channel: ChannelName): boolean {
    const result = this.#db.raw.prepare('DELETE FROM channel_bindings WHERE user_id = ? AND channel = ?').run(userId, channel)
    this.#db.raw.prepare('DELETE FROM channel_codes WHERE user_id = ? AND channel = ? AND used_at IS NULL').run(userId, channel)
    return result.changes === 1
  }

  /** True only for the first delivery of a platform id. */
  claim(channel: ChannelName, messageId: string): boolean {
    return this.#db.raw.prepare('INSERT OR IGNORE INTO channel_seen (channel, message_id, at) VALUES (?, ?, ?)').run(channel, messageId, Date.now()).changes === 1
  }
}
