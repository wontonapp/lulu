import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import yazl from 'yazl'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from './auth.js'
import type { ApiConfig } from './config.js'
import type { Db } from './db.js'
import type { EventLog } from './eventlog.js'
import { normalizePublicFile, type PreviewPublisher } from './preview.js'
import { previewOriginFor } from './preview-request.js'
import { HttpError } from './tasks.js'
import { diffVersions } from './pages/diff.js'
import { meets, type Level } from './pages/manifest.js'
import { declaredCapabilities, grantedNetworkOrigins, manifestForPage, type PageRow } from './pages/schema.js'
import type { PageStreams } from './pages/stream.js'

export interface PageRoutesOptions {
  db: Db
  log: EventLog
  preview: PreviewPublisher
  artifactsDir: string
  config: ApiConfig
  streams: PageStreams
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

const levelOf = (page: PageRow, user: SessionUser): Level => (page.owner_id === user.id ? 'owner' : user.role === 'admin' ? 'admin' : 'interact')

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

  /** Every signed-in viewer a live share admits; owners and admins always. */
  const seen = (request: FastifyRequest, id: string): { page: PageRow; user: SessionUser } => {
    const user = requireUser(request)
    const page = db.page(id)
    if (!page || page.deleted_at !== null || (page.owner_id !== user.id && user.role !== 'admin' && !db.activeShare(page.id))) {
      throw new HttpError(404, 'not_found', '没有这个网页')
    }
    return { page, user }
  }

  const networkFor = (page: PageRow, user: SessionUser): string[] =>
    levelOf(page, user) === 'owner' ? (manifestForPage(db.raw, page.id).capabilities.network?.origins ?? []) : grantedNetworkOrigins(db.raw, page.id, user.id)

  app.get('/pages', async (request) => {
    const user = requireUser(request)
    return {
      pages: db.pagesOwnedWithCounts(user.id).map((page) => view(page, { versionCount: page.version_count, shareToken: page.share_token })),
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
    const { page, user } = seen(request, request.params.id)
    const level = levelOf(page, user)
    const editor = meets(level, 'admin')
    const owner = db.user(page.owner_id)
    const currentVersion = db.pageVersion(page.id, page.current_version)
    const visibleVersions = editor
      ? [...(currentVersion?.status === 'draft' ? [currentVersion] : []), ...db.formalPageVersions(page.id).filter((row) => row.status === 'final')]
      : currentVersion ? [currentVersion] : []
    const grants = db.raw.prepare('SELECT capability, detail_json, granted_at FROM page_grants WHERE page_id = ? AND user_id = ?').all(page.id, user.id) as unknown as {
      capability: string
      detail_json: string
      granted_at: number
    }[]
    return {
      page: view(page, {
        capabilities: capabilities(page.id),
        versions: visibleVersions.map((row) => ({ version: row.version, createdAt: row.created_at, bytes: row.bytes, draft: row.status === 'draft' })),
        shareToken: level === 'owner' || user.role === 'admin' ? (db.activeShare(page.id)?.token ?? null) : null,
        hadShare: db.sharesFor(page.id).length > 0,
        author: owner?.display_name ?? owner?.username ?? '',
        viewer: { id: user.id, level, isOwner: level === 'owner', canEdit: meets(level, 'admin') },
        grants: grants.map((row) => ({ capability: row.capability, detail: JSON.parse(row.detail_json), grantedAt: row.granted_at })),
        // The reader subscribes from this point instead of replaying the task.
        taskSeq: page.task_id ? await options.log.seq(page.task_id) : 0,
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

  app.post<{ Params: { id: string }; Body: { version?: unknown } }>('/pages/:id/restore', async (request) => {
    const { page } = owned(request, request.params.id)
    const version = Number(request.body?.version)
    if (!Number.isInteger(version) || !db.pageVersion(page.id, version)) throw new HttpError(400, 'invalid_input', '没有这个版本')
    const info = await stat(path.join(options.artifactsDir, 'pages', page.id, `v${version}`)).catch(() => undefined)
    if (!info?.isDirectory()) throw new HttpError(410, 'gone', '这个版本的文件不见了')
    if (db.pageVersions(page.id).reduce((sum, row) => sum + row.bytes, 0) > MAX_BYTES_RESTORE * 10) throw new HttpError(413, 'too_large', '这个网页的版本太多，先删网页')
    const restored = await preview.restore(page, version)
    options.streams.artifact(page.id, restored.version)
    return { page: view(restored.page, { shareToken: db.activeShare(page.id)?.token ?? null }), version: restored.version }
  })

  /** A signed URL for one file; `version` without it means the current one. */
  app.post<{ Params: { id: string }; Body: { file?: unknown; version?: unknown } }>('/pages/:id/preview', async (request) => {
    const { page, user } = seen(request, request.params.id)
    const file = normalizePublicFile(typeof request.body?.file === 'string' ? request.body.file : undefined)
    const wanted = request.body?.version === undefined ? page.current_version : Number(request.body?.version)
    if (!Number.isInteger(wanted) || (!db.pageVersion(page.id, wanted) && wanted !== page.current_version)) throw new HttpError(400, 'invalid_input', '没有这个版本')
    if (wanted !== page.current_version && !meets(levelOf(page, user), 'admin')) throw new HttpError(400, 'invalid_input', '分享页只给最新版')
    const info = await stat(path.join(options.artifactsDir, 'pages', page.id, `v${wanted}`, file)).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(404, 'not_found', '这个文件不在这个版本里')
    const network = networkFor(page, user)
    const key = wanted === page.current_version ? page.id : await preview.versionKey(page.id, wanted)
    const { url, expiresAt } = preview.pageUrl(key, file, user.id, originFor(request), network)
    return { url, expiresAt: new Date(expiresAt).toISOString() }
  })

  app.get<{ Params: { id: string } }>('/pages/:id/diff', async (request) => {
    const { page } = owned(request, request.params.id)
    const query = request.query as { from?: string; to?: string }
    const from = Number(query.from)
    const to = Number(query.to)
    if (!Number.isInteger(from) || !Number.isInteger(to) || from === to) throw new HttpError(400, 'invalid_input', '选两个不同的版本')
    for (const version of [from, to]) {
      if (!db.pageVersion(page.id, version)) throw new HttpError(400, 'invalid_input', `没有第 ${version} 版`)
    }
    const root = path.join(options.artifactsDir, 'pages', page.id)
    return { from, to, files: await diffVersions(path.join(root, `v${from}`), path.join(root, `v${to}`)) }
  })

  app.get<{ Params: { id: string } }>('/pages/:id/download', async (request, reply) => {
    const { page } = owned(request, request.params.id)
    const root = path.join(options.artifactsDir, 'pages', page.id, `v${page.current_version}`)
    const info = await stat(root).catch(() => undefined)
    if (!info?.isDirectory()) throw new HttpError(410, 'gone', '这一版的文件不见了')
    const zip = new yazl.ZipFile()
    const output = new PassThrough()
    zip.outputStream.pipe(output)
    const walk = async (dir: string, prefix: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const target = path.join(dir, entry.name)
        const name = prefix === '' ? entry.name : `${prefix}/${entry.name}`
        if (entry.isDirectory()) await walk(target, name)
        else if (entry.isFile()) zip.addFile(target, name)
      }
    }
    await walk(root, '')
    zip.end()
    const safe = page.title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').slice(0, 80) || 'page'
    reply.header('content-type', 'application/zip')
    reply.header('content-disposition', `attachment; filename="${encodeURIComponent(`page-${page.id.slice(0, 6)}`)}.zip"; filename*=UTF-8''${encodeURIComponent(`${safe}-v${page.current_version}.zip`)}`)
    return reply.send(output)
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
    if (!db.activeShare(page.id)) {
      const admins = new Set((db.raw.prepare("SELECT id FROM users WHERE role = 'admin'").all() as unknown as { id: string }[]).map((row) => row.id))
      options.streams.closeExcept(page.id, (viewer) => viewer === page.owner_id || admins.has(viewer))
    }
    return { revoked: true }
  })

  /** Signed-in: the shell asks what this token is before framing anything. */
  app.get<{ Params: { token: string } }>('/pages/share/:token', async (request, reply) => {
    const user = requireUser(request)
    const share = db.pageShare(request.params.token)
    const page = share ? db.page(share.page_id) : undefined
    if (!share || !page || page.deleted_at !== null) {
      return reply.code(share ? 410 : 404).send({ closed: true, error: { code: 'share_closed', message: '已停止分享' } })
    }
    if (share.revoked_at !== null) return reply.code(410).send({ closed: true, error: { code: 'share_closed', message: '已停止分享' } })
    const owner = db.user(page.owner_id)
    const level = levelOf(page, user)
    const network = networkFor(page, user)
    const { url, expiresAt } = preview.shareUrl(share.token, 'index.html', user.id, originFor(request), network)
    return {
      page: {
        id: page.id,
        title: page.title,
        version: page.current_version,
        author: owner?.display_name ?? owner?.username ?? '',
        capabilities: capabilities(page.id),
        viewer: { id: user.id, level, isOwner: level === 'owner', canEdit: meets(level, 'admin') },
      },
      url,
      expiresAt: new Date(expiresAt).toISOString(),
    }
  })

}
