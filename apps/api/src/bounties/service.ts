import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import yazl from 'yazl'
import { copyTreeSafe } from '@atelier/storage'

import type { SessionUser } from '../auth.js'
import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import type { TaskManager } from '../tasks.js'
import type { MintContext } from '../mint/context.js'
import { defaultProviders, type Source, type SourceProvider } from './sources/index.js'

type Viewer = SessionUser | string
function vid(viewer: Viewer): string { return typeof viewer === 'string' ? viewer : viewer.id }
function role(viewer: Viewer): string { return typeof viewer === 'string' ? 'member' : viewer.role }
function bountyCtxOf(ctx: BountyCtx | MintContext): BountyCtx {
  if ('bountyDir' in ctx) return { ...ctx, tx: (work) => ctx.tx(work), now: () => ctx.now() }
  return { db: ctx.db, credits: ctx.credits, now: () => ctx.now(), tx: (work) => ctx.tx(work) }
}


export const BOUNTY_TTL_MS: Record<number, number> = { 1: 1, 3: 3, 7: 7, 14: 14 }
export const BOUNTY_GRACE_MS = 7 * 86_400_000
export const MAX_TITLE = 100
export const MAX_DESCRIPTION = 2000
export const MAX_NOTE = 500
export const MAX_STATEMENT = 1000
export const MAX_ITEMS = 10
export const MAX_ITEM_BYTES = 32 * 1024 * 1024
export const MAX_TOTAL_BYTES = 64 * 1024 * 1024
export const ADMIN_OVERDUE_MS = 3 * 86_400_000
export const DISPUTE_AUTO_MS = 14 * 86_400_000

export interface BountyCtx {
  db: Db
  credits: {
    ensure(id: string, userId: string, source: string): void
    userBalance(userId: string): number
    hold(txId: string, userId: string, amount: number, reason: string, ref: string, at: number): void
    transfer(txId: string, from: string, to: string, amount: number, reason: string, kind: string, ref: string, at: number): void
    refund(txId: string, userId: string, amount: number, ref: string, at: number): void
    assertBalanced(txId: string): void
  }
  tasks?: TaskManager
  artifactsDir?: string
  bountyDir?: string
  mintMediaDir?: string
  dataDir?: string
  extraSources?: Source[]
  sourceProviders?: SourceProvider[]
  now(): number
  tx<T>(work: () => T): T
}

interface BountyRow { id: string; poster_id: string; title: string; description: string; desired_form: string | null; credits: number; status: string; deadline_at: number; auto_settle_at: number; best_delivery_id: string | null; created_at: number; updated_at: number; settled_at: number | null }
interface DeliveryRow { id: string; bounty_id: string; taker_id: string; note: string | null; rejected: number; rejected_reason: string | null; delivered_at: number; created_at: number }
interface ItemRow { id: string; delivery_id: string; kind: 'file' | 'page_version'; source_ref: string; name: string; mime: string; bytes: number; path: string; created_at: number }
interface TakerRow { bounty_id: string; user_id: string; task_id: string | null; created_at: number }
interface DisputeRow { id: string; bounty_id: string; delivery_id: string; opener_id: string; statement: string; reply: string | null; reply_at: number | null; created_at: number; resolved_at: number | null; resolved_by: string | null; outcome: string | null; note: string | null }

function notFound(what: string): never { throw new HttpError(404, 'not_found', `${what}不存在`) }
async function sizeOf(target: string): Promise<number> {
  const info = await stat(target)
  if (!info.isDirectory()) return info.size
  let total = 0
  for (const entry of await readdir(target, { withFileTypes: true })) total += await sizeOf(path.join(target, entry.name))
  return total
}

function snapshotName(raw: string, index: number, used: Set<string>): string {
  let name = path.basename(raw).replace(/[\x00-\x1f\x7f\\/:*?"<>|]+/g, '-') || `item-${index}`
  if (name === '.' || name === '..') name = `item-${index}`
  let candidate = name
  for (let n = 2; used.has(candidate); n += 1) candidate = `${n}-${name}`
  used.add(candidate)
  return candidate
}

function optionalText(raw: unknown, max: number, what: string): string | null {
  if (raw === undefined || raw === null || raw === '') return null
  return text(raw, max, what)
}

function text(raw: unknown, max: number, what: string): string {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value === '' || value.length > max) throw new HttpError(400, 'invalid_input', `${what} 1–${max} 字`)
  return value
}
function bountyById(db: Db, id: string): BountyRow { return (db.raw.prepare('SELECT * FROM bounties WHERE id = ?').get(id) as unknown as BountyRow | undefined) ?? notFound('悬赏') }
function deliveryById(db: Db, id: string): DeliveryRow { return (db.raw.prepare('SELECT * FROM bounty_deliveries WHERE id = ?').get(id) as unknown as DeliveryRow | undefined) ?? notFound('交付') }
function taker(db: Db, bountyId: string, userId: string): TakerRow | undefined { return db.raw.prepare('SELECT * FROM bounty_takers WHERE bounty_id = ? AND user_id = ?').get(bountyId, userId) as unknown as TakerRow | undefined }
function name(db: Db, userId: string | null): string | null { return userId === null ? null : (db.user(userId)?.display_name ?? null) }
function notify(db: Db, userId: string, kind: string, title: string, body: string, bountyId: string, deliveryId?: string, outcome?: 'taker' | 'poster' | 'half'): void {
  db.addNotification({ id: randomUUID(), userId, kind, title, body, target: { type: 'bounty', bountyId, ...(deliveryId ? { deliveryId } : {}), ...(outcome ? { outcome } : {}) } })
}

function resolutionCopy(outcome: 'taker' | 'poster' | 'half', title: string, note: string): string {
  const action = outcome === 'taker' ? '付给接单人' : outcome === 'poster' ? '退回发布者' : '各一半'
  return `「${title}」· ${action}：${note}`
}

function itemsOf(db: Db, deliveryId: string): ItemRow[] { return db.raw.prepare('SELECT * FROM bounty_delivery_items WHERE delivery_id = ? ORDER BY created_at, rowid').all(deliveryId) as unknown as ItemRow[] }

function viewDispute(ctx: BountyCtx, row: DisputeRow) {
  const bounty = bountyById(ctx.db, row.bounty_id)
  const delivery = deliveryById(ctx.db, row.delivery_id)
  const openedRole = row.opener_id === bounty.poster_id ? 'poster' : 'taker'
  const statements = [{ by: { id: row.opener_id, name: name(ctx.db, row.opener_id) }, role: openedRole, text: row.statement, at: new Date(row.created_at).toISOString() }]
  if (row.reply !== null) {
    const other = openedRole === 'poster' ? delivery.taker_id : bounty.poster_id
    statements.push({ by: { id: other, name: name(ctx.db, other) }, role: openedRole === 'poster' ? 'taker' : 'poster', text: row.reply, at: new Date(row.reply_at ?? row.created_at).toISOString() })
  }
  return {
    id: row.id, bountyId: row.bounty_id, deliveryId: row.delivery_id,
    openedBy: { id: row.opener_id, name: name(ctx.db, row.opener_id), role: openedRole },
    statements, status: row.resolved_at === null ? 'open' : 'resolved', openedAt: new Date(row.created_at).toISOString(),
    resolvedAt: row.resolved_at === null ? null : new Date(row.resolved_at).toISOString(),
    resolution: row.resolved_at === null ? null : { outcome: row.outcome, note: row.note, by: row.resolved_by === null ? null : { id: row.resolved_by, name: name(ctx.db, row.resolved_by) }, at: new Date(row.resolved_at).toISOString() },
  }
}

function viewDelivery(ctx: BountyCtx, row: DeliveryRow, viewer: Viewer, bestDeliveryId: string | null): Record<string, unknown> {
  const bounty = bountyById(ctx.db, row.bounty_id)
  const privileged = vid(viewer) === bounty.poster_id || vid(viewer) === row.taker_id || (role(viewer) === 'admin' && bounty.status !== 'open')
  const status = row.id === bestDeliveryId ? (bounty.status === 'settled' || bounty.status === 'part_settled' ? 'paid' : 'best') : row.rejected === 1 ? 'rejected' : 'submitted'
  const base = { id: row.id, taker: { id: row.taker_id, name: name(ctx.db, row.taker_id) }, status, deliveredAt: new Date(row.delivered_at).toISOString(), itemsCount: itemsOf(ctx.db, row.id).length }
  if (!privileged) return base
  return { ...base, note: row.note, rejectedReason: row.rejected_reason, best: row.id === bestDeliveryId, items: itemsOf(ctx.db, row.id).map((item) => ({ id: item.id, name: item.name, mime: item.mime, bytes: item.bytes, kind: item.mime.startsWith('image/') ? 'image' : item.kind === 'page_version' ? 'page' : item.mime.startsWith('video/') ? 'video' : 'file' })) }
}

/** Replays actual payouts from the ledger so later rule changes cannot rewrite history. */
function ledgerPayouts(db: Db, bountyId: string, bestDeliveryId: string | null) {
  const rows = db.raw.prepare("SELECT account_id, delta, reason FROM credit_entries WHERE ref = ? AND reason IN ('bounty_pay', 'bounty_refund', 'refund') AND delta > 0 AND account_id LIKE 'user:%' AND account_id NOT LIKE '%:bound' AND EXISTS (SELECT 1 FROM credit_entries e WHERE e.tx_id = credit_entries.tx_id AND e.account_id = 'escrow' AND e.delta < 0) ORDER BY seq").all(bountyId) as unknown as { account_id: string; delta: number; reason: string }[]
  const best = bestDeliveryId === null ? undefined : (db.raw.prepare('SELECT taker_id FROM bounty_deliveries WHERE id = ?').get(bestDeliveryId) as { taker_id: string } | undefined)
  const out = rows.map((row) => {
    const userId = row.account_id.replace(/^user:/, '')
    const reason = row.reason === 'bounty_pay' ? (userId === best?.taker_id ? 'best' : 'participation') : 'refund'
    return { to: reason === 'refund' ? 'poster' as const : { id: userId, name: name(db, userId) }, amount: row.delta, reason }
  })
  return out.sort((a, b) => ['best', 'participation', 'refund'].indexOf(a.reason) - ['best', 'participation', 'refund'].indexOf(b.reason))
}

export function viewBounty(ctx: BountyCtx | MintContext, row: BountyRow, viewer?: Viewer, withPayouts = false) {
  ctx = bountyCtxOf(ctx);
  const takers = (ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM bounty_takers WHERE bounty_id = ?').get(row.id) as { n: number }).n
  const mine = viewer ? taker(ctx.db, row.id, vid(viewer)) : undefined
  const deliveries = ctx.db.raw.prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? ORDER BY delivered_at, rowid').all(row.id) as unknown as DeliveryRow[]
  const dispute = ctx.db.raw.prepare('SELECT * FROM bounty_disputes WHERE bounty_id = ? ORDER BY created_at DESC LIMIT 1').get(row.id) as unknown as DisputeRow | undefined
  return {
    id: row.id,
    poster: { id: row.poster_id, name: name(ctx.db, row.poster_id) },
    title: row.title,
    description: row.description,
    desiredForm: row.desired_form,
    reward: row.credits,
    status: row.status,
    deadlineAt: new Date(row.deadline_at).toISOString(),
    autoSettleAt: new Date(row.auto_settle_at).toISOString(),
    takers,
    deliveries: deliveries.length,
    my: mine ? { taken: true, workedTaskId: mine.task_id, delivered: deliveries.some((d) => d.taker_id === mine.user_id) } : { taken: false, workedTaskId: null, delivered: false },
    dispute: dispute ? viewDispute(ctx, dispute) : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    settledAt: row.settled_at === null ? null : new Date(row.settled_at).toISOString(),
    ...(withPayouts ? { payouts: ['settled', 'part_settled', 'cancelled', 'expired'].includes(row.status) ? ledgerPayouts(ctx.db, row.id, row.best_delivery_id) : [] } : {}),
  }
}

function encodeCursor(value: number): string { return Buffer.from(String(value)).toString('base64url') }
export function decodeCursor(raw: unknown): number | null {
  if (raw === undefined) return null
  const value = Number(Buffer.from(String(raw), 'base64url').toString())
  if (!Number.isInteger(value) || value < 0) throw new HttpError(400, 'invalid_input', 'cursor 不对')
  return value
}

export function listBounties(ctx: BountyCtx | MintContext, viewer: Viewer, tab: string, cursor: number | null, limit: number) {
  ctx = bountyCtxOf(ctx)
  expireBounties(ctx, ctx.now())
  const where = ['1 = 1']
  const args: (string | number)[] = []
  const column = tab === 'open' ? 'deadline_at' : 'updated_at'
  if (tab === 'open') where.push("status = 'open'")
  else if (tab === 'posted') { where.push('poster_id = ?'); args.push(vid(viewer)) }
  else if (tab === 'taken') { where.push('EXISTS (SELECT 1 FROM bounty_takers t WHERE t.bounty_id = bounties.id AND t.user_id = ?)'); args.push(vid(viewer)) }
  else throw new HttpError(400, 'invalid_input', 'tab 不认识')
  if (cursor !== null) { where.push(`${column} ${tab === 'open' ? '>' : '<'} ?`); args.push(cursor) }
  args.push(limit)
  const order = tab === 'open' ? 'deadline_at ASC, created_at DESC' : 'updated_at DESC, created_at DESC'
  const rows = ctx.db.raw.prepare(`SELECT * FROM bounties WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`).all(...args) as unknown as BountyRow[]
  const last = rows.at(-1)
  return { bounties: rows.map((row) => viewBounty(ctx, row, viewer)), nextCursor: rows.length === limit && last ? encodeCursor(last[column]) : null }
}

export function listDeliveries(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, cursor: number | null, limit: number) {
  ctx = bountyCtxOf(ctx)
  const row = bountyById(ctx.db, id)
  const deliveries = ctx.db.raw.prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? AND (? IS NULL OR delivered_at < ?) ORDER BY delivered_at DESC, rowid DESC LIMIT ?').all(id, cursor, cursor, limit) as unknown as DeliveryRow[]
  return { deliveries: deliveries.map((delivery) => viewDelivery(ctx, delivery, viewer, row.best_delivery_id)), nextCursor: deliveries.length === limit ? deliveries.at(-1)!.delivered_at : null }
}

export function adminBounty(ctx: BountyCtx | MintContext, id: string) {
  ctx = bountyCtxOf(ctx)
  const row = bountyById(ctx.db, id)
  const dispute = ctx.db.raw.prepare('SELECT * FROM bounty_disputes WHERE bounty_id = ? ORDER BY created_at DESC LIMIT 1').get(id) as unknown as DisputeRow
  if (!dispute) throw new HttpError(404, 'not_found', '这单没有介入')
  const delivery = deliveryById(ctx.db, dispute.delivery_id)
  return { bounty: viewBounty(ctx, row, undefined, true), dispute: viewDispute(ctx, dispute), delivery: viewDelivery(ctx, delivery, { id: 'admin', role: 'admin' } as SessionUser, row.best_delivery_id) }
}

export function createBounty(ctx: BountyCtx | MintContext, viewer: Viewer, data: Record<string, unknown>) {
  ctx = bountyCtxOf(ctx);
  const title = text(data.title, MAX_TITLE, '标题')
  const description = text(data.description, MAX_DESCRIPTION, '描述')
  const days = data.days === undefined ? 7 : Number(data.days)
  if (!BOUNTY_TTL_MS[days]) throw new HttpError(400, 'invalid_input', '截止天数只能是 1、3、7、14')
  if (!Number.isInteger(data.reward) || (data.reward as number) < 1) throw new HttpError(400, 'invalid_input', '赏金要是正整数')
  const desired = optionalText(data.desiredForm, 200, '成品形式')
  const reward = data.reward as number; const at = ctx.now(); const id = randomUUID()
  return ctx.tx(() => {
    ctx.credits.ensure(`user:${vid(viewer)}`, vid(viewer), 'user')
    if (ctx.credits.userBalance(vid(viewer)) < reward) throw new HttpError(409, 'insufficient_credits', `额度不够，要 ${reward} 点`)
    const tx = randomUUID(); ctx.credits.hold(tx, vid(viewer), reward, 'bounty_hold', id, at); ctx.credits.assertBalanced(tx)
    const deadline = at + BOUNTY_TTL_MS[days]! * 86_400_000
    ctx.db.raw.prepare("INSERT INTO bounties (id, poster_id, title, description, desired_form, credits, status, deadline_at, auto_settle_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)").run(id, vid(viewer), title, description, desired, reward, deadline, deadline + BOUNTY_GRACE_MS, at, at)
    return viewBounty(ctx, bountyById(ctx.db, id), viewer)
  })
}

export function takeBounty(ctx: BountyCtx | MintContext, viewer: Viewer, id: string) {
  ctx = bountyCtxOf(ctx);
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
    if (at >= row.deadline_at) throw new HttpError(409, 'conflict', '过了截止时间')
    if (row.poster_id === vid(viewer)) throw new HttpError(409, 'conflict', '不能接自己的悬赏')
    if (taker(ctx.db, id, vid(viewer))) throw new HttpError(409, 'conflict', '已经接过这一单')
    ctx.db.raw.prepare('INSERT INTO bounty_takers (bounty_id, user_id, created_at) VALUES (?, ?, ?)').run(id, vid(viewer), at)
    ctx.db.raw.prepare('UPDATE bounties SET updated_at = ? WHERE id = ?').run(at, id)
    notify(ctx.db, row.poster_id, 'bounty_taken', '有人接单', `${name(ctx.db, vid(viewer)) ?? '有人'}接了「${row.title}」`, id)
    return viewBounty(ctx, bountyById(ctx.db, id), viewer)
  })
}

export async function workBounty(ctx: BountyCtx | MintContext, viewer: Viewer, id: string) {
  ctx = bountyCtxOf(ctx);
  const row = bountyById(ctx.db, id)
  if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
  const took = taker(ctx.db, id, vid(viewer))
  if (!took) throw new HttpError(403, 'not_taker', '先接单')
  if (took.task_id && took.task_id !== 'pending') return { taskId: took.task_id, taskUrl: `/t/${took.task_id}` }
  if (ctx.now() >= row.deadline_at) throw new HttpError(409, 'conflict', '过了截止时间')
  const claim = ctx.db.raw.prepare("UPDATE bounty_takers SET task_id = 'pending' WHERE bounty_id = ? AND user_id = ? AND task_id IS NULL").run(id, vid(viewer))
  if (claim.changes !== 1) {
    for (let i = 0; i < 100; i += 1) {
      const again = taker(ctx.db, id, vid(viewer))
      if (again?.task_id && again.task_id !== 'pending') return { taskId: again.task_id, taskUrl: `/t/${again.task_id}` }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new HttpError(409, 'conflict', '任务正在开，过一会儿再试')
  }
  const main = ctx.db.mainTask(vid(viewer))
  if (!main) { ctx.db.raw.prepare('UPDATE bounty_takers SET task_id = NULL WHERE bounty_id = ? AND user_id = ?').run(id, vid(viewer)); throw new HttpError(409, 'conflict', '没有主对话') }
  const prompt = `悬赏任务：${row.title}\n\n${row.description}\n\n赏金 ${row.credits} 点，截止 ${new Date(row.deadline_at).toISOString()}，发布者 ${name(ctx.db, row.poster_id) ?? ''}。\n最后成果必须存成文件交付物，纯文字回答不能直接交付。交付前回悬赏页 /bounties/${id} 预览再提交。`
  let task
  try { task = await ctx.tasks!.create(viewer as SessionUser, { prompt, kind: 'task', parentId: main.id, depth: 1 }) } catch (error) { ctx.db.raw.prepare('UPDATE bounty_takers SET task_id = NULL WHERE bounty_id = ? AND user_id = ?').run(id, vid(viewer)); throw error }
  ctx.db.raw.prepare('UPDATE bounty_takers SET task_id = ? WHERE bounty_id = ? AND user_id = ?').run(task.id, id, vid(viewer))
  return { taskId: task.id, taskUrl: `/t/${task.id}` }
}

export async function listSources(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, cursor: number | null = null, limit = 50) {
  ctx = bountyCtxOf(ctx)
  const row = bountyById(ctx.db, id)
  const took = taker(ctx.db, id, vid(viewer))
  if (!took) throw new HttpError(403, 'not_taker', '先接单')
  const providerCtx = { db: ctx.db, dataDir: ctx.dataDir, artifactsDir: ctx.artifactsDir }
  const sources: Source[] = []
  for (const provider of ctx.sourceProviders ?? defaultProviders) sources.push(...await provider.list(providerCtx, vid(viewer), id, took.task_id))
  sources.push(...(ctx.extraSources ?? []))
  const rank = { task: 0, other_tasks: 1, pets: 2, pages: 3 }
  sources.sort((a, b) => rank[a.group] - rank[b.group] || b.createdAt.localeCompare(a.createdAt))
  const start = cursor ?? 0
  return { sources: sources.slice(start, start + limit), nextCursor: start + limit < sources.length ? encodeCursor(start + limit) : null }
}

export async function previewSource(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, kindRaw: unknown, refRaw: unknown, preview: import('../preview.js').PreviewPublisher, origin?: string) {
  ctx = bountyCtxOf(ctx)
  bountyById(ctx.db, id)
  if (!taker(ctx.db, id, vid(viewer))) throw new HttpError(403, 'not_taker', '先接单')
  const kind = String(kindRaw)
  const ref = String(refRaw)
  if (typeof kindRaw !== 'string' || typeof refRaw !== 'string' || !['file', 'page_version'].includes(kind) || ref === '') throw new HttpError(400, 'invalid_input', 'kind/ref 不对')
  const provider = (ctx.sourceProviders ?? defaultProviders).find((one) => one.owns(ref))
  const source = provider ? await provider.resolve({ db: ctx.db, dataDir: ctx.dataDir, artifactsDir: ctx.artifactsDir }, vid(viewer), id, ref) : undefined
  if (!source || source.kind !== kind) throw new HttpError(404, 'not_found', '来源不存在或不是你的')
  if (!previewable({ mime: source.mime } as ItemRow)) return { previewUrl: null, expiresAt: null, mime: source.mime }
  if (source.kind === 'file' && source.ref.startsWith('deliverable:')) {
    return { previewUrl: `/api/deliverables/id/${source.ref.slice('deliverable:'.length)}/preview`, expiresAt: null, mime: source.mime }
  }
  if (source.kind === 'file' && source.ref.startsWith('pet:')) {
    const [, itemId, file] = source.ref.split(':')
    return { previewUrl: `/api/mint/media/items/${itemId}/${encodeURIComponent(file!)}`, expiresAt: null, mime: source.mime }
  }
  const [pageId, version] = source.ref.split('@')
  const key = await preview.versionKey(pageId!, Number(version))
  const grant = preview.pageUrl(key, 'index.html', vid(viewer), origin, [], 900)
  return { previewUrl: grant.url, expiresAt: new Date(grant.expiresAt).toISOString(), mime: source.mime }
}

export async function deliverBounty(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, data: Record<string, unknown>) {
  ctx = bountyCtxOf(ctx);
  const row = bountyById(ctx.db, id); const took = taker(ctx.db, id, vid(viewer))
  if (!took) throw new HttpError(403, 'not_taker', '先接单')
  if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
  if (ctx.now() >= row.deadline_at) throw new HttpError(409, 'conflict', '过了截止时间')
  if (ctx.db.raw.prepare('SELECT 1 FROM bounty_deliveries WHERE bounty_id = ? AND taker_id = ?').get(id, vid(viewer))) throw new HttpError(409, 'conflict', '这一单你已经交过了')
  const rawItems = Array.isArray(data.items) ? data.items as Record<string, unknown>[] : []
  if (rawItems.length === 0 || rawItems.length > MAX_ITEMS) throw new HttpError(400, 'invalid_input', `挑 1–${MAX_ITEMS} 件`)
  const note = optionalText(data.note, MAX_NOTE, '交付说明')
  const providers = ctx.sourceProviders ?? defaultProviders
  const providerCtx = { db: ctx.db, dataDir: ctx.dataDir, artifactsDir: ctx.artifactsDir }
  const selected: (Source & { mime: string })[] = []
  for (const raw of rawItems) {
    const kind = String(raw.kind); const ref = String(raw.ref)
    const provider = providers.find((one) => one.owns(ref))
    const source = provider ? await provider.resolve(providerCtx, vid(viewer), id, ref) : undefined
    if (!source || source.kind !== kind) throw new HttpError(404, 'not_found', '来源不存在或不是你的')
    if (source.bytes > MAX_ITEM_BYTES) throw new HttpError(413, 'too_large', '单件太大')
    selected.push(source)
  }
  const selectedBytes = selected.reduce((sum, item) => sum + item.bytes, 0)
  const quota = JSON.parse(ctx.db.user(vid(viewer))?.quota ?? '{}') as { maxStorageBytes?: number }
  const used = (ctx.db.raw.prepare(`SELECT
    (SELECT COALESCE(SUM(d.size), 0) FROM deliverables d JOIN tasks t ON t.id = d.task_id WHERE t.user_id = ?) +
    (SELECT COALESCE(SUM(v.bytes), 0) FROM page_versions v JOIN pages p ON p.id = v.page_id WHERE p.owner_id = ?) +
    (SELECT COALESCE(SUM(g.bytes), 0) FROM gen_files g JOIN pets p ON p.character_id = g.item_id WHERE p.owner_id = ?) +
    (SELECT COALESCE(SUM(i.bytes), 0) FROM bounty_delivery_items i JOIN bounty_deliveries d ON d.id = i.delivery_id WHERE d.taker_id = ?) AS n`).get(vid(viewer), vid(viewer), vid(viewer), vid(viewer)) as { n: number }).n
  const remaining = Math.min(MAX_TOTAL_BYTES, quota.maxStorageBytes === undefined ? MAX_TOTAL_BYTES : Math.max(0, quota.maxStorageBytes - used))
  if (selectedBytes > remaining) throw new HttpError(413, 'too_large', '超出剩余存储额度')
  const did = randomUUID(); const at = ctx.now(); const root = path.join(ctx.bountyDir!, id, did)
  await mkdir(root, { recursive: true })
  const copied: { item: ItemRow; source: string }[] = []
  const names = new Set<string>()
  try {
    for (const [index, source] of selected.entries()) {
      const iid = randomUUID(); const name = snapshotName(source.name, index, names)
      const dest = path.join(root, iid, name)
      await mkdir(path.dirname(dest), { recursive: true })
      const provider = (ctx.sourceProviders ?? defaultProviders).find((one) => one.owns(source.ref))
      if (provider) await provider.copy(source, dest)
      else if ((await stat(source.path)).isDirectory()) await copyTreeSafe(source.path, dest, { dirMode: 0o755, fileMode: 0o644 })
      else { await mkdir(path.dirname(dest), { recursive: true }); await copyFile(source.path, dest) }
      const bytes = await sizeOf(dest)
      copied.push({ item: { id: iid, delivery_id: did, kind: source.kind, source_ref: source.ref, name, mime: source.mime, bytes, path: path.relative(ctx.bountyDir!, dest), created_at: at }, source: source.path })
    }
  } catch (error) { await rm(root, { recursive: true, force: true }); throw new HttpError(503, 'storage_unavailable', `快照没存下：${(error as Error).message}`) }
  try {
    return ctx.tx(() => {
      const live = bountyById(ctx.db, id)
      if (live.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
      if (ctx.now() >= live.deadline_at) throw new HttpError(409, 'conflict', '过了截止时间')
      if (ctx.db.raw.prepare('SELECT 1 FROM bounty_deliveries WHERE bounty_id = ? AND taker_id = ?').get(id, vid(viewer))) throw new HttpError(409, 'conflict', '这一单你已经交过了')
      ctx.db.raw.prepare("INSERT INTO bounty_deliveries (id, bounty_id, taker_id, note, rejected, delivered_at, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)").run(did, id, vid(viewer), note, ctx.now(), ctx.now())
      for (const one of copied) ctx.db.raw.prepare('INSERT INTO bounty_delivery_items (id, delivery_id, kind, source_ref, name, mime, bytes, path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(one.item.id, did, one.item.kind, one.item.source_ref, one.item.name, one.item.mime, one.item.bytes, one.item.path, ctx.now())
      ctx.db.raw.prepare('UPDATE bounties SET updated_at = ? WHERE id = ?').run(ctx.now(), id)
      notify(ctx.db, live.poster_id, 'bounty_delivered', '收到一份交付', `${name(ctx.db, vid(viewer)) ?? '接单人'}交了「${live.title}」`, id, did)
      return viewDelivery(ctx, deliveryById(ctx.db, did), viewer, live.best_delivery_id)
    })
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

export function rejectDelivery(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, deliveryId: string, reasonRaw?: unknown) {
  ctx = bountyCtxOf(ctx);
  const reason = text(reasonRaw, MAX_NOTE, '理由')
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.poster_id !== vid(viewer)) throw new HttpError(403, 'not_owner', '发布者不是你')
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结束了')
    if (at >= row.auto_settle_at) throw new HttpError(409, 'conflict', '已经到自动结算时间')

    const delivery = deliveryById(ctx.db, deliveryId)
    if (delivery.bounty_id !== id) notFound('交付')
    ctx.db.raw.prepare('UPDATE bounty_deliveries SET rejected = 1, rejected_reason = ? WHERE id = ?').run(reason, deliveryId)
    ctx.db.raw.prepare('UPDATE bounties SET updated_at = ? WHERE id = ?').run(at, id)
    notify(ctx.db, delivery.taker_id, 'bounty_rejected', '交付被标不合适', `「${row.title}」：${reason}`, id, deliveryId)
    return viewDelivery(ctx, deliveryById(ctx.db, deliveryId), viewer, row.best_delivery_id)
  })
}

function payout(ctx: Pick<BountyCtx, 'db' | 'credits'>, row: BountyRow, best: DeliveryRow, others: DeliveryRow[], at: number, from: 'escrow' | 'escrow_half' = 'escrow'): { userId: string; amount: number; to: { id: string; name: string | null } | 'poster'; reason: string }[] {
  const total = from === 'escrow_half' ? Math.ceil(row.credits / 2) : row.credits
  const each = others.length === 0 ? 0 : Math.floor((total * 20) / (100 * others.length))
  const suitable = others.filter((delivery) => delivery.rejected === 0)
  const paid: { userId: string; amount: number; to: { id: string; name: string | null } | 'poster'; reason: string }[] = [{ userId: best.taker_id, amount: total - each * suitable.length, to: { id: best.taker_id, name: name(ctx.db, best.taker_id) }, reason: 'best' }]
  for (const other of suitable) paid.push({ userId: other.taker_id, amount: each, to: { id: other.taker_id, name: name(ctx.db, other.taker_id) }, reason: 'participation' })
  if (from === 'escrow_half') paid.push({ userId: row.poster_id, amount: row.credits - total, to: 'poster', reason: 'refund' })
  for (const refund of [false, true]) {
    const tx = randomUUID()
    let any = false
    for (const entry of paid) {
      if (entry.amount <= 0 || (entry.reason === 'refund') !== refund) continue
      ctx.credits.transfer(tx, 'escrow', `user:${entry.userId}`, entry.amount, refund ? 'bounty_refund' : 'bounty_pay', refund ? 'bounty_refund' : 'bounty_pay', row.id, at)
      any = true
    }
    if (any) ctx.credits.assertBalanced(tx)
  }
  for (const entry of paid) if (entry.amount > 0 && entry.reason !== 'refund') notify(ctx.db, entry.userId, 'bounty_settled', entry.reason === 'best' ? '悬赏结算' : '悬赏参与奖', `「${row.title}」${entry.reason === 'best' ? '赏金' : '参与奖'} ${entry.amount} 点到账`, row.id)
  notify(ctx.db, row.poster_id, 'bounty_settled', '悬赏已结算', `「${row.title}」已付款`, row.id)
  return paid
}

export function settleBounty(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, deliveryIdRaw: unknown) {
  ctx = bountyCtxOf(ctx);
  if (typeof deliveryIdRaw !== 'string') throw new HttpError(400, 'invalid_input', '先选一份交付')
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.poster_id !== vid(viewer)) throw new HttpError(403, 'not_owner', '发布者不是你')
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结算或结束')
    if (at >= row.auto_settle_at) throw new HttpError(409, 'conflict', '已经到自动结算时间')
    const best = deliveryById(ctx.db, deliveryIdRaw)
    if (best.bounty_id !== id) notFound('交付')
    if (best.rejected === 1) throw new HttpError(409, 'conflict', '这份标了不合适')
    const others = ctx.db.raw.prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? AND id <> ?').all(id, best.id) as unknown as DeliveryRow[]
    const changed = ctx.db.raw.prepare("UPDATE bounties SET status = 'settled', best_delivery_id = ?, settled_at = ?, updated_at = ? WHERE id = ? AND status = 'open'").run(best.id, at, at, id)
    if (changed.changes !== 1) throw new HttpError(409, 'conflict', '状态变了')
    const payouts = payout(ctx, row, best, others, at)
    return { bounty: viewBounty(ctx, bountyById(ctx.db, id), viewer), payouts: payouts.map(({ userId: _userId, ...one }) => one) }
  })
}

export function cancelBounty(ctx: BountyCtx | MintContext, viewer: Viewer, id: string) {
  ctx = bountyCtxOf(ctx);
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.poster_id !== vid(viewer)) throw new HttpError(403, 'not_owner', '发布者不是你')
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏已经结算或结束')
    if (at >= row.deadline_at) throw new HttpError(409, 'conflict', '过了截止时间')
    if ((ctx.db.raw.prepare('SELECT COUNT(*) AS n FROM bounty_takers WHERE bounty_id = ?').get(id) as { n: number }).n > 0) {
      const delivered = ctx.db.raw.prepare('SELECT 1 FROM bounty_deliveries WHERE bounty_id = ? LIMIT 1').get(id)
      throw new HttpError(409, 'conflict', delivered ? '已经有人交付' : '已经有人接单')
    }
    const changed = ctx.db.raw.prepare("UPDATE bounties SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'open'").run(at, id)
    if (changed.changes !== 1) throw new HttpError(409, 'conflict', '状态变了')
    const tx = randomUUID(); ctx.credits.refund(tx, vid(viewer), row.credits, id, at); ctx.credits.assertBalanced(tx)
    return viewBounty(ctx, bountyById(ctx.db, id), viewer, true)
  })
}

export function openDispute(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, deliveryId: string, statementRaw: unknown) {
  ctx = bountyCtxOf(ctx);
  const statement = text(statementRaw, MAX_STATEMENT, '说法')
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.status !== 'open') throw new HttpError(409, 'conflict', '悬赏状态不允许介入')
    if (at >= row.auto_settle_at) throw new HttpError(409, 'conflict', '已经到自动结算时间')
    if (at >= row.deadline_at && !ctx.db.raw.prepare('SELECT 1 FROM bounty_deliveries WHERE bounty_id = ? LIMIT 1').get(id)) throw new HttpError(409, 'conflict', '过了截止时间')

    const delivery = deliveryById(ctx.db, deliveryId)
    if (delivery.bounty_id !== id) notFound('交付')
    if (vid(viewer) !== row.poster_id && vid(viewer) !== delivery.taker_id) throw new HttpError(403, 'not_owner', '不是这项交付的当事人')
    const did = randomUUID()
    ctx.db.raw.prepare("INSERT INTO bounty_disputes (id, bounty_id, delivery_id, opener_id, statement, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(did, id, deliveryId, vid(viewer), statement, at)
    ctx.db.raw.prepare("UPDATE bounties SET status = 'disputed', updated_at = ? WHERE id = ?").run(at, id)
    const other = vid(viewer) === row.poster_id ? delivery.taker_id : row.poster_id
    notify(ctx.db, other, 'bounty_disputed', '对方申请了平台介入', `「${row.title}」：${statement}`, id, deliveryId)
    return { dispute: viewDispute(ctx, ctx.db.raw.prepare('SELECT * FROM bounty_disputes WHERE id = ?').get(did) as unknown as DisputeRow) }
  })
}

export function disputeReply(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, statementRaw: unknown) {
  ctx = bountyCtxOf(ctx);
  const statement = text(statementRaw, MAX_STATEMENT, '说法')
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.status !== 'disputed') throw new HttpError(409, 'conflict', '不在介入中')
    const dispute = ctx.db.raw.prepare('SELECT * FROM bounty_disputes WHERE bounty_id = ? AND resolved_at IS NULL').get(id) as unknown as DisputeRow
    const delivery = deliveryById(ctx.db, dispute.delivery_id)
    if (vid(viewer) !== row.poster_id && vid(viewer) !== delivery.taker_id) throw new HttpError(403, 'not_owner', '不是当事人')
    if (vid(viewer) === dispute.opener_id) throw new HttpError(409, 'conflict', '等对方补充')
    if (dispute.reply !== null) throw new HttpError(409, 'conflict', '已经补过')
    ctx.db.raw.prepare('UPDATE bounty_disputes SET reply = ?, reply_at = ? WHERE id = ?').run(statement, at, dispute.id)
    const other = vid(viewer) === row.poster_id ? delivery.taker_id : row.poster_id
    notify(ctx.db, other, 'bounty_dispute_reply', '对方补充了说法', `「${row.title}」：${statement}`, id, dispute.delivery_id)
    return { dispute: viewDispute(ctx, { ...dispute, reply: statement, reply_at: at }) }
  })
}

export function resolveDispute(ctx: BountyCtx | MintContext, viewer: Viewer, id: string, outcomeRaw: unknown, noteRaw: unknown) {
  ctx = bountyCtxOf(ctx);
  const outcome = String(outcomeRaw)
  if (!['taker', 'poster', 'half'].includes(outcome)) throw new HttpError(400, 'invalid_input', 'outcome 只能是 taker/poster/half')
  const note = text(noteRaw, MAX_STATEMENT, '说明')
  const at = ctx.now()
  return ctx.tx(() => {
    const row = bountyById(ctx.db, id)
    if (row.status !== 'disputed') throw new HttpError(409, 'conflict', '不在介入中')
    const dispute = ctx.db.raw.prepare('SELECT * FROM bounty_disputes WHERE bounty_id = ? AND resolved_at IS NULL').get(id) as unknown as DisputeRow
    const delivery = deliveryById(ctx.db, dispute.delivery_id)
    const party = ctx.db.raw.prepare('SELECT 1 FROM bounty_deliveries WHERE bounty_id = ? AND taker_id = ? UNION ALL SELECT 1 FROM bounty_takers WHERE bounty_id = ? AND user_id = ? LIMIT 1').get(id, vid(viewer), id, vid(viewer))
    if (vid(viewer) === row.poster_id || party) throw new HttpError(403, 'not_owner', '当事人不能裁')
    const closed = ctx.db.raw.prepare('UPDATE bounty_disputes SET resolved_at = ?, resolved_by = ?, outcome = ?, note = ? WHERE id = ? AND resolved_at IS NULL').run(at, vid(viewer), outcome, note, dispute.id)
    if (closed.changes !== 1) throw new HttpError(409, 'conflict', '已经裁过了')
    let payouts: { userId: string; amount: number; to: { id: string; name: string | null } | 'poster'; reason: string }[] = []
    if (outcome === 'poster') {
      const changed = ctx.db.raw.prepare("UPDATE bounties SET status = 'cancelled', settled_at = ?, updated_at = ? WHERE id = ? AND status = 'disputed'").run(at, at, id)
      if (changed.changes !== 1) throw new HttpError(409, 'conflict', '状态变了')
      const tx = randomUUID(); ctx.credits.refund(tx, row.poster_id, row.credits, id, at); ctx.credits.assertBalanced(tx)
      payouts = [{ userId: row.poster_id, amount: row.credits, to: 'poster', reason: 'refund' }]
    } else {
      const changed = ctx.db.raw.prepare("UPDATE bounties SET status = ?, best_delivery_id = ?, settled_at = ?, updated_at = ? WHERE id = ? AND status = 'disputed'").run(outcome === 'half' ? 'part_settled' : 'settled', delivery.id, at, at, id)
      if (changed.changes !== 1) throw new HttpError(409, 'conflict', '状态变了')
      const others = ctx.db.raw.prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? AND id <> ?').all(id, delivery.id) as unknown as DeliveryRow[]
      payouts = payout(ctx, row, delivery, others, at, outcome === 'half' ? 'escrow_half' : 'escrow')
    }
    const copy = resolutionCopy(outcome as 'taker' | 'poster' | 'half', row.title, note)
    notify(ctx.db, row.poster_id, 'bounty_dispute_resolved', '平台已裁定', copy, id, delivery.id, outcome as 'taker' | 'poster' | 'half')
    notify(ctx.db, delivery.taker_id, 'bounty_dispute_resolved', '平台已裁定', copy, id, delivery.id, outcome as 'taker' | 'poster' | 'half')
    return { bounty: viewBounty(ctx, bountyById(ctx.db, id), viewer), payouts: payouts.map(({ userId: _userId, ...one }) => one) }
  })
}

export function listAdminDisputes(ctx: BountyCtx | MintContext, cursor: number | null, limit: number) {
  ctx = bountyCtxOf(ctx)
  const rows = ctx.db.raw.prepare(`SELECT b.*, d.id AS dispute_id, d.delivery_id AS dispute_delivery, d.opener_id AS dispute_opener, d.statement AS dispute_statement, d.created_at AS dispute_at
    FROM bounties b JOIN bounty_disputes d ON d.bounty_id = b.id
    WHERE b.status = 'disputed' AND d.resolved_at IS NULL AND (? IS NULL OR d.created_at > ?)
    ORDER BY d.created_at ASC LIMIT ?`).all(cursor, cursor, limit) as unknown as (BountyRow & { dispute_id: string; dispute_delivery: string; dispute_opener: string; dispute_statement: string; dispute_at: number })[]
  const last = rows.at(-1)
  return {
    bounties: rows.map((row) => ({ id: row.id, title: row.title, description: row.description, reward: row.credits, poster: { id: row.poster_id, name: name(ctx.db, row.poster_id) }, openedAt: new Date(row.dispute_at).toISOString(), waitingDays: Math.floor((ctx.now() - row.dispute_at) / 86_400_000), dispute: { id: row.dispute_id, deliveryId: row.dispute_delivery, openedBy: { id: row.dispute_opener, name: name(ctx.db, row.dispute_opener), role: row.dispute_opener === row.poster_id ? 'poster' : 'taker' }, statement: row.dispute_statement } })),
    nextCursor: rows.length === limit && last ? encodeCursor(last.dispute_at) : null,
  }
}

export function previewable(item: ItemRow): boolean {
  return item.mime.startsWith('image/') || item.mime.startsWith('video/') || item.mime.startsWith('text/') || item.mime.includes('json') || item.mime === 'application/pdf' || /(msword|officedocument|opendocument)/.test(item.mime)
}

export async function itemFile(ctx: BountyCtx | MintContext, item: ItemRow) {
  ctx = bountyCtxOf(ctx)
  return path.join(ctx.bountyDir!, item.path)
}

export function canReadDelivery(ctx: BountyCtx | MintContext, viewer: Viewer, bountyId: string, deliveryId: string) {
  ctx = bountyCtxOf(ctx);
  const row = bountyById(ctx.db, bountyId); const delivery = deliveryById(ctx.db, deliveryId)
  if (delivery.bounty_id !== bountyId) notFound('交付')
  const allowed = vid(viewer) === row.poster_id || vid(viewer) === delivery.taker_id || (role(viewer) === 'admin' && row.status === 'disputed')
  if (!allowed) throw new HttpError(403, 'not_owner', '看不到这份交付')
  return itemsOf(ctx.db, deliveryId)
}

export async function zipDelivery(ctx: BountyCtx | MintContext, items: ItemRow[]) {
  ctx = bountyCtxOf(ctx)
  const zip = new yazl.ZipFile()
  for (const item of items) {
    const file = path.join(ctx.bountyDir!, item.path)
    const info = await stat(file)
    if (info.isDirectory()) {
      const walk = async (dir: string, prefix: string): Promise<void> => {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) await walk(full, `${prefix}${entry.name}/`)
          else zip.addFile(full, `${prefix}${entry.name}`)
        }
      }
      await walk(file, `${item.name}/`)
    } else zip.addFile(file, item.name)
  }
  zip.end()
  return { stream: zip.outputStream, name: 'bounty.zip' }
}

/** The slice of context the periodic sweep actually needs. */
interface ExpireCtx { db: Db; credits: BountyCtx['credits']; now(): number; tx<T>(work: () => T): T }

/** Deadline refund, seven-day auto settle, all-rejected refund, overdue dispute notifications and auto half. */
export function expireBounties(ctx: ExpireCtx, at: number) {
  let changed = 0
  const rows = ctx.db.raw.prepare("SELECT * FROM bounties WHERE status = 'open' AND ((deadline_at <= ? AND NOT EXISTS (SELECT 1 FROM bounty_deliveries d WHERE d.bounty_id = bounties.id)) OR auto_settle_at <= ?)").all(at, at) as unknown as BountyRow[]
  for (const hint of rows) {
    const done = ctx.tx(() => {
      const row = ctx.db.raw.prepare("SELECT * FROM bounties WHERE id = ? AND status = 'open'").get(hint.id) as unknown as BountyRow | undefined
      if (!row) return false
      const deliveries = ctx.db.raw.prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? ORDER BY delivered_at, rowid').all(row.id) as unknown as DeliveryRow[]
      const refund = (status: string): true => {
        ctx.db.raw.prepare('UPDATE bounties SET status = ?, updated_at = ? WHERE id = ?').run(status, at, row.id)
        const tx = randomUUID(); ctx.credits.refund(tx, row.poster_id, row.credits, row.id, at); ctx.credits.assertBalanced(tx)
        notify(ctx.db, row.poster_id, 'bounty_expired', '悬赏已退回', `「${row.title}」的赏金已退回`, row.id)
        return true
      }
      if (deliveries.length === 0) return row.deadline_at <= at ? refund('expired') : false
      if (row.auto_settle_at > at) return false
      const best = deliveries.find((delivery) => delivery.rejected === 0)
      if (!best) return refund('expired')
      ctx.db.raw.prepare("UPDATE bounties SET status = 'settled', best_delivery_id = ?, settled_at = ?, updated_at = ? WHERE id = ?").run(best.id, at, at, row.id)
      payout(ctx, row, best, deliveries.filter((d) => d.id !== best.id), at)
      return true
    })
    if (done) changed += 1
  }
  const overdue = ctx.db.raw.prepare("SELECT * FROM bounties b JOIN bounty_disputes d ON d.bounty_id = b.id WHERE b.status = 'disputed' AND d.resolved_at IS NULL AND d.overdue_notified_at IS NULL AND d.created_at <= ?").all(at - ADMIN_OVERDUE_MS) as unknown as (BountyRow & DisputeRow)[]
  if (overdue.length > 0) {
    const admins = ctx.db.raw.prepare("SELECT id FROM users WHERE role = 'admin'").all() as unknown as { id: string }[]
    for (const one of overdue) {
      ctx.tx(() => {
        const marked = ctx.db.raw.prepare('UPDATE bounty_disputes SET overdue_notified_at = ? WHERE id = ? AND overdue_notified_at IS NULL').run(at, one.id)
        if (marked.changes !== 1) return
        const marker = `admin_overdue:${one.bounty_id}`
        for (const admin of admins) {
          const dedupeKey = `${marker}:${admin.id}`
          if (ctx.db.raw.prepare('SELECT 1 FROM notifications WHERE user_id = ? AND dedupe_key = ?').get(admin.id, dedupeKey)) continue
          ctx.db.addNotification({ id: randomUUID(), userId: admin.id, kind: 'bounty_admin_overdue', title: '悬赏介入超 3 天', body: one.title, dedupeKey, target: { type: 'admin_bounty', bountyId: one.bounty_id } })
        }
      })
    }
  }
  const auto = ctx.db.raw.prepare("SELECT * FROM bounty_disputes WHERE resolved_at IS NULL AND created_at <= ?").all(at - DISPUTE_AUTO_MS) as unknown as DisputeRow[]
  for (const dispute of auto) {
    const row = ctx.db.raw.prepare("SELECT * FROM bounties WHERE id = ? AND status = 'disputed'").get(dispute.bounty_id) as unknown as BountyRow | undefined
    if (!row) continue
    const done = ctx.tx(() => {
      const live = ctx.db.raw.prepare("SELECT * FROM bounties WHERE id = ? AND status = 'disputed'").get(row.id) as unknown as BountyRow | undefined
      if (!live) return false
      const delivery = deliveryById(ctx.db, dispute.delivery_id)
      const closed = ctx.db.raw.prepare("UPDATE bounty_disputes SET resolved_at = ?, outcome = 'half', note = '超过 14 天自动各一半' WHERE id = ? AND resolved_at IS NULL").run(at, dispute.id)
      if (closed.changes !== 1) return false
      const changed = ctx.db.raw.prepare("UPDATE bounties SET status = 'part_settled', best_delivery_id = ?, settled_at = ?, updated_at = ? WHERE id = ? AND status = 'disputed'").run(delivery.id, at, at, row.id)
      if (changed.changes !== 1) return false
      const others = ctx.db.raw.prepare('SELECT * FROM bounty_deliveries WHERE bounty_id = ? AND id <> ?').all(row.id, delivery.id) as unknown as DeliveryRow[]
      payout(ctx, live, delivery, others, at, 'escrow_half')
      const copy = resolutionCopy('half', row.title, '超过 14 天自动各一半')
      notify(ctx.db, row.poster_id, 'bounty_dispute_resolved', '介入超时，自动各一半', copy, row.id, delivery.id, 'half')
      notify(ctx.db, delivery.taker_id, 'bounty_dispute_resolved', '介入超时，自动各一半', copy, row.id, delivery.id, 'half')
      return true
    })
    if (done) changed += 1
  }
  return changed
}

/** Scheduler entry point; only refunds/settles, so it needs no task manager. */
export function expireBountiesForMint(mint: MintContext, at: number): number {
  return expireBounties({ db: mint.db, credits: mint.credits, now: () => at, tx: (work) => mint.tx(work) }, at)
}

const KEEP_SETTLED_MS = 30 * 86_400_000

/** Removes snapshot trees 30 days after the bounty ended; rows stay for history. */
export async function cleanupBounties(db: Db, bountyDir: string, now: number, preview?: import('../preview.js').PreviewPublisher): Promise<number> {
  const rows = db.raw.prepare("SELECT id FROM bounties WHERE status IN ('settled', 'part_settled', 'cancelled', 'expired') AND updated_at <= ?").all(now - KEEP_SETTLED_MS) as unknown as { id: string }[]
  let removed = 0
  const keys: string[] = []
  for (const row of rows) {
    if (!/^[0-9a-f-]+$/.test(row.id)) continue
    const dir = path.join(bountyDir, row.id)
    const items = db.raw.prepare('SELECT i.id FROM bounty_delivery_items i JOIN bounty_deliveries d ON d.id = i.delivery_id WHERE d.bounty_id = ?').all(row.id) as unknown as { id: string }[]
    if (await stat(dir).catch(() => undefined)) await rm(dir, { recursive: true, force: true })
    if (items.length > 0) db.raw.prepare('DELETE FROM bounty_delivery_items WHERE id IN (SELECT i.id FROM bounty_delivery_items i JOIN bounty_deliveries d ON d.id = i.delivery_id WHERE d.bounty_id = ?)').run(row.id)
    keys.push(...items.map((one) => `bountydel${one.id}`))
    removed += 1
  }
  const cache = path.join(bountyDir, 'cache')
  for (const name of await readdir(cache).catch(() => [] as string[])) {
    const file = path.join(cache, name)
    const info = await stat(file).catch(() => undefined)
    if (info && info.mtimeMs < Date.now() - 86_400_000) await rm(file, { recursive: true, force: true })
  }
  await preview?.dropSnapshots(keys)
  return removed
}
