import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { authGuards } from '../route-auth.js'
import type { ConnectorStore } from '../connectors/store.js'
import { StyleFailure, type SpeechStyleService } from './service.js'

export const speechStyleRoutes: FastifyPluginAsync<{
  styles: SpeechStyleService
  store: ConnectorStore
  resolveUser: (request: FastifyRequest) => SessionUser | null
}> = async (app, options) => {
  const { user } = authGuards(options.resolveUser)
  const fail = (error: unknown, reply: { code(code: number): { send(body: unknown): unknown } }): unknown => {
    if (!(error instanceof StyleFailure)) throw error
    const status = error.category === 'invalid_input' ? 400 : 409
    return reply.code(status).send({ error: { code: 'speech_style_error', category: error.category, message: error.message } })
  }

  app.get('/speech-style', async (request) => {
    const me = user(request)
    const row = options.styles.view(me.id)
    if (row) {
      const connector = options.store.view(me.id, row.connectorId)
      if (!connector || !connector.enabled) { options.styles.clear(me.id); return { style: null } }
    }
    return { style: row }
  })

  app.put<{ Body: { connectorId?: unknown } }>('/speech-style', async (request, reply) => {
    const me = user(request)
    const id = typeof request.body?.connectorId === 'string' ? request.body.connectorId : ''
    if (id === '') return reply.code(400).send({ error: { code: 'speech_style_error', category: 'invalid_input', message: '缺技能 id' } })
    try {
      const style = await options.styles.set(me.id, id)
      return reply.code(202).send({ style })
    } catch (error) { return fail(error, reply) }
  })

  app.delete('/speech-style', async (request, reply) => {
    options.styles.clear(user(request).id)
    return { cleared: true }
  })

  app.post('/speech-style/refresh', async (request, reply) => {
    try {
      const style = await options.styles.refresh(user(request).id)
      if (!style) return reply.send({ style: null })
      return reply.code(202).send({ style })
    } catch (error) { return fail(error, reply) }
  })
}
