import { createHash, randomUUID } from 'node:crypto'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import { assertNameAllowed } from '../names.js'
import {
  CHARACTER_STATES,
  DAILY_ORDER_LIMIT,
  MAX_ACTION_MOTION,
  MAX_ACTION_SEC,
  MAX_REQUEST_BYTES,
  MIN_ACTION_SEC,
  MINT_HOLD_CHARACTER,
  MINT_HOLD_TRANSFORM,
  ORDER_TTL_MS,
  normalizeActions,
} from './constants.js'
import type { MintContext } from './context.js'
import { catOrDog } from './animal.js'
import { forgetOrderPhoto, ingestOrderPhoto } from './order-photo.js'
import type { MintPipeline } from './pipeline.js'
import { draftFileIds, forgetDrafts } from './draft-files.js'
import { insertItem, itemById, nextDefinitionId, parseManifest, viewItem, type ItemView } from './items.js'
import { settleReuse } from './pets.js'
import { viewClips } from './media.js'
import type { GenFile } from '../gen/media.js'
import { shanghaiDayStart } from '../activity/day.js'
import { bannedUserWord, stripTail } from '../gen/prompt.js'
import { throwUpstream } from './upstream.js'
import type { DraftRow, ItemRow, MintFile, MintKind, MintManifest, OrderRow, PetRow } from './types.js'


export interface OpenOrderInput {
  kind?: unknown
  request?: unknown
  slots?: unknown
  basePetId?: unknown
  photo?: unknown
}

function holdFor(kind: MintKind): number {
  return kind === 'character' ? MINT_HOLD_CHARACTER : MINT_HOLD_TRANSFORM
}

function orderById(db: Db, id: string): OrderRow | undefined {
  return db.raw.prepare('SELECT * FROM mint_orders WHERE id = ?').get(id) as unknown as OrderRow | undefined
}

function draftById(db: Db, id: string): DraftRow | undefined {
  return db.raw.prepare('SELECT * FROM mint_drafts WHERE id = ?').get(id) as unknown as DraftRow | undefined
}

export function ownedOrder(db: Db, userId: string, id: string): OrderRow {
  const order = orderById(db, id)
  if (!order) throw new HttpError(404, 'not_found', '铸造单不存在')
  if (order.user_id !== userId) throw new HttpError(404, 'not_found', '铸造单不存在')
  return order
}

function filesOf(row: DraftRow): MintFile[] {
  const parsed = JSON.parse(row.files) as unknown
  if (!Array.isArray(parsed)) throw new Error('draft files are not an array')
  return parsed as MintFile[]
}

function checkOf(row: DraftRow): { ok: boolean; issues: string[]; warnings?: string[]; reports?: unknown[] } | null {
  if (row.check_result === null) return null
  return JSON.parse(row.check_result) as { ok: boolean; issues: string[]; warnings?: string[]; reports?: unknown[] }
}

export function contentHash(files: MintFile[]): string {
  const lines = [...files].sort((a, b) => a.name.localeCompare(b.name)).map((file) => `${file.name}:${file.sha256}`)
  return createHash('sha256').update(lines.join('\n')).digest('hex')
}

function signatureOf(request: Record<string, unknown>): { name: string; durationSec: number; motion: string } {
  const raw = request.signature
  if (raw === null || typeof raw !== 'object') throw new HttpError(409, 'conflict', '这一单没有专属动作，重新开一单')
  const entry = raw as Record<string, unknown>
  const name = typeof entry.name === 'string' ? entry.name.trim() : ''
  const duration = entry.durationSec
  const motion = typeof entry.motion === 'string' ? entry.motion.trim() : ''
  if (name === '' || name.length > 20) throw new HttpError(409, 'conflict', '专属动作的名字不合法')
  if (!Number.isInteger(duration) || (duration as number) < MIN_ACTION_SEC || (duration as number) > MAX_ACTION_SEC) throw new HttpError(409, 'conflict', `专属动作要是 ${MIN_ACTION_SEC}–${MAX_ACTION_SEC} 秒的整数`)
  if (motion === '' || motion.length > MAX_ACTION_MOTION) throw new HttpError(409, 'conflict', '专属动作的 motion 不合法')
  return { name, durationSec: duration as number, motion }
}

function similarError(db: Db, kind: MintKind, rows: ItemRow[]): HttpError {
  const similar = rows.map((row) => {
    const view = viewItem(db, row)
    return { id: row.id, name: view.manifest.name, portrait: view.portrait, portraitSmall: view.portraitSmall, clips: view.clips.slice(0, 1) }
  })
  const tips = kind === 'character' ? ['换个颜色或加个配饰', '换一种动物'] : ['换个动作', '改改时长', '换不换外观也要一致']
  const names = similar.map((one) => `「${one.name}」`).join('')
  const what = kind === 'character' ? '角色' : '药水'
  return new HttpError(409, 'similar_exists', `和已有${what}${names}太像了，改一改再试`, { similar, tips })
}

function nameTaken(db: Db, name: string): boolean {
  const rows = db.raw.prepare('SELECT manifest FROM item_definitions').all() as { manifest: string }[]
  return rows.some((row) => (JSON.parse(row.manifest) as { name?: unknown }).name === name)
}

export async function offlineMessage(pipeline: MintPipeline, kinds: Array<'video' | 'image'>, lead: string): Promise<string> {
  const reasons = (await pipeline.offlineReasons?.(kinds)) ?? []
  return reasons.length > 0 ? `${lead}：${reasons.join('；')}。` : `${lead}。`
}

function manifestOf(kind: MintKind, request: Record<string, unknown>): MintManifest {
  const parsed = normalizeActions(request.actions)
  if (kind === 'transform' && parsed.actions.length === 0) throw new HttpError(400, 'invalid_input', parsed.error ?? '变身至少一个动作')
  const actions = kind === 'transform' ? parsed.actions : []
  const signature = kind === 'character' ? signatureOf(request) : undefined
  const appearance = (request.appearance ?? {}) as { animal?: unknown; colors?: unknown; accessories?: unknown }
  const attributes: Record<string, string> = request.attributes !== null && typeof request.attributes === 'object' ? { ...(request.attributes as Record<string, string>) } : {}
  if (typeof appearance.animal === 'string' && appearance.animal !== '') attributes.animal = appearance.animal
  if (Array.isArray(appearance.colors) && appearance.colors.length > 0) attributes.colors = appearance.colors.join('\n')
  if (Array.isArray(appearance.accessories) && appearance.accessories.length > 0) attributes.accessories = appearance.accessories.join('\n')
  return {
    name: typeof request.name === 'string' && request.name.trim() !== '' ? request.name.trim() : kind === 'character' ? '未命名角色' : '未命名变身',
    description: typeof request.description === 'string' ? request.description : '',
    attributes,
    actions,
    styleVersion: typeof request.styleVersion === 'string' ? request.styleVersion : null,
    model: typeof request.model === 'string' ? request.model : null,
    aiGenerated: true,
    ...(kind === 'character' ? { taxDurations: [CHARACTER_STATES[0].durationSec, CHARACTER_STATES[1].durationSec, signature?.durationSec ?? 3] } : {}),
    ...(signature ? { signature: { name: signature.name, durationSec: signature.durationSec }, states: { idle: '待机', working: '干活', signature: signature.name } } : {}),
  }
}

function refundOrder(ctx: MintContext, order: OrderRow, at: number): void {
  const txId = randomUUID()
  ctx.credits.refundSplit(txId, order.user_id, order.bound_held, order.held_credits - order.bound_held, order.id, at)
}

function imageSeconds(db: Db): number {
  const rows = db.raw
    .prepare("SELECT finished_at - started_at AS ms FROM gen_jobs WHERE kind = 'image' AND state = 'done' AND started_at IS NOT NULL ORDER BY finished_at DESC LIMIT 20")
    .all() as { ms: number }[]
  const values = rows.map((one) => one.ms).filter((ms) => ms > 0).sort((a, b) => a - b)
  if (values.length === 0) return 16
  return Math.max(5, Math.round(values[Math.floor(values.length / 2)]! / 1000))
}

export function viewOrder(db: Db, row: OrderRow, viewer: 'owner' | 'admin' = 'owner'): Record<string, unknown> {
  const drafts = db.raw.prepare('SELECT * FROM mint_drafts WHERE order_id = ? ORDER BY created_at').all(row.id) as unknown as DraftRow[]
  const attempt = db.raw
    .prepare('SELECT id, state, error_category, error, created_at, finished_at FROM mint_attempts WHERE order_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(row.id) as unknown as { id: string; state: string; error_category: string | null; error: string | null; created_at: number; finished_at: number | null } | undefined
  const jobs = attempt
    ? (db.raw
        .prepare('SELECT action_name, kind, duration_sec, state, progress, eta_seconds, error, check_fails, frame_tries, quality_tries, created_at FROM gen_jobs WHERE attempt_id = ? ORDER BY action_index')
        .all(attempt.id) as unknown as { action_name: string; kind: string; duration_sec: number; state: string; progress: number; eta_seconds: number | null; error: string | null; check_fails: number; frame_tries: number; quality_tries: number; created_at: number }[])
    : []
  const request = JSON.parse(row.request) as Record<string, unknown>
  const requestPhoto = typeof request.photo === 'string' ? request.photo : undefined
  const photo = requestPhoto !== undefined && db.raw.prepare('SELECT 1 FROM gen_files WHERE id = ?').get(requestPhoto) ? `/api/mint/media/${requestPhoto}` : null
  return {
    id: row.id,
    kind: row.kind,
    request,
    photoUrl: photo,
    slots: JSON.parse(row.slots) as unknown,
    basePetId: row.base_pet_id,
    heldCredits: row.held_credits,
    boundHeld: row.bound_held,
    voucherHeld: row.voucher_held === 1,
    payWith: row.pay_with,
    attempts: row.attempts,
    status: row.status,
    viewer,
    estimateSeconds: (() => {
      if (row.status !== 'drafting') return null
      const rows = db.raw
        .prepare(
          `SELECT finished_at - created_at AS ms FROM mint_attempts
           WHERE state IN ('done', 'failed') AND finished_at IS NOT NULL AND order_id IN (SELECT id FROM mint_orders WHERE kind = ?)
           ORDER BY created_at DESC LIMIT 20`,
        )
        .all(row.kind) as { ms: number }[]
      const values = rows.map((one) => one.ms).filter((ms) => ms > 0).sort((a, b) => a - b)
      if (values.length === 0) return null
      const middle = Math.floor(values.length / 2)
      return Math.round((values[middle]! + (values[middle - 1] ?? values[middle]!)) / 2 / 1000)
    })(),
    summary: row.summary,
    definitionId: row.definition_id,
    deadlineAt: new Date(row.deadline_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    jobs: jobs.map((job) => {
      const ahead =
        job.state === 'queued'
          ? (db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE kind = ? AND state = 'queued' AND created_at < ?").get(job.kind, job.created_at) as { n: number }).n
          : 0
      const estimate = job.kind === 'image' ? imageSeconds(db) : Math.round(16 + 13.7 * job.duration_sec)
      const eta = job.state === 'queued' ? (ahead + 1) * estimate : job.eta_seconds
      return { action: job.action_name, state: job.state, progress: job.progress, ahead, etaSeconds: eta, error: job.error, redrawTries: job.check_fails + job.frame_tries + job.quality_tries }
    }),
    generation: attempt
      ? {
          state: attempt.state,
          error: attempt.error,
          category: attempt.error_category,
          startedAt: new Date(attempt.created_at).toISOString(),
          finishedAt: attempt.finished_at === null ? null : new Date(attempt.finished_at).toISOString(),
        }
      : null,
    releases: (db.raw.prepare('SELECT ordinal, stage, issues, created_at FROM mint_releases WHERE order_id = ? ORDER BY seq').all(row.id) as unknown as { ordinal: number | null; stage: string; issues: string; created_at: number }[]).map((release) => ({
      ordinal: release.ordinal,
      stage: release.stage,
      ...(JSON.parse(release.issues) as Record<string, unknown>),
      createdAt: new Date(release.created_at).toISOString(),
    })),
    drafts: drafts.map((draft) => {
      const similarIds = draft.similar_to === null ? [] : (JSON.parse(draft.similar_to) as string[])
      return {
        id: draft.id,
        releasedStage: draft.released_stage,
        // The clean original stays server-side until the mint is confirmed.
        files: viewClips('drafts', draft.id, filesOf(draft)).map(({ cleanUrl, ...clip }) => clip),
        embedding: draft.embedding === null ? null : (JSON.parse(draft.embedding) as number[]),
        check: checkOf(draft),
        similarTo: similarIds,
        similar: similarIds.flatMap((id) => {
          const item = itemById(db, id)
          if (!item) return []
          const view = viewItem(db, item)
          return [{ id, name: view.manifest.name, portrait: view.portrait }]
        }),
        createdAt: new Date(draft.created_at).toISOString(),
      }
    }),
  }
}

export async function openOrder(ctx: MintContext, userId: string, input: OpenOrderInput): Promise<Record<string, unknown>> {
  const kind = input.kind
  if (kind !== 'character' && kind !== 'transform') throw new HttpError(400, 'invalid_input', 'kind 只能是 character 或 transform')
  const request = input.request !== null && typeof input.request === 'object' ? (input.request as Record<string, unknown>) : {}
  if (kind === 'character' && request.signatureNote !== undefined) {
    const note = request.signatureNote
    if (typeof note !== 'string') throw new HttpError(400, 'invalid_input', '专属动作要写成文字')
    if (note.trim().length > 80) throw new HttpError(400, 'invalid_input', '专属动作最多 80 字')
    if (note.trim() === '') delete request.signatureNote
    else request.signatureNote = note.trim()
  } else if (kind === 'transform') {
    delete request.signatureNote
  }
  if (Buffer.byteLength(JSON.stringify(request)) > MAX_REQUEST_BYTES) throw new HttpError(413, 'invalid_input', '开单描述太长')
  if (typeof request.name === 'string' && request.name.trim() !== '') assertNameAllowed(request.name.trim())
  const slots = Array.isArray(input.slots) ? input.slots.filter((item): item is string => typeof item === 'string') : []
  if (kind === 'transform' && Array.isArray(request.actions) && request.actions.length > 0) {
    const checked = normalizeActions(request.actions)
    if (checked.error) throw new HttpError(400, 'invalid_input', checked.error)
  }

  let basePet: PetRow | undefined
  if (kind === 'transform') {
    if (typeof input.basePetId !== 'string') throw new HttpError(400, 'invalid_input', '变身要指定一只自己的噜噜做底')
    basePet = ctx.db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(input.basePetId) as unknown as PetRow | undefined
    if (!basePet || basePet.owner_id !== userId) throw new HttpError(404, 'not_found', '噜噜不存在')
    if (basePet.status !== 'active') throw new HttpError(409, 'frozen', '噜噜已冻结')
  }

  const at = ctx.now()
  const held = holdFor(kind)
  const quota = (): void => {
    const placed = ctx.db.raw
      .prepare('SELECT COUNT(*) AS count FROM mint_orders WHERE user_id = ? AND created_at >= ?')
      .get(userId, shanghaiDayStart(at)) as { count: number }
    if (placed.count >= DAILY_ORDER_LIMIT) throw new HttpError(429, 'limit_reached', '今天开单到上限了')
    if (ctx.credits.totalBalance(userId) < held) {
      throw new HttpError(409, 'insufficient_credits', `额度不够，要 ${held} 点`)
    }
  }
  quota()
  if (!ctx.pipeline) throw new HttpError(503, 'generator_not_connected', '生成器还没接上')
  if (!(await ctx.pipeline.anyBackendOnline())) throw new HttpError(502, 'backend_unavailable', await offlineMessage(ctx.pipeline, ['video'], '生成机器都连不上，现在开单也排不上'))
  if (kind === 'character' && !(await ctx.pipeline.imageBackendOnline())) {
    throw new HttpError(503, 'image_backend_not_connected', await offlineMessage(ctx.pipeline, ['image'], '生图机器连不上，新角色现在开不了'))
  }
  const id = randomUUID()
  let photo: GenFile | undefined
  try {
    photo = await ingestOrderPhoto(ctx, userId, input.photo ?? request.photo, id)
    const normalized = await ctx.pipeline
      .normalize(kind, { ...request, ...(photo ? { photo: photo.id } : {}) }, { ...(basePet ? { pet: basePet } : {}), usage: { userId } })
      .catch((error: unknown) => throwUpstream(error, '整理描述'))
    if (ctx.pipeline.similarOrders) {
      const similar = await ctx.pipeline.similarOrders(kind, normalized.request, { userId }).catch((error: unknown) => {
        if (error instanceof HttpError) throw error
        throw new HttpError(502, 'similar_check_failed', '查重暂时没跑完，稍后再试', { retry: true })
      })
      if (similar.length > 0) throw similarError(ctx.db, kind, similar)
    }
    const textCheck = await ctx.pipeline.checkText(normalized.request, request, { userId }).catch((error: unknown) => throwUpstream(error, '文字审核'))
    if (!textCheck.ok) throw new HttpError(400, 'invalid_input', textCheck.issues.join('；') || '文字审核没过')

    if (Buffer.byteLength(JSON.stringify(normalized.request)) > MAX_REQUEST_BYTES) throw new HttpError(413, 'invalid_input', '整理后的开单描述太长')
    if (kind === 'transform') {
      const checked = normalizeActions(normalized.request.actions)
      if (checked.actions.length === 0) throw new HttpError(400, 'invalid_input', checked.error ?? '变身至少一个动作')
    }
    if (normalized.needsImage && !(await ctx.pipeline.imageBackendOnline())) {
      const reason = typeof normalized.request.imageReason === 'string' ? normalized.request.imageReason : '这一单要生图'
      throw new HttpError(503, 'image_backend_not_connected', await offlineMessage(ctx.pipeline, ['image'], `${reason}；生图还没接上，先做纯动作的变身`))
    }
    return ctx.tx(() => {
      // Re-checked inside the transaction so a concurrent order cannot slip in.
      quota()
      ctx.ensureUser(userId)
      const txId = randomUUID()
      const bound = ctx.credits.spendSplit(txId, userId, held, 'mint_hold', id, at).bound
      ctx.db.raw
        .prepare(
          `INSERT INTO mint_orders (id, user_id, kind, request, slots, base_pet_id, held_credits, bound_held, voucher_held, pay_with, attempts, status, summary, deadline_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'review', ?, ?, ?)`,
        )
        .run(
          id,
          userId,
          kind,
          JSON.stringify(normalized.request),
          JSON.stringify(slots),
          basePet?.id ?? null,
          held,
          bound,
          0,
          'credits',
          normalized.summary,
          at + ORDER_TTL_MS,
          at,
        )
      for (const step of [...normalized.steps, ...textCheck.steps]) {
        ctx.db.raw
          .prepare('INSERT INTO mint_order_steps (order_id, step, input, output, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(id, step.step, JSON.stringify(step.input).slice(0, 8_000), JSON.stringify(step.output).slice(0, 8_000), at)
      }
      return viewOrder(ctx.db, orderById(ctx.db, id)!)
    })
  } catch (error) {
    if (photo) await ctx.media.forget(photo)
    throw error
  }
}

export function listOrders(ctx: MintContext, userId: string): Record<string, unknown>[] {
  expireStale(ctx, ctx.now())
  const rows = ctx.db.raw.prepare('SELECT * FROM mint_orders WHERE user_id = ? ORDER BY created_at DESC').all(userId) as unknown as OrderRow[]
  return rows.map((row) => viewOrder(ctx.db, row))
}

export function getOrder(ctx: MintContext, userId: string, id: string, admin = false): Record<string, unknown> {
  expireStale(ctx, ctx.now())
  if (!admin) return viewOrder(ctx.db, ownedOrder(ctx.db, userId, id))
  const row = ctx.db.raw.prepare('SELECT * FROM mint_orders WHERE id = ?').get(id) as unknown as OrderRow | undefined
  if (!row) throw new HttpError(404, 'not_found', '铸造单不存在')
  return viewOrder(ctx.db, row, row.user_id === userId ? 'owner' : 'admin')
}

/** The commit is final; make unscheduled clips retryable from the pet page. */
function failPendingStates(db: Db, itemId: string, error: unknown): void {
  const item = itemById(db, itemId)
  if (!item) return
  const clips = JSON.parse(item.clips) as { states?: Record<string, Record<string, unknown> & { pending?: boolean }> }[]
  const states = clips[0]?.states
  if (!states) return
  let changed = false
  for (const key of ['working', 'signature']) {
    const state = states[key]
    if (state?.pending !== true) continue
    const { pending: _pending, ...rest } = state
    states[key] = { ...rest, failed: true, error: error instanceof Error ? error.message : String(error) }
    changed = true
  }
  if (changed) db.raw.prepare('UPDATE item_definitions SET clips = ? WHERE id = ?').run(JSON.stringify(clips), itemId)
}

export async function confirmOrder(ctx: MintContext, userId: string, id: string, draftId: unknown, nameRaw: unknown): Promise<{ order: Record<string, unknown>; item: ItemView }> {
  if (typeof draftId !== 'string') throw new HttpError(400, 'invalid_input', '选一个草稿')
  const name = typeof nameRaw === 'string' ? nameRaw.trim() : ''
  if (name === '') throw new HttpError(400, 'invalid_input', '给这只噜噜起个名字')
  if (name.length > 20) throw new HttpError(400, 'invalid_input', '名字不超过 20 个字')
  assertNameAllowed(name)
  expireStale(ctx, ctx.now())
  const order = ownedOrder(ctx.db, userId, id)
  if (order.status !== 'review') throw new HttpError(409, 'conflict', '这张单现在不能确认')
  const draft = draftById(ctx.db, draftId)
  if (!draft || draft.order_id !== order.id) throw new HttpError(404, 'not_found', '草稿不存在')
  const files = filesOf(draft)
  if (files.length === 0) throw new HttpError(409, 'conflict', '草稿没有文件')
  const checked = draft.check_result === null ? null : (JSON.parse(draft.check_result) as { ok: boolean; issues: string[]; upstream?: string; reports?: { level: string }[] })
  const request = JSON.parse(order.request) as Record<string, unknown>
  const repeatable = catOrDog(request)
  const similarTo = repeatable ? [] : (JSON.parse(draft.similar_to ?? '[]') as string[])
  if (similarTo.length > 0) throw similarError(ctx.db, order.kind, similarTo.flatMap((similarId) => itemById(ctx.db, similarId) ?? []))
  if (!repeatable && nameTaken(ctx.db, name)) throw new HttpError(409, 'conflict', `已经有叫「${name}」的了，换一个名字`)
  request.name = name
  const videos = files.filter((file) => file.kind !== 'image')
  const portrait = files.find((file) => file.name === 'portrait.png')
  const turnaround = files.find((file) => file.name === 'turnaround.png')
  const wanted = order.kind === 'transform' && Array.isArray(request.actions) ? request.actions.length : 0
  if (order.kind === 'character') {
    if (!portrait || videos.length !== 1) throw new HttpError(409, 'conflict', '这一版定妆图或待机片不齐，再生成一版')
  } else {
    if (request.imageReason !== undefined && !portrait) throw new HttpError(409, 'conflict', '这一版缺新定妆图，再生成一版')
    if (videos.length !== wanted) throw new HttpError(409, 'conflict', '这一版动作不齐，再生成一版')
  }
  const portraitClip = portrait
    ? {
        name: 'portrait.png',
        sha256: portrait.sha256,
        bytes: portrait.bytes,
        fileId: portrait.fileId,
        ...(portrait.detailFileId ? { url: `/api/mint/media/${portrait.detailFileId}` } : portrait.fileId ? { url: `/api/mint/media/${portrait.fileId}` } : {}),
        ...(portrait.smallFileId ? { smallUrl: `/api/mint/media/${portrait.smallFileId}` } : {}),
        kind: 'image',
      }
    : undefined
  let clips: unknown[] = files
  if (order.kind === 'character') {
    const idle = videos[0]!
    const signature = signatureOf(request)
    clips = [
      {
        portrait: portraitClip,
        ...(turnaround
          ? {
              turnaround: {
                name: 'turnaround.png',
                sha256: turnaround.sha256,
                bytes: turnaround.bytes,
                fileId: turnaround.fileId,
                ...(turnaround.detailFileId ? { url: `/api/mint/media/${turnaround.detailFileId}` } : turnaround.fileId ? { url: `/api/mint/media/${turnaround.fileId}` } : {}),
                ...(turnaround.smallFileId ? { smallUrl: `/api/mint/media/${turnaround.smallFileId}` } : {}),
              },
            }
          : {}),
        states: {
          idle: {
            name: 'idle.mp4',
            fileId: idle.fileId,
            ...(idle.fileId ? { url: `/api/mint/media/${idle.fileId}` } : {}),
            ...(idle.coverFileId ? { poster: `/api/mint/media/${idle.coverFileId}` } : {}),
            label: '待机',
          },
          working: { pending: true, label: '干活', motion: CHARACTER_STATES[1].motion, durationSec: CHARACTER_STATES[1].durationSec, tail: 'loop' },
          signature: { pending: true, label: signature.name, motion: signature.motion, durationSec: signature.durationSec, tail: 'once' },
        },
      },
    ]
  } else if (portraitClip) {
    clips = [portraitClip, ...videos]
  }

  const at = ctx.now()

  const result = ctx.tx(() => {
    // The conditional claim is the lock: expiry or a second confirm loses it.
    const claimed = ctx.db.raw.prepare("UPDATE mint_orders SET status = 'minted' WHERE id = ? AND status = 'review'").run(order.id)
    if (claimed.changes !== 1) throw new HttpError(409, 'conflict', '这张单现在不能确认')
    const itemId = nextDefinitionId(ctx.db, order.kind)
    const item = insertItem(ctx.db, {
      id: itemId,
      kind: order.kind,
      creatorId: userId,
      manifest: manifestOf(order.kind, request),
      contentHash: contentHash(files),
      embedding: draft.embedding === null ? null : (JSON.parse(draft.embedding) as number[]),
      clips,
      showcasePet: null,
      at,
    })
    for (const fileId of draftFileIds(files)) ctx.db.raw.prepare('UPDATE gen_files SET item_id = ? WHERE id = ?').run(itemId, fileId)
    if (order.voucher_held === 0) {
      const settleTx = randomUUID()
      ctx.credits.settle(settleTx, order.held_credits, itemId, at)
      ctx.credits.assertBalanced(settleTx)
    }

    if (order.kind === 'character') {
      ctx.db.raw
        .prepare('INSERT INTO pets (id, owner_id, character_id, name, via, paid_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), userId, itemId, parseManifest(item).name, 'mint', userId, 'active', at)
      ctx.ledger.append(at, { definitionId: itemId, type: 'mint', to: userId, credits: order.held_credits })
    } else {
      const pet = ctx.db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(order.base_pet_id) as unknown as PetRow | undefined
      if (!pet || pet.owner_id !== userId || pet.status !== 'active') throw new HttpError(409, 'conflict', '底下的噜噜不能用了')
      const videoClips = files.filter((file) => file.kind !== 'image')
      ctx.db.raw
        .prepare('INSERT INTO pet_transforms (id, pet_id, transform_id, potion_id, clips, public, created_at) VALUES (?, ?, ?, NULL, ?, 0, ?)')
        .run(randomUUID(), pet.id, itemId, JSON.stringify(videoClips), at)
      const reuse = ctx.db.raw
        .prepare("SELECT * FROM clip_reuse WHERE character_id = ? AND transform_id = ? AND status IN ('ready', 'generating') ORDER BY created_at DESC LIMIT 1")
        .get(pet.character_id, itemId) as unknown as { id: string; status: string } | undefined
      if (!reuse) {
        ctx.db.raw
          .prepare("INSERT INTO clip_reuse (id, character_id, transform_id, status, source, clips, created_at) VALUES (?, ?, ?, 'ready', 'showcase', ?, ?)")
          .run(randomUUID(), pet.character_id, itemId, JSON.stringify(videoClips), at)
      } else if (reuse.status === 'generating') {
        settleReuse(ctx, reuse.id, videoClips)
        ctx.db.raw.prepare("UPDATE clip_reuse SET source = 'showcase' WHERE id = ?").run(reuse.id)
      }
      ctx.db.raw.prepare('UPDATE item_definitions SET showcase_pet = ? WHERE id = ?').run(pet.id, itemId)
      ctx.ledger.append(at, { definitionId: itemId, petId: pet.id, type: 'mint', to: userId, credits: order.held_credits })
    }

    // The continue route already logged the portrait release; here only a newly confirmed blocked clip is news.
    const stage = checked !== null && !checked.ok ? 'video' : null
    if (stage !== null) {
      const ordinal = draft.attempt_id === null ? null : ((ctx.db.raw.prepare('SELECT ordinal FROM mint_attempts WHERE id = ?').get(draft.attempt_id) as { ordinal: number } | undefined)?.ordinal ?? null)
      ctx.db.raw
        .prepare('INSERT INTO mint_releases (order_id, draft_id, user_id, ordinal, stage, issues, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(order.id, draft.id, userId, ordinal, stage, JSON.stringify({ issues: checked?.issues ?? [], reports: checked?.reports ?? [] }), at)
    }
    ctx.db.raw.prepare('UPDATE mint_orders SET definition_id = ?, request = ? WHERE id = ?').run(itemId, JSON.stringify(request), order.id)
    return { order: viewOrder(ctx.db, ownedOrder(ctx.db, userId, id)), item: viewItem(ctx.db, item) }
  })
  if (order.kind === 'character') {
    const signature = signatureOf(request)
    const portraitFile = portrait?.fileId
    if (portraitFile) {
      let statesQueued = true
      await ctx.pipeline?.backgroundStates?.({ itemId: result.item.id, userId, signature }).catch((error: unknown) => {
        statesQueued = false
        console.error('[mint] background states failed', error)
        failPendingStates(ctx.db, result.item.id, error)
      })
      if (!statesQueued) {
        const item = itemById(ctx.db, result.item.id)
        if (item) return { order: viewOrder(ctx.db, ownedOrder(ctx.db, userId, id)), item: viewItem(ctx.db, item) }
      }
    }
  }
  return result
}

export async function recheckDraft(ctx: MintContext, userId: string, id: string, draftId: string): Promise<Record<string, unknown>> {
  const order = ownedOrder(ctx.db, userId, id)
  if (order.status !== 'review') throw new HttpError(409, 'conflict', '这张单现在不能重试审核')
  const draft = draftById(ctx.db, draftId)
  if (!draft || draft.order_id !== order.id) throw new HttpError(404, 'not_found', '草稿不存在')
  const checked = draft.check_result === null ? null : (JSON.parse(draft.check_result) as { upstream?: string })
  if (checked === null || checked.upstream === undefined) throw new HttpError(409, 'conflict', '这一版的审核已经跑完了')
  if (!ctx.pipeline) throw new HttpError(503, 'generator_not_connected', '审核模型还没接上')
  const result = await ctx.pipeline.checkOutput(filesOf(draft), { userId }, draft.attempt_id ?? undefined)
  ctx.db.raw.prepare('UPDATE mint_drafts SET check_result = ? WHERE id = ?').run(JSON.stringify(result), draftId)
  return viewOrder(ctx.db, ownedOrder(ctx.db, userId, id))
}

export async function updateSignature(ctx: MintContext, userId: string, id: string, raw: unknown): Promise<Record<string, unknown>> {
  const order = ownedOrder(ctx.db, userId, id)
  if (order.kind !== 'character') throw new HttpError(409, 'conflict', '只有新角色有专属动作')
  if (order.status !== 'review') throw new HttpError(409, 'conflict', '这张单现在不能改专属动作')
  if (raw === null || typeof raw !== 'object') throw new HttpError(400, 'invalid_input', '专属动作要写成对象')
  const entry = raw as Record<string, unknown>
  const name = typeof entry.name === 'string' ? entry.name.trim() : ''
  const duration = entry.durationSec
  const motion = stripTail(typeof entry.motion === 'string' ? entry.motion.trim().replace(/\s+/g, ' ') : '')
  if (name === '' || name.length > 20) throw new HttpError(400, 'invalid_input', '动作名要不空且不超过二十字')
  if (!Number.isInteger(duration) || (duration as number) < MIN_ACTION_SEC || (duration as number) > MAX_ACTION_SEC) throw new HttpError(400, 'invalid_input', `专属动作要是 ${MIN_ACTION_SEC}–${MAX_ACTION_SEC} 秒的整数`)
  if (motion === '' || motion.length > MAX_ACTION_MOTION) throw new HttpError(400, 'invalid_input', `motion 要 1–${MAX_ACTION_MOTION} 字符`)
  if (!/^[A-Za-z0-9 ,.'\-:;!/()]+$/.test(motion)) throw new HttpError(400, 'invalid_input', 'motion 只许英文、数字和常见标点')
  if (!/^The character\b/.test(motion)) throw new HttpError(400, 'invalid_input', 'motion 要以 The character 开头')
  if (!/[.!?]$/.test(motion)) throw new HttpError(400, 'invalid_input', 'motion 要以句号结尾')
  const hit = bannedUserWord(motion)
  if (hit !== undefined) throw new HttpError(400, 'invalid_input', `motion 里不要写 ${hit} 这个词（写了画面里会长出来）`)
  const signature = { name, durationSec: duration as number, motion }
  const request = JSON.parse(order.request) as Record<string, unknown>
  request.signature = signature
  const check = await ctx.pipeline!.checkText(request, request, { userId })
  if (!check.ok) throw new HttpError(400, 'invalid_input', check.issues.join('；') || '文字审核没过')
  const base = (order.summary ?? '照这个做。').replace(/[；;]?\s*(?:特有|特色|专属)动作：[^；;]*?（\d+ 秒）/g, '').replace(/[。；;]\s*$/, '').trim() || '照这个做。'
  ctx.db.raw.prepare('UPDATE mint_orders SET request = ?, summary = ? WHERE id = ?').run(JSON.stringify(request), `${base}；专属动作：${name}（${duration} 秒）`, id)
  return viewOrder(ctx.db, ownedOrder(ctx.db, userId, id))
}

export function abandonOrder(ctx: MintContext, userId: string, id: string): Record<string, unknown> {
  const order = ownedOrder(ctx.db, userId, id)
  if (order.status !== 'drafting' && order.status !== 'review') throw new HttpError(409, 'conflict', '这张单已经结束')
  const at = ctx.now()
  return ctx.tx(() => {
    // Whoever flips the status first owns the refund; a late expiry loses.
    const claimed = ctx.db.raw.prepare("UPDATE mint_orders SET status = 'abandoned' WHERE id = ? AND status IN ('drafting', 'review')").run(id)
    if (claimed.changes !== 1) throw new HttpError(409, 'conflict', '这张单已经结束')
    refundOrder(ctx, order, at)
    ctx.db.raw.prepare("UPDATE gen_jobs SET state = 'cancelled' WHERE order_id = ? AND state = 'queued'").run(id)
    const drafts = ctx.db.raw.prepare('SELECT * FROM mint_drafts WHERE order_id = ?').all(id) as unknown as DraftRow[]
    forgetDrafts(ctx.db, drafts)
    forgetOrderPhoto(ctx, id)
    return viewOrder(ctx.db, ownedOrder(ctx.db, userId, id))
  })
}

export function expireStale(ctx: MintContext, at: number): number {
  const rows = ctx.db.raw
    .prepare("SELECT * FROM mint_orders WHERE status IN ('drafting', 'review') AND deadline_at <= ?")
    .all(at) as unknown as OrderRow[]
  let expired = 0
  for (const order of rows) {
    ctx.tx(() => {
      const claimed = ctx.db.raw.prepare("UPDATE mint_orders SET status = 'abandoned' WHERE id = ? AND status IN ('drafting', 'review')").run(order.id)
      if (claimed.changes !== 1) return
      expired += 1
      refundOrder(ctx, order, at)
      ctx.db.raw.prepare("UPDATE gen_jobs SET state = 'cancelled' WHERE order_id = ? AND state = 'queued'").run(order.id)
      const drafts = ctx.db.raw.prepare('SELECT * FROM mint_drafts WHERE order_id = ?').all(order.id) as unknown as DraftRow[]
      forgetDrafts(ctx.db, drafts)
      forgetOrderPhoto(ctx, order.id)
    })
  }
  return expired
}

/**
 * The owner waved a blocked portrait through: the same version keeps its
 * picture and only the clips that never ran are queued again.
 */
export function continueDraft(ctx: MintContext, userId: string, id: string, draftId: string): Record<string, unknown> {
  expireStale(ctx, ctx.now())
  const order = ownedOrder(ctx.db, userId, id)
  if (order.status !== 'review') throw new HttpError(409, 'conflict', '这张单现在不能继续')
  const draft = draftById(ctx.db, draftId)
  if (!draft || draft.order_id !== order.id) throw new HttpError(404, 'not_found', '草稿不存在')
  const checked = draft.check_result === null ? null : (JSON.parse(draft.check_result) as { release?: string; issues?: string[]; reports?: unknown[] })
  if (checked?.release !== 'portrait' || draft.attempt_id === null) throw new HttpError(409, 'conflict', '这版不用继续')
  if (!ctx.pipeline?.resumeAttempt) throw new HttpError(503, 'generator_not_connected', '生成器还没接上')
  const attempt = ctx.db.raw.prepare('SELECT * FROM mint_attempts WHERE id = ?').get(draft.attempt_id) as { id: string; state: string } | undefined
  if (!attempt) throw new HttpError(409, 'conflict', '这一版的记录不在了')
  if (attempt.state !== 'done') throw new HttpError(409, 'conflict', '这一版已经在继续了')
  const live = ctx.db.raw.prepare("SELECT 1 FROM mint_attempts WHERE order_id = ? AND state IN ('running', 'assembling')").get(id)
  if (live) throw new HttpError(409, 'conflict', '这一版还在生成，等它出片或失败')
  const portrait = ctx.db.raw.prepare("SELECT file_id FROM gen_jobs WHERE attempt_id = ? AND action_index = 0").get(attempt.id) as { file_id: string | null } | undefined
  if (!portrait?.file_id) throw new HttpError(409, 'conflict', '这一版的定妆图不在了')
  ctx.tx(() => {
    const claimed = ctx.db.raw.prepare("UPDATE mint_orders SET status = 'drafting' WHERE id = ? AND status = 'review'").run(id)
    if (claimed.changes !== 1) throw new HttpError(409, 'conflict', '这张单现在不能继续')
    ctx.db.raw.prepare("UPDATE gen_jobs SET state = 'done', error_category = NULL, error = NULL WHERE attempt_id = ? AND action_index = 0 AND state = 'failed'").run(attempt.id)
    ctx.db.raw.prepare("UPDATE mint_attempts SET state = 'running', check_result = NULL, finished_at = NULL WHERE id = ?").run(attempt.id)
    ctx.db.raw.prepare("UPDATE mint_drafts SET released_stage = 'portrait' WHERE id = ?").run(draft.id)
    const ordinal = (ctx.db.raw.prepare('SELECT ordinal FROM mint_attempts WHERE id = ?').get(attempt.id) as { ordinal: number } | undefined)?.ordinal ?? null
    ctx.db.raw
      .prepare('INSERT INTO mint_releases (order_id, draft_id, user_id, ordinal, stage, issues, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, draft.id, userId, ordinal, 'portrait', JSON.stringify({ issues: checked.issues ?? [], reports: checked.reports ?? [] }), ctx.now())
  })
  ctx.pipeline.resumeAttempt(attempt.id)
  return viewOrder(ctx.db, ownedOrder(ctx.db, userId, id))
}
