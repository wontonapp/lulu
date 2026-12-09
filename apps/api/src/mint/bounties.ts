import { randomUUID } from 'node:crypto'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import { BOUNTY_SETTLE_GRACE_MS, BOUNTY_TTL_MS, MAX_TITLE } from './constants.js'
import type { MintContext } from './context.js'
import type { BountyDeliveryRow, BountyRow } from './types.js'

function bountyById(db: Db, id: string): BountyRow {
  const row = db.raw.prepare('SELECT * FROM bounties WHERE id = ?').get(id) as unknown as BountyRow | undefined
  if (!row) throw new HttpError(404, 'not_found', '悬赏不存在')
  return row
}

function deliveryById(db: Db, id: string): BountyDeliveryRow {
  const row = db.raw.prepare('SELECT * FROM bounty_deliveries WHERE id = ?').get(id) as unknown as BountyDeliveryRow | undefined
  if (!row) throw new HttpError(404, 'not_found', '交付不存在')
  return row
}

/** node:sqlite uses ERR_SQLITE_ERROR for every error; only two codes mean a duplicate. */
function isDuplicate(error: unknown): boolean {
  const code = (error as { errcode?: number }).errcode
  return code === 1555 || code === 2067
}

function notify(db: Db, userId: string, title: string, body: string): void {
  db.addNotification({ id: randomUUID(), userId, kind: 'mint_bounty', target: { type: 'bounties' }, title, body })
}

function userName(db: Db, id: string | null): string | null {
  if (id === null) return null
  const user = db.user(id)
  return user ? user.display_name : null
}

/** Every delivery is public; the least a viewer needs is who and what. */
function viewDeliveries(db: Db, bountyId: string, bestId: string | null): Record<string, unknown>[] {
  const rows = db.raw
    .prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? ORDER BY delivered_at, rowid')
    .all(bountyId) as unknown as BountyDeliveryRow[]
  return rows.map((row) => ({
    id: row.id,
    takerId: row.taker_id,
    takerName: userName(db, row.taker_id),
    deliverableRef: row.deliverable_ref,
    deliveredAt: new Date(row.delivered_at).toISOString(),
    rejected: row.rejected === 1,
    best: row.id === bestId,
  }))
}

export function viewBounty(db: Db, row: BountyRow, viewer?: string): Record<string, unknown> {
  const takers = db.raw.prepare('SELECT COUNT(*) AS n FROM bounty_takers WHERE bounty_id = ?').get(row.id) as { n: number }
  const deliveries = viewDeliveries(db, row.id, row.best_delivery_id)
  const mineTaken = viewer !== undefined && db.raw.prepare('SELECT 1 FROM bounty_takers WHERE bounty_id = ? AND user_id = ?').get(row.id, viewer) !== undefined
  const mineDelivered = viewer !== undefined && db.raw.prepare('SELECT 1 FROM bounty_deliveries WHERE bounty_id = ? AND taker_id = ?').get(row.id, viewer) !== undefined
  return {
    id: row.id,
    posterId: row.poster_id,
    posterName: userName(db, row.poster_id),
    title: row.title,
    credits: row.credits,
    status: row.status,
    takers: takers.n,
    deliveries,
    bestDeliveryId: row.best_delivery_id,
    mineTaken,
    mineDelivered,
    deadlineAt: new Date(row.deadline_at).toISOString(),
    autoSettleAt: new Date(row.auto_settle_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    settledAt: row.settled_at === null ? null : new Date(row.settled_at).toISOString(),
  }
}

export type BountyFilter = 'poster' | 'taker' | 'all'

/** `status=all` is the "everything relevant" tab; `mine` narrows to my side. */
export function listBounties(ctx: MintContext, status: string, userId: string, mine: BountyFilter = 'all'): Record<string, unknown>[] {
  expireBounties(ctx, ctx.now())
  if (status !== 'all' && !['open', 'settled', 'cancelled'].includes(status)) {
    throw new HttpError(400, 'invalid_input', 'status 不认识')
  }
  const where: string[] = []
  const values: string[] = []
  if (status !== 'all') {
    where.push('status = ?')
    values.push(status)
  }
  if (mine === 'poster') {
    where.push('poster_id = ?')
    values.push(userId)
  } else if (mine === 'taker') {
    where.push('EXISTS (SELECT 1 FROM bounty_takers t WHERE t.bounty_id = bounties.id AND t.user_id = ?)')
    values.push(userId)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = ctx.db.raw.prepare(`SELECT * FROM bounties ${clause} ORDER BY created_at DESC LIMIT 200`).all(...values) as unknown as BountyRow[]
  return rows.map((row) => viewBounty(ctx.db, row, userId))
}

export function createBounty(ctx: MintContext, posterId: string, title: unknown, credits: unknown): Record<string, unknown> {
  const text = typeof title === 'string' ? title.trim() : ''
  if (text === '' || text.length > MAX_TITLE) throw new HttpError(400, 'invalid_input', `标题 1–${MAX_TITLE} 字`)
  if (!Number.isInteger(credits) || (credits as number) < 1) throw new HttpError(400, 'invalid_input', '赏金要是正整数')
  const amount = credits as number
  const at = ctx.now()
  const id = randomUUID()
  return ctx.tx(() => {
    ctx.credits.ensure(`user:${posterId}`, posterId, 'user')
    if (ctx.credits.userBalance(posterId) < amount) throw new HttpError(409, 'insufficient_credits', `额度不够，要 ${amount} 点`)
    const txId = randomUUID()
    ctx.credits.hold(txId, posterId, amount, 'bounty_hold', id, at)
    ctx.credits.assertBalanced(txId)
    const deadline = at + BOUNTY_TTL_MS
    ctx.db.raw
      .prepare('INSERT INTO bounties (id, poster_id, title, credits, status, deadline_at, auto_settle_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, posterId, text, amount, 'open', deadline, deadline + BOUNTY_SETTLE_GRACE_MS, at, at)
    return viewBounty(ctx.db, bountyById(ctx.db, id))
  })
}

export function takeBounty(ctx: MintContext, takerId: string, id: string): Record<string, unknown> {
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
    if (at >= row.deadline_at) throw new HttpError(409, 'conflict', '过了截止时间')
    if (row.poster_id === takerId) throw new HttpError(409, 'conflict', '不能接自己的悬赏')
    try {
      ctx.db.raw.prepare('INSERT INTO bounty_takers (bounty_id, user_id, created_at) VALUES (?, ?, ?)').run(id, takerId, at)
    } catch (error) {
      if (isDuplicate(error)) throw new HttpError(409, 'conflict', '已经接过这一单')
      throw error
    }
    ctx.db.raw.prepare('UPDATE bounties SET updated_at = ? WHERE id = ?').run(at, id)
    return viewBounty(ctx.db, bountyById(ctx.db, id), takerId)
  })
}

export function deliverBounty(ctx: MintContext, takerId: string, id: string, deliverableRef: unknown): Record<string, unknown> {
  if (typeof deliverableRef !== 'string' || deliverableRef === '') throw new HttpError(400, 'invalid_input', '要给交付物编号')
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
    if (at >= row.deadline_at) throw new HttpError(409, 'conflict', '过了截止时间')
    const took = ctx.db.raw.prepare('SELECT 1 FROM bounty_takers WHERE bounty_id = ? AND user_id = ?').get(id, takerId)
    if (!took) throw new HttpError(403, 'not_owner', '先接单再交付')
    try {
      ctx.db.raw
        .prepare('INSERT INTO bounty_deliveries (id, bounty_id, taker_id, deliverable_ref, delivered_at, rejected, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
        .run(randomUUID(), id, takerId, deliverableRef, at, at)
    } catch (error) {
      if (isDuplicate(error)) throw new HttpError(409, 'conflict', '这一单你已经交过了')
      throw error
    }
    ctx.db.raw.prepare('UPDATE bounties SET updated_at = ? WHERE id = ?').run(at, id)
    return viewBounty(ctx.db, bountyById(ctx.db, id), takerId)
  })
}

export function rejectDelivery(ctx: MintContext, posterId: string, id: string, deliveryId: string): Record<string, unknown> {
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.poster_id !== posterId) throw new HttpError(403, 'not_owner', '发布者不是你')
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
    if (at >= row.auto_settle_at) throw new HttpError(409, 'conflict', '已经到自动结算时间，等结算')
    const delivery = deliveryById(ctx.db, deliveryId)
    if (delivery.bounty_id !== id) throw new HttpError(404, 'not_found', '交付不存在')
    const changed = ctx.db.raw.prepare('UPDATE bounty_deliveries SET rejected = 1 WHERE id = ? AND rejected = 0').run(deliveryId)
    if (changed.changes !== 1) throw new HttpError(409, 'conflict', '已经标过不合适')
    ctx.db.raw.prepare('UPDATE bounties SET updated_at = ? WHERE id = ?').run(at, id)
    return viewBounty(ctx.db, bountyById(ctx.db, id), posterId)
  })
}

/** Payout split: the best takes 80% plus the rounding rest, other takers share 20% down. */
function payout(ctx: MintContext, row: BountyRow, best: BountyDeliveryRow, others: BountyDeliveryRow[], at: number): void {
  const total = row.credits
  // Rejected deliveries still count in the denominator; their shares land on the best delivery.
  const each = others.length === 0 ? 0 : Math.floor((total * 20) / (100 * others.length))
  const suitable = others.filter((delivery) => delivery.rejected === 0)
  const txId = randomUUID()
  const paid: { userId: string; amount: number }[] = [{ userId: best.taker_id, amount: total - each * suitable.length }]
  for (const other of suitable) paid.push({ userId: other.taker_id, amount: each })
  for (const entry of paid) {
    if (entry.amount <= 0) continue
    ctx.credits.transfer(txId, 'escrow', `user:${entry.userId}`, entry.amount, 'bounty_pay', 'bounty_pay', row.id, at)
  }
  ctx.credits.assertBalanced(txId)
  const bestName = userName(ctx.db, best.taker_id) ?? '接单人'
  for (const entry of paid) {
    if (entry.amount <= 0) continue
    const what = entry.userId === best.taker_id ? '被选为最好' : '分得参与奖'
    notify(ctx.db, entry.userId, '悬赏结算', `你在「${row.title}」的交付${what}，${entry.amount} 点赏金到账。`)
  }
  notify(ctx.db, row.poster_id, '悬赏已结算', `「${row.title}」已结算，${bestName} 的交付被选为最好。`)
}

function settleWith(ctx: MintContext, row: BountyRow, best: BountyDeliveryRow, at: number): boolean {
  return ctx.tx(() => {
    const changed = ctx.db.raw
      .prepare("UPDATE bounties SET status = 'settled', best_delivery_id = ?, settled_at = ?, updated_at = ? WHERE id = ? AND status = 'open'")
      .run(best.id, at, at, row.id)
    if (changed.changes !== 1) return false
    const deliveries = ctx.db.raw
      .prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? AND id <> ? ORDER BY delivered_at, rowid')
      .all(row.id, best.id) as unknown as BountyDeliveryRow[]
    payout(ctx, row, best, deliveries, at)
    return true
  })
}

export function settleBounty(ctx: MintContext, posterId: string, id: string, deliveryId: unknown): Record<string, unknown> {
  if (typeof deliveryId !== 'string') throw new HttpError(400, 'invalid_input', '先选一份交付')
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.poster_id !== posterId) throw new HttpError(403, 'not_owner', '发布者不是你')
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结算')
    if (at >= row.auto_settle_at) throw new HttpError(409, 'conflict', '已经到自动结算时间，等结算')
    const best = deliveryById(ctx.db, deliveryId)
    if (best.bounty_id !== id) throw new HttpError(404, 'not_found', '交付不存在')
    if (best.rejected === 1) throw new HttpError(409, 'conflict', '这份标了不合适')
    settleWith(ctx, row, best, at)
    return viewBounty(ctx.db, bountyById(ctx.db, id), posterId)
  })
}

export function cancelBounty(ctx: MintContext, posterId: string, id: string): Record<string, unknown> {
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.poster_id !== posterId) throw new HttpError(403, 'not_owner', '发布者不是你')
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
    if (at >= row.deadline_at) throw new HttpError(409, 'conflict', '已经过了截止时间，等结算')
    const delivered = ctx.db.raw.prepare('SELECT 1 FROM bounty_deliveries WHERE bounty_id = ? LIMIT 1').get(id)
    if (delivered) throw new HttpError(409, 'conflict', '已经有人交付，等结算')
    const took = ctx.db.raw.prepare('SELECT 1 FROM bounty_takers WHERE bounty_id = ? LIMIT 1').get(id)
    if (took) throw new HttpError(409, 'conflict', '已经有人接了，等对方交付或到截止退款')
    const changed = ctx.db.raw.prepare("UPDATE bounties SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'open'").run(at, id)
    if (changed.changes !== 1) throw new HttpError(409, 'conflict', '悬赏已经结束了')
    const txId = randomUUID()
    ctx.credits.refund(txId, posterId, row.credits, id, at)
    ctx.credits.assertBalanced(txId)
    return viewBounty(ctx.db, bountyById(ctx.db, id), posterId)
  })
}

/**
 * At the deadline a bounty with no delivery goes back to the poster. One with
 * deliveries waits the seven-day grace, then settles on the earliest suitable
 * delivery, or voids when every delivery was marked unsuitable.
 */
export function expireBounties(ctx: MintContext, at: number): number {
  const rows = ctx.db.raw
    .prepare(`SELECT id FROM bounties WHERE status = 'open' AND (
      (deadline_at <= ? AND NOT EXISTS (SELECT 1 FROM bounty_deliveries d WHERE d.bounty_id = bounties.id))
      OR (auto_settle_at <= ? AND EXISTS (SELECT 1 FROM bounty_deliveries d WHERE d.bounty_id = bounties.id))
    )`)
    .all(at, at) as unknown as { id: string }[]
  let count = 0
  for (const hint of rows) {
    // Another connection may have delivered or rejected since the snapshot;
    // the whole decision re-reads and writes under one BEGIN IMMEDIATE.
    const done = ctx.tx(() => {
      const row = ctx.db.raw.prepare("SELECT * FROM bounties WHERE id = ? AND status = 'open'").get(hint.id) as unknown as BountyRow | undefined
      if (!row) return false
      const deliveries = ctx.db.raw
        .prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? ORDER BY delivered_at, rowid')
        .all(row.id) as unknown as BountyDeliveryRow[]
      if (deliveries.length === 0) {
        if (row.deadline_at > at) return false
        const changed = ctx.db.raw.prepare("UPDATE bounties SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'open'").run(at, row.id)
        if (changed.changes !== 1) return false
        const txId = randomUUID()
        ctx.credits.refund(txId, row.poster_id, row.credits, row.id, at)
        ctx.credits.assertBalanced(txId)
        return true
      }
      if (row.auto_settle_at > at) return false
      const best = deliveries.find((delivery) => delivery.rejected === 0)
      if (best) return settleWith(ctx, row, best, at)
      const changed = ctx.db.raw
        .prepare("UPDATE bounties SET status = 'settled', best_delivery_id = NULL, settled_at = ?, updated_at = ? WHERE id = ? AND status = 'open'")
        .run(at, at, row.id)
      if (changed.changes !== 1) return false
      const txId = randomUUID()
      ctx.credits.transfer(txId, 'escrow', 'burn', row.credits, 'bounty_void', 'bounty_void', row.id, at)
      ctx.credits.assertBalanced(txId)
      notify(ctx.db, row.poster_id, '悬赏作废', `「${row.title}」的交付都被标了不合适，赏金作废。`)
      return true
    })
    if (done) count += 1
  }
  return count
}
