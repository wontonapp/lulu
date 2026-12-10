import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { Db } from '../db.js'
import type { GenScheduler } from '../gen/scheduler.js'
import type { SessionUser } from '../auth.js'
import { authGuards } from '../route-auth.js'
import { ownedOrder, viewOrder } from './orders.js'

export interface OrderEventOptions {
  db: Db
  scheduler: GenScheduler
  resolveUser: (request: FastifyRequest) => SessionUser | null
  sessionOf: (request: FastifyRequest) => Promise<string | null>
  track: (userId: string, sessionId: string | null, close: () => void, evict: () => void) => () => void
}

/**
 * One order's progress for its owner: a full order view on every scheduler
 * change, coalesced to 400ms. The queue stream stays public and de-identified;
 * this one carries the user's own drafts and errors.
 */
export const orderEventRoutes: FastifyPluginAsync<OrderEventOptions> = async (app, options) => {
  const { user } = authGuards(options.resolveUser)

  app.get<{ Params: { id: string } }>('/mint/orders/:id/events', async (request, reply) => {
    const me = user(request)
    const order = ownedOrder(options.db, me.id, request.params.id)
    // Capture the session before the headers go out: the client can delete it
    // as soon as it sees them.
    const sessionId = await options.sessionOf(request)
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
    const close = (): void => {
      if (cleaned) return
      cleaned = true
      clearInterval(beat)
      clearTimeout(timer)
      unsubscribe()
      unregister()
      reply.raw.destroy()
    }
    const evict = (): void => {
      if (!cleaned) reply.raw.write('event: evicted\ndata: {}\n\n')
      close()
    }
    const unregister = options.track(me.id, sessionId, close, evict)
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
      void (async () => {
        if (cleaned || reply.raw.writableEnded || reply.raw.destroyed) return
        if (sessionId !== null && !options.db.authSession(sessionId)) return close()
        try {
          ownedOrder(options.db, me.id, order.id)
        } catch {
          return close()
        }
        reply.raw.write(': keep-alive\n\n')
      })()
    }, 10_000)
    beat.unref()
    request.raw.on('close', close)
  })
}
