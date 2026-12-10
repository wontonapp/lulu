import { randomBytes } from 'node:crypto'
import path from 'node:path'
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'

import { authGuards } from '../route-auth.js'
import { HttpError, type TaskManager } from '../tasks.js'
import type { Analytics } from '../analytics/service.js'
import type { SessionUser } from '../auth.js'
import type { Mint } from '../mint/service.js'
import type { PreviewPublisher } from '../preview.js'
import { previewOriginFor } from '../preview-request.js'
import type { ApiConfig } from '../config.js'
import { renderDocumentPage } from '../office-pages.js'
import { canReadDelivery, cancelBounty, createBounty, deliverBounty, disputeReply, expireBounties, itemFile, listAdminDisputes, listBounties, listSources, listDeliveries, decodeCursor, previewSource, adminBounty, openDispute, previewable, rejectDelivery, resolveDispute, settleBounty, takeBounty, viewBounty, workBounty, zipDelivery, type BountyCtx } from './service.js'

export interface BountyRouteOptions {
  mint: Mint
  tasks: TaskManager
  dataDir: string
  artifactsDir: string
  preview: PreviewPublisher
  officeUrl: string
  config: ApiConfig
  mintMediaDir: string
  resolveUser: (request: FastifyRequest) => SessionUser | null
  analytics: Analytics
}

export const bountyRoutes: FastifyPluginAsync<BountyRouteOptions> = async (app, options) => {
  const { user, member, admin } = authGuards(options.resolveUser)
  const ctx: BountyCtx = {
    db: options.mint.db,
    credits: options.mint.credits,
    tasks: options.tasks,
    artifactsDir: options.artifactsDir,
    bountyDir: path.join(options.dataDir, 'bounties'),
    mintMediaDir: options.mintMediaDir,
    dataDir: options.dataDir,
    now: () => options.mint.now(),
    tx: (work) => {
      options.mint.db.raw.exec('BEGIN IMMEDIATE')
      try { const result = work(); options.mint.db.raw.exec('COMMIT'); return result } catch (error) { options.mint.db.raw.exec('ROLLBACK'); throw error }
    },
  }
  const limit = (raw: unknown): number => { const n = Number(raw ?? 20); if (!Number.isInteger(n) || n < 1 || n > 50) throw new HttpError(400, 'invalid_input', 'limit 1–50'); return n }

  app.get<{ Querystring: { tab?: string; cursor?: string; limit?: string } }>('/bounties', async (request) => {
    const me = user(request)!
    return listBounties(ctx, me, request.query.tab ?? 'open', decodeCursor(request.query.cursor), limit(request.query.limit))
  })
  app.post<{ Body: Record<string, unknown> }>('/bounties', async (request, reply) => {
    const me = member(request)
    const bounty = createBounty(ctx, me, request.body ?? {})
    options.analytics.track(me, 'bounty.created', {})
    return reply.code(201).send({ bounty })
  })
  app.get<{ Params: { id: string } }>('/bounties/:id', async (request) => {
    expireBounties(ctx, ctx.now())
    const me = user(request)
    const row = ctx.db.raw.prepare('SELECT * FROM bounties WHERE id = ?').get(request.params.id) as unknown as Parameters<typeof viewBounty>[1] | undefined
    if (!row) throw new HttpError(404, 'not_found', '悬赏不存在')
    return { bounty: viewBounty(ctx, row, me ?? undefined, true) }
  })
  app.post<{ Params: { id: string } }>('/bounties/:id/take', async (request) => {
    const me = member(request); const bounty = takeBounty(ctx, me, request.params.id); options.analytics.track(me, 'bounty.taken', {}); return { bounty }
  })
  app.post<{ Params: { id: string } }>('/bounties/:id/work', async (request) => {
    const me = member(request); return workBounty(ctx, me, request.params.id)
  })
  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>('/bounties/:id/deliveries', async (request) => {
    const me = user(request)!; return listDeliveries(ctx, me, request.params.id, request.query.cursor ? Number(request.query.cursor) : null, limit(request.query.limit))
  })
  app.get<{ Params: { id: string }; Querystring: { kind?: string; ref?: string } }>('/bounties/:id/sources/preview', async (request) => {
    const me = user(request)!; return previewSource(ctx, me, request.params.id, request.query.kind, request.query.ref, options.preview, previewOriginFor(request, options.config, options.config.publicEnabled !== false))
  })
  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>('/bounties/:id/sources', async (request) => {
    const me = member(request)
    const { sources, nextCursor } = await listSources(ctx, me, request.params.id, decodeCursor(request.query.cursor), limit(request.query.limit))
    return { sources: sources.map(({ path: _path, ...one }) => one), nextCursor }
  })
  app.post<{ Params: { id: string }; Body: Record<string, unknown> }>('/bounties/:id/deliveries', async (request, reply) => {
    const me = member(request); const delivery = await deliverBounty(ctx, me, request.params.id, request.body ?? {}); options.analytics.track(me, 'bounty.delivered', {}); return reply.code(201).send({ delivery })
  })
  app.post<{ Params: { id: string; deliveryId: string }; Body: { reason?: unknown } }>('/bounties/:id/deliveries/:deliveryId/reject', async (request) => {
    const me = member(request); const delivery = rejectDelivery(ctx, me, request.params.id, request.params.deliveryId, request.body?.reason); return { delivery }
  })
  app.post<{ Params: { id: string }; Body: { deliveryId?: unknown } }>('/bounties/:id/settle', async (request) => {
    const me = member(request); const result = settleBounty(ctx, me, request.params.id, request.body?.deliveryId); options.analytics.track(me, 'bounty.settled', {}); return result
  })
  app.post<{ Params: { id: string } }>('/bounties/:id/cancel', async (request) => {
    const me = member(request); return { bounty: cancelBounty(ctx, me, request.params.id) }
  })
  app.post<{ Params: { id: string; deliveryId: string }; Body: { statement?: unknown } }>('/bounties/:id/deliveries/:deliveryId/dispute', async (request, reply) => {
    const me = member(request); return reply.code(201).send(openDispute(ctx, me, request.params.id, request.params.deliveryId, request.body?.statement))
  })
  app.post<{ Params: { id: string }; Body: { statement?: unknown } }>('/bounties/:id/dispute/statement', async (request) => {
    const me = member(request); return disputeReply(ctx, me, request.params.id, request.body?.statement)
  })
  app.get<{ Params: { id: string; deliveryId: string }; Querystring: { itemId?: string } }>('/bounties/:id/deliveries/:deliveryId/preview', async (request) => {
    const me = user(request)!
    const all = canReadDelivery(ctx, me, request.params.id, request.params.deliveryId)
    const items = request.query.itemId ? all.filter((item) => item.id === request.query.itemId) : all
    if (request.query.itemId && items.length === 0) throw new HttpError(404, 'not_found', '交付项不存在')
    return {
      items: await Promise.all(items.map(async (item) => {
        const kind = item.mime.startsWith('image/') ? 'image' : item.mime.startsWith('video/') ? 'video' : item.mime === 'text/html' ? 'page' : item.kind === 'page_version' ? 'page' : 'file'
        if (!previewable(item)) return { id: item.id, kind, previewUrl: null, expiresAt: null }
        if (item.kind === 'page_version') {
          const dir = path.join(ctx.bountyDir!, item.path)
          const key = await options.preview.snapshotKey(`bountydel${item.id}`, dir)
          const grant = options.preview.pageUrl(key, 'index.html', me.id, previewOriginFor(request, options.config, options.config.publicEnabled !== false), [], 900)
          return { id: item.id, kind, previewUrl: grant.url, expiresAt: new Date(grant.expiresAt).toISOString() }
        }
        return { id: item.id, kind, previewUrl: `/api/bounties/${request.params.id}/deliveries/${request.params.deliveryId}/items/${item.id}`, expiresAt: new Date(ctx.now() + 15 * 60_000).toISOString() }
      })),
    }
  })
  app.get<{ Params: { id: string; deliveryId: string; itemId: string }; Querystring: { page?: string } }>('/bounties/:id/deliveries/:deliveryId/items/:itemId', async (request, reply: FastifyReply) => {
    const me = user(request)!
    const items = canReadDelivery(ctx, me, request.params.id, request.params.deliveryId)
    const item = items.find((one) => one.id === request.params.itemId)
    if (!item) throw new HttpError(404, 'not_found', '交付项不存在')
    const file = await itemFile(ctx, item)
    const info = await import('node:fs/promises').then((fs) => fs.stat(file).catch(() => undefined))
    if (!info) throw new HttpError(404, 'not_found', '快照不在了')
    if (item.kind === 'page_version') throw new HttpError(404, 'not_found', '网页版本走预览接口')
    const office = /(msword|officedocument|opendocument|application\/pdf)/.test(item.mime)
    if (office) {
      const page = request.query.page === undefined ? 1 : Number(request.query.page)
      if (!Number.isInteger(page) || page < 1) throw new HttpError(400, 'invalid_input', '页码要从 1 开始')
      const kind = item.mime === 'application/pdf' ? 'pdf' : 'office'
      const rendered = await renderDocumentPage(file, path.join(ctx.bountyDir!, 'cache'), kind, options.officeUrl, page).catch((error: unknown) => {
        throw new HttpError(502, 'upstream_error', `文档转不出图：${(error as Error).message}`)
      })
      return reply.type('image/png').header('x-content-type-options', 'nosniff').header('x-page-count', String(rendered.pages)).send((await import('node:fs')).createReadStream(rendered.file))
    }
    const safe = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf', 'text/plain'].includes(item.mime)
    reply.header('x-content-type-options', 'nosniff')
    if (!safe) {
      reply.header('content-security-policy', "sandbox; default-src 'none'")
      reply.header('content-disposition', `attachment; filename="${item.name.replace(/[^\w.\- ]/g, '_')}"`)
    }
    return reply.type(item.mime).header('content-length', String(info.size)).send((await import('node:fs')).createReadStream(file))
  })
  app.post<{ Params: { id: string; deliveryId: string } }>('/bounties/:id/deliveries/:deliveryId/download', async (request) => {
    const me = user(request)!
    canReadDelivery(ctx, me, request.params.id, request.params.deliveryId)
    const row = ctx.db.raw.prepare('SELECT * FROM bounties WHERE id = ?').get(request.params.id) as { poster_id: string; status: string } | undefined
    if (!row || row.poster_id !== me.id) throw new HttpError(403, 'not_owner', '只有发布者能下载')
    if (!['settled', 'part_settled'].includes(row.status)) throw new HttpError(409, 'conflict', '结算后才能下载')
    const token = randomBytes(32).toString('base64url')
    const expiresAt = ctx.now() + 15 * 60_000
    for (const [key, grant] of downloads) if (grant.expiresAt <= ctx.now()) downloads.delete(key)
    downloads.set(token, { bountyId: request.params.id, deliveryId: request.params.deliveryId, posterId: me.id, expiresAt })
    return { url: `/api/bounties/downloads/${token}`, expiresAt: new Date(expiresAt).toISOString() }
  })
  const downloads = new Map<string, { bountyId: string; deliveryId: string; posterId: string; expiresAt: number }>()
  app.get<{ Params: { token: string } }>('/bounties/downloads/:token', async (request, reply) => {
    const me = user(request)!
    const grant = downloads.get(request.params.token)
    const row = grant ? ctx.db.raw.prepare('SELECT poster_id, status FROM bounties WHERE id = ?').get(grant.bountyId) as { poster_id: string; status: string } | undefined : undefined
    if (!grant || !row || grant.expiresAt <= ctx.now() || grant.posterId !== me.id || row.poster_id !== me.id || !['settled', 'part_settled'].includes(row.status)) {
      throw new HttpError(404, 'not_found', '下载过期了')
    }
    const items = canReadDelivery(ctx, me, grant.bountyId, grant.deliveryId)
    const zip = await zipDelivery(ctx, items)
    return reply.type('application/zip').header('content-disposition', 'attachment; filename="bounty.zip"').send(zip.stream as unknown as NodeJS.ReadableStream)
  })
  app.get<{ Querystring: { status?: string; cursor?: string; limit?: string } }>('/admin/bounties', async (request) => {
    admin(request)
    if (request.query.status !== undefined && request.query.status !== 'disputed') throw new HttpError(400, 'invalid_input', 'status 只能是 disputed')
    expireBounties(ctx, ctx.now())
    return listAdminDisputes(ctx, decodeCursor(request.query.cursor), limit(request.query.limit))
  })
  app.get<{ Params: { id: string } }>('/admin/bounties/:id', async (request) => { admin(request); return adminBounty(ctx, request.params.id) })
  app.post<{ Params: { id: string }; Body: { outcome?: unknown; note?: unknown } }>('/admin/bounties/:id/resolve', async (request) => {
    const me = admin(request); return resolveDispute(ctx, me, request.params.id, request.body?.outcome, request.body?.note)
  })
}
