import { readFile } from 'node:fs/promises'
import path from 'node:path'

import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { Analytics } from '../analytics/service.js'
import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import type { SessionUser } from '../auth.js'
import { authGuards } from '../route-auth.js'
import { HttpError } from '../tasks.js'
import { CATALOG, catalogEntry } from '../connectors/catalog.js'
import type { ConnectorService } from '../connectors/service.js'
import type { ConnectorStore } from '../connectors/store.js'
import type { ConnectorTool } from '@cellar/shared'
import { ConnectorError, type ConnectorView } from '../connectors/types.js'
import type { Paths } from '../paths.js'
import type { ModelService } from '../models/service.js'
import type { WechatService } from '../wechat/service.js'
import { localize, localizeLines, remember, toolInfos } from './describe.js'
import { checkWebhook, parseWebhooks, platformOf, serializeWebhooks, type WebhookPlatform } from './webhooks.js'

export interface ConnectRouteOptions {
  apiConfig: ApiConfig
  connectors: ConnectorService
  store: ConnectorStore
  paths: Paths
  db: Db
  models: ModelService
  wechat: WechatService
  analytics: Analytics
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

interface Row {
  key: string
  name: string
  summary: string
  status: 'linked' | 'installed' | 'available' | 'error' | 'off'
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function statusOf(row: ConnectorView): Row['status'] {
  if (!row.enabled) return 'off'
  return row.status === 'error' ? 'error' : 'installed'
}

/** Tool lines for a screen; live rows win, catalog samples cover uninstalled ones. */
function toolView(tools: ConnectorTool[]): { name: string; title?: string; description: string; write: boolean }[] {
  return toolInfos(tools).map(({ name, title, description, write }) => ({ name, ...(title ? { title } : {}), description, write }))
}

/** SKILL.md frontmatter description and the opening of its body. */
async function skillText(paths: Paths, userId: string, tools: ConnectorTool[]): Promise<{ description: string; body: string }> {
  const dir = tools.find((tool) => tool.dir)?.dir
  if (!dir) return { description: '', body: '' }
  try {
    const raw = await readFile(path.join(paths.home(userId), dir.replace(/^\/home\//, ''), 'SKILL.md'), 'utf8')
    return {
      description: /^description:\s*"?(.*?)"?$/m.exec(raw)?.[1]?.trim() ?? '',
      body: raw.split(/^---$/m).slice(2).join('---').trim().slice(0, 800),
    }
  } catch {
    return { description: '', body: '' }
  }
}

export const connectRoutes: FastifyPluginAsync<ConnectRouteOptions> = async (app, options) => {
  const { user } = authGuards(options.resolveUser)

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ConnectorError) {
      return reply.code(error.category === 'invalid_input' ? 400 : 422).send({ error: { code: 'connector_error', category: error.category, message: error.message } })
    }
    const failure = error as Error & { statusCode?: number; code?: string }
    const status = error instanceof HttpError ? error.statusCode : failure.statusCode ?? 500
    return reply.code(status).send({ error: { code: failure.code ?? 'internal', message: failure.message || 'internal error' } })
  })

  function webhooksOf(me: SessionUser): Partial<Record<WebhookPlatform, string>> {
    return parseWebhooks(options.db.user(me.id)?.notify_webhook ?? null)
  }

  async function wechatRow(me: SessionUser): Promise<Row> {
    const link = options.wechat.view(me.id)
    return {
      key: 'wechat',
      name: '微信',
      summary: link?.status === 'active' ? '在微信里跟噜噜说话，有结果也会发到微信' : '在微信里跟噜噜说话',
      status: link?.status === 'active' ? 'linked' : link ? 'error' : 'available',
    }
  }

  app.get('/', async (request) => {
    const me = user(request)
    const rows = options.store.list(me.id)
    const installedByCatalog = new Map(rows.filter((row) => row.catalogId).map((row) => [row.catalogId as string, row]))
    const platforms: Row[] = [await wechatRow(me)]

    for (const entry of CATALOG) {
      const live = installedByCatalog.get(entry.id)
      platforms.push({
        key: `catalog/${entry.id}`,
        name: entry.title,
        summary: entry.summary,
        status: live ? statusOf(live) : 'available',
      })
    }

    const custom = await Promise.all(
      rows
        .filter((row) => row.source !== 'builtin' && !row.catalogId)
        .map(async (row) => {
          const info = await localize({ config: options.apiConfig, models: options.models }, me.id, `installed:${row.id}`, {
            tools: toolInfos(row.tools),
            original: row.tools[0]?.description ?? '',
          })
          return {
            key: `installed/${row.id}`,
            name: row.name,
            summary: info.description.zh || info.description.original || '自己加的连接',
            status: statusOf(row),
          }
        }),
    )
    platforms.push(...custom)

    for (const row of rows) {
      if (row.source !== 'builtin' || row.catalogId !== 'zings-help') continue
      platforms.push({ key: `installed/${row.id}`, name: '怎么用噜噜', summary: '站内功能怎么用，问它就行', status: statusOf(row) })
    }

    return { wechat: options.wechat.view(me.id), webhooks: webhooksOf(me), platforms }
  })

  app.get<{ Params: { id: string } }>('/catalog/:id', async (request) => {
    const me = user(request)
    const entry = catalogEntry(request.params.id)
    if (!entry) throw new ConnectorError('not_installed', '目录里没有这一项')
    const live = options.store.list(me.id).find((row) => row.catalogId === entry.id)
    const subject = `catalog:${entry.id}`
    const localized = await localize({ config: options.apiConfig, models: options.models }, me.id, subject, {
      original: entry.description,
      sourceUrl: entry.docsUrl,
      version: live?.version ?? null,
      tools: toolView(live ? live.tools : (entry.sampleTools ?? [])),
    })
    return {
      key: `catalog/${entry.id}`,
      kind: entry.kind,
      name: entry.title,
      summary: entry.summary,
      status: live ? statusOf(live) : 'available',
      description: localized.description,
      tools: localized.tools,
      writes: localized.tools.filter((tool) => tool.write).length,
      sourceUrl: entry.docsUrl,
      version: live?.version ?? null,
      license: entry.license,
      runtime: entry.runtime,
      permission: entry.permission,
      fields: entry.fields,
      notify: entry.notify ? { platform: entry.notify, url: webhooksOf(me)[entry.notify] ?? '' } : null,
      connector: live
        ? {
            id: live.id,
            enabled: live.enabled,
            status: live.status,
            error: live.error,
            hint: live.hint,
            domains: live.domains,
            catalogId: live.catalogId,
            source: live.source,
            version: live.version,
          }
        : null,
    }
  })

  app.get<{ Params: { id: string } }>('/installed/:id', async (request) => {
    const me = user(request)
    const row = options.store.list(me.id).find((one) => one.id === request.params.id)
    if (!row) throw new ConnectorError('not_installed', '没有这个连接')
    const entry = row.catalogId ? catalogEntry(row.catalogId) : undefined
    const subject = `installed:${row.id}`
    const skill = !entry && row.kind === 'skill' ? await skillText(options.paths, me.id, row.tools) : null
    const cached = await localize({ config: options.apiConfig, models: options.models }, me.id, subject, {
      ...(entry ? { original: entry.description, sourceUrl: entry.docsUrl } : skill?.description ? { original: skill.description, body: skill.body } : {}),
      version: row.version,
      tools: toolView(row.tools),
    })
    return {
      key: `installed/${row.id}`,
      kind: row.kind,
      name: row.name,
      summary: cached.description.zh || cached.description.original || '自己加的连接',
      status: statusOf(row),
      description: cached.description,
      body: cached.body,
      tools: cached.tools,
      writes: cached.tools.filter((tool) => tool.write).length,
      sourceUrl: entry?.docsUrl ?? (/^https:\/\//.test(row.ref) ? row.ref : ''),
      version: row.version,
      license: entry?.license || row.license,
      runtime: entry?.runtime ?? '',
      permission: entry?.permission ?? '',
      fields: entry?.fields ?? [],
      notify: entry?.notify ? { platform: entry.notify, url: webhooksOf(me)[entry.notify] ?? '' } : null,
      connector: {
        id: row.id,
        enabled: row.enabled,
        status: row.status,
        error: row.error,
        hint: row.hint,
        domains: row.domains,
        catalogId: row.catalogId,
        source: row.source,
        version: row.version,
      },
    }
  })

  app.get<{ Querystring: { q?: string; source?: string; cursor?: string } }>('/market', async (request) => {
    const me = user(request)
    const source = str(request.query.source)
    if (source && !options.connectors.index.sources.some((entry) => entry.id === source)) {
      throw new ConnectorError('connect_failed', `没有这个来源：${source}`)
    }
    const page = await options.connectors.index.search(request.query.q ?? '', source, str(request.query.cursor))
    const lines = await localizeLines(
      { config: options.apiConfig, models: options.models },
      me.id,
      page.items.map((entry) => ({ subject: `market:${entry.source}:${entry.ref}`, text: entry.description })),
    )
    return {
      ...page,
      items: page.items.map((entry) => ({
        source: entry.source,
        ref: entry.ref,
        title: entry.title,
        subtitle: entry.subtitle,
        summary: lines.get(`market:${entry.source}:${entry.ref}`) ?? entry.description,
        publisher: entry.publisher,
        version: entry.version,
        license: entry.license,
      })),
      sources: options.connectors.index.sources,
    }
  })

  app.get<{ Params: { source: string; '*': string } }>('/market/:source/*', async (request) => {
    const me = user(request)
    const item = options.connectors.index.item(request.params.source, request.params['*'])
    const spec = await options.connectors.index.resolve(item.source, item.ref)
    const subject = `market:${item.source}:${item.ref}`
    const localized = await localize({ config: options.apiConfig, models: options.models }, me.id, subject, {
      original: item.description,
      sourceUrl: item.docsUrl || item.repoUrl,
      version: item.version,
    })
    return {
      key: `market/${item.source}/${item.ref}`,
      kind: spec.kind,
      name: item.title,
      subtitle: item.subtitle,
      status: 'available',
      connector: null,
      summary: localized.description.zh || localized.description.original,
      description: localized.description,
      tools: localized.tools,
      writes: localized.tools.filter((tool) => tool.write).length,
      sourceUrl: item.docsUrl || item.repoUrl,
      version: item.version,
      license: item.license,
      publisher: item.publisher,
      fields: spec.kind === 'unsupported' ? [] : spec.fields,
      unsupported: spec.kind === 'unsupported' ? spec.reason : null,
    }
  })

  app.post<{ Body: { source?: string; ref?: string; fields?: Record<string, string> } }>('/market/probe', async (request) => {
    const me = user(request)
    const source = str(request.body?.source)
    const ref = str(request.body?.ref)
    if (!source || !ref) throw new ConnectorError('invalid_input', '缺来源或条目')
    const fields = request.body?.fields ?? {}
    const preview = await options.connectors.preview(me.id, { source, ref, fields })
    const subject = `market:${source}:${ref}`
    const localized = await localize({ config: options.apiConfig, models: options.models }, me.id, subject, {
      tools: toolView(preview.tools),
    })
    return { previewId: preview.previewId, tools: localized.tools, writes: localized.tools.filter((tool) => tool.write).length, domains: preview.domains, oauth: preview.oauth }
  })

  app.put<{ Body: { platform?: string; url?: string } }>('/webhook', async (request) => {
    const me = user(request)
    const rawPlatform = request.body?.platform
    if (typeof rawPlatform !== 'string' || !['feishu', 'wecom', 'dingtalk', 'other'].includes(rawPlatform)) throw new ConnectorError('invalid_input', '平台不对')
    const platform = rawPlatform as WebhookPlatform
    const raw = str(request.body?.url)?.trim()
    if (raw) await checkWebhook(raw, options.apiConfig.webhookAllowedNets)
    const map = webhooksOf(me)
    if (raw) map[platform] = raw
    else delete map[platform]
    options.db.setNotifyWebhook(me.id, serializeWebhooks(map))
    return { webhooks: map }
  })

  app.post<{ Body: { source?: string; ref?: string } }>('/remember', async (request) => {
    const me = user(request)
    const source = str(request.body?.source)
    const ref = str(request.body?.ref)
    if (!source || !ref) return { saved: false }
    const item = options.connectors.index.item(source, ref)
    await remember(options.apiConfig, `market:${source}:${ref}`, {
      original: item.description,
      sourceUrl: item.docsUrl || item.repoUrl,
      version: item.version,
    })
    options.analytics.track(me, 'connector.viewed', { source })
    return { saved: true }
  })

  // Exposed for tests and the install page: writes are what the disclosure warns about.
  app.get<{ Querystring: { url?: string } }>('/platform', async (request) => {
    user(request)
    const url = str(request.query.url)
    return { platform: url ? platformOf(url) : null }
  })
}
