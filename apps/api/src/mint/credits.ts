import { randomUUID } from 'node:crypto'

import type { Db } from '../db.js'
import type { CreditEntryRow } from './types.js'

export type AccountId = string

export function userAccount(userId: string): AccountId {
  return `user:${userId}`
}

/** Activity money that may only pay platform consumption. */
export function boundAccount(userId: string): AccountId {
  return `user:${userId}:bound`
}

/** Every movement is a set of entries inside one tx; the sum must be zero. */
export class Credits {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  ensure(accountId: AccountId, owner: string, kind: 'user' | 'platform' | 'issuance' | 'burn' | 'escrow'): void {
    this.#db.raw
      .prepare('INSERT OR IGNORE INTO credit_accounts (id, owner, kind, created_at) VALUES (?, ?, ?, ?)')
      .run(accountId, owner, kind, Date.now())
  }

  balance(accountId: AccountId): number {
    const row = this.#db.raw.prepare('SELECT COALESCE(SUM(delta), 0) AS total FROM credit_entries WHERE account_id = ?').get(accountId) as
      | { total: number }
      | undefined
    return row?.total ?? 0
  }

  userBalance(userId: string): number {
    return this.balance(userAccount(userId))
  }

  boundBalance(userId: string): number {
    return this.balance(boundAccount(userId))
  }

  totalBalance(userId: string): number {
    return this.userBalance(userId) + this.boundBalance(userId)
  }

  available(userId: string, amount: number): boolean {
    return this.totalBalance(userId) >= amount
  }

  entry(txId: string, accountId: AccountId, delta: number, reason: string, ref: string | null, at: number): void {
    this.#db.raw
      .prepare('INSERT INTO credit_entries (tx_id, account_id, delta, reason, ref, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(txId, accountId, delta, reason, ref, at)
  }

  transfer(txId: string, from: AccountId, to: AccountId, amount: number, fromReason: string, toReason: string, ref: string | null, at: number): void {
    // A registered user who never held a point still needs an account row for
    // the foreign key; `user:` ids carry the owner.
    for (const id of [from, to]) {
      if (id.startsWith('user:')) this.ensure(id, id.slice(5), 'user')
    }
    this.entry(txId, from, -amount, fromReason, ref, at)
    this.entry(txId, to, amount, toReason, ref, at)
    this.assertBalanced(txId)
  }

  /** New money: issuance goes negative by design. */
  grant(userId: string, amount: number, reason: 'grant' | 'topup', ref: string | null, at: number): string {
    const txId = randomUUID()
    this.transfer(txId, 'issuance', userAccount(userId), amount, reason, reason, ref, at)
    return txId
  }

  grantTo(userId: string, amount: number, target: 'tradable' | 'bound', reason: string, ref: string | null, at: number): string {
    const txId = randomUUID()
    const to = target === 'bound' ? boundAccount(userId) : userAccount(userId)
    this.transfer(txId, 'issuance', to, amount, reason, reason, ref, at)
    return txId
  }

  /** Platform consumption: bound first, then tradable; returns the split. */
  spendSplit(txId: string, userId: string, amount: number, reason: string, ref: string | null, at: number): { bound: number; tradable: number } {
    const bound = Math.min(amount, this.boundBalance(userId))
    const tradable = amount - bound
    if (bound > 0) this.entry(txId, boundAccount(userId), -bound, reason, ref, at)
    if (tradable > 0) this.entry(txId, userAccount(userId), -tradable, reason, ref, at)
    this.entry(txId, 'escrow', amount, reason, ref, at)
    this.assertBalanced(txId)
    return { bound, tradable }
  }

  refundSplit(txId: string, userId: string, bound: number, tradable: number, ref: string | null, at: number): void {
    if (bound > 0) this.entry(txId, boundAccount(userId), bound, 'refund', ref, at)
    if (tradable > 0) this.entry(txId, userAccount(userId), tradable, 'refund', ref, at)
    this.entry(txId, 'escrow', -(bound + tradable), 'refund', ref, at)
    this.assertBalanced(txId)
  }

  /** Mint extras burn bound money first, like the hold. */
  burnExtra(txId: string, userId: string, amount: number, ref: string | null, at: number): { bound: number; tradable: number } {
    const bound = Math.min(amount, this.boundBalance(userId))
    const tradable = amount - bound
    if (bound > 0) this.entry(txId, boundAccount(userId), -bound, 'mint_extra', ref, at)
    if (tradable > 0) this.entry(txId, userAccount(userId), -tradable, 'mint_extra', ref, at)
    this.entry(txId, 'burn', amount, 'mint_extra', ref, at)
    this.assertBalanced(txId)
    return { bound, tradable }
  }

  hold(txId: string, userId: string, amount: number, reason: 'mint_hold' | 'bounty_hold', ref: string | null, at: number): void {
    this.transfer(txId, userAccount(userId), 'escrow', amount, reason, reason, ref, at)
  }

  refund(txId: string, userId: string, amount: number, ref: string | null, at: number): void {
    this.transfer(txId, 'escrow', userAccount(userId), amount, 'refund', 'refund', ref, at)
  }

  /** Escrow is destroyed, not returned: a successful mint consumes the hold. */
  settle(txId: string, amount: number, ref: string | null, at: number): void {
    this.transfer(txId, 'escrow', 'burn', amount, 'mint_settle', 'mint_settle', ref, at)
  }

  entries(userId: string, limit = 50, before?: number): CreditEntryRow[] {
    if (before === undefined) {
      return this.#db.raw
        .prepare('SELECT * FROM credit_entries WHERE account_id IN (?, ?) ORDER BY seq DESC LIMIT ?')
        .all(userAccount(userId), boundAccount(userId), limit) as unknown as CreditEntryRow[]
    }
    return this.#db.raw
      .prepare('SELECT * FROM credit_entries WHERE account_id IN (?, ?) AND seq < ? ORDER BY seq DESC LIMIT ?')
      .all(userAccount(userId), boundAccount(userId), before, limit) as unknown as CreditEntryRow[]
  }

  /** Call inside a transaction; a missing counterpart would hide money. */
  assertBalanced(txId: string): void {
    const row = this.#db.raw.prepare('SELECT COALESCE(SUM(delta), 0) AS total FROM credit_entries WHERE tx_id = ?').get(txId) as
      | { total: number }
      | undefined
    if ((row?.total ?? 0) !== 0) throw new Error(`credit tx ${txId} is not balanced`)
  }
}
