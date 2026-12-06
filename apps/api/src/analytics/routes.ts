import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import type { Analytics, ClientEvent } from './service.js'

export interface AnalyticsRouteOptions {
  analytics: Analytics
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

export const trackRoutes: FastifyPluginAsync<AnalyticsRouteOptions> = async (app, options) => {
  app.post<{ Body: { events?: unknown } }>('/track', async (request, reply) => {
    const raw = request.body?.events
    if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, 'invalid_input', 'events is required')
    if (raw.length > 50) throw new HttpError(400, 'invalid_input', 'at most 50 events per batch')
    const events: ClientEvent[] = []
    for (const item of raw) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, 'invalid_input', 'each event must be an object')
      const event = item as Record<string, unknown>
      events.push({
        name: String(event.name ?? ''),
        ...(event.props === undefined ? {} : { props: event.props }),
        ...(typeof event.path === 'string' ? { path: event.path } : {}),
        ...(typeof event.at === 'number' ? { at: event.at } : {}),
      })
    }
    const user = options.resolveUser(request)
    const userAgent = Array.isArray(request.headers['user-agent']) ? request.headers['user-agent'][0] : request.headers['user-agent']
    try {
      const accepted = options.analytics.capture(user?.id ?? null, events, {
        sessionId: user?.sessionId ?? null,
        userAgent: userAgent ?? null,
      })
      return reply.code(202).send({ accepted })
    } catch (error) {
      throw new HttpError(400, 'invalid_input', error instanceof Error ? error.message : String(error))
    }
  })
}
