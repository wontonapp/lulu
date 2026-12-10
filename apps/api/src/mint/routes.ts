import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { z } from 'zod'

import type { SessionUser } from '../auth.js'
import { authGuards } from '../route-auth.js'
import { HttpError } from '../tasks.js'
import { abandonOrder, confirmOrder, continueDraft, getOrder, listOrders, openOrder, recheckDraft, updateSignature } from './orders.js'
import { petsOf, potionsOf, viewPet, viewPotion } from './pets.js'
import { startDraft, startDrink } from './start-generation.js'
import { viewItem } from './items.js'
import { buyItem, delistItem, freezeItem, getItem, listItem, shop, transferOperator, unfreezeItem } from './shop.js'
import { Tax } from './tax.js'
import type { Activities } from '../activity/service.js'
import type { Defaults } from '../gen/defaults.js'
import type { Mint } from './service.js'
import type { Analytics } from '../analytics/service.js'
import { ACTION_TAG } from '../site-actions/openapi.js'

export interface MintRouteOptions {
  mint: Mint
  defaults: Defaults
  activities: Activities
  resolveUser: (request: FastifyRequest) => SessionUser | null
  analytics: Analytics
  /** Wakes queue and order streams after a route changed job state. */
  notify: () => void
}

const item = z.object({ id: z.string().min(1) })
const action = (summary: string, cost: number, params: z.ZodTypeAny, body?: z.ZodTypeAny, role?: 'admin') => ({ schema: { tags: [ACTION_TAG], summary, 'x-cost-credits': cost, ...(role ? { 'x-role': role } : {}), params, ...(body ? { body } : {}) } })

export const mintRoutes: FastifyPluginAsync<MintRouteOptions> = async (app, options) => {
  const { mint } = options

  const { user, member, admin } = authGuards(options.resolveUser)

  app.get<{ Querystring: { kind?: string } }>('/mint/shop', async (request) => {
    await options.defaults.ensure()
    return { items: shop(mint.db, request.query.kind) }
  })

  app.get<{ Params: { id: string } }>('/mint/items/:id', async (request) => {
    const me = user(request)
    await options.defaults.ensure()
    const item = getItem(mint.db, request.params.id)
    if (me.role !== 'admin' && item.status === 'active' && (item.manifest as { pending?: boolean }).pending === true) {
      throw new HttpError(404, 'not_found', '作品不存在')
    }
    return { item }
  })

  app.post<{ Params: { id: string }; Body: { authorPrice?: unknown; price?: unknown } }>('/mint/items/:id/list', action('把设计作品上架，可写单价', 0, item, z.object({ authorPrice: z.number().int().nonnegative() })), async (request) => {
    const me = member(request)
    return { item: listItem(mint, me.id, request.params.id, request.body?.authorPrice) }
  })

  app.post<{ Params: { id: string } }>('/mint/items/:id/delist', action('把设计作品下架', 0, item), async (request) => {
    const me = member(request)
    return { item: delistItem(mint, me.id, request.params.id) }
  })

  app.post<{ Params: { id: string }; Body: { recipient?: unknown; expectedPrice?: unknown } }>('/mint/items/:id/buy', action('按售价加平台费买一份作品，可直接送人', 0, item, z.object({ recipient: z.string().optional(), expectedPrice: z.number().int().nonnegative().optional() }).nullish()), async (request, reply) => {
    const me = member(request)
    await options.defaults.ensure()
    const result = buyItem(mint, me.id, request.params.id, request.body?.recipient, request.body?.expectedPrice)
    return reply.code(201).send(result)
  })

  app.post<{ Params: { id: string }; Body: { to?: unknown; mode?: unknown; price?: unknown } }>('/mint/items/:id/operator', action('把作品剩余份数转给别人：白送扣 1 点，转卖对方付费', 0, item, z.discriminatedUnion('mode', [
    z.object({ to: z.string().min(1), mode: z.literal('gift') }),
    z.object({ to: z.string().min(1), mode: z.literal('sale'), price: z.number().int().positive() }),
  ])), async (request) => {
    const me = member(request)
    return transferOperator(mint, me.id, request.params.id, request.body ?? {})
  })

  app.post<{ Params: { id: string } }>('/mint/items/:id/freeze', action('冻结作品，暂停交易（管理员）', 0, item, undefined, 'admin'), async (request) => {
    const me = admin(request)
    return freezeItem(mint, me.id, request.params.id)
  })

  app.post<{ Params: { id: string } }>('/mint/items/:id/unfreeze', action('解冻作品，恢复交易（管理员）', 0, item, undefined, 'admin'), async (request) => {
    admin(request)
    return { item: unfreezeItem(mint, request.params.id) }
  })

  // orders ---------------------------------------------------------------

  app.post<{ Body: Record<string, unknown> }>('/mint/orders', action('下一笔设计单：角色先扣 20 点，药水先扣 10 点', 20, z.object({}), z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('character'), request: z.record(z.string(), z.unknown()).optional(), slots: z.array(z.string()).optional(), photo: z.unknown().optional() }),
  z.object({ kind: z.literal('transform'), basePetId: z.string().min(1), request: z.record(z.string(), z.unknown()).optional(), slots: z.array(z.string()).optional(), photo: z.unknown().optional() }),
])), async (request, reply) => {
    const me = member(request)
    options.activities.onAccess(me.id)
    const order = await openOrder(mint, me.id, request.body ?? {})
    options.analytics.track(me, 'mint.order_created', { kind: request.body?.kind === 'transform' ? 'transform' : 'character' })
    return reply.code(201).send({ order })
  })

  app.get('/mint/orders', async (request) => {
    const me = member(request)
    options.activities.onAccess(me.id)
    return { orders: listOrders(mint, me.id) }
  })

  app.get<{ Params: { id: string } }>('/mint/orders/:id', async (request) => {
    const me = member(request)
    return { order: getOrder(mint, me.id, request.params.id, me.role === 'admin') }
  })

  app.post<{ Params: { id: string } }>('/mint/orders/:id/drafts', async (request, reply) => {
    const me = member(request)
    try {
      return reply.code(202).send(await startDraft(mint, me.id, request.params.id))
    } finally {
      options.notify()
    }
  })

  app.post<{ Params: { id: string; draftId: string } }>('/mint/orders/:id/drafts/:draftId/recheck', async (request) => {
    const me = member(request)
    const result = await recheckDraft(mint, me.id, request.params.id, request.params.draftId)
    options.notify()
    return { order: result }
  })

  app.post<{ Params: { id: string; draftId: string } }>('/mint/orders/:id/drafts/:draftId/continue', async (request) => {
    const me = member(request)
    const order = continueDraft(mint, me.id, request.params.id, request.params.draftId)
    options.notify()
    return { order }
  })

  app.post<{ Params: { id: string }; Body: { draftId?: unknown; name?: unknown } }>('/mint/orders/:id/confirm', action('确认一版草稿，开始生成并扣点', 0, item, z.object({ draftId: z.string().min(1), name: z.string().trim().min(1).max(20) })), async (request) => {
    const me = member(request)
    const result = await confirmOrder(mint, me.id, request.params.id, request.body?.draftId, request.body?.name)
    options.notify()
    return result
  })

  app.post<{ Params: { id: string }; Body: { signature?: unknown } }>('/mint/orders/:id/signature', async (request) => {
    const me = member(request)
    const order = await updateSignature(mint, me.id, request.params.id, request.body?.signature)
    options.notify()
    return { order }
  })

  app.post<{ Params: { id: string } }>('/mint/orders/:id/abandon', action('放弃设计单，退回先扣的点数', 0, item), async (request) => {
    const me = member(request)
    const result = { order: abandonOrder(mint, me.id, request.params.id) }
    options.notify()
    return result
  })

  // credits --------------------------------------------------------------

  app.get('/mint/credits', async (request) => {
    const me = user(request)
    options.activities.onAccess(me.id)
    return mint.creditView(me.id)
  })

  app.get<{ Querystring: { limit?: string; cursor?: string } }>('/mint/credits/entries', async (request) => {
    const me = member(request)
    const limit = Math.min(Math.max(Number(request.query.limit ?? 50) || 50, 1), 200)
    const cursor = request.query.cursor === undefined ? undefined : Number(request.query.cursor)
    if (cursor !== undefined && !Number.isInteger(cursor)) throw new HttpError(400, 'invalid_input', 'cursor 不对')
    const page = mint.credits.businessEntries(me.id, limit, cursor)
    return {
      entries: page.entries.map((row) => ({
        seq: row.seq,
        txId: row.txId,
        amount: row.amount,
        account: row.account,
        boundAmount: row.boundAmount,
        tradableAmount: row.tradableAmount,
        reason: row.reason,
        business: row.business,
        status: row.status,
        ref: row.ref,
        createdAt: row.createdAt,
      })),
      nextCursor: page.nextCursor,
    }
  })

  app.post<{ Body: { userId?: unknown; username?: unknown; amount?: unknown; tradable?: unknown } }>('/mint/admin/credits', async (request) => {
    const me = admin(request)
    const who = typeof request.body?.userId === 'string' ? request.body.userId : typeof request.body?.username === 'string' ? request.body.username : null
    if (who === null) throw new HttpError(400, 'invalid_input', 'userId 或 username 必填')
    return mint.adminGrant(me.id, who, Number(request.body.amount), request.body.tradable !== false)
  })

  // compute tax ----------------------------------------------------------

  app.get('/admin/mint/taxes', async (request) => {
    admin(request)
    const tax = new Tax(mint.db)
    return { rates: tax.rates(), changes: tax.changes() }
  })

  app.post<{ Body: { kind?: unknown; slot?: unknown; amount?: unknown } }>('/admin/mint/taxes', async (request) => {
    const me = admin(request)
    const tax = new Tax(mint.db)
    return { rate: tax.set(me.id, request.body?.kind, request.body?.slot, request.body?.amount) }
  })

  app.post<{ Body: { changes?: unknown } }>('/admin/mint/taxes/bulk', async (request) => {
    const me = admin(request)
    const tax = new Tax(mint.db)
    return { rates: tax.setMany(me.id, request.body?.changes), changes: tax.changes() }
  })

  app.post<{ Params: { id: string }; Body: { amount?: unknown } }>('/admin/mint/items/:id/tax', async (request) => {
    admin(request)
    const tax = new Tax(mint.db)
    const row = tax.override(request.params.id, request.body?.amount ?? null)
    return { item: viewItem(mint.db, row), platformFee: tax.fee(row) }
  })

  // pets and potions -----------------------------------------------------

  app.get('/mint/pets', { schema: { tags: [ACTION_TAG], summary: '看自己噜噜的形象、头像和动作短片', 'x-cost-credits': 0 } }, async (request) => {
    const me = user(request)
    options.activities.onAccess(me.id)
    return { activePetId: mint.db.agent(me.id)?.active_pet_id ?? null, pets: petsOf(mint.db, me.id).map((pet) => viewPet(mint.db, pet)) }
  })

  app.get('/mint/potions', async (request) => {
    const me = user(request)
    return { potions: potionsOf(mint.db, me.id).map((potion) => viewPotion(mint.db, potion)) }
  })

  app.post<{ Params: { id: string }; Body: { petId?: unknown } }>('/mint/potions/:id/drink', async (request, reply) => {
    const me = member(request)
    if (typeof request.body?.petId !== 'string') throw new HttpError(400, 'invalid_input', 'petId 必填')
    const started = await startDrink(mint, me.id, request.params.id, request.body.petId)
    options.analytics.track(me, 'potion.used', {})
    return reply.code(202).send(started)
  })

  app.post<{ Params: { id: string; key: string } }>('/mint/items/:id/states/:key/retry', async (request) => {
    const me = member(request)
    const item = getItem(mint.db, request.params.id)
    const own = mint.db.raw.prepare('SELECT 1 FROM pets WHERE character_id = ? AND owner_id = ?').get(item.id, me.id)
    if (me.role !== 'admin' && item.creatorId !== me.id && !own) throw new HttpError(403, 'forbidden', '只有作者、养着它的人或管理员能重拍')
    if (!mint.pipeline?.retryState) throw new HttpError(503, 'generator_not_connected', '生成器还没接上')
    await mint.pipeline.retryState({ itemId: item.id, userId: me.id, key: request.params.key })
    options.notify()
    return { item: getItem(mint.db, item.id) }
  })


  // ledger ---------------------------------------------------------------

  app.get('/mint/ledger/pubkey', async () => ({ publicKey: mint.ledger.publicKeyPem() }))

  app.get<{ Querystring: { definitionId?: string } }>('/mint/ledger/export', async (request) => {
    user(request)
    const definitionId = request.query.definitionId
    return {
      publicKey: mint.ledger.publicKeyPem(),
      complete: definitionId === undefined,
      events: mint.ledger.export(definitionId),
    }
  })
}

