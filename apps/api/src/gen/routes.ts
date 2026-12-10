import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import type { Db } from '../db.js'
import { authGuards } from '../route-auth.js'
import { HttpError } from '../tasks.js'
import type { MintMedia } from './media.js'
import type { GenScheduler } from './scheduler.js'

export interface GenRouteOptions {
  db: Db
  scheduler: GenScheduler
  media: MintMedia
  resolveUser: (request: FastifyRequest) => SessionUser | null
  sessionOf: (request: FastifyRequest) => Promise<string | null>
  track: (userId: string, sessionId: string | null, close: () => void, evict: () => void) => () => void
}

export const genRoutes: FastifyPluginAsync<GenRouteOptions> = async (app, options) => {
  const { member, admin } = authGuards(options.resolveUser)

  app.get('/mint/queue', async (request) => options.scheduler.snapshot(admin(request).id))

  /** The queue page's reconnect button; the snapshot says what answered. */
  app.post('/mint/queue/probe', async (request) => {
    const me = admin(request)
    await options.scheduler.probeNow()
    return options.scheduler.snapshot(me.id)
  })

  app.get('/mint/queue/events', async (request, reply) => {
    const me = admin(request)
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
    const send = (): void => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return
      reply.raw.write(`data: ${JSON.stringify({ type: 'queue', queue: options.scheduler.snapshot(me.id) })}\n\n`)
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
        send()
      }, 400)
    })
    const beat = setInterval(() => {
      void (async () => {
        if (cleaned || reply.raw.writableEnded || reply.raw.destroyed) return
        if (sessionId !== null && !options.db.authSession(sessionId)) return close()
        if (options.resolveUser(request)?.role !== 'admin') return close()
        reply.raw.write(': keep-alive\n\n')
      })()
    }, 10_000)
    beat.unref()
    request.raw.on('close', close)
  })


  app.get<{ Params: { id: string } }>('/mint/media/:id', async (request, reply) => {
    const me = member(request)
    const file = options.media.file(request.params.id)
    if (!file) throw new HttpError(404, 'not_found', '文件不存在')
    let allowed = me.role === 'admin'
    if (!allowed && file.item_id !== null) {
      const item = options.db.raw.prepare('SELECT manifest FROM item_definitions WHERE id = ?').get(file.item_id) as { manifest: string } | undefined
      allowed = item !== undefined && (JSON.parse(item.manifest) as { pending?: boolean }).pending !== true
    }
    if (!allowed && options.media.isOrderPhoto(file)) {
      const order = options.db.raw.prepare('SELECT user_id FROM mint_orders WHERE id = ?').get(file.order_id!) as { user_id: string } | undefined
      allowed = order?.user_id === me.id
    }
    if (!allowed && file.draft_id !== null) {
      const draft = options.db.raw.prepare('SELECT order_id FROM mint_drafts WHERE id = ?').get(file.draft_id) as { order_id: string } | undefined
      const order = draft ? (options.db.raw.prepare('SELECT user_id FROM mint_orders WHERE id = ?').get(draft.order_id) as { user_id: string } | undefined) : undefined
      // Before confirmation only the watermarked preview and its cover go out.
      allowed = order?.user_id === me.id && options.media.isDraftPreview(file)
    } else if (!allowed && file.pet_id !== null) {
      const pet = options.db.raw.prepare('SELECT owner_id FROM pets WHERE id = ?').get(file.pet_id) as { owner_id: string } | undefined
      allowed = pet?.owner_id === me.id
      // Reused showcase clips keep the first pet as owner; any pet with this clip may read it.
      if (!allowed) {
        allowed = options.db.raw
          .prepare('SELECT 1 FROM pet_transforms pt JOIN pets p ON p.id = pt.pet_id WHERE p.owner_id = ? AND pt.clips LIKE ? LIMIT 1')
          .get(me.id, `%${file.id}%`) !== undefined
      }
    }
    if (!allowed) throw new HttpError(403, 'not_owner', '这个草稿不是你的')
    return options.media.send(request, reply, file)
  })

}
