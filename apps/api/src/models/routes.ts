import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import { MagpieError } from '../magpie.js'
import type { ModelService } from './service.js'
import type { ModelStore } from './store.js'
import { forgetVisionProbes } from '../vision.js'
import { classifyModelError, ModelError } from './types.js'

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
      return reply.code(error.category === 'model_service_down' ? 503 : 422).send({ error: { code: 'model_error', category: error.category, message: error.message } })
    }
    if (error instanceof MagpieError) {
      // A wrong admin key is the gateway being misconfigured, not the user's key.
      if (error.status === 401 || error.status === 403 || error.code === 'admin_key_required' || error.code === 'gateway_key_not_admin') {
        return reply.code(503).send({ error: { code: 'model_error', category: 'model_service_down', message: `模型网关没配对：${error.message}` } })
      }
      const category = classifyModelError(error.status, error.message)
      return reply.code(422).send({ error: { code: 'model_error', category, message: error.message } })
    }
    const failure = error as Error & { statusCode?: number; code?: string }
    const status = error instanceof HttpError ? error.statusCode : failure.statusCode ?? 500
    return reply.code(status).send({ error: { code: failure.code ?? 'internal', message: failure.message || 'internal error' } })
  })

  app.get('/models', async (request) => {
    const me = user(request)
    return { enabled: options.models.enabled, providers: await options.models.list(me.id), choice: options.models.choice(me.id) }
  })

  app.get('/models/presets', async (request) => ({ presets: await options.models.presets(user(request).id) }))

  app.post<{ Body: { preset?: unknown; name?: unknown; baseUrl?: unknown; zone?: unknown; key?: unknown } }>('/models/providers', async (request, reply) => {
    const me = user(request)
    const preset = typeof request.body?.preset === 'string' ? request.body.preset.trim() : ''
    const baseUrl = typeof request.body?.baseUrl === 'string' ? request.body.baseUrl.trim() : ''
    const key = typeof request.body?.key === 'string' ? request.body.key.trim() : ''
    if (!key) throw new ModelError('connect_failed', '要填 key')
    if (!preset && !baseUrl) throw new ModelError('connect_failed', '地址和 key 都要填')
    const result = await options.models.add(me.id, { key, ...(preset ? { preset } : {}), ...(typeof request.body?.zone === 'string' ? { zone: request.body.zone } : {}), ...(baseUrl ? { baseUrl } : {}), ...(typeof request.body?.name === 'string' ? { name: request.body.name } : {}) })
    return reply.code(201).send(result)
  })

  app.post<{ Params: { id: string } }>('/models/providers/:id/test', async (request) => options.models.test(user(request).id, request.params.id))

  app.get<{ Params: { id: string } }>('/models/providers/:id/models', async (request) => ({ models: await options.models.models(user(request).id, request.params.id) }))

  app.delete<{ Params: { id: string } }>('/models/providers/:id', async (request) => ({ removed: await options.models.remove(user(request).id, request.params.id) }))

  app.put<{ Body: { providerId?: unknown; model?: unknown } }>('/models/choice', async (request) => {
    const me = user(request)
    const providerId = typeof request.body?.providerId === 'string' ? request.body.providerId : ''
    const model = typeof request.body?.model === 'string' ? request.body.model.trim() : ''
    if (!providerId || !model) throw new ModelError('upstream_error', '要选服务商和模型')
    await options.models.choose(me.id, providerId, model)
    return { choice: options.store.choice(me.id) }
  })

  app.put<{ Body: { providerId?: unknown; model?: unknown; contextWindow?: unknown; maxOutput?: unknown } }>('/models/limits', async (request) => {
    const me = user(request)
    const providerId = typeof request.body?.providerId === 'string' ? request.body.providerId : ''
    const model = typeof request.body?.model === 'string' ? request.body.model.trim() : ''
    if (!providerId || !model) throw new ModelError('upstream_error', '要服务商和模型')
    const contextWindow = Number(request.body?.contextWindow)
    const maxOutput = Number(request.body?.maxOutput)
    options.models.setLimits(me.id, providerId, model, {
      ...(Number.isFinite(contextWindow) && contextWindow >= 2_000 ? { contextWindow: Math.round(contextWindow) } : {}),
      ...(Number.isFinite(maxOutput) && maxOutput >= 256 ? { maxOutput: Math.round(maxOutput) } : {}),
    })
    return { limits: await options.models.limits(me.id, providerId, model) }
  })

  app.delete('/models/choice', async (request) => {
    const me = user(request)
    options.store.clearChoice(me.id)
    forgetVisionProbes()
    return { choice: null }
  })

}
