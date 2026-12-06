import { ANALYTICS_EVENTS, ANALYTICS_FEATURES } from '@cellar/shared'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { HttpError, type TaskManager } from '../tasks.js'
import { Experiments } from './experiments.js'
import { AnalyticsQuery, type Step } from './query.js'
import type { Analytics } from './service.js'

const PRESETS: Record<string, Step[]> = {
  onboarding: [
    { event: 'auth.register' },
    { event: 'onboarding.step', props: { step: 'pet_picked' } },
    { event: 'onboarding.step', props: { step: 'named' } },
    { event: 'message.sent', props: { kind: 'main' } },
  ],
  first_task: [
    { event: 'auth.register' },
    { event: 'message.sent', props: { kind: 'main' } },
    { event: 'task.started' },
    { event: 'task.finished' },
  ],
}

export interface AnalyticsAdminOptions {
  analytics: Analytics
  experiments: Experiments
  tasks: TaskManager
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

function int(raw: unknown, fallback: number, min: number, max: number): number {
  const value = Number(raw ?? fallback)
  if (!Number.isFinite(value)) return fallback
  return Math.min(Math.max(Math.floor(value), min), max)
}

export const analyticsAdminRoutes: FastifyPluginAsync<AnalyticsAdminOptions> = async (app, options) => {
  const admin = (request: FastifyRequest): SessionUser => {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', 'login required')
    if (user.role !== 'admin') throw new HttpError(403, 'forbidden', 'admin only')
    return user
  }
  const query = new AnalyticsQuery(options.tasks.deps.db)

  app.get<{ Querystring: { days?: string } }>('/admin/analytics/overview', async (request) => {
    admin(request)
    return query.overview(int(request.query.days, 30, 1, 365))
  })

  app.get<{ Querystring: { days?: string; withinHours?: string; preset?: string; steps?: string } }>('/admin/analytics/funnel', async (request) => {
    admin(request)
    const days = int(request.query.days, 14, 1, 365)
    const withinHours = int(request.query.withinHours, 24, 1, 168)
    let steps = request.query.preset ? PRESETS[request.query.preset] : undefined
    if (!steps && request.query.steps) {
      let parsed: Step[]
      try {
        parsed = JSON.parse(request.query.steps) as Step[]
      } catch {
        throw new HttpError(400, 'invalid_input', 'steps 不是合法 JSON')
      }
      if (!Array.isArray(parsed) || parsed.length === 0) throw new HttpError(400, 'invalid_input', 'steps 要是非空数组')
      for (const step of parsed) if (!Object.hasOwn(ANALYTICS_EVENTS, step.event)) throw new HttpError(400, 'invalid_input', `unknown event ${step.event}`)
      steps = parsed
    }
    if (!steps) throw new HttpError(400, 'invalid_input', '要给 preset 或 steps')
    const now = Date.now()
    return { steps: query.funnel(steps, now - days * 86_400_000, now, withinHours * 3_600_000) }
  })

  app.get<{ Querystring: { days?: string } }>('/admin/analytics/features', async (request) => {
    admin(request)
    const now = Date.now()
    return { features: query.features(now - int(request.query.days, 30, 1, 365) * 86_400_000) }
  })

  app.get<{ Params: { id: string }; Querystring: { before?: string; limit?: string } }>('/admin/analytics/users/:id/events', async (request) => {
    admin(request)
    const user = options.tasks.deps.db.user(request.params.id)
    if (!user) throw new HttpError(404, 'not_found', '用户不存在')
    const before = Number(request.query.before ?? Date.now() + 1)
    return {
      user: { id: user.id, username: user.username, displayName: user.display_name },
      events: query.timeline(user.id, Number.isFinite(before) ? before : Date.now() + 1, int(request.query.limit, 100, 1, 500)),
    }
  })

  app.get('/admin/analytics/catalog', async (request) => {
    admin(request)
    return {
      features: Object.entries(ANALYTICS_FEATURES).map(([key, label]) => ({ key, label })),
      events: Object.entries(ANALYTICS_EVENTS).map(([name, def]) => ({ name, feature: def.feature })),
      presets: Object.keys(PRESETS),
    }
  })

  app.get<{ Params: { id: string } }>('/admin/experiments/:id', async (request) => {
    admin(request)
    return { result: options.experiments.results(request.params.id) }
  })

  app.get<{ Params: { key: string } }>('/admin/experiments/key/:key', async (request) => {
    admin(request)
    const row = options.experiments.list().find((experiment) => experiment.key === request.params.key)
    if (!row) throw new HttpError(404, 'not_found', '实验不存在')
    return { result: options.experiments.results(row.id) }
  })

  app.get('/admin/experiments', async (request) => {
    admin(request)
    return { experiments: options.experiments.list() }
  })

  app.post<{ Body: Record<string, unknown> }>('/admin/experiments', async (request, reply) => {
    const me = admin(request)
    const experiment = options.experiments.create(me.id, request.body ?? {})
    return reply.code(201).send({ experiment })
  })

  app.post<{ Params: { id: string }; Body: { status?: unknown } }>('/admin/experiments/:id/status', async (request) => {
    admin(request)
    const status = request.body?.status
    if (status !== 'draft' && status !== 'running' && status !== 'stopped') throw new HttpError(400, 'invalid_input', 'status 只能是 draft、running 或 stopped')
    return { experiment: options.experiments.setStatus(request.params.id, status) }
  })

  app.get<{ Params: { key: string } }>('/experiments/:key', async (request) => {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', 'login required')
    return { key: request.params.key, ...options.experiments.variantFor(request.params.key, user) }
  })

  app.get<{ Querystring: { keys?: string } }>('/experiments', async (request) => {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', 'login required')
    const keys = (request.query.keys ?? '').split(',').map((key) => key.trim()).filter((key) => key !== '').slice(0, 20)
    return { variants: Object.fromEntries(keys.map((key) => [key, options.experiments.variantFor(key, user)])) }
  })
}
