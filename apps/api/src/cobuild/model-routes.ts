import type { CobuildRole } from '@cellar/shared'
import { COBUILD_ROLES } from '@cellar/shared'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { ModelError } from '../models/types.js'
import type { ModelService } from '../models/service.js'
import type { ModelStore } from '../models/store.js'
import { HttpError } from '../tasks.js'

import type { OfficialModels } from './official-models.js'

export interface ModelRouteOptions {
  official: OfficialModels
  models: ModelService
  store: ModelStore
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

export const cobuildModelRoutes: FastifyPluginAsync<ModelRouteOptions> = async (app, options) => {
  const admin = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    if (found.role !== 'admin') throw new HttpError(403, 'forbidden', '管理员才行')
    return found
  }
  const role = (raw: string): CobuildRole => {
    if (!COBUILD_ROLES.includes(raw as CobuildRole)) throw new HttpError(400, 'invalid_input', '角色不对')
    return raw as CobuildRole
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ModelError) return reply.code(422).send({ error: { code: 'model_error', category: error.category, message: error.message } })
    const failure = error as Error & { statusCode?: number; code?: string }
    const status = error instanceof HttpError ? error.statusCode : failure.statusCode ?? 500
    return reply.code(status).send({ error: { code: failure.code ?? 'internal', message: failure.message || 'internal error' } })
  })

  app.get('/admin/model-providers', async (request) => {
    admin(request)
    return { providers: options.store.list('platform'), roles: options.official.roles() }
  })

  app.post<{ Body: { name?: unknown; baseUrl?: unknown; key?: unknown } }>('/admin/model-providers', async (request, reply) => {
    admin(request)
    return reply.code(201).send(await options.official.createProvider(request.body ?? {}))
  })

  app.post<{ Params: { id: string } }>('/admin/model-providers/:id/test', async (request) => {
    admin(request)
    return { models: await options.models.test('platform', request.params.id) }
  })

  app.delete<{ Params: { id: string } }>('/admin/model-providers/:id', async (request) => {
    admin(request)
    options.official.removeProvider(request.params.id)
    return { removed: true }
  })

  app.put<{ Params: { role: string }; Body: Record<string, unknown> }>('/admin/cobuild-models/:role', async (request) => {
    const me = admin(request)
    options.official.save(role(request.params.role), request.body ?? {}, me.id)
    return { roles: options.official.roles() }
  })
}
