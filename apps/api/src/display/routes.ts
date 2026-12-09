import { randomUUID } from 'node:crypto'
import type { FastifyPluginAsync, FastifyRequest } from 'fastify'

import type { SessionUser } from '../auth.js'
import type { Db, DisplayRuleRow } from '../db.js'
import type { ConnectorService } from '../connectors/service.js'
import { HttpError } from '../tasks.js'
import { DISPLAY_TOOLS, isDisplayTool } from './triggers.js'

interface Clip { name: string; durationSec?: number; kind?: string; pending?: boolean; failed?: boolean }
interface TransformOption { id: string; name: string; clips: Clip[]; needDrink: boolean }

export interface DisplayRuleOptions {
  db: Db
  connectors: ConnectorService
  resolveUser: (request: FastifyRequest) => SessionUser | null
}

const clean = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')

function ready(clips: string): Clip[] {
  try {
    const all = JSON.parse(clips) as Clip[]
    return all.filter((one) => typeof one.name === 'string' && !one.pending && !one.failed && one.kind !== 'image')
  } catch {
    return []
  }
}

function petClips(db: Db, userId: string): { userId: string; petId: string | null; transforms: TransformOption[] } {
  const petId = db.agent(userId)?.active_pet_id ?? null
  if (!petId) return { userId, petId: null, transforms: [] }
  const pet = db.raw.prepare("SELECT 1 FROM pets WHERE id = ? AND owner_id = ? AND status = 'active'").get(petId, userId)
  if (!pet) return { userId, petId: null, transforms: [] }
  const rows = db.raw.prepare("SELECT pet_transforms.transform_id, pet_transforms.clips, item_definitions.manifest FROM pet_transforms JOIN item_definitions ON item_definitions.id = pet_transforms.transform_id WHERE pet_transforms.pet_id = ? AND item_definitions.status = 'active'").all(petId) as unknown as { transform_id: string; clips: string; manifest: string }[]
  const transforms = rows.flatMap((row) => {
    const clips = ready(row.clips)
    if (clips.length === 0) return []
    let name = row.transform_id
    try { name = String((JSON.parse(row.manifest) as { name?: unknown }).name ?? row.transform_id) } catch { /* manifest is optional */ }
    return [{ id: row.transform_id, name, clips, needDrink: false }]
  })
  const drinking = db.raw.prepare("SELECT DISTINCT transform_id FROM potions WHERE holder_id = ? AND status IN ('unused','generating')").all(userId) as unknown as { transform_id: string }[]
  for (const row of drinking) {
    if (transforms.some((one) => one.id === row.transform_id)) continue
    const transform = db.raw.prepare("SELECT manifest FROM item_definitions WHERE id = ? AND kind = 'transform' AND status = 'active'").get(row.transform_id) as { manifest: string } | undefined
    if (!transform) continue
    let name = row.transform_id
    try { name = String((JSON.parse(transform.manifest) as { name?: unknown }).name ?? row.transform_id) } catch { /* manifest is optional */ }
    transforms.push({ id: row.transform_id, name, clips: [], needDrink: true })
  }
  return { userId, petId, transforms }
}

function reason(db: Db, row: DisplayRuleRow, pet: ReturnType<typeof petClips>): string | null {
  const item = db.raw.prepare('SELECT kind, status FROM item_definitions WHERE id = ?').get(row.transform_id) as { kind: string; status: string } | undefined
  if (!item) return '变身已经不存在'
  if (item.kind !== 'transform') return '绑的不是变身'
  if (item.status !== 'active') return '变身已下架'
  if (!pet.petId) return '还没有挑噜噜'
  const target = pet.transforms.find((one) => one.id === row.transform_id)
  if (target && !target.needDrink) return null
  if (target?.needDrink || db.raw.prepare("SELECT 1 FROM potions WHERE holder_id = ? AND transform_id = ? AND status IN ('unused','generating')").get(pet.userId, row.transform_id)) return '先让当前噜噜喝下这瓶药水'
  if (db.raw.prepare('SELECT 1 FROM pet_transforms WHERE pet_id = ? AND transform_id = ?').get(pet.petId, row.transform_id)) return '变身还没生成好'
  return '当前噜噜还没解锁这段变身'
}

function view(db: Db, row: DisplayRuleRow, pet: ReturnType<typeof petClips>) {
  return {
    id: row.id,
    triggerKind: row.trigger_kind,
    triggerKey: row.trigger_key,
    transformId: row.transform_id,
    enabled: row.enabled === 1,
    unavailableReason: reason(db, row, pet),
  }
}

function target(db: Db, userId: string, transformId: string): void {
  const item = db.raw.prepare('SELECT kind, status FROM item_definitions WHERE id = ?').get(transformId) as { kind: string; status: string } | undefined
  if (!item) throw new HttpError(404, 'not_found', '没有这个变身')
  if (item.kind !== 'transform') throw new HttpError(400, 'invalid_input', '绑的不是变身')
  if (item.status !== 'active') throw new HttpError(409, 'not_ready', '变身已下架')
  const pet = petClips(db, userId)
  const one = pet.transforms.find((row) => row.id === transformId)
  if (one && !one.needDrink) return
  if (!pet.petId) throw new HttpError(403, 'forbidden', '还没有挑噜噜')
  if (one?.needDrink || db.raw.prepare("SELECT 1 FROM potions WHERE holder_id = ? AND transform_id = ? AND status IN ('unused','generating')").get(userId, transformId)) throw new HttpError(409, 'not_ready', '先让当前噜噜喝下这瓶药水')
  if (db.raw.prepare('SELECT 1 FROM pet_transforms WHERE pet_id = ? AND transform_id = ?').get(pet.petId, transformId)) throw new HttpError(409, 'not_ready', '变身还没生成好')
  throw new HttpError(403, 'forbidden', '当前噜噜还没解锁这段变身')
}

export const displayRuleRoutes: FastifyPluginAsync<DisplayRuleOptions> = async (app, options) => {
  const user = (request: FastifyRequest): SessionUser => {
    const found = options.resolveUser(request)
    if (!found) throw new HttpError(401, 'unauthorized', '登录后才能用')
    return found
  }

  const optionsView = (userId: string, pet = petClips(options.db, userId)) => {
    return {
      tools: DISPLAY_TOOLS,
      skills: options.connectors.catalog.entries(userId).map(({ id, line }) => ({ id, line })),
      transforms: pet.transforms.map(({ id, name, needDrink }) => ({ id, name, needDrink })),
    }
  }

  app.get('/display-rules', async (request) => {
    const me = user(request)
    const pet = petClips(options.db, me.id)
    return { rules: options.db.displayRulesFor(me.id).map((row) => view(options.db, row, pet)), options: optionsView(me.id, pet) }
  })

  const pick = (me: SessionUser, body: Record<string, unknown>) => {
    const kind = clean(body.triggerKind, 16)
    if (!['tool', 'skill'].includes(kind)) throw new HttpError(400, 'invalid_input', 'triggerKind 是 tool 或 skill')
    const key = clean(body.triggerKey, 80)
    if (key === '') throw new HttpError(400, 'invalid_input', 'triggerKey 不能为空')
    if (kind === 'tool' && !isDisplayTool(key)) throw new HttpError(400, 'invalid_input', '这个工具不能绑')
    if (kind === 'skill' && !options.connectors.catalog.byId(me.id, key)) throw new HttpError(404, 'not_found', '没有这个 skill')
    const transformId = clean(body.transformId, 80)
    if (transformId === '') throw new HttpError(400, 'invalid_input', '要选一段变身')
    target(options.db, me.id, transformId)
    return { kind: kind as DisplayRuleRow['trigger_kind'], key, transformId }
  }

  app.post('/display-rules', async (request, reply) => {
    const me = user(request)
    const body = (request.body ?? {}) as Record<string, unknown>
    if (typeof request.body !== 'object' || request.body === null || Array.isArray(request.body)) throw new HttpError(400, 'invalid_input', '请求体要是对象')
    if (options.db.displayRulesFor(me.id).length >= 20) throw new HttpError(409, 'limit_exceeded', '最多 20 条显示规则')
    const picked = pick(me, body)
    if (options.db.raw.prepare('SELECT 1 FROM display_rules WHERE owner_id = ? AND trigger_kind = ? AND trigger_key = ?').get(me.id, picked.kind, picked.key)) throw new HttpError(409, 'conflict', '这个触发条件已经有规则')
    let row: DisplayRuleRow
    try {
      row = options.db.addDisplayRule({ id: randomUUID(), owner_id: me.id, trigger_kind: picked.kind, trigger_key: picked.key, transform_id: picked.transformId, enabled: 1 })
    } catch (error) {
      if (String((error as Error).message).includes('UNIQUE')) throw new HttpError(409, 'conflict', '这个触发条件已经有规则')
      throw error
    }
    return reply.code(201).send({ rule: view(options.db, row, petClips(options.db, me.id)) })
  })

  app.patch<{ Params: { id: string } }>('/display-rules/:id', async (request) => {
    const me = user(request)
    const row = options.db.displayRule(request.params.id)
    if (!row) throw new HttpError(404, 'not_found', '没有这条规则')
    if (row.owner_id !== me.id) throw new HttpError(403, 'forbidden', '不是你的规则')
    const body = (request.body ?? {}) as Record<string, unknown>
    if (typeof request.body !== 'object' || request.body === null || Array.isArray(request.body)) throw new HttpError(400, 'invalid_input', '请求体要是对象')
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new HttpError(400, 'invalid_input', 'enabled 要是布尔值')
    const transformId = body.transformId === undefined ? undefined : clean(body.transformId, 80)
    if (transformId === '') throw new HttpError(400, 'invalid_input', '要选一段变身')
    if (transformId !== undefined) target(options.db, me.id, transformId)
    const next = options.db.updateDisplayRule(row.id, {
      ...(transformId === undefined ? {} : { transform_id: transformId }),
      ...(body.enabled === undefined ? {} : { enabled: body.enabled ? 1 : 0 }),
    })!
    return { rule: view(options.db, next, petClips(options.db, me.id)) }
  })

  app.delete<{ Params: { id: string } }>('/display-rules/:id', async (request, reply) => {
    const me = user(request)
    const row = options.db.displayRule(request.params.id)
    if (!row) throw new HttpError(404, 'not_found', '没有这条规则')
    if (row.owner_id !== me.id) throw new HttpError(403, 'forbidden', '不是你的规则')
    options.db.removeDisplayRule(row.id)
    return reply.code(204).send()
  })
}
