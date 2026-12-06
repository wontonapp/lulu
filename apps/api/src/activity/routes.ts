import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { authGuards } from '../route-auth.js'
import { HttpError } from '../tasks.js'
import type { Activities } from './service.js'
import type { Analytics } from '../analytics/service.js'

export interface ActivityRouteOptions {
  activities: Activities
  resolveUser: (request: FastifyRequest) => SessionUser | null
  analytics: Analytics
}

export const activityRoutes: FastifyPluginAsync<ActivityRouteOptions> = async (app, options) => {
  const { user, member, admin } = authGuards(options.resolveUser)

  app.get('/activities', async (request) => {
    const me = user(request)
    return { activities: options.activities.list(me.id) }
  })

  app.post<{ Params: { id: string } }>('/activities/:id/claim', async (request) => {
    const me = member(request)
    const result = options.activities.claim(me.id, request.params.id)
    options.analytics.track(me, 'checkin.done', {})
    return result
  })

  app.get<{ Querystring: { status?: string } }>('/admin/activities', async (request) => {
    admin(request)
    const status = request.query.status ?? 'all'
    if (!['active', 'ended', 'all'].includes(status)) throw new HttpError(400, 'invalid_input', 'status 只能是 active、ended 或 all')
    return { activities: options.activities.adminList(status as 'active' | 'ended' | 'all') }
  })

  app.post<{ Body: Record<string, unknown> }>('/admin/activities', async (request, reply) => {
    const me = admin(request)
    return reply.code(201).send({ activity: options.activities.create(me.id, request.body ?? {}) })
  })

  app.post<{ Params: { id: string } }>('/admin/activities/:id/end', async (request) => {
    admin(request)
    return { activity: options.activities.end(request.params.id) }
  })

  app.post<{ Params: { id: string } }>('/admin/activities/:id/grant-all', async (request) => {
    admin(request)
    return options.activities.grantAll(request.params.id)
  })
}
