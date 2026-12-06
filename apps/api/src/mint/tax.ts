import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import { TAX_SLOTS, actionFee } from './constants.js'
import type { ItemRow, MintKind, MintManifest } from './types.js'

export interface TaxRate {
  kind: MintKind
  slot: number
  amount: number
  updatedAt: string
  updatedBy: string
}

const itemById = (db: Db, id: string): ItemRow | undefined => db.raw.prepare('SELECT * FROM item_definitions WHERE id = ?').get(id) as unknown as ItemRow | undefined
const manifestOf = (row: ItemRow): MintManifest => JSON.parse(row.manifest) as MintManifest

export interface TaxChange {
  seq: number
  kind: MintKind
  slot: number
  oldAmount: number
  newAmount: number
  actorId: string
  effectiveAt: string
}

/** Whole seconds of the three default character clips; older rows fall back. */
function durations(row: ItemRow): number[] {
  if (row.kind === 'transform') return [manifestOf(row).actions[0]?.durationSec ?? 3]
  const stored = manifestOf(row).taxDurations
  if (Array.isArray(stored) && stored.length === 3 && stored.every((value) => typeof value === 'number')) {
    return stored as number[]
  }
  return [4, 4, manifestOf(row).signature?.durationSec ?? 4]
}

/**
 * Compute tax per resource: transforms once for their single action,
 * characters per default clip. Admin edits land in `tax_rates` with a history
 * row; a row in `item_taxes` pins one item.
 */
export class Tax {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  rates(): TaxRate[] {
    return (this.#db.raw.prepare('SELECT * FROM tax_rates ORDER BY kind, slot').all() as unknown as Record<string, string | number>[]).map((row) => ({
      kind: row.kind as MintKind,
      slot: row.slot as number,
      amount: row.amount as number,
      updatedAt: new Date(row.updated_at as number).toISOString(),
      updatedBy: row.updated_by as string,
    }))
  }

  changes(limit = 100): TaxChange[] {
    return (this.#db.raw.prepare('SELECT * FROM tax_changes ORDER BY seq DESC LIMIT ?').all(limit) as unknown as Record<string, number | string>[]).map((row) => ({
      seq: row.seq as number,
      kind: row.kind as MintKind,
      slot: row.slot as number,
      oldAmount: row.old_amount as number,
      newAmount: row.new_amount as number,
      actorId: row.actor_id as string,
      effectiveAt: new Date(row.effective_at as number).toISOString(),
    }))
  }

  #rate(kind: MintKind, seconds: number): number {
    const row = this.#db.raw
      .prepare('SELECT amount FROM tax_rates WHERE kind = ? AND slot >= ? ORDER BY slot LIMIT 1')
      .get(kind, Math.max(3, Math.ceil(seconds))) as { amount: number } | undefined
    if (row) return row.amount
    const last = this.#db.raw.prepare('SELECT amount FROM tax_rates WHERE kind = ? ORDER BY slot DESC LIMIT 1').get(kind) as { amount: number } | undefined
    return last?.amount ?? (actionFee(seconds) ?? 3)
  }

  /** Current tax for a row, honouring a per-item override. */
  fee(row: ItemRow): number {
    const override = this.#db.raw.prepare('SELECT amount FROM item_taxes WHERE definition_id = ?').get(row.id) as { amount: number } | undefined
    if (override) return override.amount
    return durations(row).reduce((sum, seconds) => sum + this.#rate(row.kind, seconds), 0)
  }

  /** Buyer total for a user item; official items keep their fixed total. */
  total(row: ItemRow): number | null {
    const price = row.operator_id === 'platform' ? row.price : (row.author_price ?? 0) + this.fee(row)
    return price
  }

  /** What the seller gets after tax; a raised tax never makes a sale negative. */
  authorShare(row: ItemRow): number {
    const price = this.total(row)
    if (price === null) return 0
    return Math.max(0, price - this.fee(row))
  }

  /** Tax actually booked, capped at the total so official prices stay fixed. */
  booked(row: ItemRow): number {
    const price = this.total(row)
    if (price === null) return this.fee(row)
    return Math.min(price, this.fee(row))
  }

  #check(kind: unknown, slot: unknown, amount: unknown): { kind: MintKind; slot: number; amount: number } {
    if (kind !== 'character' && kind !== 'transform') throw new HttpError(400, 'invalid_input', 'kind 只能是 character 或 transform')
    if (!Number.isInteger(slot) || !(TAX_SLOTS as readonly number[]).includes(slot as number)) {
      throw new HttpError(400, 'invalid_input', `档位只有 ${TAX_SLOTS.join('、')} 秒`)
    }
    if (!Number.isInteger(amount) || (amount as number) < 0) throw new HttpError(400, 'invalid_input', '税额要是非负整数')
    return { kind: kind as MintKind, slot: slot as number, amount: amount as number }
  }

  #write(actorId: string, change: { kind: MintKind; slot: number; amount: number }, at: number): void {
    const current = this.#db.raw.prepare('SELECT amount FROM tax_rates WHERE kind = ? AND slot = ?').get(change.kind, change.slot) as { amount: number } | undefined
    this.#db.raw
      .prepare('INSERT INTO tax_rates (kind, slot, amount, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, slot) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
      .run(change.kind, change.slot, change.amount, at, actorId)
    this.#db.raw
      .prepare('INSERT INTO tax_changes (kind, slot, old_amount, new_amount, actor_id, effective_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(change.kind, change.slot, current?.amount ?? 0, change.amount, actorId, at)
  }

  set(actorId: string, kind: unknown, slot: unknown, amount: unknown): TaxRate {
    const change = this.#check(kind, slot, amount)
    const at = Date.now()
    this.#db.raw.exec('BEGIN IMMEDIATE')
    try {
      this.#write(actorId, change, at)
      this.#db.raw.exec('COMMIT')
    } catch (error) {
      this.#db.raw.exec('ROLLBACK')
      throw error
    }
    return this.rates().find((rate) => rate.kind === change.kind && rate.slot === change.slot)!
  }

  /** One save button for the whole table: every changed row lands together. */
  setMany(actorId: string, input: unknown): TaxRate[] {
    if (!Array.isArray(input) || input.length === 0) throw new HttpError(400, 'invalid_input', '没有要改的档位')
    const changes = input.map((raw) => {
      const body = (raw ?? {}) as Record<string, unknown>
      return this.#check(body.kind, body.slot, body.amount)
    })
    const at = Date.now()
    this.#db.raw.exec('BEGIN IMMEDIATE')
    try {
      for (const change of changes) this.#write(actorId, change, at)
      this.#db.raw.exec('COMMIT')
    } catch (error) {
      this.#db.raw.exec('ROLLBACK')
      throw error
    }
    return this.rates()
  }

  /** `null` removes a per-item pin. */
  override(definitionId: string, amount: unknown): ItemRow {
    const row = itemById(this.#db, definitionId)
    if (!row) throw new HttpError(404, 'not_found', '作品不存在')
    if (amount === null || amount === undefined) {
      this.#db.raw.prepare('DELETE FROM item_taxes WHERE definition_id = ?').run(definitionId)
    } else {
      if (!Number.isInteger(amount) || (amount as number) < 0) throw new HttpError(400, 'invalid_input', '税额要是非负整数')
      this.#db.raw
        .prepare('INSERT INTO item_taxes (definition_id, amount, updated_at) VALUES (?, ?, ?) ON CONFLICT(definition_id) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at')
        .run(definitionId, amount as number, Date.now())
    }
    return itemById(this.#db, definitionId)!
  }
}
