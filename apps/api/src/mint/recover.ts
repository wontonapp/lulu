import { randomUUID } from 'node:crypto'

import type { MintMedia } from '../gen/media.js'
import { FREE_ATTEMPTS, MINT_EXTRA_CREDITS } from './constants.js'
import type { MintContext } from './context.js'
import { failReuse } from './pets.js'
import type { AttemptRow, JobRow } from '../gen/scheduler.js'
import type { OrderRow } from './types.js'

const FILE_COLUMNS = ['file_id', 'preview_file_id', 'cover_file_id', 'detail_file_id', 'small_file_id', 'preview_small_file_id']

/**
 * Drops a half-finished attempt without publishing anything. Files a draft or
 * item already owns stay; everything else goes with the job rows.
 */
export function settleAttempt(ctx: MintContext, media: MintMedia, attempt: AttemptRow, message: string): void {
  const jobs = ctx.db.raw.prepare('SELECT * FROM gen_jobs WHERE attempt_id = ?').all(attempt.id) as unknown as JobRow[]
  for (const job of jobs) {
    for (const column of FILE_COLUMNS) {
      const fileId = job[column as keyof JobRow] as string | null
      if (fileId === null) continue
      const row = ctx.db.raw.prepare('SELECT * FROM gen_files WHERE id = ?').get(fileId) as { item_id: string | null; draft_id: string | null } | undefined
      if (row && row.item_id === null && row.draft_id === null) {
        const file = media.file(fileId)
        if (file) void media.forget(file)
      }
      ctx.db.raw.prepare(`UPDATE gen_jobs SET ${column} = NULL WHERE id = ?`).run(job.id)
    }
    ctx.db.raw.prepare("UPDATE gen_jobs SET state = 'cancelled' WHERE id = ? AND state != 'done'").run(job.id)
  }
  ctx.db.raw
    .prepare("UPDATE mint_attempts SET state = 'failed', error_category = coalesce(error_category, 'generator_failed'), error = ?, finished_at = ? WHERE id = ? AND state IN ('running', 'assembling')")
    .run(message.slice(0, 500), ctx.now(), attempt.id)
  if (attempt.charged === 1) {
    const bound = attempt.charged_bound
    const tradable = attempt.charged_tradable || (bound === 0 ? MINT_EXTRA_CREDITS : 0)
    ctx.credits.refundExtra(randomUUID(), attempt.user_id, bound, tradable, attempt.order_id, ctx.now())
    ctx.db.raw.prepare('UPDATE mint_attempts SET charged = 0, charged_bound = 0, charged_tradable = 0 WHERE id = ?').run(attempt.id)
  }
}

function notify(ctx: MintContext, userId: string, title: string, body: string): void {
  ctx.db.addNotification({ id: randomUUID(), userId, kind: 'potion_failed', target: { type: 'potions' }, title, body })
}

/**
 * Startup pass: states a crash left behind are closed honestly. Orders go back
 * to review, potions go back in the bag, and clip reuse rows are revoked.
 */
export function settleOrphans(ctx: MintContext, media: MintMedia): void {
  const live = ctx.db.raw
    .prepare("SELECT order_id, potion_id FROM mint_attempts WHERE state IN ('running', 'assembling')")
    .all() as unknown as { order_id: string | null; potion_id: string | null }[]
  const liveOrders = new Set(live.flatMap((row) => (row.order_id === null ? [] : [row.order_id])))
  const livePotions = new Set(live.flatMap((row) => (row.potion_id === null ? [] : [row.potion_id])))

  const drafting = ctx.db.raw.prepare("SELECT * FROM mint_orders WHERE status = 'drafting'").all() as unknown as OrderRow[]
  for (const order of drafting) {
    if (liveOrders.has(order.id)) continue
    const attempts = ctx.db.raw.prepare('SELECT * FROM mint_attempts WHERE order_id = ?').all(order.id) as unknown as AttemptRow[]
    for (const attempt of attempts) settleAttempt(ctx, media, attempt, '服务重启时这一版没跑完')
    if (attempts.length === 0) {
      // Crashed between the status claim and the attempt row: nothing ran.
      ctx.db.raw.prepare('UPDATE mint_orders SET attempts = MAX(attempts - 1, 0) WHERE id = ?').run(order.id)
      if (order.attempts > FREE_ATTEMPTS) {
        const bound = order.extra_bound
        const tradable = order.extra_tradable || (bound === 0 ? MINT_EXTRA_CREDITS : 0)
        ctx.credits.refundExtra(randomUUID(), order.user_id, bound, tradable, order.id, ctx.now())
        ctx.db.raw.prepare('UPDATE mint_orders SET extra_bound = 0, extra_tradable = 0 WHERE id = ?').run(order.id)
      }
    }
    ctx.db.raw.prepare("UPDATE mint_orders SET status = 'review' WHERE id = ? AND status = 'drafting'").run(order.id)
  }

  const potions = ctx.db.raw.prepare("SELECT * FROM potions WHERE status = 'generating'").all() as unknown as { id: string; holder_id: string }[]
  for (const potion of potions) {
    if (livePotions.has(potion.id)) continue
    const attempts = ctx.db.raw.prepare('SELECT * FROM mint_attempts WHERE potion_id = ?').all(potion.id) as unknown as AttemptRow[]
    for (const attempt of attempts) settleAttempt(ctx, media, attempt, '服务重启时这瓶没喝完')
    ctx.db.raw.prepare("UPDATE potions SET status = 'unused', used_on_pet = NULL, used_at = NULL WHERE id = ? AND status = 'generating'").run(potion.id)
    const reuse = ctx.db.raw.prepare("SELECT id FROM clip_reuse WHERE potion_id = ? AND status = 'generating'").get(potion.id) as { id: string } | undefined
    if (reuse) failReuse(ctx, reuse.id, { potionId: potion.id, userId: potion.holder_id })
    notify(ctx, potion.holder_id, '变身没喝成', '服务重启时这瓶没喝完，药水还在背包里，可以再试。')
  }

  const reuse = ctx.db.raw.prepare("SELECT * FROM clip_reuse WHERE status = 'generating'").all() as unknown as { id: string; potion_id: string | null }[]
  for (const row of reuse) {
    if (row.potion_id !== null && potions.some((potion) => potion.id === row.potion_id)) continue
    const running = ctx.db.raw.prepare("SELECT 1 FROM mint_attempts WHERE state IN ('running', 'assembling') AND plan LIKE ?").get(`%"reuseId":"${row.id}"%`)
    if (running) continue
    ctx.db.raw.prepare("UPDATE clip_reuse SET status = 'revoked' WHERE id = ? AND status = 'generating'").run(row.id)
  }
}
