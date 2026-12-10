import { randomUUID } from 'node:crypto'

import type { Db } from '../db.js'

export type DeliveryChannel = string
export type DeliveryStatus = 'queued' | 'sending' | 'sent' | 'failed'

export type DeliveryPayload =
  | { kind: 'text'; text: string }
  | { kind: 'image' | 'file'; path: string; name: string }

export interface DeliveryRow {
  id: string
  user_id: string
  task_id: string | null
  round_id: string | null
  message_id: string | null
  group_key: string
  channel: DeliveryChannel
  target: string
  payload: DeliveryPayload
  idempotency_key: string
  client_id: string
  chunk_index: number
  chunk_count: number
  status: DeliveryStatus
  recovered: number
  attempts: number
  error_category: string | null
  error_code: string | null
  error_message: string | null
  next_retry_at: number | null
  server_message_id: string | null
  created_at: number
  updated_at: number
}

export interface EnqueueInput {
  id?: string
  userId: string
  taskId: string | null
  roundId: string | null
  messageId?: string | null
  groupKey: string
  channel: DeliveryChannel
  target: string
  payload: DeliveryPayload
  chunkIndex?: number
  chunkCount?: number
  notBefore?: number
}

export type RoundDelivery = { status: DeliveryStatus; sent: number; total: number; channel: DeliveryChannel; category?: string; code?: string; attempts: number; lastAttemptAt: number }

/** A row stuck past this is reclaimed as restart-unknown; must exceed the 108 s worst-case media send. */
export const LEASE_MS = 120_000

export class OutboundStore {
  readonly #db: Db
  readonly #watchers = new Map<string, Set<(row: DeliveryRow) => void>>()

  constructor(db: Db) {
    this.#db = db
  }

  /** Inserts one delivery; the same key on the same target is a no-op. */
  enqueue(input: EnqueueInput): DeliveryRow {
    const now = Date.now()
    const kind = input.payload.kind === 'text' ? 'text' : 'm'
    const idempotencyKey = kind === 'text' ? `${input.groupKey}:${input.chunkIndex ?? 0}` : input.groupKey
    const id = input.id ?? randomUUID()
    this.#db.raw
      .prepare(
        `INSERT OR IGNORE INTO outbound_deliveries
          (id, user_id, task_id, round_id, message_id, group_key, channel, target, payload, idempotency_key,
           client_id, chunk_index, chunk_count, status, created_at, updated_at, next_retry_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
      )
      .run(id, input.userId, input.taskId, input.roundId, input.messageId ?? null, input.groupKey, input.channel, input.target,
        JSON.stringify(input.payload), idempotencyKey, randomUUID(), input.chunkIndex ?? 0, input.chunkCount ?? 1, now, now, input.notBefore ?? null)
    const row = this.#db.raw
      .prepare('SELECT * FROM outbound_deliveries WHERE channel = ? AND user_id = ? AND target = ? AND idempotency_key = ?')
      .get(input.channel, input.userId, input.target, idempotencyKey) as unknown as DeliveryRow
    return this.#parse(row)
  }

  /** Oldest due row whose target has no in-flight send and whose group is in order. */
  claim(now: number): DeliveryRow | undefined {
    const row = this.#db.raw
      .prepare(
        `UPDATE outbound_deliveries SET status = 'sending', attempts = attempts + 1, updated_at = ?
         WHERE id = (
           SELECT d.id FROM outbound_deliveries d
           WHERE d.status = 'queued' AND (d.next_retry_at IS NULL OR d.next_retry_at <= ?)
             AND NOT EXISTS (SELECT 1 FROM outbound_deliveries s
               WHERE s.channel = d.channel AND s.user_id = d.user_id AND s.target = d.target AND s.status = 'sending')
             AND NOT EXISTS (SELECT 1 FROM outbound_deliveries p
               WHERE p.channel = d.channel AND p.user_id = d.user_id AND p.target = d.target AND p.group_key = d.group_key AND p.chunk_index < d.chunk_index AND p.status <> 'sent')
           ORDER BY d.created_at, d.chunk_index LIMIT 1
         )
         RETURNING *`,
      )
      .get(now, now) as unknown as DeliveryRow | undefined
    return row ? this.#parse(row) : undefined
  }

  markSent(id: string, serverMessageId?: string): void {
    this.#db.raw
      .prepare("UPDATE outbound_deliveries SET status = 'sent', server_message_id = ?, error_category = NULL, error_code = NULL, error_message = NULL, updated_at = ? WHERE id = ? AND status IN ('sending', 'queued')")
      .run(serverMessageId ?? null, Date.now(), id)
    this.#emit(id)
  }

  /** Calls back whenever the row changes state; used to wait for the first result. */
  watch(id: string, listener: (row: DeliveryRow) => void): () => void {
    const set = this.#watchers.get(id) ?? new Set()
    set.add(listener)
    this.#watchers.set(id, set)
    return () => {
      set.delete(listener)
      if (set.size === 0) this.#watchers.delete(id)
    }
  }

  get watcherCount(): number {
    let total = 0
    for (const set of this.#watchers.values()) total += set.size
    return total
  }

  #emit(id: string): void {
    const set = this.#watchers.get(id)
    if (!set) return
    const row = this.get(id)
    if (!row) return
    for (const listener of [...set]) listener(row)
  }

  markQueued(id: string, attempts: number, nextRetryAt: number, category: string, message: string, code?: string): void {
    this.#db.raw
      .prepare("UPDATE outbound_deliveries SET status = 'queued', attempts = ?, next_retry_at = ?, error_category = ?, error_message = ?, error_code = ?, updated_at = ? WHERE id = ? AND status IN ('sending', 'queued')")
      .run(attempts, nextRetryAt, category, message, code ?? null, Date.now(), id)
    this.#emit(id)
  }

  markFailed(id: string, category: string, message: string, code?: string): void {
    this.#db.raw
      .prepare("UPDATE outbound_deliveries SET status = 'failed', error_category = ?, error_message = ?, error_code = ?, updated_at = ? WHERE id = ? AND status IN ('sending', 'queued')")
      .run(category, message, code ?? null, Date.now(), id)
    this.#emit(id)
  }

  /** A permanently failed chunk cascades to later chunks of the same group. */
  failGroupAfter(row: DeliveryRow, category: string, message: string, code?: string): void {
    this.markFailed(row.id, category, message, code)
    this.#cascade(row, category, '前一段没发出去', code)
  }

  #cascade(row: DeliveryRow, category: string, message: string, code?: string): void {
    const affected = this.#db.raw
      .prepare("UPDATE outbound_deliveries SET status = 'failed', error_category = ?, error_message = ?, error_code = ?, updated_at = ? WHERE channel = ? AND user_id = ? AND target = ? AND group_key = ? AND chunk_index > ? AND status <> 'sent' RETURNING id")
      .all(category, message, code ?? null, Date.now(), row.channel, row.user_id, row.target, row.group_key, row.chunk_index) as unknown as { id: string }[]
    for (const one of affected) this.#emit(one.id)
  }

  /** Runtime lease: a send stuck past the deadline is treated like a crash. */
  reclaimStale(cutoff: number, now: number): DeliveryRow[] {
    const failed = this.#db.raw
      .prepare("SELECT * FROM outbound_deliveries WHERE status = 'sending' AND updated_at < ?")
      .all(cutoff) as unknown as DeliveryRow[]
    for (const row of failed) {
      this.markFailed(row.id, 'restart_unknown', '发送超时，未自动重发')
      this.#cascade(row, 'restart_unknown', '前一段没发出去')
    }
    return failed.map((row) => ({ ...row, status: 'failed' as const }))
  }

  /** Worker restart: every in-flight row belonged to a dead process. */
  recoverSending(now: number): void {
    const failed = this.#db.raw
      .prepare("SELECT * FROM outbound_deliveries WHERE status = 'sending' AND (channel <> 'wechat' OR recovered = 1)")
      .all() as unknown as DeliveryRow[]
    for (const row of failed) {
      this.markFailed(row.id, 'restart_unknown', '重启时状态未知，未自动重发')
      this.#cascade(row, 'restart_unknown', '前一段没发出去')
    }
    this.#db.raw
      .prepare("UPDATE outbound_deliveries SET status = 'queued', recovered = 1, next_retry_at = ?, updated_at = ? WHERE status = 'sending' AND channel = 'wechat' AND recovered = 0")
      .run(now, now)
  }

  /** Earliest future retry, so the timer can sleep until then. */
  nextDue(): number | null {
    const row = this.#db.raw
      .prepare(
        `SELECT MIN(COALESCE(d.next_retry_at, 0)) AS at FROM outbound_deliveries d
         WHERE d.status = 'queued'
           AND NOT EXISTS (SELECT 1 FROM outbound_deliveries s WHERE s.channel = d.channel AND s.user_id = d.user_id AND s.target = d.target AND s.status = 'sending')
           AND NOT EXISTS (SELECT 1 FROM outbound_deliveries p WHERE p.channel = d.channel AND p.user_id = d.user_id AND p.target = d.target AND p.group_key = d.group_key AND p.chunk_index < d.chunk_index AND p.status <> 'sent')`,
      )
      .get() as { at: number | null }
    // A sending row also needs a wake-up when its lease expires.
    const lease = this.#db.raw
      .prepare("SELECT MIN(updated_at) + ? AS at FROM outbound_deliveries WHERE status = 'sending'")
      .get(LEASE_MS) as { at: number | null }
    if (row.at === null) return lease.at
    if (lease.at === null) return row.at
    return Math.min(row.at, lease.at)
  }

  get(id: string): DeliveryRow | undefined {
    const row = this.#db.raw.prepare('SELECT * FROM outbound_deliveries WHERE id = ?').get(id) as unknown as DeliveryRow | undefined
    return row ? this.#parse(row) : undefined
  }

  #parse(row: DeliveryRow): DeliveryRow {
    return { ...row, payload: JSON.parse(row.payload as unknown as string) as DeliveryRow['payload'] }
  }

  /** Per-round status for history: failed beats sending, then queued, then sent. */
  rounds(taskId: string, roundIds: readonly string[], userId: string): Map<string, RoundDelivery> {
    const out = new Map<string, RoundDelivery>()
    if (roundIds.length === 0) return out
    const marks = roundIds.map(() => '?').join(',')
    const rows = this.#db.raw
      .prepare(
        `SELECT round_id, status, error_category, error_code, attempts, updated_at, channel, chunk_index FROM outbound_deliveries
         WHERE task_id = ? AND user_id = ? AND round_id IN (${marks}) AND message_id IS NULL
         ORDER BY chunk_index`,
      )
      .all(taskId, userId, ...roundIds) as unknown as { round_id: string; status: DeliveryStatus; error_category: string | null; error_code: string | null; attempts: number; updated_at: number; channel: DeliveryChannel; chunk_index: number }[]
    for (const row of rows) {
      let state = out.get(row.round_id)
      if (!state) {
        state = { status: 'sent', sent: 0, total: 0, channel: row.channel, attempts: 0, lastAttemptAt: 0 }
        out.set(row.round_id, state)
      }
      state.total += 1
      if (row.error_category && (row.status === 'failed' || !state.category)) state.category = row.error_category
      if (row.error_code && (row.status === 'failed' || !state.code)) state.code = row.error_code
      if (row.attempts > state.attempts) state.attempts = row.attempts
      if (row.updated_at > state.lastAttemptAt) state.lastAttemptAt = row.updated_at
      if (row.status === 'sent') state.sent += 1
      if (row.status === 'failed') state.status = 'failed'
      else if (row.status === 'sending' && state.status !== 'failed') state.status = 'sending'
      else if (row.status === 'queued' && state.status === 'sent') state.status = 'queued'
    }
    return out
  }

  /** Delivery state for the given bubbles, keyed by bubble id. */
  byMessage(taskId: string, ids: readonly string[], userId: string): Map<string, RoundDelivery> {
    const out = new Map<string, RoundDelivery>()
    if (ids.length === 0) return out
    const marks = ids.map(() => '?').join(',')
    const rows = this.#db.raw
      .prepare(
        `SELECT message_id, status, error_category, error_code, attempts, updated_at, channel, chunk_index FROM outbound_deliveries
         WHERE task_id = ? AND user_id = ? AND message_id IN (${marks})
         ORDER BY chunk_index`,
      )
      .all(taskId, userId, ...ids) as unknown as { message_id: string; status: DeliveryStatus; error_category: string | null; error_code: string | null; attempts: number; updated_at: number; channel: DeliveryChannel; chunk_index: number }[]
    for (const row of rows) {
      let state = out.get(row.message_id)
      if (!state) {
        state = { status: 'sent', sent: 0, total: 0, channel: row.channel, attempts: 0, lastAttemptAt: 0 }
        out.set(row.message_id, state)
      }
      state.total += 1
      if (row.error_category && (row.status === 'failed' || !state.category)) state.category = row.error_category
      if (row.error_code && (row.status === 'failed' || !state.code)) state.code = row.error_code
      if (row.attempts > state.attempts) state.attempts = row.attempts
      if (row.updated_at > state.lastAttemptAt) state.lastAttemptAt = row.updated_at
      if (row.status === 'sent') state.sent += 1
      if (row.status === 'failed') state.status = 'failed'
      else if (row.status === 'sending' && state.status !== 'failed') state.status = 'sending'
      else if (row.status === 'queued' && state.status === 'sent') state.status = 'queued'
    }
    return out
  }

  /** Retry a round: refuse while anything is in flight, reset only failed rows. */
  retryRound(taskId: string, roundId: string, userId: string): 'ok' | 'busy' | 'none' {
    const raw = this.#db.raw
    raw.exec('BEGIN IMMEDIATE')
    try {
      const rows = raw
        .prepare('SELECT id, status FROM outbound_deliveries WHERE task_id = ? AND round_id = ? AND user_id = ?')
        .all(taskId, roundId, userId) as unknown as { id: string; status: DeliveryStatus }[]
      if (rows.length === 0) {
        raw.exec('ROLLBACK')
        return 'none'
      }
      if (rows.some((row) => row.status === 'queued' || row.status === 'sending')) {
        raw.exec('ROLLBACK')
        return 'busy'
      }
      if (!rows.some((row) => row.status === 'failed')) {
        raw.exec('ROLLBACK')
        return 'none'
      }
      const now = Date.now()
      for (const row of rows) {
        if (row.status !== 'failed') continue
        raw
          .prepare("UPDATE outbound_deliveries SET status = 'queued', attempts = 0, recovered = 0, next_retry_at = ?, error_category = NULL, error_code = NULL, error_message = NULL, updated_at = ? WHERE id = ?")
          .run(now, now, row.id)
      }
      raw.exec('COMMIT')
      return 'ok'
    } catch (error) {
      raw.exec('ROLLBACK')
      throw error
    }
  }
}
