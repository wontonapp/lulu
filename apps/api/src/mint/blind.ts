import { randomInt, randomUUID } from 'node:crypto'

import type { NotificationTarget } from '@cellar/shared'
import type { Db, UserRow } from '../db.js'
import { HttpError } from '../tasks.js'
import type { MintContext } from './context.js'
import { userAccount } from './credits.js'
import { itemById, viewItem } from './items.js'
import { viewPet, viewPotion } from './pets.js'
import type { ItemRow, PetRow, PotionRow } from './types.js'

export type Tier = 'common' | 'rare' | 'hidden'

const TIERS: Tier[] = ['common', 'rare', 'hidden']

/** Shown on the machine; odds are per tier, then equal inside the tier. */
export const TIER_ODDS: Record<Tier, number> = { common: 80, rare: 17, hidden: 3 }
export const RARE_PITY = 10
export const HIDDEN_PITY = 30

interface MachineRow {
  id: string
  title: string
  kind: 'character' | 'transform'
  category: 'basic' | 'potion' | 'theme'
  color: string
  price: number
  enabled: number
  ord: number
}

interface EntryRow {
  machine_id: string
  item_id: string
  tier: Tier
}

export interface OpenInput {
  idempotencyKey?: unknown
}

function machineRow(db: Db, id: string): MachineRow {
  const row = db.raw.prepare('SELECT * FROM blind_machines WHERE id = ?').get(id) as MachineRow | undefined
  if (!row) throw new HttpError(404, 'not_found', '没有这台机器')
  return row
}

function entriesOf(db: Db, machineId: string): EntryRow[] {
  return db.raw.prepare(`SELECT entry.* FROM blind_entries entry
    JOIN item_definitions item ON item.id = entry.item_id
    WHERE entry.machine_id = ? AND item.status = 'active'
    ORDER BY entry.tier, entry.item_id`).all(machineId) as unknown as EntryRow[]
}

function hasCharacter(db: Db, userId: string, itemId: string): boolean {
  const row = db.raw.prepare("SELECT 1 AS yes FROM pets WHERE owner_id = ? AND character_id = ? AND status = 'active' LIMIT 1").get(userId, itemId)
  return row !== undefined
}

function hasPotion(db: Db, userId: string, itemId: string): boolean {
  const row = db.raw.prepare("SELECT 1 AS yes FROM potions WHERE holder_id = ? AND transform_id = ? AND status != 'used' LIMIT 1").get(userId, itemId)
  return row !== undefined
}

function owns(db: Db, userId: string, kind: 'character' | 'transform', itemId: string): boolean {
  return kind === 'character' ? hasCharacter(db, userId, itemId) : hasPotion(db, userId, itemId)
}

/** A hidden slot can exist before its art does; until a portrait is stored the machine skips it. */
function hasMaterial(item: ItemRow): boolean {
  const clips = JSON.parse(item.clips) as { portrait?: { fileId?: string } }[]
  return typeof clips[0]?.portrait?.fileId === 'string'
}

function materialOf(db: Db, machineId: string): { entry: EntryRow; item: ItemRow }[] {
  return entriesOf(db, machineId).flatMap((entry) => {
    const item = itemById(db, entry.item_id)
    return item && hasMaterial(item) ? [{ entry, item }] : []
  })
}

function left(item: ItemRow): boolean {
  return item.edition_size === null || item.issued < item.edition_size
}

function drawableOf(db: Db, machineId: string): { entry: EntryRow; item: ItemRow }[] {
  return materialOf(db, machineId).filter(({ item }) => left(item))
}

/** Tier odds re-normalized over the tiers the machine can actually draw. */
export function tierWeights(tiers: Tier[]): Record<Tier, number> {
  const total = tiers.reduce((sum, tier) => sum + TIER_ODDS[tier], 0)
  if (total === 0) return { common: 0, rare: 0, hidden: 0 }
  return { common: (TIER_ODDS.common / total) * 100, rare: (TIER_ODDS.rare / total) * 100, hidden: (TIER_ODDS.hidden / total) * 100 }
}

/** Owned/total for the result card; the total keeps slots whose art is still missing. */
function progressOf(db: Db, userId: string, machineId: string): { owned: number; total: number } {
  const machine = db.raw.prepare('SELECT kind FROM blind_machines WHERE id = ?').get(machineId) as { kind: 'character' | 'transform' }
  return { owned: materialOf(db, machineId).filter(({ item }) => owns(db, userId, machine.kind, item.id)).length, total: entriesOf(db, machineId).length }
}

function machineView(db: Db, userId: string, machine: MachineRow) {
  const entries = entriesOf(db, machine.id)
  const drawable = drawableOf(db, machine.id)
  const drawableIds = new Set(drawable.map(({ item }) => item.id))
  const pity = db.raw.prepare('SELECT * FROM blind_pity WHERE user_id = ? AND machine_id = ?').get(userId, machine.id) as
    | { since_rare: number; since_hidden: number }
    | undefined
  const sinceRare = pity?.since_rare ?? 0
  const sinceHidden = pity?.since_hidden ?? 0
  const tiers = TIERS.filter((tier) => drawable.some(({ entry }) => entry.tier === tier))
  const weights = tierWeights(tiers)
  const count = (tier: Tier): number => drawable.filter(({ entry }) => entry.tier === tier).length
  return {
    id: machine.id,
    title: machine.title,
    kind: machine.kind,
    category: machine.category,
    color: machine.color,
    price: machine.price,
    ownedFrame: db.raw.prepare('SELECT 1 FROM avatar_frames WHERE user_id = ? AND machine_id = ?').get(userId, machine.id) !== undefined,
    pity: {
      rareIn: tiers.includes('rare') ? Math.max(0, RARE_PITY - sinceRare) : null,
      hiddenIn: tiers.includes('hidden') ? Math.max(0, HIDDEN_PITY - sinceHidden) : null,
    },
    entries: entries.map((entry) => {
      const item = itemById(db, entry.item_id)
      if (!item) return null
      const view = viewItem(db, item)
      const material = hasMaterial(item)
      return {
        id: item.id,
        tier: entry.tier,
        name: view.manifest.name,
        material,
        portrait: material ? view.portrait : null,
        clip: material ? (view.clips[0] ?? null) : null,
        probability: material && drawableIds.has(item.id) && count(entry.tier) > 0 ? Math.round((weights[entry.tier] / count(entry.tier)) * 10) / 10 : 0,
        owned: owns(db, userId, machine.kind, item.id),
      }
    }).filter(Boolean),
    total: entries.length,
  }
}

export function listMachines(ctx: MintContext, userId: string) {
  const rows = ctx.db.raw.prepare('SELECT * FROM blind_machines WHERE enabled = 1 ORDER BY ord, created_at').all() as unknown as MachineRow[]
  return rows.map((row) => machineView(ctx.db, userId, row))
}

export function getMachine(ctx: MintContext, userId: string, id: string) {
  const machine = machineRow(ctx.db, id)
  if (machine.enabled !== 1) throw new HttpError(404, 'not_found', '这台机器没开')
  return machineView(ctx.db, userId, machine)
}

export function openRecords(db: Db, userId: string, limit = 30) {
  const rows = db.raw
    .prepare('SELECT * FROM blind_opens WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, Math.min(Math.max(limit, 1), 100)) as unknown as Record<string, unknown>[]
  return rows.map((row) => ({
    id: row.id,
    machineId: row.machine_id,
    itemId: row.entry_item,
    tier: row.tier,
    duplicate: row.duplicate === 1,
    name: itemById(db, String(row.entry_item)) ? viewItem(db, itemById(db, String(row.entry_item))!).manifest.name : '',
    portrait: itemById(db, String(row.entry_item)) ? viewItem(db, itemById(db, String(row.entry_item))!).portrait : null,
    createdAt: new Date(Number(row.created_at)).toISOString(),
  }))
}

export function drawTier(pity: { since_rare: number; since_hidden: number }, tiers: Tier[]): Tier {
  const hasHidden = tiers.includes('hidden')
  if (hasHidden && pity.since_hidden + 1 >= HIDDEN_PITY) return 'hidden'
  // A rare guarantee needs a rare tier; without one it upgrades to hidden.
  if (tiers.includes('rare') && pity.since_rare + 1 >= RARE_PITY) {
    const roll = randomInt(TIER_ODDS.rare + (hasHidden ? TIER_ODDS.hidden : 0))
    return roll < TIER_ODDS.rare ? 'rare' : 'hidden'
  }
  let roll = randomInt(tiers.reduce((sum, tier) => sum + TIER_ODDS[tier], 0))
  for (const tier of tiers) {
    if (roll < TIER_ODDS[tier]) return tier
    roll -= TIER_ODDS[tier]
  }
  return tiers[0]!
}

interface OpenResult {
  repeat: boolean
  record: ReturnType<typeof openRecords>[number]
  item: ReturnType<typeof viewItem>
  tier: Tier
  pet?: PetRow
  potion?: PotionRow
  pity: { rareIn: number | null; hiddenIn: number | null }
  frame: boolean
  progress: { owned: number; total: number }
}

/** One open in one transaction: charge, draw, award, pity, record. */
export function openMachine(ctx: MintContext, userId: string, machineId: string, input: OpenInput): OpenResult {
  const at = ctx.now()
  const idem = typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim() !== '' ? input.idempotencyKey.trim().slice(0, 80) : randomUUID()
  return ctx.tx(() => {
    const earlier = ctx.db.raw.prepare('SELECT * FROM blind_opens WHERE user_id = ? AND idem = ?').get(userId, idem) as Record<string, unknown> | undefined
    if (earlier) {
      const item = itemById(ctx.db, String(earlier.entry_item))!
      const pity = ctx.db.raw.prepare('SELECT * FROM blind_pity WHERE user_id = ? AND machine_id = ?').get(userId, machineId) as { since_rare: number; since_hidden: number } | undefined
      const earlierItem = itemById(ctx.db, String(earlier.entry_item))
      return {
        repeat: true,
        record: {
          id: String(earlier.id),
          machineId: machineId,
          itemId: String(earlier.entry_item),
          tier: String(earlier.tier),
          duplicate: earlier.duplicate === 1,
          name: earlierItem ? viewItem(ctx.db, earlierItem).manifest.name : '',
          portrait: earlierItem ? viewItem(ctx.db, earlierItem).portrait : null,
          createdAt: new Date(Number(earlier.created_at)).toISOString(),
        },
        item: viewItem(ctx.db, itemById(ctx.db, item.id)!),
        tier: earlier.tier as Tier,
        pity: {
          rareIn: drawableOf(ctx.db, machineId).some(({ entry }) => entry.tier === 'rare') ? Math.max(0, RARE_PITY - (pity?.since_rare ?? 0)) : null,
          hiddenIn: drawableOf(ctx.db, machineId).some(({ entry }) => entry.tier === 'hidden') ? Math.max(0, HIDDEN_PITY - (pity?.since_hidden ?? 0)) : null,
        },
        frame: ctx.db.raw.prepare('SELECT 1 FROM avatar_frames WHERE user_id = ? AND machine_id = ?').get(userId, machineId) !== undefined,
        progress: progressOf(ctx.db, userId, machineId),
      }
    }
    const machine = machineRow(ctx.db, machineId)
    if (machine.enabled !== 1) throw new HttpError(404, 'not_found', '这台机器没开')
    const available = materialOf(ctx.db, machine.id)
    const drawable = available.filter(({ item }) => left(item))
    if (available.length === 0) throw new HttpError(409, 'conflict', '机器里还没有款')
    if (drawable.length === 0) throw new HttpError(409, 'sold_out', '这台机器的限量款都抽完了')

    ctx.ensureUser(userId)
    if (ctx.credits.totalBalance(userId) < machine.price) throw new HttpError(409, 'insufficient_credits', `点数不够，要 ${machine.price} 点`)
    const txId = randomUUID()
    // Platform spending burns bound money first, like minting; the draw is one tx.
    ctx.credits.spendSplit(txId, userId, machine.price, 'mint_hold', machine.id, at)
    ctx.credits.transfer(txId, 'escrow', 'burn', machine.price, 'mint_settle', 'mint_settle', machine.id, at)
    ctx.credits.assertBalanced(txId)

    const pityRow = ctx.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(userId, machine.id)
    void pityRow
    const pity = ctx.db.raw.prepare('SELECT * FROM blind_pity WHERE user_id = ? AND machine_id = ?').get(userId, machine.id) as { since_rare: number; since_hidden: number }
    const tiers = TIERS.filter((tier) => drawable.some(({ entry }) => entry.tier === tier))
    const tier = drawTier(pity, tiers)
    const pool = drawable.filter(({ entry }) => entry.tier === tier)
    const item = pool[randomInt(pool.length)]!.item
    const taken = ctx.db.raw.prepare("UPDATE item_definitions SET issued = issued + 1 WHERE id = ? AND status = 'active' AND (edition_size IS NULL OR issued < edition_size)").run(item.id)
    if (taken.changes === 0) throw new HttpError(409, 'sold_out', '这一款刚好被抽完了')
    const duplicate = owns(ctx.db, userId, machine.kind, item.id)
    let pet: PetRow | undefined
    let potion: PotionRow | undefined
    if (machine.kind === 'character') {
      const petId = randomUUID()
      ctx.db.raw
        .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, source, created_at) VALUES (?, ?, ?, ?, 'gift', 'active', 'blind', ?)")
        .run(petId, userId, item.id, viewItem(ctx.db, item).manifest.name, at)
      pet = ctx.db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(petId) as unknown as PetRow
    } else {
      const potionId = randomUUID()
      ctx.db.raw
        .prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, source, created_at) VALUES (?, ?, ?, 'gift', 'unused', 'blind', ?)")
        .run(potionId, item.id, userId, at)
      potion = ctx.db.raw.prepare('SELECT * FROM potions WHERE id = ?').get(potionId) as unknown as PotionRow
    }

    const afterTiers = TIERS.filter((one) => drawableOf(ctx.db, machine.id).some(({ entry }) => entry.tier === one))
    const sinceRare = tiers.includes('rare') ? (tier === 'common' ? pity.since_rare + 1 : 0) : pity.since_rare
    const sinceHidden = afterTiers.includes('hidden') ? (tier === 'hidden' ? 0 : pity.since_hidden + 1) : pity.since_hidden
    ctx.db.raw.prepare('UPDATE blind_pity SET since_rare = ?, since_hidden = ? WHERE user_id = ? AND machine_id = ?').run(sinceRare, sinceHidden, userId, machine.id)

    const openId = randomUUID()
    ctx.db.raw
      .prepare(`INSERT INTO blind_opens (id, user_id, machine_id, entry_item, tier, duplicate, paid, voucher, idem, pet_id, potion_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(openId, userId, machine.id, item.id, tier, duplicate ? 1 : 0, machine.price, 0, idem, pet?.id ?? null, potion?.id ?? null, at)

    const complete = available.every(({ item: one }) => owns(ctx.db, userId, machine.kind, one.id))
    let frame = false
    if (complete) {
      frame = ctx.db.raw.prepare('INSERT OR IGNORE INTO avatar_frames (user_id, machine_id, created_at) VALUES (?, ?, ?)').run(userId, machine.id, at).changes > 0
      if (frame) notify(ctx.db, userId, `集齐「${machine.title}」`, '这台机器的头像框到手了，去换头像试试。', { type: 'machine', machineId: machine.id })
    }
    return {
      repeat: false,
      record: openRecords(ctx.db, userId, 1)[0] as OpenResult['record'],
      item: viewItem(ctx.db, itemById(ctx.db, item.id)!),
      tier,
      duplicate,
      ...(pet ? { pet } : {}),
      ...(potion ? { potion } : {}),
      pity: { rareIn: afterTiers.includes('rare') ? Math.max(0, RARE_PITY - sinceRare) : null, hiddenIn: afterTiers.includes('hidden') ? Math.max(0, HIDDEN_PITY - sinceHidden) : null },
      frame,
      progress: progressOf(ctx.db, userId, machine.id),
    }
  })
}

export function frames(db: Db, userId: string): string[] {
  return (db.raw.prepare('SELECT machine_id FROM avatar_frames WHERE user_id = ?').all(userId) as { machine_id: string }[]).map((row) => row.machine_id)
}

// ---- gift / trade / resale ------------------------------------------------

/** Trade notifications carry their own kind so the bell can open the exchange page. */
function notify(db: Db, userId: string, title: string, body: string, target: NotificationTarget, kind = 'mint'): void {
  db.addNotification({ id: randomUUID(), userId, kind, target, title, body })
}

function userByKey(db: Db, key: string): UserRow {
  const row = db.user(key) ?? db.userByUsername(key)
  if (!row) throw new HttpError(404, 'not_found', '没有这个人')
  return row
}

function petOf(db: Db, userId: string, id: string): PetRow {
  const row = db.raw.prepare('SELECT * FROM pets WHERE id = ? AND owner_id = ?').get(id, userId) as unknown as PetRow | undefined
  if (!row) throw new HttpError(404, 'not_owner', '这只不是你的')
  if (row.status !== 'active') throw new HttpError(409, 'frozen', '噜噜已吊销')
  const starter = db.raw.prepare("SELECT 1 FROM pets WHERE id = ? AND via = 'default'").get(id)
  if (starter) throw new HttpError(409, 'not_owner', '初始默认猫不能送、交换、卖')
  const count = db.raw.prepare("SELECT COUNT(*) AS n FROM pets WHERE owner_id = ? AND status = 'active'").get(userId) as { n: number }
  if (count.n <= 1) throw new HttpError(409, 'not_owner', '最后一只噜噜不能送出去')
  return row
}

function potionOf(db: Db, userId: string, id: string): PotionRow {
  const row = db.raw.prepare('SELECT * FROM potions WHERE id = ? AND holder_id = ?').get(id, userId) as unknown as PotionRow | undefined
  if (!row) throw new HttpError(404, 'not_owner', '这瓶不是你的')
  if (row.status !== 'unused') throw new HttpError(409, 'frozen', '这瓶已经喝过或正在用了')
  return row
}

export function activePet(db: Db, userId: string): string | null {
  const row = db.raw.prepare('SELECT active_pet_id FROM agents WHERE user_id = ?').get(userId) as { active_pet_id: string | null } | undefined
  return row?.active_pet_id ?? null
}

function asset(db: Db, userId: string, kind: 'pet' | 'potion', id: string): PetRow | PotionRow {
  return kind === 'pet' ? petOf(db, userId, id) : potionOf(db, userId, id)
}

function notActive(db: Db, userId: string, kind: 'pet' | 'potion', id: string, copy: string): void {
  if (kind === 'pet' && activePet(db, userId) === id) throw new HttpError(409, 'active_pet', copy)
}

/** Name and picture for a trade row without an ownership check; missing rows say so. */
function assetBrief(db: Db, kind: string, id: string): { kind: 'pet' | 'potion'; name: string; portrait: string | null } {
  if (kind === 'pet') {
    const pet = db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(id) as unknown as PetRow | undefined
    const view = pet ? viewPet(db, pet) : null
    return { kind: 'pet', name: pet?.name ?? '东西不在了', portrait: (view?.portrait as string | null) ?? null }
  }
  const potion = db.raw.prepare('SELECT * FROM potions WHERE id = ?').get(id) as unknown as PotionRow | undefined
  const item = potion ? itemById(db, potion.transform_id) : undefined
  return { kind: 'potion', name: item ? viewItem(db, item).manifest.name : '东西不在了', portrait: item ? viewItem(db, item).portrait : null }
}

export function giftAsset(ctx: MintContext, userId: string, kind: 'pet' | 'potion', id: string, toKey: unknown): Record<string, unknown> {
  if (typeof toKey !== 'string' || toKey.trim() === '') throw new HttpError(400, 'invalid_input', '写清送给谁')
  const target = userByKey(ctx.db, String(toKey))
  if (target.id === userId) throw new HttpError(409, 'conflict', '送给自己了')
  asset(ctx.db, userId, kind, id)
  notActive(ctx.db, userId, kind, id, '正在用的形象，先换一只再送')
  return ctx.tx(() => {
    if (kind === 'pet') ctx.db.raw.prepare("UPDATE pets SET owner_id = ?, via = 'gift', source = 'gift', paid_by = ? WHERE id = ?").run(target.id, userId, id)
    else ctx.db.raw.prepare("UPDATE potions SET holder_id = ?, via = 'gift', source = 'gift', paid_by = ? WHERE id = ?").run(target.id, userId, id)
    if (kind === 'pet') ctx.db.raw.prepare('UPDATE agents SET active_pet_id = NULL WHERE user_id = ? AND active_pet_id = ?').run(userId, id)
    const name = kind === 'pet'
      ? (ctx.db.raw.prepare('SELECT name FROM pets WHERE id = ?').get(id) as { name: string }).name
      : (itemById(ctx.db, (ctx.db.raw.prepare('SELECT transform_id FROM potions WHERE id = ?').get(id) as { transform_id: string }).transform_id)?.manifest ? viewItem(ctx.db, itemById(ctx.db, (ctx.db.raw.prepare('SELECT transform_id FROM potions WHERE id = ?').get(id) as { transform_id: string }).transform_id)!).manifest.name : '药水')
    notify(ctx.db, target.id, '收到一份礼物', `有人送了你「${name}」，去看背包。`, kind === 'pet' ? { type: 'pet', petId: id } : { type: 'potions' })
    return { ok: true }
  })
}

export function resaleList(db: Db, viewer: string) {
  const rows = db.raw
    .prepare("SELECT * FROM resale_listings WHERE status = 'open' ORDER BY created_at DESC LIMIT 60")
    .all() as unknown as Record<string, unknown>[]
  return rows.flatMap((row) => {
    const pet = row.kind === 'pet' ? db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(String(row.asset_id)) as unknown as PetRow | undefined : undefined
    const potion = row.kind === 'potion' ? db.raw.prepare('SELECT * FROM potions WHERE id = ?').get(String(row.asset_id)) as unknown as PotionRow | undefined : undefined
    const mine = row.seller_id === viewer
    if (pet) return [{ id: row.id, kind: 'pet', price: row.price, mine, seller: db.user(String(row.seller_id))?.display_name ?? '', asset: viewPet(db, pet) }]
    if (potion) return [{ id: row.id, kind: 'potion', price: row.price, mine, seller: db.user(String(row.seller_id))?.display_name ?? '', asset: viewPotion(db, potion) }]
    return []
  })
}

export function sellAsset(ctx: MintContext, userId: string, kind: 'pet' | 'potion', id: string, price: unknown): { id: string } {
  if (!Number.isInteger(price) || (price as number) < 1 || (price as number) > 10_000) throw new HttpError(400, 'invalid_input', '价格是 1–10000 的整数')
  asset(ctx.db, userId, kind, id)
  notActive(ctx.db, userId, kind, id, '正在用的形象，先换一只再卖')
  const open = ctx.db.raw.prepare("SELECT 1 FROM resale_listings WHERE asset_id = ? AND status = 'open'").get(id)
  if (open) throw new HttpError(409, 'conflict', '这件已经在卖了')
  const listingId = randomUUID()
  ctx.db.raw.prepare("INSERT INTO resale_listings (id, kind, asset_id, seller_id, price, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)")
    .run(listingId, kind, id, userId, price as number, ctx.now())
  return { id: listingId }
}

export function cancelResale(ctx: MintContext, userId: string, listingId: string): { ok: boolean } {
  const row = ctx.db.raw.prepare("SELECT * FROM resale_listings WHERE id = ? AND seller_id = ? AND status = 'open'").get(listingId, userId)
  if (!row) throw new HttpError(404, 'not_found', '没有这个挂单')
  ctx.db.raw.prepare("UPDATE resale_listings SET status = 'cancelled' WHERE id = ?").run(listingId)
  return { ok: true }
}

export function buyResale(ctx: MintContext, buyerId: string, listingId: string): Record<string, unknown> {
  const at = ctx.now()
  return ctx.tx(() => {
    const row = ctx.db.raw.prepare('SELECT * FROM resale_listings WHERE id = ?').get(listingId) as Record<string, unknown> | undefined
    if (!row) throw new HttpError(404, 'not_found', '挂单没了')
    if (row.status === 'sold') throw new HttpError(409, 'conflict', '被别人买走了')
    if (row.status !== 'open') throw new HttpError(409, 'not_listed', '卖家撤单了')
    const kind = row.kind as 'pet' | 'potion'
    const assetId = String(row.asset_id)
    const sellerId = String(row.seller_id)
    if (sellerId === buyerId) throw new HttpError(409, 'conflict', '自己卖给自己')
    const price = Number(row.price)
    const brief = assetBrief(ctx.db, kind, assetId)
    asset(ctx.db, sellerId, kind, assetId)
    notActive(ctx.db, sellerId, kind, assetId, '卖家正在用这只')
    ctx.credits.ensure(userAccount(buyerId), buyerId, 'user')
    ctx.credits.ensure(userAccount(sellerId), sellerId, 'user')
    if (ctx.credits.userBalance(buyerId) < price) throw new HttpError(409, 'insufficient_credits', `点数不够，要 ${price} 点`)
    const changed = ctx.db.raw.prepare("UPDATE resale_listings SET status = 'sold', buyer_id = ?, sold_at = ? WHERE id = ? AND status = 'open'").run(buyerId, at, listingId)
    if (changed.changes === 0) throw new HttpError(409, 'conflict', '被别人买走了')
    if (kind === 'pet') ctx.db.raw.prepare("UPDATE pets SET owner_id = ?, via = 'buy', source = 'buy', paid_by = ? WHERE id = ?").run(buyerId, buyerId, assetId)
    else ctx.db.raw.prepare("UPDATE potions SET holder_id = ?, via = 'buy', source = 'buy', paid_by = ? WHERE id = ?").run(buyerId, buyerId, assetId)
    if (kind === 'pet') ctx.db.raw.prepare('UPDATE agents SET active_pet_id = NULL WHERE user_id = ? AND active_pet_id = ?').run(sellerId, assetId)
    const txId = randomUUID()
    ctx.credits.entry(txId, userAccount(buyerId), -price, 'sale_buy', listingId, at)
    ctx.credits.entry(txId, userAccount(sellerId), price, 'sale_income', listingId, at)
    ctx.credits.assertBalanced(txId)
    notify(ctx.db, sellerId, '卖掉一件', `「${brief.name}」以 ${price} 点卖出去了。`, { type: 'pets' })
    return { ok: true, kind, id: assetId, name: brief.name }
  })
}

export function offerTrade(ctx: MintContext, from: string, input: { giveKind?: unknown; giveId?: unknown; wantKind?: unknown; wantId?: unknown; to?: unknown }): { id: string } {
  const giveKind = input.giveKind === 'potion' ? 'potion' : input.giveKind === 'pet' ? 'pet' : null
  const wantKind = input.wantKind === 'potion' ? 'potion' : input.wantKind === 'pet' ? 'pet' : null
  if (!giveKind || !wantKind) throw new HttpError(400, 'invalid_input', '选清两边的东西')
  if (typeof input.giveId !== 'string' || typeof input.wantId !== 'string') throw new HttpError(400, 'invalid_input', '选清两边的东西')
  const target = userByKey(ctx.db, String(input.to ?? ''))
  if (target.id === from) throw new HttpError(409, 'conflict', '跟自己换')
  asset(ctx.db, from, giveKind, input.giveId)
  notActive(ctx.db, from, giveKind, input.giveId, '正在用的形象，先换一只再交换')
  asset(ctx.db, target.id, wantKind, input.wantId)
  notActive(ctx.db, target.id, wantKind, input.wantId, '对方正在用这只，先让对方换一只')
  if (ctx.db.raw.prepare("SELECT 1 FROM trades WHERE give_id = ? AND status = 'open'").get(input.giveId)) {
    throw new HttpError(409, 'conflict', '这件东西还在一次交换里，先等对方处理或撤掉')
  }
  const id = randomUUID()
  try {
    ctx.db.raw
      .prepare("INSERT INTO trades (id, from_user, to_user, give_kind, give_id, want_kind, want_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)")
      .run(id, from, target.id, giveKind, input.giveId, wantKind, input.wantId, ctx.now())
  } catch (error) {
    // A second offer on the same asset can slip past the read above; the unique
    // open-give index decides, and the loser says the same thing.
    if ((error as NodeJS.ErrnoException).code === 'ERR_SQLITE_ERROR') throw new HttpError(409, 'conflict', '这件东西还在一次交换里，先等对方处理或撤掉')
    throw error
  }
  const giveBrief = assetBrief(ctx.db, giveKind, input.giveId)
  const wantBrief = assetBrief(ctx.db, wantKind, input.wantId)
  const fromName = ctx.db.user(from)?.display_name ?? ''
  notify(ctx.db, target.id, '收到交换请求', `${fromName} 想用「${giveBrief.name}」换你的「${wantBrief.name}」，去“交换”里看看。`, { type: 'transfers' }, 'mint_trade')
  return { id }
}

export function assetsOf(db: Db, username: string) {
  const target = userByKey(db, username)
  const petRows = db.raw.prepare("SELECT * FROM pets WHERE owner_id = ? AND status = 'active'").all(target.id) as unknown as PetRow[]
  const active = activePet(db, target.id)
  const pets = petRows.map((pet) => {
    const reason = pet.id === active ? '正在用的形象，先换一只' : (pet.via as string) === 'default' ? '初始默认猫不能转手' : petRows.length <= 1 ? '最后一只噜噜不能转手' : null
    return { ...viewPet(db, pet), transferable: reason === null, reason, active: pet.id === active }
  })
  const potions = (db.raw.prepare("SELECT * FROM potions WHERE holder_id = ? AND status = 'unused'").all(target.id) as unknown as PotionRow[]).map((potion) => ({ ...viewPotion(db, potion), transferable: true, reason: null }))
  return { user: { username: target.username, displayName: target.display_name }, pets, potions }
}

/** Open trades first, then the recent decided ones; both sides keep their records. */
export function tradesFor(db: Db, userId: string) {
  const open = db.raw
    .prepare("SELECT * FROM trades WHERE (to_user = ? OR from_user = ?) AND status = 'open' ORDER BY created_at DESC")
    .all(userId, userId) as unknown as Record<string, unknown>[]
  const finished = db.raw
    .prepare("SELECT * FROM trades WHERE (to_user = ? OR from_user = ?) AND status <> 'open' ORDER BY decided_at DESC LIMIT 40")
    .all(userId, userId) as unknown as Record<string, unknown>[]
  return [...open, ...finished].map((row) => {
    const other = row.to_user === userId ? String(row.from_user) : String(row.to_user)
    return {
      id: row.id,
      incoming: row.to_user === userId,
      other: db.user(other)?.display_name ?? '',
      otherUsername: db.user(other)?.username ?? '',
      give: assetBrief(db, String(row.give_kind), String(row.give_id)),
      want: assetBrief(db, String(row.want_kind), String(row.want_id)),
      status: row.status,
      decidedAt: row.decided_at === null ? null : new Date(Number(row.decided_at)).toISOString(),
      createdAt: new Date(Number(row.created_at)).toISOString(),
    }
  })
}

export function decideTrade(ctx: MintContext, userId: string, tradeId: string, accept: boolean): Record<string, unknown> {
  // A throw inside ctx.tx rolls the write back, so voiding returns a value and
  // the 409 is raised after the outer commit.
  const outcome = ctx.tx<{ gone: string | null }>(() => {
    const row = ctx.db.raw.prepare("SELECT * FROM trades WHERE id = ? AND status = 'open'").get(tradeId) as Record<string, unknown> | undefined
    if (!row) throw new HttpError(404, 'not_found', '交换没了')
    const at = ctx.now()
    if (row.to_user !== userId) throw new HttpError(403, 'forbidden', '等对方确认')
    const giveName = assetBrief(ctx.db, String(row.give_kind), String(row.give_id)).name
    const wantName = assetBrief(ctx.db, String(row.want_kind), String(row.want_id)).name
    const otherName = ctx.db.user(String(row.to_user === userId ? row.from_user : row.to_user))?.display_name ?? ''
    if (!accept) {
      ctx.db.raw.prepare("UPDATE trades SET status = 'declined', decided_at = ? WHERE id = ?").run(at, tradeId)
      notify(ctx.db, String(row.from_user), '交换没成', `${otherName} 没换，「${giveName}」和「${wantName}」都还在。`, { type: 'transfers' }, 'mint_trade')
      return { gone: null }
    }
    try {
      asset(ctx.db, String(row.from_user), row.give_kind as 'pet' | 'potion', String(row.give_id))
      asset(ctx.db, String(row.to_user), row.want_kind as 'pet' | 'potion', String(row.want_id))
    } catch (error) {
      ctx.db.raw.prepare("UPDATE trades SET status = 'void', decided_at = ? WHERE id = ? AND status = 'open'").run(at, tradeId)
      const why = (error as Error).message
      notify(ctx.db, String(row.from_user), '交换作废', `「${giveName}」换「${wantName}」没换成：${why}`, { type: 'transfers' }, 'mint_trade')
      notify(ctx.db, String(row.to_user), '交换作废', `「${wantName}」换「${giveName}」没换成：${why}`, { type: 'transfers' }, 'mint_trade')
      return { gone: why }
    }
    // Active pets stay in the open trade; the user can switch away and confirm again.
    notActive(ctx.db, String(row.from_user), row.give_kind as 'pet' | 'potion', String(row.give_id), '发起方正在用这只')
    notActive(ctx.db, String(row.to_user), row.want_kind as 'pet' | 'potion', String(row.want_id), '你正在用这只')
    const move = (kind: string, id: string, to: string): void => {
      if (kind === 'pet') ctx.db.raw.prepare("UPDATE pets SET owner_id = ?, via = 'gift', source = 'trade' WHERE id = ?").run(to, id)
      else ctx.db.raw.prepare("UPDATE potions SET holder_id = ?, via = 'gift', source = 'trade' WHERE id = ?").run(to, id)
    }
    move(String(row.give_kind), String(row.give_id), String(row.to_user))
    move(String(row.want_kind), String(row.want_id), String(row.from_user))
    ctx.db.raw.prepare('UPDATE agents SET active_pet_id = NULL WHERE user_id = ? AND active_pet_id = ?').run(String(row.from_user), String(row.give_id))
    ctx.db.raw.prepare('UPDATE agents SET active_pet_id = NULL WHERE user_id = ? AND active_pet_id = ?').run(String(row.to_user), String(row.want_id))
    ctx.db.raw.prepare("UPDATE trades SET status = 'accepted', decided_at = ? WHERE id = ?").run(at, tradeId)
    notify(ctx.db, String(row.from_user), '交换成了', `对方确认了，你用「${giveName}」换到了「${wantName}」。`, { type: 'transfers' }, 'mint_trade')
    notify(ctx.db, String(row.to_user), '交换成了', `你确认了，用「${wantName}」换到了「${giveName}」。`, { type: 'transfers' }, 'mint_trade')
    return { gone: null }
  })
  if (outcome.gone !== null) throw new HttpError(409, 'conflict', `东西不在了，交换作废：${outcome.gone}`)
  return { ok: true }
}

export function cancelTrade(ctx: MintContext, userId: string, tradeId: string): { ok: boolean } {
  const changed = ctx.db.raw.prepare("UPDATE trades SET status = 'cancelled', decided_at = ? WHERE id = ? AND from_user = ? AND status = 'open'").run(ctx.now(), tradeId, userId)
  if (changed.changes === 0) throw new HttpError(404, 'not_found', '没有这个交换')
  const row = ctx.db.raw.prepare('SELECT * FROM trades WHERE id = ?').get(tradeId) as Record<string, unknown>
  const giveName = assetBrief(ctx.db, String(row.give_kind), String(row.give_id)).name
  const wantName = assetBrief(ctx.db, String(row.want_kind), String(row.want_id)).name
  notify(ctx.db, String(row.to_user), '交换被撤回', `对方撤回了「${giveName}」换「${wantName}」的请求。`, { type: 'transfers' }, 'mint_trade')
  return { ok: true }
}
