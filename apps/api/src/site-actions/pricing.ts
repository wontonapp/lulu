import type { Db } from '../db.js'
import { MINT_HOLD_CHARACTER, MINT_HOLD_TRANSFORM, TRANSFER_FEE_MIN } from '../mint/constants.js'
import { Tax } from '../mint/tax.js'

/** Single source of the points a site action will really take. */
export function actionCost(db: Db, path: string, body: unknown): number {
  const input = body && typeof body === 'object' ? body as Record<string, unknown> : {}
  if (path === '/api/mint/orders') return input.kind === 'transform' ? MINT_HOLD_TRANSFORM : MINT_HOLD_CHARACTER
  if (path.endsWith('/buy')) {
    const id = path.split('/').at(-2) ?? ''
    const item = db.raw.prepare('SELECT * FROM item_definitions WHERE id = ?').get(id) as unknown as Parameters<Tax['total']>[0] | undefined
    return item ? (new Tax(db).total(item) ?? 0) : 0
  }
  if (path.endsWith('/operator')) return input.mode === 'gift' ? TRANSFER_FEE_MIN : 0
  return 0
}
