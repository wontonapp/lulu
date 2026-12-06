import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import type { WechatService } from './service.js'
import { WechatError } from './types.js'

export interface WechatRouteOptions {
  wechat: WechatService
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

export const wechatRoutes: FastifyPluginAsync<WechatRouteOptions> = async (app, options) => {
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    return found
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof WechatError) {
      return reply.code(error.statusCode).send({ error: { code: error.category, category: error.category, message: error.message } })
    }
    const failure = error as Error & { statusCode?: number; code?: string }
    const status = error instanceof HttpError ? error.statusCode : failure.statusCode ?? 500
    return reply.code(status).send({ error: { code: failure.code ?? 'internal', message: failure.message || 'internal error' } })
  })

  app.get('/wechat', async (request) => {
    const me = user(request)
    return { link: options.wechat.view(me.id), login: options.wechat.currentLogin(me.id) }
  })

  app.post('/wechat/link', async (request, reply) => {
    const me = user(request)
    const login = await options.wechat.startLogin(me.id)
    return reply.code(201).send({ login })
  })

  app.get<{ Params: { id: string } }>('/wechat/link/:id', async (request) => {
    const me = user(request)
    return { login: options.wechat.login(me.id, request.params.id) }
  })

  app.post<{ Params: { id: string }; Body: { pin?: unknown } }>('/wechat/link/:id/pin', async (request) => {
    const me = user(request)
    const pin = typeof request.body?.pin === 'string' ? request.body.pin.trim() : ''
    if (!pin) throw new WechatError('invalid_input', '先填手机上的数字')
    return { login: options.wechat.submitPin(me.id, request.params.id, pin) }
  })

  app.delete<{ Params: { id: string } }>('/wechat/link/:id', async (request) => {
    const me = user(request)
    options.wechat.cancelLogin(me.id, request.params.id)
    return { cancelled: true }
  })

  app.post('/wechat/rebind', async (request, reply) => {
    const me = user(request)
    await options.wechat.disconnect(me.id)
    const login = await options.wechat.startLogin(me.id)
    return reply.code(201).send({ login })
  })

  app.delete('/wechat', async (request) => {
    const me = user(request)
    await options.wechat.disconnect(me.id)
    return { disconnected: true }
  })

  app.patch<{ Body: { notify?: unknown; notifyAgent?: unknown } }>('/wechat', async (request) => {
    const me = user(request)
    const notify = request.body?.notify
    const agent = request.body?.notifyAgent
    if (typeof notify !== 'boolean' && typeof agent !== 'boolean') throw new WechatError('invalid_input', 'notify 是布尔值')
    options.wechat.setNotify(me.id, typeof notify === 'boolean' ? notify : undefined, typeof agent === 'boolean' ? agent : undefined)
    return { link: options.wechat.view(me.id) }
  })
}
