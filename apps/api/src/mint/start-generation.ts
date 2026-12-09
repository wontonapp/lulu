import { randomUUID } from 'node:crypto'

import { HttpError } from '../tasks.js'
import { FREE_ATTEMPTS, MINT_EXTRA_CREDITS } from './constants.js'
import type { MintContext } from './context.js'
import { itemById, parseManifest } from './items.js'
import { contentHash, expireStale, offlineMessage, ownedOrder, viewOrder } from './orders.js'
import { attachReuse, checkPotionUse, failReuse, findReuse, openReuse, petById, potionById, settleReuse, viewPet, viewPotion } from './pets.js'
import type { CheckResult, StartResult } from './pipeline.js'
import type { MintFile } from './types.js'

export interface StartDraftView {
  order: Record<string, unknown>
  draftId?: string
}

/**
 * Claims one generation attempt and returns while it runs. The order's
 * `drafting` status is the lock: a double click, a reloaded tab or a second
 * device loses the conditional update and does not dispatch or charge again.
 */
export async function startDraft(ctx: MintContext, userId: string, id: string): Promise<StartDraftView> {
  expireStale(ctx, ctx.now())
  const order = ownedOrder(ctx.db, userId, id)
  if (order.status === 'drafting') throw new HttpError(409, 'conflict', '这一版还在生成，等它出片或失败')
  if (order.status !== 'review') throw new HttpError(409, 'conflict', '这张单不能再生成')
  if (!ctx.pipeline) throw new HttpError(503, 'generator_not_connected', '生成器还没接上')
  ctx.pipeline.precheckDraft(order)
  if (!(await ctx.pipeline.anyBackendOnline())) throw new HttpError(502, 'backend_unavailable', await offlineMessage(ctx.pipeline, ['video'], '生成机器都连不上，先别开新的一版'))
  const needsImage = order.kind === 'character' || (JSON.parse(order.request) as { imageReason?: unknown }).imageReason !== undefined
  if (needsImage && !(await ctx.pipeline.imageBackendOnline())) {
    throw new HttpError(503, 'image_backend_not_connected', await offlineMessage(ctx.pipeline, ['image'], '生图机器连不上，先别开新的一版'))
  }
  const at = ctx.now()
  let attempt = 0
  let counted = 0
  let split = { bound: 0, tradable: 0 }
  // Attempts count even when the generator throws; paid extras do not come back.
  ctx.tx(() => {
    const changed = ctx.db.raw.prepare("UPDATE mint_orders SET attempts = attempts + 1, status = 'drafting' WHERE id = ? AND status = 'review'").run(id)
    if (changed.changes === 0) throw new HttpError(409, 'conflict', '这一版还在生成，等它出片或失败')
    const live = ctx.db.raw.prepare("SELECT 1 FROM mint_attempts WHERE order_id = ? AND state IN ('running', 'assembling')").get(id)
    if (live) throw new HttpError(409, 'conflict', '这一版还在生成，等它出片或失败')
    // An upstream-refunded version lowers attempts; the ordinal still has to move past every earlier attempt to stay unique.
    counted = (ctx.db.raw.prepare('SELECT attempts FROM mint_orders WHERE id = ?').get(id) as { attempts: number }).attempts
    const last = (ctx.db.raw.prepare('SELECT COALESCE(MAX(ordinal), 0) AS n FROM mint_attempts WHERE order_id = ?').get(id) as { n: number }).n
    attempt = Math.max(last + 1, counted)
    if (counted > FREE_ATTEMPTS) {
      ctx.ensureUser(userId)
      if (ctx.credits.totalBalance(userId) < MINT_EXTRA_CREDITS) {
        throw new HttpError(409, 'insufficient_credits', `第 ${counted} 次生成要另扣 ${MINT_EXTRA_CREDITS} 点`)
      }
      split = ctx.credits.burnExtra(randomUUID(), userId, MINT_EXTRA_CREDITS, id, at)
      ctx.db.raw.prepare('UPDATE mint_orders SET extra_bound = ?, extra_tradable = ? WHERE id = ?').run(split.bound, split.tradable, id)
    }
  })

  let started: StartResult
  try {
    started = await ctx.pipeline.startDraft({ orderId: id, userId, kind: order.kind, request: JSON.parse(order.request) as Record<string, unknown>, attempt, charged: split })
    if (counted > FREE_ATTEMPTS) ctx.db.raw.prepare('UPDATE mint_attempts SET charged = 1 WHERE order_id = ? AND ordinal = ?').run(id, attempt)
    ctx.db.raw.prepare('UPDATE mint_orders SET extra_bound = 0, extra_tradable = 0 WHERE id = ?').run(id)
  } catch (error) {
    ctx.db.raw.prepare("UPDATE mint_orders SET status = 'review' WHERE id = ? AND status = 'drafting'").run(id)
    if (error instanceof HttpError) {
      if (split.bound + split.tradable > 0) {
        ctx.tx(() => {
          ctx.credits.refundExtra(randomUUID(), userId, split.bound, split.tradable, id, at)
          ctx.db.raw.prepare('UPDATE mint_orders SET extra_bound = 0, extra_tradable = 0 WHERE id = ?').run(id)
        })
      }
      throw error
    }
    throw new HttpError(502, 'generator_failed', error instanceof Error ? error.message : '生成失败')
  }
  if (!started.files) return { order: viewOrder(ctx.db, ownedOrder(ctx.db, userId, id)) }

  const files = started.files
  const checked = started.check ?? (await ctx.pipeline.checkOutput(files, { userId }))
  if (checked.upstream !== undefined) {
    ctx.db.raw.prepare('UPDATE mint_orders SET attempts = MAX(attempts - 1, 0) WHERE id = ?').run(id)
    if (counted > FREE_ATTEMPTS) {
      ctx.tx(() => {
        const bound = split.bound
        const tradable = split.tradable || (bound === 0 ? MINT_EXTRA_CREDITS : 0)
        ctx.credits.refundExtra(randomUUID(), userId, bound, tradable, id, at)
        ctx.db.raw.prepare('UPDATE mint_attempts SET charged = 0, charged_bound = 0, charged_tradable = 0 WHERE order_id = ? AND ordinal = ?').run(id, attempt)
      })
    }
  }
  const similar = await ctx.pipeline.findSimilar({ kind: order.kind, contentHash: contentHash(files), embedding: null })
  const draftId = randomUUID()
  ctx.tx(() => {
    ctx.db.raw
      .prepare('INSERT INTO mint_drafts (id, order_id, files, embedding, check_result, similar_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(draftId, id, JSON.stringify(files), similar.embedding === null ? null : JSON.stringify(similar.embedding), JSON.stringify(checked), JSON.stringify(similar.similarTo), at)
    ctx.db.raw.prepare("UPDATE mint_orders SET status = 'review' WHERE id = ? AND status = 'drafting'").run(id)
  })
  return { order: viewOrder(ctx.db, ownedOrder(ctx.db, userId, id)), draftId }
}

export interface DrinkView {
  potion: Record<string, unknown>
  pet: Record<string, unknown>
}

/**
 * Claims the potion (status `generating`) and returns; the finalizer sets it
 * `used` on success or puts it back with the failure attached.
 */
export async function startDrink(ctx: MintContext, userId: string, potionId: string, petId: string): Promise<DrinkView> {
  if (!ctx.pipeline) throw new HttpError(503, 'generator_not_connected', '生成器还没接上')
  const { potion, pet, transform } = checkPotionUse(ctx.db, userId, potionId, petId)
  const view = (): DrinkView => ({ potion: viewPotion(ctx.db, potionById(ctx.db, potionId)), pet: viewPet(ctx.db, petById(ctx.db, petId)) })
  const character = itemById(ctx.db, pet.character_id)
  // Official potions are rendered for every official/starter head, so the two platform sides share one pre-made clip. A user character still gets its own.
  const reuse = findReuse(ctx.db, pet.character_id, transform.id, transform.creator_id === 'platform' && character?.creator_id === 'platform')
  if (reuse) {
    attachReuse(ctx, pet, potion, transform, reuse)
    return view()
  }
  if (!(await ctx.pipeline.anyBackendOnline())) throw new HttpError(502, 'backend_unavailable', await offlineMessage(ctx.pipeline, ['video'], '生成机器都连不上，药水先留着'))
  const claimed = ctx.db.raw.prepare("UPDATE potions SET status = 'generating' WHERE id = ? AND status = 'unused'").run(potionId)
  if (claimed.changes === 0) throw new HttpError(409, 'conflict', '这瓶正在生成，等它好')
  const opened = openReuse(ctx, pet, transform, potionId)

  let started: StartResult
  try {
    started = await ctx.pipeline.startDrink({ pet, potion, manifest: parseManifest(transform), reuseId: opened.id })
  } catch (error) {
    ctx.db.raw.prepare("UPDATE potions SET status = 'unused', used_on_pet = NULL, used_at = NULL WHERE id = ? AND status = 'generating'").run(potionId)
    // The row was already opened; left generating it would swallow every later drink.
    failReuse(ctx, opened.id, { potionId, userId })
    if (error instanceof HttpError) throw error
    throw new HttpError(502, 'generator_failed', error instanceof Error ? error.message : '喝药水生成失败')
  }
  if (!started.files) return view()

  let files: MintFile[] = started.files
  let check: CheckResult = started.check ?? (await ctx.pipeline.checkOutput(files, { userId }))
  if (!check.ok && check.upstream === undefined) {
    try {
      const again = await ctx.pipeline.startDrink({ pet, potion, manifest: parseManifest(transform) })
      if (again.files) {
        files = again.files
        check = again.check ?? (await ctx.pipeline.checkOutput(files, { userId }))
      }
    } catch (error) {
      ctx.db.raw.prepare("UPDATE potions SET status = 'unused', used_on_pet = NULL, used_at = NULL WHERE id = ? AND status = 'generating'").run(potionId)
      failReuse(ctx, opened.id, { potionId, userId })
      if (error instanceof HttpError) throw error
      throw new HttpError(502, 'generator_failed', error instanceof Error ? error.message : '喝药水生成失败')
    }
  }
  if (!check.ok) {
    ctx.tx(() => {
      ctx.db.raw.prepare("UPDATE potions SET status = 'unused', used_on_pet = NULL, used_at = NULL WHERE id = ? AND status = 'generating'").run(potionId)
      ctx.db.raw
        .prepare("INSERT INTO mint_attempts (id, potion_id, user_id, ordinal, run, plan, state, error_category, error, created_at, finished_at) VALUES (?, ?, ?, 1, 1, '{}', 'failed', ?, ?, ?, ?)")
        .run(randomUUID(), potionId, userId, check.upstream === undefined ? 'generator_failed' : 'audit_unavailable', check.issues.join('；').slice(0, 500) || '成品审核没过', ctx.now(), ctx.now())
      failReuse(ctx, opened.id, { potionId, userId })
    })
    return view()
  }
  const at = ctx.now()
  ctx.tx(() => {
    const again = potionById(ctx.db, potionId)
    if (again.status !== 'generating' && again.status !== 'unused') throw new HttpError(409, 'conflict', '这瓶刚被用掉了')
    const current = itemById(ctx.db, transform.id)
    if (!current || current.status === 'frozen') throw new HttpError(409, 'frozen', '变身刚被冻结')
    ctx.db.raw.prepare("UPDATE potions SET status = 'used', used_on_pet = ?, used_at = ? WHERE id = ?").run(petId, at, potionId)
    ctx.db.raw
      .prepare('INSERT INTO pet_transforms (id, pet_id, transform_id, potion_id, clips, public, reuse_id, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)')
      .run(randomUUID(), petId, transform.id, potionId, JSON.stringify(files), opened.id, at)
    ctx.ledger.append(at, { definitionId: transform.id, petId, potionId, type: 'drink', to: userId })
  })
  settleReuse(ctx, opened.id, files)
  return view()
}
