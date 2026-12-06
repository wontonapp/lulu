import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { Db } from '../db.js'
import type { GenScheduler } from '../gen/scheduler.js'
import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import { ownedOrder, viewOrder } from './orders.js'

export interface OrderEventOptions {
  db: Db
  scheduler: GenScheduler
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

/**
 * One order's progress for its owner: a full order view on every scheduler
 * change, coalesced to 400ms. The queue stream stays public and de-identified;
 * this one carries the user's own drafts and errors.
 */
export const orderEventRoutes: FastifyPluginAsync<OrderEventOptions> = async (app, options) => {
  app.get<{ Params: { id: string } }>('/mint/orders/:id/events', async (request, reply) => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    const me = found
    const order = ownedOrder(options.db, me.id, request.params.id)
    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    let last = ''
    const send = (): void => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return
      const text = JSON.stringify({ type: 'order', order: viewOrder(options.db, ownedOrder(options.db, me.id, order.id)) })
      if (text === last) return
      last = text
      reply.raw.write(`data: ${text}\n\n`)
    }
    send()
    let timer: NodeJS.Timeout | undefined
    let cleaned = false
    const unsubscribe = options.scheduler.subscribe(() => {
      if (timer) return
      timer = setTimeout(() => {
        timer = undefined
        try {
          send()
        } catch {
          // A deleted order closes the stream on the next change.
        }
      }, 400)
    })
    const beat = setInterval(() => {
      if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(': keep-alive\n\n')
    }, 10_000)
    beat.unref()
    const cleanup = (): void => {
      if (cleaned) return
      cleaned = true
      unsubscribe()
      clearInterval(beat)
      clearTimeout(timer)
    }
    request.raw.on('close', cleanup)
    reply.raw.on('close', cleanup)
  })
}
