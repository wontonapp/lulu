import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import type { ModelService } from '../models/service.js'
import type { PreviewPublisher } from '../preview.js'
import type { QuotaService } from '../quota.js'
import type { UsageLedger } from '../usage.js'
import { HttpError } from '../tasks.js'
import { askPageModel, PageModelLimiter } from './model.js'
import { modelFor } from '../magpie.js'
import { livePage, manifestForPage, type PageRow } from './schema.js'

const VALUE_MAX_BYTES = 1024 * 1024
const PAGE_MAX_BYTES = 50 * 1024 * 1024
const KEY_MAX = 200
const SCOPES: Record<string, true> = { shared: true, mine: true }
const CAPABILITIES: Record<string, true> = { 'storage:shared': true, model: true, network: true }
const capabilityOf = (raw: string): string => (raw === 'storage-shared' ? 'storage:shared' : raw)

export interface PageRoutesOptions {
  db: Db
  config: ApiConfig
  preview: PreviewPublisher
  models: ModelService
  quota: QuotaService
  usage: UsageLedger
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

function scopeOf(request: FastifyRequest): string {
  const { scope } = request.params as { scope: string }
  if (!SCOPES[scope]) throw new HttpError(400, 'invalid_input', 'scope 只有 shared 和 mine')
  return scope
}

function keyOf(request: FastifyRequest): { scope: string; key: string } {
  const scope = scopeOf(request)
  const { key } = request.params as { key: string }
  if (key.length === 0 || key.length > KEY_MAX) throw new HttpError(400, 'invalid_input', `key 要有 1–${KEY_MAX} 个字符`)
  return { scope, key }
}

function pageFor(db: Db, request: FastifyRequest): PageRow {
  const page = livePage(db.raw, (request.params as { id: string }).id)
  if (!page) throw new HttpError(404, 'not_found', '网页不存在')
  return page
}

function requireUser(request: FastifyRequest, resolveUser: PageRoutesOptions['resolveUser']): SessionUser {
  const user = resolveUser(request)
  if (!user) throw new HttpError(401, 'unauthorized', '先登录')
  return user
}

function storageUsed(db: Db, ownerId: string): number {
  const row = db.raw
    .prepare(
      `SELECT COALESCE(SUM(length(CAST(value_json AS BLOB))), 0) AS bytes FROM page_kv
       WHERE page_id IN (SELECT id FROM pages WHERE owner_id = ?)`,
    )
    .get(ownerId) as { bytes: number }
  return row.bytes
}

function granted(db: Db, pageId: string, userId: string, capability: string): boolean {
  return Boolean(db.raw.prepare('SELECT 1 FROM page_grants WHERE page_id = ? AND user_id = ? AND capability = ?').get(pageId, userId, capability))
}

function assertGrant(db: Db, page: PageRow, user: SessionUser, capability: string): void {
  if (!granted(db, page.id, user.id, capability)) throw new HttpError(403, 'not_granted', '这个网页还没拿到这项能力，先在页面上同意')
}

export const pageRoutes: FastifyPluginAsync<PageRoutesOptions> = async (app, options) => {
  const { db, config } = options
  const limiter = new PageModelLimiter(config.pageModelPerHour)

  /** Author always; other signed-in members need `sharedWrite: members` and a grant. */
  function canWriteShared(page: PageRow, user: SessionUser, manifest: ReturnType<typeof manifestForPage>): void {
    if (page.owner_id === user.id) return
    if (manifest.capabilities.storage?.sharedWrite !== 'members') throw new HttpError(403, 'forbidden', '作者只让自己写共用数据')
    assertGrant(db, page, user, 'storage:shared')
  }

  function scopeUser(scope: string, user: SessionUser | null): string {
    if (scope === 'shared') return ''
    if (!user) throw new HttpError(401, 'unauthorized', '登录后才能用个人数据')
    return user.id
  }

  app.get('/pages/:id/kv/:scope', async (request) => {
    const page = pageFor(db, request)
    const user = options.resolveUser(request)
    const scope = scopeOf(request)
    const prefix = String((request.query as { prefix?: string }).prefix ?? '')
    const owner = scopeUser(scope, user)
    const rows = db.raw
      .prepare("SELECT key, value_json, updated_at FROM page_kv WHERE page_id = ? AND scope = ? AND user_id = ? AND key LIKE ? ESCAPE '!' ORDER BY key")
      .all(page.id, scope, owner, `${prefix.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_')}%`) as unknown as { key: string; value_json: string; updated_at: number }[]
    return { entries: rows.map((row) => ({ key: row.key, value: JSON.parse(row.value_json), updatedAt: row.updated_at })) }
  })

  app.get('/pages/:id/kv/:scope/:key', async (request) => {
    const page = pageFor(db, request)
    const user = options.resolveUser(request)
    const { scope, key } = keyOf(request)
    const row = db.raw
      .prepare('SELECT value_json, updated_at FROM page_kv WHERE page_id = ? AND scope = ? AND user_id = ? AND key = ?')
      .get(page.id, scope, scopeUser(scope, user), key) as { value_json: string; updated_at: number } | undefined
    if (!row) throw new HttpError(404, 'not_found', '没有这个键')
    return { key, value: JSON.parse(row.value_json), updatedAt: row.updated_at }
  })

  app.put('/pages/:id/kv/:scope/:key', { bodyLimit: 1_200_000 }, async (request, reply) => {
    const page = pageFor(db, request)
    const user = requireUser(request, options.resolveUser)
    const { scope, key } = keyOf(request)
    const body = request.body as { value?: unknown } | null
    if (!body || !('value' in body)) throw new HttpError(400, 'invalid_input', '要带 value')
    const value_json = JSON.stringify(body.value)
    const bytes = Buffer.byteLength(value_json)
    if (bytes > VALUE_MAX_BYTES) throw new HttpError(413, 'too_large', '单个值最多 1 MB')
    const manifest = manifestForPage(db.raw, page.id)
    if (scope === 'shared') canWriteShared(page, user, manifest)
    const owner = scopeUser(scope, user)

    const existing = db.raw
      .prepare('SELECT length(CAST(value_json AS BLOB)) AS bytes FROM page_kv WHERE page_id = ? AND scope = ? AND user_id = ? AND key = ?')
      .get(page.id, scope, owner, key) as { bytes: number } | undefined
    const pageBytes = (
      db.raw
        .prepare('SELECT COALESCE(SUM(length(CAST(value_json AS BLOB))), 0) AS bytes FROM page_kv WHERE page_id = ?')
        .get(page.id) as { bytes: number }
    ).bytes
    if (pageBytes - (existing?.bytes ?? 0) + bytes > PAGE_MAX_BYTES) {
      throw new HttpError(413, 'too_large', '这个网页的数据总共最多 50 MB，删一些再存')
    }
    const quota = db.user(page.owner_id)
    const max = quota ? JSON.parse(quota.quota).maxStorageBytes as number : config.storageDefaultQuotaBytes
    if (storageUsed(db, page.owner_id) - (existing?.bytes ?? 0) + bytes > max) {
      throw new HttpError(413, 'quota_exceeded', '作者的存储空间满了，暂时存不进去')
    }

    const now = Date.now()
    db.raw
      .prepare(
        `INSERT INTO page_kv (page_id, scope, user_id, key, value_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (page_id, scope, user_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(page.id, scope, owner, key, value_json, now)
    reply.code(200)
    return { key, value: body.value, updatedAt: now }
  })

  app.delete('/pages/:id/kv/:scope/:key', async (request, reply) => {
    const page = pageFor(db, request)
    const user = requireUser(request, options.resolveUser)
    const { scope, key } = keyOf(request)
    if (scope === 'shared') canWriteShared(page, user, manifestForPage(db.raw, page.id))
    const result = db.raw
      .prepare('DELETE FROM page_kv WHERE page_id = ? AND scope = ? AND user_id = ? AND key = ?')
      .run(page.id, scope, scopeUser(scope, user), key)
    if (result.changes === 0) throw new HttpError(404, 'not_found', '没有这个键')
    reply.code(204)
    return null
  })

  app.get('/pages/:id/grants', async (request) => {
    const page = pageFor(db, request)
    const user = requireUser(request, options.resolveUser)
    const rows = db.raw.prepare('SELECT capability, detail_json, granted_at FROM page_grants WHERE page_id = ? AND user_id = ?').all(page.id, user.id) as unknown as {
      capability: string
      detail_json: string
      granted_at: number
    }[]
    return { grants: rows.map((row) => ({ capability: row.capability, detail: JSON.parse(row.detail_json), grantedAt: row.granted_at })) }
  })

  app.post('/pages/:id/grants/:capability', async (request) => {
    const page = pageFor(db, request)
    const user = requireUser(request, options.resolveUser)
    const capability = capabilityOf(decodeURIComponent((request.params as { capability: string }).capability))
    if (!CAPABILITIES[capability]) throw new HttpError(400, 'invalid_input', '不认识的能力')
    const manifest = manifestForPage(db.raw, page.id)
    let detail: Record<string, unknown> = {}
    if (capability === 'model' && !manifest.capabilities.model) throw new HttpError(400, 'invalid_input', '网页没有声明 model')
    if (capability === 'network') {
      if (!manifest.capabilities.network) throw new HttpError(400, 'invalid_input', '网页没有声明 network')
      detail = { origins: manifest.capabilities.network.origins }
    }
    if (capability === 'storage:shared' && manifest.capabilities.storage?.sharedWrite !== 'members') {
      throw new HttpError(400, 'invalid_input', '网页没有开放共用数据写入')
    }
    db.raw
      .prepare(
        `INSERT INTO page_grants (page_id, user_id, capability, detail_json, granted_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (page_id, user_id, capability) DO UPDATE SET detail_json = excluded.detail_json, granted_at = excluded.granted_at`,
      )
      .run(page.id, user.id, capability, JSON.stringify(detail), Date.now())
    return { capability, detail }
  })

  app.delete('/pages/:id/grants/:capability', async (request, reply) => {
    const page = pageFor(db, request)
    const user = requireUser(request, options.resolveUser)
    const capability = capabilityOf(decodeURIComponent((request.params as { capability: string }).capability))
    db.raw.prepare('DELETE FROM page_grants WHERE page_id = ? AND user_id = ? AND capability = ?').run(page.id, user.id, capability)
    reply.code(204)
    return null
  })


  app.post('/pages/:id/model', async (request) => {
    const page = pageFor(db, request)
    const user = requireUser(request, options.resolveUser)
    const manifest = manifestForPage(db.raw, page.id)
    if (!manifest.capabilities.model) throw new HttpError(400, 'invalid_input', '网页没有声明 model')
    assertGrant(db, page, user, 'model')
    const body = request.body as { input?: unknown; system?: unknown } | null
    if (!body || typeof body.input !== 'string' || body.input.trim() === '') throw new HttpError(400, 'invalid_input', '要带 input')
    if (body.input.length > 8_000) throw new HttpError(400, 'invalid_input', 'input 最多 8000 个字符')
    if (body.system !== undefined && (typeof body.system !== 'string' || body.system.length > 4_000)) {
      throw new HttpError(400, 'invalid_input', 'system 要是 4000 字以内的字符串')
    }
    const left = limiter.take(page.id, user.id)
    if (left === null) throw new HttpError(429, 'rate_limited', `这个网页每小时最多问 ${config.pageModelPerHour} 次，过一会儿再试`)
    const system = typeof body.system === 'string' ? body.system : undefined
    const zone = db.user(user.id)?.pref_timezone || config.defaultTimezone
    const estimate = Math.ceil((body.input.length + (system?.length ?? 0)) / 2.5 + 800)
    const paused = options.quota.checks(user.id, zone, estimate, Date.now()).paused[0]
    if (paused) throw new HttpError(429, 'quota_exceeded', options.quota.limitMessage(paused))
    const target = modelFor({ config, models: options.models }, user.id, 'page')
    const answer = await askPageModel({ config, input: body.input, ...(system ? { system } : {}), target })
    const reported = answer.reported
    options.usage.record({
      userId: user.id,
      purpose: 'chat',
      source: target.source,
      inputTokens: reported ? answer.usage.inputTokens : Math.ceil((body.input.length + (system?.length ?? 0)) / 2.5),
      outputTokens: reported ? answer.usage.outputTokens : Math.ceil(answer.text.length / 2.5),
      cachedInputTokens: reported ? answer.usage.cachedInputTokens : 0,
      estimated: !reported,
    })
    return { text: answer.text }
  })
}
