import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser, Accounts } from '../auth.js'
import { HttpError } from '../tasks.js'
import type { Groups } from './service.js'

export interface GroupRouteOptions {
  groups: Groups
  auth: Accounts
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

const id = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') throw new HttpError(400, 'invalid_input', '缺少编号')
  return text
}

export const groupRoutes: FastifyPluginAsync<GroupRouteOptions> = async (app, options) => {
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    return found
  }

  app.get('/groups', async (request) => {
    const me = user(request)
    return options.groups.list(me.id)
  })

  app.post<{ Body: { name?: unknown; memberIds?: unknown } }>('/groups', async (request, reply) => {
    const me = user(request)
    const name = typeof request.body?.name === 'string' ? request.body.name : ''
    const memberIds = Array.isArray(request.body?.memberIds)
      ? request.body.memberIds.filter((item): item is string => typeof item === 'string')
      : []
    return reply.code(201).send(options.groups.create(me, name, memberIds))
  })

  app.post<{ Body: { code?: unknown } }>('/groups/face', async (request) => {
    const me = user(request)
    return options.groups.faceInput(me, request.body?.code)
  })

  app.get<{ Params: { code: string } }>('/groups/face/:code', async (request) => {
    const me = user(request)
    return options.groups.facePoll(me, request.params.code)
  })

  app.post<{ Params: { code: string } }>('/groups/face/:code/enter', async (request) => {
    const me = user(request)
    return options.groups.faceEnter(me, request.params.code)
  })

  app.get<{ Params: { id: string }; Querystring: { since?: string; peek?: string } }>('/groups/:id', async (request) => {
    const me = user(request)
    const since = Number(request.query.since)
    return { group: options.groups.view(me.id, request.params.id, Number.isFinite(since) && since > 0 ? since : undefined, request.query.peek === '1') }
  })

  app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string } }>('/groups/:id/messages', async (request) => {
    const me = user(request)
    const before = Number(request.query.before)
    const limit = Math.min(200, Math.max(20, Number(request.query.limit) || 100))
    return { messages: options.groups.messagesPage(me.id, request.params.id, Number.isFinite(before) && before > 0 ? before : undefined, limit) }
  })

  app.post<{ Params: { id: string } }>('/groups/:id/join', async (request) => {
    const me = user(request)
    return options.groups.join(me, request.params.id)
  })

  app.post<{ Params: { id: string }; Body?: { newOwnerId?: unknown } }>('/groups/:id/leave', async (request) => {
    const me = user(request)
    const newOwnerId = typeof request.body?.newOwnerId === 'string' ? request.body.newOwnerId : undefined
    return options.groups.leave(me, request.params.id, newOwnerId)
  })

  app.patch<{ Params: { id: string }; Body: { name?: unknown } }>('/groups/:id', async (request) => {
    const me = user(request)
    if (typeof request.body?.name !== 'string') throw new HttpError(400, 'invalid_input', '缺少群名')
    return options.groups.rename(me, request.params.id, request.body.name)
  })

  app.post<{ Params: { id: string }; Body: { userId?: unknown } }>('/groups/:id/owner', async (request) => {
    const me = user(request)
    return options.groups.transfer(me, request.params.id, id(request.body?.userId))
  })

  app.post<{ Params: { id: string }; Body: { userId?: unknown } }>('/groups/:id/members', async (request, reply) => {
    const me = user(request)
    return reply.code(201).send(options.groups.addMember(me, request.params.id, id(request.body?.userId)))
  })

  app.delete<{ Params: { id: string; userId: string } }>('/groups/:id/members/:userId', async (request) => {
    const me = user(request)
    return options.groups.removeMember(me, request.params.id, request.params.userId)
  })

  app.post<{ Params: { id: string }; Body: { muted?: unknown } }>('/groups/:id/mute', async (request) => {
    const me = user(request)
    if (typeof request.body?.muted !== 'boolean') throw new HttpError(400, 'invalid_input', 'muted must be boolean')
    return options.groups.setMuted(me, request.params.id, request.body.muted)
  })

  app.get<{ Params: { id: string } }>('/groups/:id/limits', async (request) => {
    const me = user(request)
    return options.groups.limits(me.id, request.params.id)
  })

  app.put<{ Params: { id: string }; Body: { points?: unknown } }>('/groups/:id/limits', async (request) => {
    const session = await options.auth.browserUser(request.headers)
    if (!session) throw new HttpError(403, 'owner_session_only', '上限只能由本人在浏览器里改')
    const raw = request.body?.points
    if (raw !== null && typeof raw !== 'number') throw new HttpError(400, 'invalid_input', 'points must be a number or null')
    return options.groups.setLimit(session, request.params.id, raw, String(request.headers['user-agent'] ?? ''))
  })

  app.post<{ Params: { id: string }; Body: { text?: unknown; attachments?: unknown; clientId?: unknown; typing?: unknown } }>('/groups/:id/messages', async (request, reply) => {
    const me = user(request)
    const text = typeof request.body?.text === 'string' ? request.body.text : ''
    const attachments = Array.isArray(request.body?.attachments)
      ? request.body.attachments.filter((item): item is string => typeof item === 'string').slice(0, 10)
      : undefined
    const clientId = typeof request.body?.clientId === 'string' ? request.body.clientId.slice(0, 64) : undefined
    const typing = typeof request.body?.typing === 'boolean' ? request.body.typing : undefined
    const result = await options.groups.send(me, request.params.id, text, attachments, clientId, typing)
    return reply.code(202).send(result)
  })
}
