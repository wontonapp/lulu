import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { Activities } from '../activity/service.js'
import type { SessionUser } from '../auth.js'
import { HttpError } from '../tasks.js'
import type { Defaults } from '../gen/defaults.js'
import { itemById, parseManifest, viewItem } from './items.js'
import { alphaNames, alphaPortrait, clipFileNames, draftMediaPath, itemMediaPath, petMediaPath, PORTRAIT, safeMediaName, sendMedia } from './media.js'
import { STARTER_CHARACTERS } from './constants.js'
import type { MintMedia } from '../gen/media.js'
import type { Analytics } from '../analytics/service.js'
import type { Mint } from './service.js'
import type { DraftRow, ItemRow, MintKind, PetRow } from './types.js'
import { seedGreeting } from '../onboarding/checklist.js'

export interface MintReadOptions {
  mint: Mint
  activities: Activities
  defaults: Defaults
  media: MintMedia
  resolveUser: (request: FastifyRequest) => SessionUser | null
  analytics: Analytics
}

const KINDS: MintKind[] = ['character', 'transform']
const STATUSES = ['active', 'frozen', 'retired']
const STARTERS = STARTER_CHARACTERS as readonly string[]

/** File names a row actually declares; the route never serves stray files. */
function itemFiles(row: ItemRow): Set<string> {
  const clips = JSON.parse(row.clips) as { portrait?: { fileId?: string } }[]
  const names = new Set([...(row.kind === 'character' || clips[0]?.portrait?.fileId ? [PORTRAIT] : []), ...clipFileNames(clips)])
  const manifest = parseManifest(row) as unknown as Record<string, unknown>
  const portrait = alphaPortrait(manifest)
  if (portrait) {
    names.add(portrait.png)
    names.add(portrait.webp)
    names.add('portrait-alpha-384.webp')
  }
  for (const entry of Object.values(alphaNames(manifest) ?? {})) {
    if (entry.webm) names.add(entry.webm)
    if (entry.hevc) names.add(entry.hevc)
  }
  return names
}

export const mintReadRoutes: FastifyPluginAsync<MintReadOptions> = async (app, options) => {
  const { mint } = options
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    return found
  }
  const member = user
  const admin = (request: FastifyRequest): SessionUser => {
    const found = member(request)
    if (found.role !== 'admin') throw new HttpError(403, 'forbidden', '管理员才行')
    return found
  }
  const mediaName = (raw: string): string => {
    const file = safeMediaName(raw)
    if (file === null) throw new HttpError(400, 'invalid_input', '文件名不合法')
    return file
  }

  // My operated designs: everything, including unlisted, sold out and frozen.
  app.get<{ Querystring: { mine?: string; limit?: string } }>('/mint/items', async (request) => {
    const me = member(request)
    if (request.query.mine !== 'operator') throw new HttpError(400, 'invalid_input', 'mine 只能是 operator')
    const limit = Math.min(Math.max(Number(request.query.limit ?? 100) || 100, 1), 200)
    const rows = mint.db.raw
      .prepare('SELECT * FROM item_definitions WHERE operator_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(me.id, limit) as unknown as ItemRow[]
    return { items: rows.map((row) => viewItem(mint.db, row)) }
  })

  app.get<{ Params: { name: string } }>('/mint/ui/:name', async (request, reply) => {
    const file = options.defaults.uiFile(request.params.name)
    if (!file) throw new HttpError(404, 'not_found', '缺少界面素材，或文件名不对')
    return reply.type(file.mime).header('cache-control', 'public, max-age=86400').send(file.bytes)
  })

  app.get('/mint/starter', async (request) => {
    const me = options.resolveUser(request)
    await options.defaults.ensure()
    const owned = me ? mint.db.raw.prepare("SELECT 1 FROM pets WHERE owner_id = ? AND status = 'active'").get(me.id) : undefined
    if (me && !owned) options.analytics.track(me, 'onboarding.step', { step: 'start' })
    return options.defaults.starter(mint.db, me?.id ?? null)
  })

  app.post<{ Params: { id: string } }>('/mint/starter/:id', async (request, reply) => {
    const me = user(request)
    options.activities.onAccess(me.id)
    await options.defaults.ensure()
    const pet = options.defaults.pick(mint, me.id, request.params.id, (picked) => seedGreeting(mint.db, me.id, picked.name))
    options.analytics.track(me, 'onboarding.step', { step: 'pet_picked' })
    return reply.code(201).send({ pet })
  })

  app.post<{ Body: { characterId?: unknown; transformId?: unknown } }>('/admin/mint/reuse/revoke', async (request) => {
    admin(request)
    const characterId = typeof request.body?.characterId === 'string' ? request.body.characterId : ''
    const transformId = typeof request.body?.transformId === 'string' ? request.body.transformId : ''
    if (transformId === '') throw new HttpError(400, 'invalid_input', '要 transformId')
    const done = characterId === ''
      ? mint.db.raw.prepare("UPDATE clip_reuse SET status = 'stale' WHERE transform_id = ? AND status IN ('ready', 'generating')").run(transformId)
      : mint.db.raw.prepare("UPDATE clip_reuse SET status = 'stale' WHERE character_id = ? AND transform_id = ? AND status IN ('ready', 'generating')").run(characterId, transformId)
    return { stale: done.changes }
  })

  // Admin queries --------------------------------------------------------

  app.get<{ Querystring: { q?: string; kind?: string; status?: string; listed?: string; limit?: string; operator?: string } }>('/admin/mint/items', async (request) => {
    admin(request)
    await options.defaults.ensure()
    const where: string[] = []
    const values: string[] = []
    const q = request.query.q?.trim()
    if (q) {
      where.push('(id LIKE ? OR manifest LIKE ?)')
      values.push(`%${q}%`, `%${q}%`)
    }
    // `user` keeps the platform default characters out of the freeze list.
    if (request.query.operator !== undefined) {
      if (!['user', 'platform'].includes(request.query.operator)) throw new HttpError(400, 'invalid_input', 'operator 只能是 user 或 platform')
      if (request.query.operator === 'user') where.push("operator_id <> 'platform'")
      else where.push("operator_id = 'platform'")
    }
    if (request.query.kind !== undefined) {
      if (!KINDS.includes(request.query.kind as MintKind)) throw new HttpError(400, 'invalid_input', 'kind 不认识')
      where.push('kind = ?')
      values.push(request.query.kind)
    }
    if (request.query.status !== undefined) {
      if (!STATUSES.includes(request.query.status)) throw new HttpError(400, 'invalid_input', 'status 不认识')
      where.push('status = ?')
      values.push(request.query.status)
    }
    if (request.query.listed !== undefined) {
      if (!['0', '1'].includes(request.query.listed)) throw new HttpError(400, 'invalid_input', 'listed 只能是 0 或 1')
      where.push('listed = ?')
      values.push(request.query.listed)
    }
    const limit = Math.min(Math.max(Number(request.query.limit ?? 50) || 50, 1), 200)
    const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
    const rows = mint.db.raw
      .prepare(`SELECT * FROM item_definitions ${clause} ORDER BY created_at DESC LIMIT ?`)
      .all(...values, limit) as unknown as ItemRow[]
    return { items: rows.map((row) => viewItem(mint.db, row)) }
  })

  // Media ----------------------------------------------------------------

  app.get<{ Params: { id: string; name: string } }>('/mint/media/items/:id/:name', async (request, reply) => {
    // Decide the session before touching the table: a non-starter id is 401 to
    // strangers, not a 404/401 oracle over minted ids.
    const starter = STARTERS.includes(request.params.id)
    const me = options.resolveUser(request)
    if (!me && !starter) {
      if (request.headers.cookie) reply.header('clear-site-data', '"cache"')
      throw new HttpError(401, 'unauthorized', 'login required')
    }
    const item = itemById(mint.db, request.params.id)
    if (!item) throw new HttpError(404, 'not_found', '作品不存在')
    if (me && me.role !== 'admin' && item.status === 'active' && parseManifest(item).pending === true && !starter) {
      throw new HttpError(404, 'not_found', '作品不存在')
    }
    const name = mediaName(request.params.name)
    const file = options.media.byItem(item.id, name)
    if (file) return options.media.send(request, reply, file, starter ? 'public' : 'private')
    if (!itemFiles(item).has(name)) throw new HttpError(404, 'not_found', '文件不存在')
    return sendMedia(request, reply, itemMediaPath(mint.dataDir, item.id, name), starter ? 'public' : 'private')
  })

  app.get<{ Params: { id: string; name: string } }>('/mint/media/drafts/:id/:name', async (request, reply) => {
    const me = user(request)
    const draft = mint.db.raw.prepare('SELECT * FROM mint_drafts WHERE id = ?').get(request.params.id) as DraftRow | undefined
    if (!draft) throw new HttpError(404, 'not_found', '草稿不存在')
    const order = mint.db.raw.prepare('SELECT user_id, status FROM mint_orders WHERE id = ?').get(draft.order_id) as
      | { user_id: string; status: string }
      | undefined
    if (order?.user_id !== me.id) throw new HttpError(404, 'not_found', '草稿不存在')
    const name = mediaName(request.params.name)
    if (me.role !== 'admin' && order.status !== 'minted') {
      // A clean clip is the one whose entry also names a preview or cover.
      const entry = (JSON.parse(draft.files) as { name?: string; previewFileId?: string; coverFileId?: string }[]).find((row) => row.name === name)
      const clean = entry !== undefined && (entry.previewFileId !== undefined || entry.coverFileId !== undefined)
      if (clean) throw new HttpError(404, 'not_found', '文件不存在')
    }
    const file = options.media.byDraft(draft.id, name)
    if (file) return options.media.send(request, reply, file, 'draft')
    if (!clipFileNames(JSON.parse(draft.files)).includes(name)) throw new HttpError(404, 'not_found', '文件不存在')
    return sendMedia(request, reply, draftMediaPath(mint.dataDir, draft.id, name), 'draft')
  })

  app.get<{ Params: { id: string; name: string } }>('/mint/media/pets/:id/:name', async (request, reply) => {
    const me = user(request)
    const pet = mint.db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(request.params.id) as PetRow | undefined
    if (!pet || pet.owner_id !== me.id) throw new HttpError(404, 'not_found', '噜噜不存在')
    const name = mediaName(request.params.name)
    const rows = mint.db.raw.prepare('SELECT clips FROM pet_transforms WHERE pet_id = ?').all(pet.id) as unknown as { clips: string }[]
    const ids = rows.flatMap((row) => (JSON.parse(row.clips) as { fileId?: string }[]).map((file) => file.fileId).filter((id): id is string => typeof id === 'string'))
    const character = itemById(mint.db, pet.character_id)
    if (character) ids.push(...(JSON.parse(character.clips) as { portrait?: { fileId?: string } }[]).map((clip) => clip.portrait?.fileId).filter((id): id is string => typeof id === 'string'))
    const file = ids.map((id) => options.media.byId(id)).find((row) => row?.name === name)
    if (file) return options.media.send(request, reply, file)
    const rows2 = mint.db.raw.prepare('SELECT clips, transform_id FROM pet_transforms WHERE pet_id = ?').all(pet.id) as unknown as { clips: string; transform_id: string }[]
    if (rows2.some((row) => clipFileNames(JSON.parse(row.clips)).includes(name))) return sendMedia(request, reply, petMediaPath(mint.dataDir, pet.id, name))
    if (character && itemFiles(character).has(name)) return sendMedia(request, reply, itemMediaPath(mint.dataDir, character.id, name))
    for (const row of rows2) {
      const transform = itemById(mint.db, row.transform_id)
      if (transform && itemFiles(transform).has(name)) return sendMedia(request, reply, itemMediaPath(mint.dataDir, transform.id, name))
    }
    throw new HttpError(404, 'not_found', '文件不存在')
  })
}
