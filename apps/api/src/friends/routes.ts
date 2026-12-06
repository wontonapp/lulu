import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import type { Dms } from './dm.js'
import type { Friends } from './service.js'

export interface FriendRouteOptions {
  friends: Friends
  dms: Dms
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

const id = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') throw new HttpError(400, 'invalid_input', '缺少编号')
  return text
}

export const friendRoutes: FastifyPluginAsync<FriendRouteOptions> = async (app, options) => {
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    return found
  }

  app.get<{ Querystring: { q?: string } }>('/contacts', async (request) => {
    const me = user(request)
    return { ...options.friends.list(me.id), me: options.friends.card(me.id, me.id).card }
  })

  app.get<{ Querystring: { q?: string } }>('/contacts/search', async (request) => {
    const me = user(request)
    return options.friends.search(me.id, typeof request.query.q === 'string' ? request.query.q : '')
  })

  app.get<{ Params: { userId: string } }>('/contacts/:userId/card', async (request) => {
    const me = user(request)
    return options.friends.card(me.id, request.params.userId)
  })

  app.post<{ Body: { userId?: unknown } }>('/contacts/requests', async (request, reply) => {
    const me = user(request)
    return reply.code(201).send(options.friends.request(me.id, id(request.body?.userId)))
  })

  app.post<{ Params: { userId: string } }>('/contacts/requests/:userId/accept', async (request) => {
    const me = user(request)
    options.friends.accept(me.id, request.params.userId)
    return { accepted: true }
  })

  app.post<{ Params: { userId: string } }>('/contacts/requests/:userId/decline', async (request) => {
    const me = user(request)
    options.friends.decline(me.id, request.params.userId)
    return { declined: true }
  })

  app.delete<{ Params: { userId: string } }>('/contacts/:userId', async (request) => {
    const me = user(request)
    options.friends.remove(me.id, request.params.userId)
    return { removed: true }
  })

  app.patch<{ Params: { userId: string }; Body: { starred?: unknown } }>('/contacts/:userId', async (request) => {
    const me = user(request)
    if (typeof request.body?.starred !== 'boolean') throw new HttpError(400, 'invalid_input', 'starred must be boolean')
    options.friends.star(me.id, request.params.userId, request.body.starred)
    return { starred: request.body.starred }
  })

  app.post<{ Params: { userId: string } }>('/contacts/:userId/block', async (request) => {
    const me = user(request)
    options.friends.block(me.id, request.params.userId)
    return { blocked: true }
  })

  app.delete<{ Params: { userId: string } }>('/contacts/:userId/block', async (request) => {
    const me = user(request)
    options.friends.unblock(me.id, request.params.userId)
    return { blocked: false }
  })

  app.post<{ Params: { userId: string } }>('/contacts/:userId/dm', async (request, reply) => {
    const me = user(request)
    return reply.code(201).send(options.dms.open(me, request.params.userId))
  })

  app.get('/dms', async (request) => {
    const me = user(request)
    return options.dms.list(me.id)
  })

  app.get<{ Params: { taskId: string }; Querystring: { since?: string; peek?: string } }>('/dms/:taskId', async (request) => {
    const me = user(request)
    const since = Number(request.query.since)
    return { dm: options.dms.view(me.id, request.params.taskId, Number.isFinite(since) && since > 0 ? since : undefined, request.query.peek === '1') }
  })

  app.get<{ Params: { taskId: string }; Querystring: { before?: string; limit?: string } }>('/dms/:taskId/messages', async (request) => {
    const me = user(request)
    const before = Number(request.query.before)
    const limit = Math.min(200, Math.max(20, Number(request.query.limit) || 100))
    return { messages: options.dms.messagesPage(me.id, request.params.taskId, Number.isFinite(before) && before > 0 ? before : undefined, limit) }
  })

  app.post<{ Params: { taskId: string } }>('/dms/:taskId/intro', async (request) => {
    const me = user(request)
    options.dms.markIntroSeen(me.id, request.params.taskId)
    return { seen: true }
  })

  app.post<{ Params: { taskId: string }; Body: { text?: unknown; attachments?: unknown; clientId?: unknown; typing?: unknown } }>('/dms/:taskId/messages', async (request, reply) => {
    const me = user(request)
    const text = typeof request.body?.text === 'string' ? request.body.text : ''
    const attachments = Array.isArray(request.body?.attachments)
      ? request.body.attachments.filter((item): item is string => typeof item === 'string').slice(0, 10)
      : undefined
    const clientId = typeof request.body?.clientId === 'string' ? request.body.clientId.slice(0, 64) : undefined
    const typing = typeof request.body?.typing === 'boolean' ? request.body.typing : undefined
    const result = await options.dms.send(me, request.params.taskId, text, attachments, clientId, typing)
    return reply.code(202).send(result)
  })

  app.post<{ Params: { taskId: string } }>('/dms/:taskId/handback', async (request) => {
    const me = user(request)
    return options.dms.handback(me, request.params.taskId)
  })

  app.post<{ Params: { taskId: string } }>('/dms/:taskId/ask-human', async (request) => {
    const me = user(request)
    return options.dms.askHuman(me, request.params.taskId)
  })

  app.post<{ Params: { taskId: string } }>('/dms/:taskId/draft', async (request) => {
    const me = user(request)
    return options.dms.draft(me, request.params.taskId)
  })
}
