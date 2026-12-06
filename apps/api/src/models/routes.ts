import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import type { ModelService } from './service.js'
import type { ModelStore } from './store.js'
import { ModelError } from './types.js'

export interface ModelRouteOptions {
  models: ModelService
  store: ModelStore
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

export const modelRoutes: FastifyPluginAsync<ModelRouteOptions> = async (app, options) => {
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    return found
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ModelError) {
      return reply.code(422).send({ error: { code: 'model_error', category: error.category, message: error.message } })
    }
    const failure = error as Error & { statusCode?: number; code?: string }
    const status = error instanceof HttpError ? error.statusCode : failure.statusCode ?? 500
    return reply.code(status).send({ error: { code: failure.code ?? 'internal', message: failure.message || 'internal error' } })
  })

  app.get('/models', async (request) => {
    const me = user(request)
    return { providers: options.store.list(me.id), choice: options.store.choice(me.id), allowNets: options.store.allowNets() }
  })

  app.post<{ Body: { name?: unknown; baseUrl?: unknown; key?: unknown } }>('/models/providers', async (request, reply) => {
    const me = user(request)
    const baseUrl = typeof request.body?.baseUrl === 'string' ? request.body.baseUrl.trim() : ''
    const key = typeof request.body?.key === 'string' ? request.body.key.trim() : ''
    if (!baseUrl || !key) throw new ModelError('connect_failed', '地址和 key 都要填')
    const result = await options.models.add(me.id, { baseUrl, key, ...(typeof request.body?.name === 'string' ? { name: request.body.name } : {}) })
    return reply.code(201).send(result)
  })

  app.post<{ Params: { id: string } }>('/models/providers/:id/test', async (request) => ({ models: await options.models.test(user(request).id, request.params.id) }))

  app.delete<{ Params: { id: string } }>('/models/providers/:id', async (request) => ({ removed: options.store.remove(user(request).id, request.params.id) }))

  app.put<{ Body: { providerId?: unknown; model?: unknown; contextWindow?: unknown; maxOutput?: unknown } }>('/models/choice', async (request) => {
    const me = user(request)
    const providerId = typeof request.body?.providerId === 'string' ? request.body.providerId : ''
    const model = typeof request.body?.model === 'string' ? request.body.model.trim() : ''
    if (!providerId || !model) throw new ModelError('upstream_error', '要选服务商和模型')
    const contextWindow = Number(request.body?.contextWindow)
    const maxOutput = Number(request.body?.maxOutput)
    options.models.choose(me.id, providerId, model, {
      ...(Number.isFinite(contextWindow) && contextWindow >= 2_000 ? { contextWindow: Math.round(contextWindow) } : {}),
      ...(Number.isFinite(maxOutput) && maxOutput >= 256 ? { maxOutput: Math.round(maxOutput) } : {}),
    })
    return { choice: options.store.choice(me.id), limits: options.models.limits(me.id, providerId, model) }
  })

  app.put<{ Body: { providerId?: unknown; model?: unknown; contextWindow?: unknown; maxOutput?: unknown } }>('/models/limits', async (request) => {
    const me = user(request)
    const providerId = typeof request.body?.providerId === 'string' ? request.body.providerId : ''
    const model = typeof request.body?.model === 'string' ? request.body.model.trim() : ''
    if (!providerId || !model) throw new ModelError('upstream_error', '要服务商和模型')
    if (!options.store.raw(me.id, providerId)) throw new ModelError('upstream_error', '没这个服务商')
    const contextWindow = Number(request.body?.contextWindow)
    const maxOutput = Number(request.body?.maxOutput)
    options.store.setLimits(me.id, providerId, model, {
      ...(Number.isFinite(contextWindow) && contextWindow >= 2_000 ? { contextWindow: Math.round(contextWindow) } : {}),
      ...(Number.isFinite(maxOutput) && maxOutput >= 256 ? { maxOutput: Math.round(maxOutput) } : {}),
    })
    return { limits: options.models.limits(me.id, providerId, model) }
  })

  app.delete('/models/choice', async (request) => {
    const me = user(request)
    options.store.choosePlatform(me.id)
    return { choice: null }
  })

  app.get('/admin/model-nets', async (request) => {
    const me = user(request)
    if (me.role !== 'admin') throw new HttpError(403, 'forbidden', '管理员才行')
    return { nets: options.store.allowNets() }
  })

  app.put<{ Body: { nets?: unknown } }>('/admin/model-nets', async (request) => {
    const me = user(request)
    if (me.role !== 'admin') throw new HttpError(403, 'forbidden', '管理员才行')
    const raw = typeof request.body?.nets === 'string' ? request.body.nets : Array.isArray(request.body?.nets) ? request.body.nets.join('\n') : ''
    return options.store.setAllowNets(raw)
  })
}
