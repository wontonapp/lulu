import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import { authGuards } from '../route-auth.js'
import { HttpError, type TaskManager } from '../tasks.js'
import type { Db } from '../db.js'
import { connected as platformConnected } from '../onboarding/checklist.js'
import { CATALOG, catalogView } from './catalog.js'
import type { ConnectorService } from './service.js'
import { ConnectorError } from './types.js'
import type { ConnectorStore } from './store.js'
import type { Analytics } from '../analytics/service.js'
import type { SpeechStyleService } from '../speech-style/service.js'

export interface ConnectorRouteOptions {
  connectors: ConnectorService
  store: ConnectorStore
  resolveUser: (request: FastifyRequest) => SessionUser | null
  analytics: Analytics
  db: Db
  tasks: TaskManager
  styles: SpeechStyleService
  onboardingFinished?: () => void
}

function stringMap(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'string')
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

export const connectorRoutes: FastifyPluginAsync<ConnectorRouteOptions> = async (app, options) => {
  const { user } = authGuards(options.resolveUser)

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ConnectorError) {
      return reply.code(error.category === 'invalid_input' ? 400 : 422).send({ error: { code: 'connector_error', category: error.category, message: error.message } })
    }
    const failure = error as Error & { statusCode?: number; code?: string }
    const status = error instanceof HttpError ? error.statusCode : failure.statusCode ?? 500
    return reply.code(status).send({ error: { code: failure.code ?? 'internal', message: failure.message || 'internal error' } })
  })

  app.get('/connectors', async (request) => {
    const me = user(request)
    options.connectors.ensureBuiltin(me.id)
    return { connectors: options.store.list(me.id), catalog: catalogView() }
  })

  app.post<{ Body: Record<string, unknown> }>('/connectors/preview', async (request) => {
    const me = user(request)
    const body = request.body ?? {}
    if (body.fields !== undefined && !stringMap(body.fields)) throw new ConnectorError('invalid_input', 'fields 要是字符串对象')
    return options.connectors.preview(me.id, {
      catalogId: str(body.catalogId),
      url: str(body.url),
      npm: str(body.npm),
      git: str(body.git),
      commit: str(body.commit),
      source: str(body.source),
      ref: str(body.ref),
      fields: (body.fields ?? {}) as Record<string, string>,
      oauthId: str(body.oauthId),
    })
  })

  app.post('/connectors/preview/skill-zip', async (request) => {
    const me = user(request)
    const file = await request.file()
    if (!file) throw new ConnectorError('connect_failed', '没收到压缩包')
    const dir = await mkdtemp(path.join(os.tmpdir(), 'connector-zip-'))
    const target = path.join(dir, 'skill.zip')
    await pipeline(file.file, createWriteStream(target))
    try {
      const fields: Record<string, string> = {}
      for (const [key, value] of Object.entries(file.fields)) {
        if (value && typeof value === 'object' && 'value' in value && typeof value.value === 'string') fields[key] = value.value
      }
      return await options.connectors.previewZip(me.id, target, fields)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  app.post<{ Body: { previewId?: string; name?: string; domains?: string[] } }>('/connectors', async (request, reply) => {
    const me = user(request)
    const previewId = str(request.body?.previewId)
    if (!previewId) throw new ConnectorError('connect_failed', '缺 previewId')
    const result = await options.connectors.install(me.id, previewId, {
      name: str(request.body?.name),
      domains: Array.isArray(request.body?.domains) ? request.body.domains.map(String) : undefined,
    })
    if (result.error) options.analytics.track(me, 'connector.failed', { catalog: result.catalogId || 'unknown', reason: result.error.category })
    else {
      options.analytics.track(me, 'connector.connected', { catalog: result.catalogId || 'unknown' })
      if (result.catalogId === 'wecom') options.analytics.track(me, 'wechat.bound', { catalog: result.catalogId || 'unknown' })
      const platform = platformConnected(options.db, me.id, result.catalogId)
      if (platform.resolved) {
        if (platform.finished) {
          options.analytics.track(me, 'onboarding.step', { step: 'completed' })
          options.analytics.track(me, 'onboarding.completed', {})
          options.onboardingFinished?.()
        }
        await options.tasks.message(me, options.db.ensureMainTask(me.id).id, '连好了')
      }
    }
    return reply.code(201).send(result)
  })

  app.patch<{ Params: { id: string }; Body: { values?: Record<string, string>; domains?: string[]; name?: string; enabled?: boolean } }>(
    '/connectors/:id',
    async (request) => {
      const me = user(request)
      const body = request.body ?? {}
      if (body.values !== undefined && !stringMap(body.values)) throw new ConnectorError('invalid_input', 'values 要是字符串对象')
      if (body.domains !== undefined && (!Array.isArray(body.domains) || !body.domains.every((entry) => typeof entry === 'string'))) throw new ConnectorError('invalid_input', 'domains 要是字符串数组')
      if (typeof body.enabled === 'boolean') {
        const connector = await options.connectors.setEnabled(me.id, request.params.id, body.enabled)
        if (!body.enabled) {
          options.analytics.track(me, 'connector.disconnected', { catalog: connector.catalogId ?? 'unknown' })
          options.styles.clear(me.id, request.params.id)
        }
        return { connector }
      }
      if (body.values && Object.keys(body.values).length > 0) {
        const result = await options.connectors.replaceSecret(me.id, request.params.id, body.values)
        return { ...result, connector: options.store.view(me.id, request.params.id) }
      }
      if (Array.isArray(body.domains)) {
        const domains = await options.connectors.changeDomains(me.id, request.params.id, body.domains.map(String))
        return { ok: true, domains }
      }
      return { connector: options.store.view(me.id, request.params.id) }
    },
  )

  app.delete<{ Params: { id: string } }>('/connectors/:id', async (request) => {
    const me = user(request)
    const catalogId = options.store.view(me.id, request.params.id)?.catalogId
    const removed = await options.connectors.disconnect(me.id, request.params.id)
    options.styles.clear(me.id, request.params.id)
    if (removed) options.analytics.track(me, 'connector.disconnected', { catalog: catalogId || 'unknown' })
    return { removed }
  })

  app.post<{ Params: { id: string } }>('/connectors/:id/test', async (request) => {
    const me = user(request)
    const result = await options.connectors.test(me.id, request.params.id)
    return { ok: result.ok, tools: result.tools.length, error: result.error }
  })

  app.post<{ Params: { id: string }; Body: { tool?: string; args?: Record<string, unknown> } }>('/connectors/:id/call', async (request) => {
    const me = user(request)
    const tool = str(request.body?.tool)
    if (!tool) throw new ConnectorError('connect_failed', '缺 tool')
    return { result: await options.connectors.callTool(me.id, request.params.id, `cb-${Date.now().toString(36)}`, tool, request.body?.args ?? {}) }
  })

  app.get<{ Params: { id: string } }>('/connectors/:id/diff', async (request) => {
    const me = user(request)
    return options.connectors.diff(me.id, request.params.id)
  })

  app.post<{ Params: { id: string } }>('/connectors/:id/update', async (request) => {
    const me = user(request)
    await options.connectors.update(me.id, request.params.id)
    if (options.styles.view(me.id)?.connectorId === request.params.id) void options.styles.refresh(me.id).catch(() => undefined)
    return { connector: options.store.view(me.id, request.params.id) }
  })

  app.get('/connectors/catalog', async () => ({ catalog: catalogView(), all: CATALOG.length }))

  app.get<{ Querystring: { q?: string; source?: string; cursor?: string } }>('/connectors/market', async (request) => {
    user(request)
    const source = str(request.query.source)
    if (source && !options.connectors.index.sources.some((entry) => entry.id === source)) {
      throw new ConnectorError('connect_failed', `没有这个来源：${source}`)
    }
    const page = await options.connectors.index.search(request.query.q ?? '', source, str(request.query.cursor))
    return { ...page, sources: options.connectors.index.sources }
  })

  app.get<{ Params: { source: string; '*': string } }>('/connectors/market/:source/*', async (request) => {
    user(request)
    const entry = options.connectors.index.item(request.params.source, request.params['*'])
    return { item: entry, spec: await options.connectors.index.resolve(entry.source, entry.ref) }
  })

  app.post<{ Body: { source?: string; ref?: string; fields?: Record<string, string>; oauthId?: string } }>('/connectors/market/preview', async (request) => {
    const me = user(request)
    const source = str(request.body?.source)
    const ref = str(request.body?.ref)
    if (request.body?.fields !== undefined && !stringMap(request.body.fields)) throw new ConnectorError('invalid_input', 'fields 要是字符串对象')
    if (!source || !ref) throw new ConnectorError('connect_failed', '缺来源或条目')
    return options.connectors.preview(me.id, { source, ref, fields: request.body?.fields ?? {}, oauthId: str(request.body?.oauthId) })
  })

  /** A real click on a recommendation card approves one item for that task. */
  app.post<{ Params: { id: string }; Body: { source?: string; ref?: string; taskId?: string } }>('/connectors/catalog/proposals/:id/confirm', async (request) => {
    const me = user(request)
    const source = str(request.body?.source)
    const ref = str(request.body?.ref)
    const taskId = str(request.body?.taskId)
    if (!source || !ref || !taskId) throw new ConnectorError('invalid_input', '缺来源、条目或对话')
    return { text: options.connectors.confirmProposal(me.id, taskId, request.params.id, source, ref) }
  })

  app.get('/connectors/oauth/client.json', async (_request, reply) => {
    const origin = options.connectors.oauthOrigin
    if (!origin) return reply.code(404).send({ error: { code: 'connector_error', message: '还没配置授权回调域名' } })
    const url = `${origin}/api/connectors/oauth/client.json`
    reply.header('cache-control', 'public, max-age=3600')
    return {
      client_id: url,
      client_name: '噜噜',
      client_uri: origin,
      redirect_uris: [`${origin}/api/connectors/oauth/callback`],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }
  })

  app.post<{ Body: { previewId?: string } }>('/connectors/oauth/start', async (request) => {
    const me = user(request)
    const previewId = str(request.body?.previewId)
    if (!previewId) throw new ConnectorError('connect_failed', '缺 previewId')
    if (!me.sessionId) throw new ConnectorError('connect_failed', '这个会话不能发起授权')
    return { authUrl: await options.connectors.startOauth(me.id, me.sessionId, previewId), previewId }
  })

  app.post<{ Body: { previewId?: string } }>('/connectors/oauth/resume', async (request) => {
    const me = user(request)
    const previewId = str(request.body?.previewId)
    if (!previewId || !me.sessionId) throw new ConnectorError('connect_failed', '缺预览或会话')
    return options.connectors.resumeOauth(me.id, me.sessionId, previewId)
  })

  app.get<{ Querystring: { code?: string; state?: string; iss?: string } }>('/connectors/oauth/callback', async (request, reply) => {
    const origin = options.connectors.oauthOrigin
    const back = `${origin}/settings/connect/oauth`
    try {
      const code = str(request.query.code)
      const state = str(request.query.state)
      const iss = str(request.query.iss)
      if (!code || !state) throw new ConnectorError('connect_failed', '回调缺 code 或 state')
      if (!iss) throw new ConnectorError('connect_failed', '回调缺 iss')
      const me = user(request)
      if (!me.sessionId) throw new ConnectorError('connect_failed', '会话对不上，重新授权')
      await options.connectors.finishOauth(state, code, me.sessionId, iss)
      return reply.redirect(`${back}?oauth=ok`, 303)
    } catch (error) {
      const message = error instanceof ConnectorError ? error.message : '授权失败'
      return reply.redirect(`${back}?oauth_error=${encodeURIComponent(message)}`, 303)
    }
  })
}
