import { randomUUID } from 'node:crypto'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import { BOUNTY_TTL_MS, MAX_TITLE } from './constants.js'
import type { MintContext } from './context.js'
import type { BountyRow } from './types.js'

function bountyById(db: Db, id: string): BountyRow {
  const row = db.raw.prepare('SELECT * FROM bounties WHERE id = ?').get(id) as unknown as BountyRow | undefined
  if (!row) throw new HttpError(404, 'not_found', '悬赏不存在')
  return row
}

function userName(db: Db, id: string | null): string | null {
  if (id === null) return null
  const user = db.user(id)
  return user ? user.display_name : null
}

export function viewBounty(db: Db, row: BountyRow): Record<string, unknown> {
  return {
    id: row.id,
    posterId: row.poster_id,
    posterName: userName(db, row.poster_id),
    title: row.title,
    credits: row.credits,
    status: row.status,
    takerId: row.taker_id,
    takerName: userName(db, row.taker_id),
    deliverableRef: row.deliverable_ref,
    deadlineAt: new Date(row.deadline_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }
}

export type BountyFilter = 'poster' | 'taker' | 'all'

/** `status=all` is the "everything relevant" tab; `mine` narrows to my side. */
export function listBounties(ctx: MintContext, status: string, userId: string, mine: BountyFilter = 'all'): Record<string, unknown>[] {
  expireBounties(ctx, ctx.now())
  if (status !== 'all' && !['open', 'taken', 'delivered', 'paid', 'cancelled'].includes(status)) {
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
    where.push('taker_id = ?')
    values.push(userId)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = ctx.db.raw.prepare(`SELECT * FROM bounties ${clause} ORDER BY created_at DESC LIMIT 200`).all(...values) as unknown as BountyRow[]
  return rows.map((row) => viewBounty(ctx.db, row))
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
    ctx.db.raw
      .prepare('INSERT INTO bounties (id, poster_id, title, credits, status, deadline_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, posterId, text, amount, 'open', at + BOUNTY_TTL_MS, at, at)
    return viewBounty(ctx.db, bountyById(ctx.db, id))
  })
}

export function takeBounty(ctx: MintContext, takerId: string, id: string): Record<string, unknown> {
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '已经有人接了')
    if (row.poster_id === takerId) throw new HttpError(409, 'conflict', '不能接自己的悬赏')
    ctx.db.raw
      .prepare("UPDATE bounties SET status = 'taken', taker_id = ?, deadline_at = ?, updated_at = ? WHERE id = ? AND status = 'open'")
      .run(takerId, at + BOUNTY_TTL_MS, at, id)
    return viewBounty(ctx.db, bountyById(ctx.db, id))
  })
}

export function deliverBounty(ctx: MintContext, takerId: string, id: string, deliverableRef: unknown): Record<string, unknown> {
  if (typeof deliverableRef !== 'string' || deliverableRef === '') throw new HttpError(400, 'invalid_input', '要给交付物编号')
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.taker_id !== takerId) throw new HttpError(403, 'not_owner', '接单的不是你')
    if (row.status !== 'taken') throw new HttpError(409, 'conflict', '现在不能交付')
    const changed = ctx.db.raw
      .prepare("UPDATE bounties SET status = 'delivered', deliverable_ref = ?, updated_at = ? WHERE id = ? AND status = 'taken'")
      .run(deliverableRef, at, id)
    if (changed.changes !== 1) throw new HttpError(409, 'conflict', '现在不能交付')
    return viewBounty(ctx.db, bountyById(ctx.db, id))
  })
}

export function acceptBounty(ctx: MintContext, posterId: string, id: string): Record<string, unknown> {
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.poster_id !== posterId) throw new HttpError(403, 'not_owner', '发布者不是你')
    if (row.status !== 'delivered') throw new HttpError(409, 'conflict', '还没交付')
    if (!row.taker_id) throw new Error('delivered bounty without taker')
    // Claim first: only the request that flips it pays the escrow out.
    const changed = ctx.db.raw.prepare("UPDATE bounties SET status = 'paid', updated_at = ? WHERE id = ? AND status = 'delivered'").run(at, id)
    if (changed.changes !== 1) throw new HttpError(409, 'conflict', '还没交付')
    const txId = randomUUID()
    ctx.credits.transfer(txId, 'escrow', `user:${row.taker_id}`, row.credits, 'bounty_pay', 'bounty_pay', id, at)
    ctx.credits.assertBalanced(txId)
    return viewBounty(ctx.db, bountyById(ctx.db, id))
  })
}

export function cancelBounty(ctx: MintContext, posterId: string, id: string): Record<string, unknown> {
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.poster_id !== posterId) throw new HttpError(403, 'not_owner', '发布者不是你')
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '已经有人接了')
    const changed = ctx.db.raw.prepare("UPDATE bounties SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'open'").run(at, id)
    if (changed.changes !== 1) throw new HttpError(409, 'conflict', '已经有人接了')
    const txId = randomUUID()
    ctx.credits.refund(txId, posterId, row.credits, id, at)
    ctx.credits.assertBalanced(txId)
    return viewBounty(ctx.db, bountyById(ctx.db, id))
  })
}

/** Open, taken or delivered past the deadline: the poster gets the points back. */
export function expireBounties(ctx: MintContext, at: number): number {
  const rows = ctx.db.raw
    .prepare("SELECT * FROM bounties WHERE status IN ('open', 'taken', 'delivered') AND deadline_at <= ?")
    .all(at) as unknown as BountyRow[]
  for (const row of rows) {
    ctx.tx(() => {
      // The snapshot above is only a hint; whichever request claims the row
      // refunds it, so a bounty accepted meanwhile is not paid out twice.
      const changed = ctx.db.raw
        .prepare("UPDATE bounties SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('open', 'taken', 'delivered')")
        .run(at, row.id)
      if (changed.changes !== 1) return
      const txId = randomUUID()
      ctx.credits.refund(txId, row.poster_id, row.credits, row.id, at)
      ctx.credits.assertBalanced(txId)
    })
  }
  return rows.length
}
