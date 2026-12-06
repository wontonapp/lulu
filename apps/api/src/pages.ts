import { stat } from 'node:fs/promises'
import path from 'node:path'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from './auth.js'
import type { ApiConfig } from './config.js'
import type { Db, PageRow } from './db.js'
import { normalizePublicFile, type PreviewPublisher } from './preview.js'
import { previewOriginFor } from './preview-request.js'
import { HttpError } from './tasks.js'
import { declaredCapabilities, grantedNetworkOrigins, livePage, manifestForPage } from './pages/schema.js'

export interface PageRoutesOptions {
  db: Db
  preview: PreviewPublisher
  artifactsDir: string
  config: ApiConfig
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

const MAX_TITLE = 80
const MAX_BYTES_RESTORE = 32 * 1024 * 1024

const view = (row: PageRow, extra: Record<string, unknown> = {}) => ({
  id: row.id,
  title: row.title,
  taskId: row.task_id,
  version: row.current_version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  ...extra,
})

export const pageRoutes: FastifyPluginAsync<PageRoutesOptions> = async (app, options) => {
  const { db, preview } = options
  const capabilities = (id: string) => declaredCapabilities(manifestForPage(db.raw, id))

  /** The preview origin for the entry the request came through. */
  const originFor = (request: FastifyRequest): string | undefined =>
    previewOriginFor(request, options.config, options.config.publicEnabled !== false)

  const requireUser = (request: FastifyRequest): SessionUser => {
    const user = options.resolveUser(request)
    if (!user) throw new HttpError(401, 'unauthorized', 'login required')
    return user
  }

  /** Owner or admin. Missing and foreign pages look the same. */
  const owned = (request: FastifyRequest, id: string): { page: PageRow; user: SessionUser } => {
    const user = requireUser(request)
    const page = db.page(id)
    if (!page || page.deleted_at !== null || (page.owner_id !== user.id && user.role !== 'admin')) {
      throw new HttpError(404, 'not_found', '没有这个网页')
    }
    return { page, user }
  }

  app.get('/pages', async (request) => {
    const user = requireUser(request)
    return {
      pages: db.pagesOwnedWithCounts(user.id).map((page) =>
        view(page, { versionCount: page.version_count, shareToken: page.share_token }),
      ),
    }
  })

  app.get('/pages/shared', async (request) => {
    requireUser(request)
    const rows = db.raw
      .prepare(
        `SELECT DISTINCT p.* FROM pages p JOIN page_shares s ON s.page_id = p.id
         WHERE s.revoked_at IS NULL AND p.deleted_at IS NULL ORDER BY p.updated_at DESC`,
      )
      .all() as unknown as PageRow[]
    return { pages: rows.map((page) => view(page, { author: db.user(page.owner_id)?.display_name ?? '' })) }
  })

  app.get<{ Params: { id: string } }>('/pages/:id', async (request) => {
    const { page } = owned(request, request.params.id)
    const owner = db.user(page.owner_id)
    return {
      page: view(page, {
        capabilities: capabilities(page.id),
        versions: db.pageVersions(page.id).map((row) => ({ version: row.version, createdAt: row.created_at, bytes: row.bytes })),
        shareToken: db.activeShare(page.id)?.token ?? null,
        author: owner?.display_name ?? owner?.username ?? '',
      }),
    }
  })

  app.patch<{ Params: { id: string }; Body: { title?: unknown } }>('/pages/:id', async (request) => {
    const { page } = owned(request, request.params.id)
    const title = typeof request.body?.title === 'string' ? request.body.title.trim().slice(0, MAX_TITLE) : ''
    if (title === '') throw new HttpError(400, 'invalid_input', '名字不能为空')
    db.updatePage(page.id, { title })
    return { page: view(db.page(page.id)!, { shareToken: db.activeShare(page.id)?.token ?? null }) }
  })

  app.delete<{ Params: { id: string } }>('/pages/:id', async (request) => {
    const { page } = owned(request, request.params.id)
    db.setPageDeleted(page.id, Date.now())
    db.bumpDataVersion(page.owner_id)
    await preview.forget(page)
    return { deleted: true }
  })

  app.post<{ Params: { id: string }; Body: { version?: unknown } }>('/pages/:id/restore', async (request) => {
    const { page } = owned(request, request.params.id)
    const version = Number(request.body?.version)
    if (!Number.isInteger(version) || !db.pageVersion(page.id, version)) throw new HttpError(400, 'invalid_input', '没有这个版本')
    const info = await stat(path.join(options.artifactsDir, 'pages', page.id, `v${version}`)).catch(() => undefined)
    if (!info?.isDirectory()) throw new HttpError(410, 'gone', '这个版本的文件不见了')
    if (db.pageVersions(page.id).reduce((sum, row) => sum + row.bytes, 0) > MAX_BYTES_RESTORE * 10) throw new HttpError(413, 'too_large', '这个网页的版本太多，先删网页')
    const restored = await preview.restore(page, version)
    return { page: view(restored.page, { shareToken: db.activeShare(page.id)?.token ?? null }), version: restored.version }
  })

  app.post<{ Params: { id: string }; Body: { file?: unknown } }>('/pages/:id/preview', async (request) => {
    const { page, user } = owned(request, request.params.id)
    const file = normalizePublicFile(typeof request.body?.file === 'string' ? request.body.file : undefined)
    const info = await stat(path.join(options.artifactsDir, 'pages', page.id, `v${page.current_version}`, file)).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(404, 'not_found', '这个文件不在最新版本里')
    const network = grantedNetworkOrigins(db.raw, page.id, user.id)
    const { url, expiresAt } = preview.pageUrl(page.id, file, user.id, originFor(request), network)
    return { url, expiresAt: new Date(expiresAt).toISOString() }
  })

  app.post<{ Params: { id: string } }>('/pages/:id/share', async (request) => {
    const { page, user } = owned(request, request.params.id)
    const token = db.activeShare(page.id)?.token ?? (await preview.share(page, user.id)).token
    return { token }
  })

  app.delete<{ Params: { id: string; token: string } }>('/pages/:id/share/:token', async (request) => {
    const { page } = owned(request, request.params.id)
    const share = db.pageShare(request.params.token)
    if (!share || share.page_id !== page.id) throw new HttpError(404, 'not_found', '没有这个分享')
    if (share.revoked_at === null) await preview.revokeShare(share.token)
    return { revoked: true }
  })

  /** Public: the shell asks what this token is before framing anything. */
  app.get<{ Params: { token: string } }>('/pages/share/:token', async (request, reply) => {
    const share = db.pageShare(request.params.token)
    const page = share ? db.page(share.page_id) : undefined
    if (!share || !page || page.deleted_at !== null) {
      return reply.code(share ? 410 : 404).send({ closed: true, error: { code: 'share_closed', message: '这个分享已关闭' } })
    }
    if (share.revoked_at !== null) return reply.code(410).send({ closed: true, error: { code: 'share_closed', message: '这个分享已关闭' } })
    const owner = db.user(page.owner_id)
    const viewer = options.resolveUser(request)
    const network = viewer ? grantedNetworkOrigins(db.raw, page.id, viewer.id) : []
    const { url, expiresAt } = preview.shareUrl(share.token, 'index.html', viewer?.id ?? 'guest', originFor(request), network)
    return {
      page: { id: page.id, title: page.title, version: page.current_version, author: owner?.display_name ?? owner?.username ?? '', capabilities: capabilities(page.id) },
      url,
      expiresAt: new Date(expiresAt).toISOString(),
    }
  })
}
