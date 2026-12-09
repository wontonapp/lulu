import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { authGuards } from '../route-auth.js'
import { HttpError } from '../tasks.js'
import { cancelBounty, createBounty, deliverBounty, listBounties, rejectDelivery, settleBounty, takeBounty } from './bounties.js'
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

export interface MintRouteOptions {
  mint: Mint
  defaults: Defaults
  activities: Activities
  resolveUser: (request: FastifyRequest) => SessionUser | null
  analytics: Analytics
  /** Wakes queue and order streams after a route changed job state. */
  notify: () => void
}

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

  app.post<{ Params: { id: string }; Body: { authorPrice?: unknown; price?: unknown } }>('/mint/items/:id/list', async (request) => {
    const me = member(request)
    return { item: listItem(mint, me.id, request.params.id, request.body?.authorPrice ?? request.body?.price) }
  })

  app.post<{ Params: { id: string } }>('/mint/items/:id/delist', async (request) => {
    const me = member(request)
    return { item: delistItem(mint, me.id, request.params.id) }
  })

  app.post<{ Params: { id: string }; Body: { recipient?: unknown; expectedPrice?: unknown } }>('/mint/items/:id/buy', async (request, reply) => {
    const me = member(request)
    await options.defaults.ensure()
    const result = buyItem(mint, me.id, request.params.id, request.body?.recipient, request.body?.expectedPrice)
    return reply.code(201).send(result)
  })

  app.post<{ Params: { id: string }; Body: { to?: unknown; mode?: unknown; price?: unknown } }>('/mint/items/:id/operator', async (request) => {
    const me = member(request)
    return transferOperator(mint, me.id, request.params.id, request.body ?? {})
  })

  app.post<{ Params: { id: string } }>('/mint/items/:id/freeze', async (request) => {
    const me = admin(request)
    return freezeItem(mint, me.id, request.params.id)
  })

  app.post<{ Params: { id: string } }>('/mint/items/:id/unfreeze', async (request) => {
    admin(request)
    return { item: unfreezeItem(mint, request.params.id) }
  })

  // orders ---------------------------------------------------------------

  app.post<{ Body: Record<string, unknown> }>('/mint/orders', async (request, reply) => {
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

  app.post<{ Params: { id: string }; Body: { draftId?: unknown; name?: unknown } }>('/mint/orders/:id/confirm', async (request) => {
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

  app.post<{ Params: { id: string } }>('/mint/orders/:id/abandon', async (request) => {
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

  app.get('/mint/pets', async (request) => {
    const me = user(request)
    options.activities.onAccess(me.id)
    return { pets: petsOf(mint.db, me.id).map((pet) => viewPet(mint.db, pet)) }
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


  // bounties -------------------------------------------------------------

  app.get<{ Querystring: { status?: string; mine?: string } }>('/mint/bounties', async (request) => {
    const me = user(request)
    const mine = request.query.mine ?? 'all'
    if (!['poster', 'taker', 'all'].includes(mine)) throw new HttpError(400, 'invalid_input', 'mine 只能是 poster、taker 或 all')
    return { bounties: listBounties(mint, request.query.status ?? 'open', me.id, mine as 'poster' | 'taker' | 'all') }
  })

  app.post<{ Body: { title?: unknown; credits?: unknown } }>('/mint/bounties', async (request, reply) => {
    const me = member(request)
    const bounty = createBounty(mint, me.id, request.body?.title, request.body?.credits)
    options.analytics.track(me, 'bounty.created', {})
    return reply.code(201).send({ bounty })
  })

  app.post<{ Params: { id: string } }>('/mint/bounties/:id/take', async (request) => {
    const me = member(request)
    const bounty = takeBounty(mint, me.id, request.params.id)
    options.analytics.track(me, 'bounty.taken', {})
    return { bounty }
  })

  app.post<{ Params: { id: string }; Body: { deliverableRef?: unknown } }>('/mint/bounties/:id/deliver', async (request) => {
    const me = member(request)
    const bounty = deliverBounty(mint, me.id, request.params.id, request.body?.deliverableRef)
    options.analytics.track(me, 'bounty.delivered', {})
    return { bounty }
  })

  app.post<{ Params: { id: string; deliveryId: string } }>('/mint/bounties/:id/deliveries/:deliveryId/reject', async (request) => {
    const me = member(request)
    return { bounty: rejectDelivery(mint, me.id, request.params.id, request.params.deliveryId) }
  })

  app.post<{ Params: { id: string }; Body: { deliveryId?: unknown } }>('/mint/bounties/:id/settle', async (request) => {
    const me = member(request)
    const bounty = settleBounty(mint, me.id, request.params.id, request.body?.deliveryId)
    options.analytics.track(me, 'bounty.settled', {})
    return { bounty }
  })

  app.post<{ Params: { id: string } }>('/mint/bounties/:id/cancel', async (request) => {
    const me = member(request)
    return { bounty: cancelBounty(mint, me.id, request.params.id) }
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

