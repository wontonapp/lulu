import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import type { ChannelHub } from './service.js'
import { CHANNELS, ChannelError, type ChannelName } from './types.js'

export interface ChannelRouteOptions {
  channels: ChannelHub
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

const STATUS: Record<ChannelError['kind'], number> = {
  invalid_input: 400,
  conflict: 409,
  not_bound: 409,
  unconfigured: 409,
  rate_limited: 429,
  credentials: 502,
  quota: 502,
  upstream: 502,
  send_timeout: 504,
  connect_failed: 503,
  kicked: 409,
}

function channelOf(value: string): ChannelName {
  if (!CHANNELS.includes(value as ChannelName)) throw new HttpError(404, 'not_found', '没有这个渠道')
  return value as ChannelName
}

export const channelRoutes: FastifyPluginAsync<ChannelRouteOptions> = async (app, options) => {
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    return found
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ChannelError) return reply.code(STATUS[error.kind]).send({ error: { code: error.kind, message: error.message } })
    const failure = error as Error & { statusCode?: number; code?: string }
    const status = error instanceof HttpError ? error.statusCode : failure.statusCode ?? 500
    return reply.code(status).send({ error: { code: failure.code ?? 'internal', message: failure.message || 'internal error' } })
  })

  app.get('/channels', async (request) => {
    const me = user(request)
    return { channels: options.channels.status(me.id) }
  })

  app.post<{ Params: { channel: string } }>('/channels/:channel/code', async (request, reply) => {
    const me = user(request)
    const code = await options.channels.createCode(me.id, channelOf(request.params.channel))
    return reply.code(201).send(code)
  })

  app.delete<{ Params: { channel: string } }>('/channels/:channel', async (request) => {
    const me = user(request)
    options.channels.unbind(me.id, channelOf(request.params.channel))
    return { unbound: true }
  })

  app.post<{ Params: { channel: string } }>('/channels/:channel/reconnect', async (request) => {
    const me = user(request)
    if (me.role !== 'admin') throw new HttpError(403, 'forbidden', '只有管理员能重连')
    await options.channels.reconnect(channelOf(request.params.channel))
    return { channels: options.channels.status(me.id) }
  })
}
