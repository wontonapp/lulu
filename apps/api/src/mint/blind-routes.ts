import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { authGuards } from '../route-auth.js'
import { HttpError } from '../tasks.js'
import {
  assetsOf, buyResale, cancelResale, cancelTrade, decideTrade, getMachine, giftAsset,
  listMachines, offerTrade, openMachine, openRecords, resaleList, sellAsset, tradesFor,
} from './blind.js'
import type { Mint } from './service.js'
import { adminMachines, adminRemoveEntry, adminSaveMachine, adminSetEntry } from './blind-admin.js'
import type { Analytics } from '../analytics/service.js'

export interface BlindRouteOptions {
  mint: Mint
  resolveUser: (request: FastifyRequest) => SessionUser | null
  analytics: Analytics
}

export const blindRoutes: FastifyPluginAsync<BlindRouteOptions> = async (app, options) => {
  const { user, member, admin } = authGuards(options.resolveUser)

  app.get('/mint/machines', async (request) => {
    const me = user(request)
    options.mint.ensureUser(me.id)
    return { machines: listMachines(options.mint, me.id) }
  })

  app.get<{ Params: { id: string } }>('/mint/machines/:id', async (request) => {
    const me = user(request)
    options.mint.ensureUser(me.id)
    return { machine: getMachine(options.mint, me.id, request.params.id) }
  })

  app.post<{ Params: { id: string }; Body: { idempotencyKey?: unknown } }>('/mint/machines/:id/open', async (request) => {
    const me = member(request)
    const result = await openMachine(options.mint, me.id, request.params.id, request.body ?? {})
    options.analytics.track(me, 'gacha.opened', {})
    return result
  })

  app.get('/mint/opens', async (request) => ({ opens: openRecords(options.mint.db, user(request).id) }))

  app.post<{ Body: { kind?: unknown; id?: unknown; to?: unknown; confirmActive?: unknown } }>('/mint/gift', async (request) => {
    const me = member(request)
    const kind = request.body?.kind === 'potion' ? 'potion' : 'pet'
    return giftAsset(options.mint, me.id, kind, String(request.body?.id ?? ''), request.body?.to, request.body?.confirmActive === true)
  })

  app.get('/mint/resale', async (request) => ({ listings: resaleList(options.mint.db, user(request).id) }))

  app.post<{ Body: { kind?: unknown; id?: unknown; price?: unknown } }>('/mint/resale', async (request, reply) => {
    const me = member(request)
    const kind = request.body?.kind === 'potion' ? 'potion' : 'pet'
    return reply.code(201).send(sellAsset(options.mint, me.id, kind, String(request.body?.id ?? ''), request.body?.price))
  })

  app.post<{ Params: { id: string } }>('/mint/resale/:id/cancel', async (request) => cancelResale(options.mint, member(request).id, request.params.id))

  app.post<{ Params: { id: string } }>('/mint/resale/:id/buy', async (request) => buyResale(options.mint, member(request).id, request.params.id))

  app.get<{ Params: { username: string } }>('/mint/users/:username/assets', async (request) => assetsOf(options.mint.db, request.params.username))

  app.get('/mint/trades', async (request) => ({ trades: tradesFor(options.mint.db, user(request).id) }))

  app.post<{ Body: Record<string, unknown> }>('/mint/trades', async (request, reply) => {
    const me = member(request)
    const trade = offerTrade(options.mint, me.id, request.body ?? {})
    options.analytics.track(me, 'trade.created', {})
    return reply.code(201).send(trade)
  })

  app.post<{ Params: { id: string }; Body: { accept?: unknown } }>('/mint/trades/:id', async (request) => {
    const me = member(request)
    const result = decideTrade(options.mint, me.id, request.params.id, request.body?.accept !== false)
    options.analytics.track(me, 'trade.decided', { accept: request.body?.accept !== false })
    return result
  })
  app.delete<{ Params: { id: string } }>('/mint/trades/:id', async (request) => cancelTrade(options.mint, member(request).id, request.params.id))

  // ---- admin --------------------------------------------------------------

  app.get('/admin/blind/machines', async (request) => {
    admin(request)
    return { machines: adminMachines(options.mint.db) }
  })

  app.post<{ Body: Record<string, unknown> }>('/admin/blind/machines', async (request, reply) => {
    admin(request)
    return reply.code(201).send(adminSaveMachine(options.mint,request.body ?? {}))
  })

  app.post<{ Params: { id: string } }>('/admin/blind/machines/:id/entry', async (request) => {
    admin(request)
    return adminSetEntry(options.mint,request.params.id, request.body as Record<string, unknown>)
  })

  app.delete<{ Params: { id: string; itemId: string } }>('/admin/blind/machines/:id/entry/:itemId', async (request) => {
    admin(request)
    return adminRemoveEntry(options.mint,request.params.id, request.params.itemId)
  })
}
