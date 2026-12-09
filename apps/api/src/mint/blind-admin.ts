import { randomUUID } from 'node:crypto'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import type { MintContext } from './context.js'
import { STARTER_CHARACTERS } from './constants.js'
import { itemById, viewItem } from './items.js'
import type { Tier } from './blind.js'

export function adminMachines(db: Db) {
  const machines = db.raw.prepare('SELECT * FROM blind_machines ORDER BY ord').all() as unknown as Record<string, unknown>[]
  return machines.map((machine) => ({
    id: machine.id,
    category: machine.category,
    color: machine.color,
    title: machine.title,
    kind: machine.kind,
    price: machine.price,
    enabled: machine.enabled === 1,
    entries: (db.raw.prepare('SELECT * FROM blind_entries WHERE machine_id = ?').all(String(machine.id)) as unknown as { item_id: string; tier: Tier }[]).flatMap((entry) => {
      const item = itemById(db, entry.item_id)
      if (!item) return []
      const view = viewItem(db, item)
      return [{ itemId: entry.item_id, tier: entry.tier, name: view.manifest.name, portrait: view.portrait, portraitSmall: view.portraitSmall ?? null }]
    }),
  }))
}

export function adminSaveMachine(ctx: MintContext, input: Record<string, unknown>) {
  const title = typeof input.title === 'string' ? input.title.trim().slice(0, 40) : ''
  const kind = input.kind === 'transform' ? 'transform' : input.kind === 'character' ? 'character' : null
  const category = input.category === 'theme' ? 'theme' : input.category === 'potion' || kind === 'transform' ? 'potion' : 'basic'
  const color = typeof input.color === 'string' && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color : '#d98e54'
  const price = Number(input.price)
  if (!title || !kind || !Number.isInteger(price) || price < 1 || price > 1000) throw new HttpError(400, 'invalid_input', '标题、类型、价格要填好')
  const id = typeof input.id === 'string' && input.id !== '' ? input.id : randomUUID()
  const enabled = typeof input.enabled === 'boolean' ? (input.enabled ? 1 : 0) : null
  ctx.db.raw
    .prepare('INSERT INTO blind_machines (id, title, kind, category, color, price, enabled, ord, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 99, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, kind = excluded.kind, category = excluded.category, color = excluded.color, price = excluded.price, enabled = COALESCE(?, blind_machines.enabled)')
    .run(id, title, kind, category, color, price, enabled ?? 1, ctx.now(), enabled)
  return adminMachines(ctx.db).find((machine) => machine.id === id)
}

export function adminSetEntry(ctx: MintContext, machineId: string, input: Record<string, unknown>) {
  const machine = ctx.db.raw.prepare('SELECT * FROM blind_machines WHERE id = ?').get(machineId) as { kind: string } | undefined
  if (!machine) throw new HttpError(404, 'not_found', '没有这台机器')
  const itemId = typeof input.itemId === 'string' ? input.itemId : ''
  const tier = input.tier === 'rare' ? 'rare' : input.tier === 'hidden' ? 'hidden' : 'common'
  const item = itemById(ctx.db, itemId)
  if (!item) throw new HttpError(404, 'not_found', '没有这款')
  if (item.kind !== machine.kind) throw new HttpError(400, 'invalid_input', '类型对不上')
  if (item.creator_id !== 'platform') throw new HttpError(400, 'invalid_input', '只有官方作品能进扭蛋池')
  if ((STARTER_CHARACTERS as readonly string[]).includes(item.id)) throw new HttpError(400, 'invalid_input', '新手猫不进扭蛋池')
  if (item.status !== 'active') throw new HttpError(400, 'invalid_input', '这款不在架上')
  ctx.db.raw.prepare('INSERT INTO blind_entries (machine_id, item_id, tier, manual) VALUES (?, ?, ?, 1) ON CONFLICT(machine_id, item_id) DO UPDATE SET tier = excluded.tier, manual = 1')
    .run(machineId, itemId, tier)
  return adminMachines(ctx.db).find((row) => row.id === machineId)
}

export function adminRemoveEntry(ctx: MintContext, machineId: string, itemId: string) {
  ctx.db.raw.prepare('DELETE FROM blind_entries WHERE machine_id = ? AND item_id = ?').run(machineId, itemId)
  return adminMachines(ctx.db).find((row) => row.id === machineId)
}
