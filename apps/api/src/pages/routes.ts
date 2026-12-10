import path from 'node:path'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import type { ModelService } from '../models/service.js'
import type { PreviewPublisher } from '../preview.js'
import type { QuotaService } from '../quota.js'
import type { UsageLedger } from '../usage.js'
import { HttpError } from '../tasks.js'
import { modelFor } from '../magpie.js'
import { PageAssets } from './assets.js'
import { collectionPath, docPath, PageDb, validateData, validateQuery, type QuerySpec } from './db.js'
import { compileDbRules, dbAllows, dbLevels, meets, uploadLevel, type DbRules, type Level, type Viewer } from './manifest.js'
import { PageModelLimiter, pageUsage, samplePageModel } from './model.js'
import { livePage, manifestForPage, type PageRow } from './schema.js'
import { PageStreams } from './stream.js'

const SAMPLE_MAX_BYTES = 262_144
const SAMPLE_MAX_SYSTEM = 4_000

const GRANTS: Record<string, true> = { sample: true, network: true }

type SampleTurn = { role: 'user' | 'assistant'; content: string }

const plainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const COLORS = ['#c7c9d1', '#e5a87a', '#9bbf9a', '#8fb2d6', '#c9a2c4', '#d6c58f']
const colorOf = (id: string): string => COLORS[[...id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % COLORS.length]!
const avatarOf = (name: string, id: string): string => {
  const initials = name.trim().slice(0, 2) || '?'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${colorOf(id)}"/><text x="20" y="26" text-anchor="middle" font-family="system-ui" font-size="16" fill="#fff">${initials.replace(/[<>&]/g, '')}</text></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

/** A string prompt, or Claude's turns: user/assistant, start and end on user, consecutive roles merged. */
function sampleInput(raw: unknown): string | SampleTurn[] {
  const size = (value: string): number => Buffer.byteLength(value, 'utf8')
  if (typeof raw === 'string') {
    if (raw.trim() === '') throw new HttpError(400, 'invalid_request', 'input 不能为空')
    if (size(raw) > SAMPLE_MAX_BYTES) throw new HttpError(400, 'prompt_too_large', 'input 超过 256 KiB')
    return raw
  }
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 1_000) throw new HttpError(400, 'invalid_request', 'input 是字符串或 1–1000 条消息')
  const turns: SampleTurn[] = []
  let bytes = 0
  for (const item of raw) {
    if (!plainObject(item) || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string' || item.content.trim() === '') {
      throw new HttpError(400, 'invalid_request', '每条消息要有 role 和 content')
    }
    bytes += size(item.content)
    if (bytes > SAMPLE_MAX_BYTES) throw new HttpError(400, 'prompt_too_large', 'input 超过 256 KiB')
    const role = item.role
    if (turns.at(-1)?.role === role) turns[turns.length - 1]!.content += `\n${item.content}`
    else turns.push({ role, content: item.content })
  }
  if (turns[0]!.role !== 'user' || turns.at(-1)!.role !== 'user') throw new HttpError(400, 'invalid_request', '消息要以 user 开头和结尾')
  return turns
}

const viewerOf = (page: PageRow, user: SessionUser): Viewer => ({ id: user.id, level: page.owner_id === user.id ? 'owner' : user.role === 'admin' ? 'admin' : 'interact' })

/** Removes the runtime and picker the gate injected, so a published page does not carry this load's nonce. */
export function withoutRuntime(html: string): string {
  return html
    .replace(/<script src="\/__claude\.js"[^>]*><\/script>/g, '')
    .replace(/<script src="\/__zing\/pick\.js"[^>]*><\/script>/g, '')
    .replace(/<script>\(function\(\)\{try\{window\.localStorage[\s\S]*?<\/script>/, '')
}

export interface PageRoutesOptions {
  db: Db
  config: ApiConfig
  preview: PreviewPublisher
  models: ModelService
  quota: QuotaService
  usage: UsageLedger
  streams: PageStreams
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

export const pageRoutes: FastifyPluginAsync<PageRoutesOptions> = async (app, options) => {
  const { db, config, preview } = options
  const limiter = new PageModelLimiter(config.pageModelPerHour)
  const ownerMax = (ownerId: string): number => {
    const row = db.user(ownerId)
    return row ? (JSON.parse(row.quota).maxStorageBytes as number) : config.storageDefaultQuotaBytes
  }
  const ownerUsed = (ownerId: string): number => pageDb.ownerBytes(ownerId) + assets.ownerBytes(ownerId)
  const pageDb = new PageDb({ db: db.raw, pageStorageMax: ownerMax })
  const assets = new PageAssets({ db: db.raw, blobsDir: path.join(config.artifactsDir, 'blobs'), ownerUsed, ownerMax })

  /** A page this viewer may open: its owner, an admin, or anyone while a share link is live. */
  function pageFor(request: FastifyRequest): { page: PageRow; user: SessionUser } {
    const user = requireUser(request)
    const page = livePage(db.raw, (request.params as { id: string }).id)
    if (!page || (page.owner_id !== user.id && user.role !== 'admin' && !db.activeShare(page.id))) {
      throw new HttpError(404, 'not_found', '网页不存在')
    }
    return { page, user }
  }

  function requireUser(request: FastifyRequest): SessionUser {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', '先登录')
    return user
  }

  function declared(page: PageRow, capability: 'db' | 'artifact'): ReturnType<typeof manifestForPage>['capabilities'][typeof capability] {
    const caps = manifestForPage(db.raw, page.id).capabilities
    if (!caps[capability]) throw new HttpError(400, 'not_declared', `网页没有声明 ${capability}`)
    return caps[capability]
  }

  function requireLevel(level: Level, min: Level): void {
    if (!meets(level, min)) throw new HttpError(403, 'not_writer', '只有作者能改这个网页')
  }

  const compiled = new Map<string, { version: number; rules: DbRules }>()
  function compile(pageId: string): DbRules {
    const row = db.raw.prepare('SELECT current_version FROM pages WHERE id = ?').get(pageId) as { current_version: number } | undefined
    const version = row?.current_version ?? 0
    const cached = compiled.get(pageId)
    if (cached?.version === version) return cached.rules
    const manifest = manifestForPage(db.raw, pageId)
    const rules = compileDbRules(manifest.capabilities.db)
    compiled.set(pageId, { version, rules })
    return rules
  }

  function readable(pageId: string, viewer: Viewer, segs: string[]): boolean {
    return dbAllows(compile(pageId), viewer, segs, 'read')
  }

  function mustRead(pageId: string, viewer: Viewer, segs: string[]): void {
    const levels = dbLevels(compile(pageId), viewer.id, segs)
    if (!meets(viewer.level, levels.read)) throw new HttpError(400, 'invalid_argument', `这个位置只有 ${levels.read} 能读`)
  }

  function mustWrite(pageId: string, viewer: Viewer, segs: string[]): void {
    if (!dbAllows(compile(pageId), viewer, segs, 'write')) throw new HttpError(400, 'invalid_argument', `这个位置只有 ${dbLevels(compile(pageId), viewer.id, segs).write} 能写`)
  }

  function granted(page: PageRow, viewer: Viewer, capability: string): boolean {
    if (viewer.level === 'owner') return true
    return Boolean(db.raw.prepare('SELECT 1 FROM page_grants WHERE page_id = ? AND user_id = ? AND capability = ?').get(page.id, viewer.id, capability))
  }

  function assertGrant(page: PageRow, viewer: Viewer, capability: string): void {
    if (!granted(page, viewer, capability)) throw new HttpError(403, 'not_granted', '这个网页还没拿到这项能力，先在页面上同意')
  }

  app.get('/pages/:id/stream', async (request, reply) => {
    const { page, user } = pageFor(request)
    const viewer = viewerOf(page, user)
    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    options.streams.open(
      page.id,
      user.id,
      reply.raw,
      (doc) => readable(page.id, viewer, doc.split('/')),
      (doc) => pageDb.get(page.id, doc),
      (collection, spec) => pageDb.query(page.id, collection, spec, (doc) => readable(page.id, viewer, doc.split('/'))),
    )
  })

  app.post<{ Params: { id: string; stream: string } }>('/pages/:id/stream/:stream/subscribe', async (request) => {
    const { page, user } = pageFor(request)
    declared(page, 'db')
    if (!options.streams.owns(request.params.stream, page.id, user.id)) throw new HttpError(404, 'not_found', '连接没了，刷新网页')
    const body = request.body as { sub?: unknown; kind?: unknown; path?: unknown; spec?: unknown } | null
    const sub = typeof body?.sub === 'string' ? body.sub : ''
    if (sub === '') throw new HttpError(400, 'invalid_request', '要带 sub')
    const segs = body?.kind === 'doc' ? docPath(body?.path) : collectionPath(body?.path)
    const spec = validateQuery(body?.spec)
    try {
      if (!options.streams.subscribe(request.params.stream, sub, body?.kind, segs.join('/'), spec)) throw new HttpError(404, 'not_found', '连接没了，刷新网页')
    } catch (error) {
      if ((error as Error).message === 'too_many_subscriptions') throw new HttpError(429, 'resource_exhausted', '一个网页最多 64 个实时订阅')
      throw error
    }
    return { ok: true }
  })

  app.post<{ Params: { id: string; stream: string } }>('/pages/:id/stream/:stream/unsubscribe', async (request) => {
    const { page, user } = pageFor(request)
    if (!options.streams.owns(request.params.stream, page.id, user.id)) throw new HttpError(404, 'not_found', '连接没了，刷新网页')
    const sub = typeof (request.body as { sub?: unknown } | null)?.sub === 'string' ? (request.body as { sub: string }).sub : ''
    options.streams.unsubscribe(request.params.stream, sub)
    return { ok: true }
  })

  app.get('/pages/:id/db/doc', async (request) => {
    const { page, user } = pageFor(request)
    declared(page, 'db')
    const viewer = viewerOf(page, user)
    const segs = docPath((request.query as { path?: string }).path)
    if (!readable(page.id, viewer, segs)) return { exists: false }
    return pageDb.get(page.id, segs.join('/'))
  })

  app.get('/pages/:id/db/query', async (request) => {
    const { page, user } = pageFor(request)
    declared(page, 'db')
    const viewer = viewerOf(page, user)
    const coll = collectionPath((request.query as { path?: string }).path)
    const raw = (request.query as { spec?: string }).spec
    let spec: QuerySpec
    try {
      spec = validateQuery(raw ? JSON.parse(raw) : undefined)
    } catch (error) {
      throw error instanceof HttpError ? error : new HttpError(400, 'invalid_argument', 'spec 不是合法 JSON')
    }
    return { docs: pageDb.query(page.id, coll.join('/'), spec, (doc) => readable(page.id, viewer, doc.split('/'))) }
  })

  app.put('/pages/:id/db/doc', { bodyLimit: 1_200_000 }, async (request) => {
    const { page, user } = pageFor(request)
    declared(page, 'db')
    const viewer = viewerOf(page, user)
    const body = request.body as { path?: unknown; data?: unknown; merge?: unknown } | null
    const segs = docPath(body?.path)
    mustWrite(page.id, viewer, segs)
    const doc = segs.join('/')
    if (body?.merge === true) pageDb.update(page.id, page.owner_id, doc, validateData(body?.data))
    else pageDb.set(page.id, page.owner_id, doc, validateData(body?.data))
    options.streams.changed(page.id, doc)
    return { path: doc }
  })

  app.post('/pages/:id/db/doc', { bodyLimit: 1_200_000 }, async (request) => {
    const { page, user } = pageFor(request)
    declared(page, 'db')
    const viewer = viewerOf(page, user)
    const body = request.body as { path?: unknown; data?: unknown } | null
    const coll = collectionPath(body?.path)
    const data = validateData(body?.data)
    const id = pageDb.mintId()
    const doc = `${coll.join('/')}/${id}`
    mustWrite(page.id, viewer, [...coll, id])
    pageDb.set(page.id, page.owner_id, doc, data)
    options.streams.changed(page.id, doc)
    return { path: doc }
  })

  app.delete('/pages/:id/db/doc', async (request, reply) => {
    const { page, user } = pageFor(request)
    declared(page, 'db')
    const viewer = viewerOf(page, user)
    const segs = docPath((request.query as { path?: string }).path)
    mustWrite(page.id, viewer, segs)
    const doc = segs.join('/')
    if (pageDb.delete(page.id, doc)) options.streams.changed(page.id, doc)
    reply.code(204)
    return null
  })

  app.post('/pages/:id/db/acquire', async (request) => {
    const { page, user } = pageFor(request)
    declared(page, 'db')
    const viewer = viewerOf(page, user)
    const body = request.body as { path?: unknown; holder?: unknown; ttlMs?: unknown; data?: unknown } | null
    const segs = docPath(body?.path)
    mustRead(page.id, viewer, segs)
    const doc = segs.join('/')
    if (!dbAllows(compile(page.id), viewer, segs, 'write')) throw new HttpError(400, 'invalid_argument', '这个位置不让写')
    const result = pageDb.acquire(page.id, page.owner_id, doc, String(body?.holder ?? user.id), body?.ttlMs, body?.data)
    if (result.acquired) options.streams.changed(page.id, doc)
    return result
  })

  app.get('/pages/:id/profiles', async (request) => {
    const { page, user } = pageFor(request)
    const caps = manifestForPage(db.raw, page.id).capabilities
    const scopes = new Set(Array.isArray(caps.user?.scopes) ? caps.user.scopes : [])
    const ids = String((request.query as { ids?: string }).ids ?? '').split(',').filter(Boolean).slice(0, 32)
    const out: Record<string, unknown> = {}
    for (const id of ids) {
      const person = db.user(id)
      const name = scopes.has('profile') && person ? person.display_name || person.username : ''
      out[id] = { id, name, avatarUrl: avatarOf(name, id), color: colorOf(id), email: scopes.has('email') && person?.email ? person.email : null, isMe: id === user.id, guest: false, roles: null }
    }
    return { profiles: out }
  })

  app.get('/pages/:id/user-search', async (request) => {
    const { page, user } = pageFor(request)
    const caps = manifestForPage(db.raw, page.id).capabilities
    if (!caps.user) throw new HttpError(400, 'not_declared', '网页没有声明 user')
    if (!Array.isArray(caps.user.scopes) || !caps.user.scopes.includes('profile')) return { profiles: [] }
    const q = String((request.query as { q?: string }).q ?? '').trim().slice(0, 80)
    const scopes = new Set(Array.isArray(caps.user.scopes) ? caps.user.scopes : [])
    const self = db.user(user.id)
    const rows = q === ''
      ? (self ? [self] : [])
      : (db.raw.prepare('SELECT * FROM users WHERE disabled = 0 AND is_anonymous = 0 AND (display_name LIKE ? OR username LIKE ?) ORDER BY display_name LIMIT 8').all(`%${q}%`, `%${q}%`) as unknown as { id: string; display_name: string; username: string; email: string | null }[])
    return {
      profiles: rows.map((person) => {
        const name = person.display_name || person.username
        return { id: person.id, name, avatarUrl: avatarOf(name, person.id), color: colorOf(person.id), email: scopes.has('email') ? person.email : null, isMe: person.id === user.id, guest: false, roles: null }
      }),
    }
  })

  app.get('/pages/:id/grants', async (request) => {
    const { page, user } = pageFor(request)
    const rows = db.raw.prepare('SELECT capability, detail_json, granted_at FROM page_grants WHERE page_id = ? AND user_id = ?').all(page.id, user.id) as unknown as {
      capability: string
      detail_json: string
      granted_at: number
    }[]
    return { grants: rows.map((row) => ({ capability: row.capability, detail: JSON.parse(row.detail_json), grantedAt: row.granted_at })) }
  })

  app.post('/pages/:id/grants/:capability', async (request) => {
    const { page, user } = pageFor(request)
    const viewer = viewerOf(page, user)
    const capability = decodeURIComponent((request.params as { capability: string }).capability)
    if (!GRANTS[capability]) throw new HttpError(400, 'invalid_request', '不认识的能力')
    const manifest = manifestForPage(db.raw, page.id)
    if (capability === 'sample' && !manifest.capabilities.sample) throw new HttpError(400, 'invalid_request', '网页没有声明 sample')
    if (capability === 'network' && !manifest.capabilities.network) throw new HttpError(400, 'invalid_request', '网页没有声明 network')
    const detail = capability === 'network' ? { origins: manifest.capabilities.network!.origins } : {}
    db.raw
      .prepare(
        `INSERT INTO page_grants (page_id, user_id, capability, detail_json, granted_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (page_id, user_id, capability) DO UPDATE SET detail_json = excluded.detail_json, granted_at = excluded.granted_at`,
      )
      .run(page.id, viewer.id, capability, JSON.stringify(detail), Date.now())
    return { capability, detail }
  })

  app.delete('/pages/:id/grants/:capability', async (request, reply) => {
    const { page, user } = pageFor(request)
    const capability = decodeURIComponent((request.params as { capability: string }).capability)
    db.raw.prepare('DELETE FROM page_grants WHERE page_id = ? AND user_id = ? AND capability = ?').run(page.id, user.id, capability)
    reply.code(204)
    return null
  })

  app.get('/pages/:id/sample/limits', async (request) => {
    const { page, user } = pageFor(request)
    const manifest = manifestForPage(db.raw, page.id)
    if (!manifest.capabilities.sample) throw new HttpError(400, 'not_declared', '网页没有声明 sample')
    return { maxPromptBytes: SAMPLE_MAX_BYTES, modelTiers: ['default', 'quick', 'complex'] }
  })

  app.post('/pages/:id/sample', async (request, reply) => {
    const { page, user } = pageFor(request)
    const viewer = viewerOf(page, user)
    const manifest = manifestForPage(db.raw, page.id)
    if (!manifest.capabilities.sample) throw new HttpError(400, 'not_declared', '网页没有声明 sample')
    assertGrant(page, viewer, 'sample')
    const body = request.body as { input?: unknown; system?: unknown; format?: unknown } | null
    if (!body) throw new HttpError(400, 'invalid_request', '要带 input')
    const input = sampleInput(body.input)
    if (body.system !== undefined && (typeof body.system !== 'string' || body.system.length > SAMPLE_MAX_SYSTEM)) {
      throw new HttpError(400, 'invalid_request', `system 要是 ${SAMPLE_MAX_SYSTEM} 字以内的字符串`)
    }
    const system = typeof body.system === 'string' ? body.system : undefined
    const format = body.format === 'json' ? 'json' : undefined
    const zone = db.user(user.id)?.pref_timezone || config.defaultTimezone
    const chars = typeof input === 'string' ? input.length : input.reduce((sum, turn) => sum + turn.content.length, 0)
    const estimate = Math.ceil((chars + (system?.length ?? 0)) / 2.5 + 800)
    const paused = options.quota.checks(user.id, zone, estimate, Date.now()).paused[0]
    if (paused) throw new HttpError(429, 'rate_limited', options.quota.limitMessage(paused), { reason: 'usage_limit' })
    const left = limiter.take(page.id, user.id)
    if (left === null) throw new HttpError(429, 'rate_limited', `这个网页每小时最多问 ${config.pageModelPerHour} 次，过一会儿再试`, { reason: 'usage_limit' })
    const target = modelFor({ config, models: options.models }, user.id, 'page')

    reply.hijack()
    const raw = reply.raw
    raw.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' })
    const controller = new AbortController()
    let finished = false
    raw.on('close', () => {
      if (!finished) controller.abort()
    })
    const write = (value: unknown): void => {
      if (!raw.writableEnded) raw.write(`${JSON.stringify(value)}\n`)
    }
    try {
      const answer = await samplePageModel(
        { config, input, ...(system ? { system } : {}), ...(format ? { format } : {}), target, signal: controller.signal },
        (_text, delta) => write({ type: 'text', delta }),
      )
      if (!answer.text.trim()) throw Object.assign(new Error('模型没写东西'), { code: 'empty_completion' })
      const usage = pageUsage(answer)
      options.usage.record({
        userId: user.id,
        purpose: 'chat',
        source: target.source,
        inputTokens: usage.reported ? usage.inputTokens : Math.ceil((chars + (system?.length ?? 0)) / 2.5),
        outputTokens: usage.reported ? usage.outputTokens : Math.ceil(answer.text.length / 2.5),
        cachedInputTokens: usage.reported ? usage.cachedInputTokens : 0,
        estimated: !usage.reported,
      })
      write({ type: 'done', text: answer.text, truncated: answer.truncated, modelTierApplied: 'default', remaining: limiter.left(page.id, user.id) })
    } catch (error) {
      const code = controller.signal.aborted ? 'cancelled' : ((error as { code?: string }).code ?? 'upstream_error')
      write({ type: 'error', code, message: error instanceof Error ? error.message : String(error) })
    } finally {
      finished = true
      raw.end()
    }
    return reply
  })

  app.post('/pages/:id/assets', { bodyLimit: 30 * 1024 * 1024 }, async (request) => {
    const { page, user } = pageFor(request)
    const viewer = viewerOf(page, user)
    const manifest = manifestForPage(db.raw, page.id)
    if (!manifest.capabilities.assets) throw new HttpError(400, 'not_declared', '网页没有声明 assets')
    requireLevel(viewer.level, uploadLevel(manifest.capabilities.assets))
    const body = request.body as { name?: unknown; type?: unknown; data?: unknown } | null
    if (typeof body?.data !== 'string') throw new HttpError(400, 'invalid_request', '要带 base64 的 data')
    const content = Buffer.from(body.data, 'base64')
    const info = await assets.upload(page.id, page.owner_id, user.id, body?.name, body?.type, content)
    return { asset: { ...info, url: `${info.url}` } }
  })

  app.get('/pages/:id/assets', async (request) => {
    const { page, user } = pageFor(request)
    const viewer = viewerOf(page, user)
    const manifest = manifestForPage(db.raw, page.id)
    if (!manifest.capabilities.assets) throw new HttpError(400, 'not_declared', '网页没有声明 assets')
    const admin = meets(viewer.level, 'admin')
    const rows = assets.list(page.id).filter((row) => admin || row.uploader === user.id)
    const used = assets.used(page.id)
    return {
      assets: rows.map((row) => ({ id: row.id, contentType: row.content_type, name: row.name, sizeBytes: row.bytes, createdAt: new Date(row.created_at).toISOString(), url: `/_blob/${row.id}` })),
      usage: { files: used.files, bytes: used.bytes, maxFiles: 100, maxBytes: 200 * 1024 * 1024 },
    }
  })

  app.delete('/pages/:id', async (request) => {
    const { page, user } = pageFor(request)
    requireLevel(viewerOf(page, user).level, 'admin')
    db.setPageDeleted(page.id, Date.now())
    await preview.forget(page)
    await assets.dropPage(page.id).catch(() => undefined)
    return { deleted: true }
  })

  app.delete('/pages/:id/assets/:ref', async (request) => {
    const { page, user } = pageFor(request)
    if (!manifestForPage(db.raw, page.id).capabilities.assets) throw new HttpError(400, 'not_declared', '网页没有声明 assets')
    const viewer = viewerOf(page, user)
    const ref = (request.params as { ref: string }).ref
    return { deleted: await assets.remove(page.id, ref, user.id, meets(viewer.level, 'admin')) }
  })

  app.post('/pages/:id/publish', { bodyLimit: 51 * 1024 * 1024 }, async (request) => {
    const { page, user } = pageFor(request)
    const viewer = viewerOf(page, user)
    requireLevel(viewer.level, 'admin')
    const artifact = declared(page, 'artifact') as Record<string, unknown> | undefined
    if (artifact && artifact.publish === false) throw new HttpError(403, 'not_granted', '网页声明了 publish: false')
    const body = request.body as { html?: unknown; version?: unknown } | null
    if (typeof body?.html !== 'string' || body.html.trim() === '') throw new HttpError(400, 'invalid_request', '要带 html')
    const expected = Number(body?.version)
    if (!Number.isInteger(expected)) throw new HttpError(400, 'invalid_request', '要带当前版本号')
    let published
    try {
      published = await preview.publishHtml(pageFor(request).page, withoutRuntime(body.html as string), expected)
    } catch (error) {
      if ((error as { code?: string }).code === 'conflict') throw new HttpError(409, 'conflict', (error as Error).message, { live: String(db.page(page.id)?.current_version ?? '') })
      throw error
    }
    options.streams.artifact(page.id, published.version)
    return { version: String(published.version), title: published.page.title }
  })
}
