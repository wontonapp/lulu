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
export type CreditStatus = 'settled' | 'refunded' | 'processing'

export interface CreditBusinessRow {
  seq: number
  txId: string
  amount: number
  account: 'tradable' | 'bound' | 'mixed'
  boundAmount: number
  tradableAmount: number
  reason: string
  business: string
  status: CreditStatus
  ref: string | null
  createdAt: string
}

export const BUSINESS: Record<string, string> = {
  grant: '平台发放',
  checkin: '每日签到',
  daily_task: '每日任务',
  activity_reward: '活动奖励',
  signup_bonus: '注册奖励',
  invite_reward: '邀请奖励',
  mint_hold: '设计作品',
  mint_extra: '加购草稿',
  refund: '点数退回',
  sale_buy: '商店购买',
  sale_income: '售出收入',
  platform_fee: '手续费',
  operator_buy: '买下作品',
  operator_sell: '转让作品收入',
  bounty_hold: '悬赏托管',
  bounty_pay: '悬赏入账',
  bounty_refund: '悬赏退回',
  topup: '充值',
}

function businessName(reason: string): string {
  return BUSINESS[reason] ?? reason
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

  /** Return a burned extra to the accounts it came from. */
  refundExtra(txId: string, userId: string, bound: number, tradable: number, ref: string | null, at: number): void {
    if (bound > 0) this.entry(txId, boundAccount(userId), bound, 'refund', ref, at)
    if (tradable > 0) this.entry(txId, userAccount(userId), tradable, 'refund', ref, at)
    this.entry(txId, 'burn', -(bound + tradable), 'refund', ref, at)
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

  /**
   * Statement rows are business events, not journal entries: one tx is one row,
   * and a refund folds into the hold it returned.
   */
  businessEntries(userId: string, limit = 50, before?: number): { entries: CreditBusinessRow[]; nextCursor: number | null } {
    const user = userAccount(userId)
    const bound = boundAccount(userId)
    const out: CreditBusinessRow[] = []
    const take = Math.max(limit + 1, 8)
    let cursor = before
    let more = false
    for (;;) {
      const groups = (cursor === undefined
        ? this.#db.raw.prepare('SELECT tx_id, MAX(seq) AS seq FROM credit_entries WHERE account_id IN (?, ?) GROUP BY tx_id ORDER BY seq DESC LIMIT ?').all(user, bound, take)
        : this.#db.raw.prepare('SELECT tx_id, MAX(seq) AS seq FROM credit_entries WHERE account_id IN (?, ?) GROUP BY tx_id HAVING MAX(seq) < ? ORDER BY seq DESC LIMIT ?').all(user, bound, cursor, take)) as unknown as { tx_id: string; seq: number }[]
      if (groups.length === 0) break
      const marks = groups.map(() => '?').join(',')
      const all = this.#db.raw
        .prepare(`SELECT * FROM credit_entries WHERE tx_id IN (${marks}) ORDER BY seq`)
        .all(...groups.map((group) => group.tx_id)) as unknown as CreditEntryRow[]
      const own = all.filter((row) => row.account_id === user || row.account_id === bound)
      const allByTx = new Map<string, CreditEntryRow[]>()
      const ownByTx = new Map<string, CreditEntryRow[]>()
      for (const row of all) allByTx.set(row.tx_id, [...allByTx.get(row.tx_id) ?? [], row])
      for (const row of own) ownByTx.set(row.tx_id, [...ownByTx.get(row.tx_id) ?? [], row])
      const refs = [...new Set(all.map((row) => row.ref).filter((ref): ref is string => ref !== null))]
      const marksForRefs = refs.map(() => '?').join(',')
      const linkedRows = refs.length === 0 ? [] : this.#db.raw
        .prepare(`SELECT * FROM credit_entries WHERE reason IN ('refund', 'bounty_refund', 'bounty_void') AND ref IN (${marksForRefs}) ORDER BY seq`)
        .all(...refs) as unknown as CreditEntryRow[]
      const extraRows = refs.length === 0 ? [] : this.#db.raw
        .prepare(`SELECT * FROM credit_entries WHERE account_id IN (?, ?) AND reason = 'mint_extra' AND ref IN (${marksForRefs}) ORDER BY seq`)
        .all(user, bound, ...refs) as unknown as CreditEntryRow[]
      const holdRefs = new Set((refs.length === 0 ? [] : this.#db.raw
        .prepare(`SELECT DISTINCT ref FROM credit_entries WHERE reason = 'bounty_hold' AND ref IN (${marksForRefs})`)
        .all(...refs) as unknown as { ref: string }[]).map((row) => row.ref))
      const extras = new Map<string, { tx: string; amount: number; bound: number; tradable: number; seq: number }[]>()
      for (const row of extraRows) {
        const key = row.ref!
        const rows = extras.get(key) ?? []
        const found = rows.find((one) => one.tx === row.tx_id)
        const boundDelta = row.account_id === bound ? -row.delta : 0
        const tradableDelta = row.account_id === user ? -row.delta : 0
        if (found) {
          found.amount += boundDelta + tradableDelta
          found.bound += boundDelta
          found.tradable += tradableDelta
        } else rows.push({ tx: row.tx_id, amount: boundDelta + tradableDelta, bound: boundDelta, tradable: tradableDelta, seq: row.seq })
        extras.set(key, rows)
      }
      const bounties = new Map((refs.length === 0 ? [] : this.#db.raw.prepare(`SELECT id, status FROM bounties WHERE id IN (${marksForRefs})`).all(...refs) as unknown as { id: string; status: string }[]).map((row) => [row.id, row.status]))
      const linkedByTx = new Map<string, CreditEntryRow[]>()
      for (const row of linkedRows) linkedByTx.set(row.tx_id, [...linkedByTx.get(row.tx_id) ?? [], row])
      const hidden = new Set<string>()
      const refundedExtras = new Set<string>()
      const refundedHolds = new Set<string>()
      for (const [txId, rows] of linkedByTx) {
        const reason = rows[0]!.reason
        if (reason !== 'refund' && reason !== 'bounty_refund') {
          if (rows[0]!.ref !== null && holdRefs.has(rows[0]!.ref)) hidden.add(txId)
          continue
        }
        const ref = rows[0]!.ref
        if (ref === null) continue
        if (reason === 'bounty_refund') {
          const status = bounties.get(ref)
          if (status !== 'cancelled' && status !== 'expired') continue
        }
        const ownRefund = rows.filter((row) => row.account_id === user || row.account_id === bound)
        if (ownRefund.length === 0) continue
        if (rows.some((row) => row.account_id === 'burn' && row.delta < 0)) {
          const refunded = ownRefund.reduce((sum, row) => sum + row.delta, 0)
          const refundedBound = ownRefund.filter((row) => row.account_id === bound).reduce((sum, row) => sum + row.delta, 0)
          const refundedTradable = ownRefund.filter((row) => row.account_id === user).reduce((sum, row) => sum + row.delta, 0)
          const candidate = extras.get(ref)?.filter((one) => one.amount === refunded && one.bound === refundedBound && one.tradable === refundedTradable && one.seq < rows[0]!.seq && !refundedExtras.has(one.tx)).at(-1)
          if (candidate) {
            refundedExtras.add(candidate.tx)
            hidden.add(txId)
          }
          continue
        }
        if (rows.some((row) => row.account_id === 'escrow' && row.delta < 0) && this.#db.raw.prepare("SELECT 1 FROM credit_entries WHERE ref = ? AND reason IN ('mint_hold', 'bounty_hold') LIMIT 1").get(ref) !== undefined) {
          refundedHolds.add(ref)
          hidden.add(txId)
        }
      }
      const orders = new Map((refs.length === 0 ? [] : this.#db.raw
        .prepare(`SELECT id, status FROM mint_orders WHERE id IN (${marksForRefs})`)
        .all(...refs) as unknown as { id: string; status: string }[]).map((row) => [row.id, row.status]))
      const machines = new Map((refs.length === 0 ? [] : this.#db.raw
        .prepare(`SELECT id, title, kind FROM blind_machines WHERE id IN (${marksForRefs})`)
        .all(...refs) as unknown as { id: string; title: string; kind: string }[]).map((row) => [row.id, row]))
      for (const group of groups) {
        const rows = ownByTx.get(group.tx_id)
        if (!rows || hidden.has(group.tx_id)) continue
        const head = rows[0]!
        const every = allByTx.get(group.tx_id) ?? rows
        const settled = every.some((row) => row.reason === 'mint_settle')
        const machine = head.ref === null ? undefined : machines.get(head.ref)
        let status: CreditStatus = head.reason === 'mint_hold' || head.reason === 'bounty_hold' ? 'processing' : 'settled'
        let business = businessName(head.reason)
        if (head.reason === 'mint_hold') {
          const order = head.ref === null ? undefined : orders.get(head.ref)
          if (order === 'minted') status = 'settled'
          else if (order === 'abandoned' || (order === undefined && head.ref !== null && refundedHolds.has(head.ref))) status = 'refunded'
          else if (machine || settled) status = settled ? 'settled' : 'processing'
          business = machine
            ? machine.kind === 'transform' || head.ref === 'potions'
              ? '药水盲盒'
              : machine.title.includes('盲盒') ? machine.title : `${machine.title}盲盒`
            : settled ? '盲盒抽取' : '设计作品'
        } else if (head.reason === 'mint_extra') {
          status = refundedExtras.has(head.tx_id) ? 'refunded' : 'settled'
        } else if (head.reason === 'bounty_hold') {
          const bounty = head.ref === null ? undefined : bounties.get(head.ref)
          status = bounty === 'settled' || bounty === 'part_settled' ? 'settled' : bounty === 'cancelled' || bounty === 'expired' ? 'refunded' : 'processing'
        }
        const boundAmount = rows.filter((row) => row.account_id === bound).reduce((sum, row) => sum + row.delta, 0)
        const tradableAmount = rows.filter((row) => row.account_id === user).reduce((sum, row) => sum + row.delta, 0)
        if (head.reason === 'bounty_hold' && status === 'refunded') business = '悬赏退回'
        out.push({
          seq: group.seq,
          txId: group.tx_id,
          amount: boundAmount + tradableAmount,
          account: boundAmount !== 0 && tradableAmount !== 0 ? 'mixed' : boundAmount !== 0 ? 'bound' : 'tradable',
          boundAmount,
          tradableAmount,
          reason: head.reason,
          business,
          status,
          ref: head.ref,
          createdAt: new Date(Math.max(...every.map((row) => row.created_at))).toISOString(),
        })
        if (out.length > limit) {
          more = true
          break
        }
      }
      cursor = groups.at(-1)!.seq
      if (more || groups.length < take) break
    }
    const nextCursor = more ? out[limit - 1]?.seq ?? null : null
    if (nextCursor !== null) out.pop()
    return { entries: out, nextCursor }
  }

  /** Call inside a transaction; a missing counterpart would hide money. */
  assertBalanced(txId: string): void {
    const row = this.#db.raw.prepare('SELECT COALESCE(SUM(delta), 0) AS total FROM credit_entries WHERE tx_id = ?').get(txId) as
      | { total: number }
      | undefined
    if ((row?.total ?? 0) !== 0) throw new Error(`credit tx ${txId} is not balanced`)
  }
}
