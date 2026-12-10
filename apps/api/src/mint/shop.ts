import { randomUUID } from 'node:crypto'

import type { Db, UserRow } from '../db.js'
import { HttpError } from '../tasks.js'
import { transferFee } from './constants.js'
import { Tax } from './tax.js'
import type { MintContext } from './context.js'
import { itemById, parseManifest, remaining, viewItem, type ItemView } from './items.js'
import { userAccount } from './credits.js'
import type { ItemRow, PetRow, PotionRow } from './types.js'

function registeredUser(db: Db, key: string): UserRow {
  const row = (db.user(key) ?? db.userByUsername(key)) as UserRow | undefined
  if (!row) throw new HttpError(404, 'not_found', '对方用户不存在')
  return row
}

function ownedItem(db: Db, userId: string, id: string): ItemRow {
  const item = itemById(db, id)
  if (!item) throw new HttpError(404, 'not_found', '作品不存在')
  if (item.operator_id !== userId) throw new HttpError(403, 'not_operator', '只有作品主人能改')
  return item
}

function activeItem(db: Db, id: string): ItemRow {
  const item = itemById(db, id)
  if (!item) throw new HttpError(404, 'not_found', '作品不存在')
  if (item.status === 'frozen') throw new HttpError(409, 'frozen', '这件作品被冻结了')
  return item
}

export function shop(db: Db, kind?: string): ItemView[] {
  const rows = kind === 'character' || kind === 'transform'
    ? (db.raw.prepare("SELECT * FROM item_definitions WHERE listed = 1 AND status = 'active' AND creator_id != 'platform' AND kind = ? ORDER BY created_at DESC").all(kind) as unknown as ItemRow[])
    : (db.raw.prepare("SELECT * FROM item_definitions WHERE listed = 1 AND status = 'active' AND creator_id != 'platform' ORDER BY created_at DESC").all() as unknown as ItemRow[])
  return rows.filter((row) => (remaining(row) ?? 0) > 0).map((row) => viewItem(db, row))
}

export function getItem(db: Db, id: string): ItemView {
  const item = itemById(db, id)
  if (!item) throw new HttpError(404, 'not_found', '作品不存在')
  return viewItem(db, item)
}

/** `authorPrice` is the seller's own share, zero allowed; buyers pay it plus the current tax. */
export function listItem(ctx: MintContext, userId: string, id: string, authorPrice: unknown): ItemView {
  const item = ownedItem(ctx.db, userId, id)
  if (item.status === 'frozen') throw new HttpError(409, 'frozen', '冻结的作品不能上架')
  if (remaining(item) === 0) throw new HttpError(409, 'sold_out', '卖完了')
  if (!Number.isInteger(authorPrice) || (authorPrice as number) < 0) throw new HttpError(400, 'invalid_input', '作者那部分要是 0 或正整数点')
  const value = authorPrice as number
  const price = value + new Tax(ctx.db).fee(item)
  const at = ctx.now()
  return ctx.tx(() => {
    ctx.db.raw.prepare('UPDATE item_definitions SET author_price = ?, price = ?, listed = 1, version = version + 1 WHERE id = ?').run(value, price, id)
    ctx.ledger.append(at, { definitionId: id, type: 'list', to: userId, credits: value })
    return viewItem(ctx.db, itemById(ctx.db, id)!)
  })
}

export function delistItem(ctx: MintContext, userId: string, id: string): ItemView {
  const item = ownedItem(ctx.db, userId, id)
  if (item.listed !== 1) throw new HttpError(409, 'not_listed', '本来就没上架')
  const at = ctx.now()
  return ctx.tx(() => {
    ctx.db.raw.prepare('UPDATE item_definitions SET listed = 0, version = version + 1 WHERE id = ?').run(id)
    ctx.ledger.append(at, { definitionId: id, type: 'delist', to: userId })
    return viewItem(ctx.db, itemById(ctx.db, id)!)
  })
}

export interface BuyResult {
  item: ItemView
  pet?: PetRow
  potion?: PotionRow
}

export function buyItem(ctx: MintContext, buyerId: string, id: string, recipientKey: unknown, expectedPrice: unknown): BuyResult {
  const at = ctx.now()
  const recipient = typeof recipientKey === 'string' && recipientKey !== '' ? registeredUser(ctx.db, recipientKey) : ctx.db.user(buyerId)!
  if (!recipient) throw new HttpError(401, 'unauthorized', '登录后才能买')

  return ctx.tx(() => {
    const item = activeItem(ctx.db, id)
    if (item.listed !== 1) throw new HttpError(409, 'not_listed', '没在商店里')
    if (item.creator_id === 'platform') throw new HttpError(409, 'gacha_only', '官方作品只能在扭蛋机开到')
    if (remaining(item) === 0) throw new HttpError(409, 'sold_out', '卖完了')
    const tax = new Tax(ctx.db)
    const price = tax.total(item)
    if (price === null) throw new HttpError(409, 'not_listed', '作者还没定价')
    if (Number.isInteger(expectedPrice) && expectedPrice !== price) {
      throw new HttpError(409, 'price_changed', '价格刚变了，确认真实价格再买', { price })
    }
    const fee = tax.booked(item)
    const share = price - fee
    ctx.credits.ensure(userAccount(buyerId), buyerId, 'user')
    ctx.credits.ensure(userAccount(item.operator_id), item.operator_id, 'user')
    if (ctx.credits.userBalance(buyerId) < price) throw new HttpError(409, 'insufficient_credits', `额度不够，要 ${price} 点`)

    const changed = ctx.db.raw
      .prepare(
        'UPDATE item_definitions SET issued = issued + 1, version = version + 1 WHERE id = ? AND version = ? AND (edition_size IS NULL OR issued < edition_size) AND listed = 1',
      )
      .run(id, item.version)
    if (changed.changes === 0) {
      const now = itemById(ctx.db, id)!
      if (remaining(now) === 0) throw new HttpError(409, 'sold_out', '最后一份被别人抢走了')
      throw new HttpError(409, 'conflict', '这件作品刚被人改过，重试一次')
    }

    ctx.credits.ensure(userAccount(item.operator_id), item.operator_id, 'user')
    const txId = randomUUID()
    ctx.credits.entry(txId, userAccount(buyerId), -price, 'sale_buy', id, at)
    ctx.credits.entry(txId, 'burn', fee, 'platform_fee', id, at)
    ctx.credits.entry(txId, userAccount(item.operator_id), share, 'sale_income', id, at)
    ctx.credits.assertBalanced(txId)

    const via = recipient.id === buyerId ? 'buy' : 'gift'
    const name = parseManifest(item).name
    let pet: PetRow | undefined
    let potion: PotionRow | undefined
    if (item.kind === 'character') {
      const petId = randomUUID()
      ctx.db.raw
        .prepare('INSERT INTO pets (id, owner_id, character_id, name, via, paid_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(petId, recipient.id, id, name, via, buyerId, 'active', at)
      pet = ctx.db.raw.prepare('SELECT * FROM pets WHERE id = ?').get(petId) as unknown as PetRow
    } else {
      const potionId = randomUUID()
      ctx.db.raw
        .prepare('INSERT INTO potions (id, transform_id, holder_id, via, paid_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(potionId, id, recipient.id, via, buyerId, 'unused', at)
      potion = ctx.db.raw.prepare('SELECT * FROM potions WHERE id = ?').get(potionId) as unknown as PotionRow
    }
    ctx.ledger.append(at, { definitionId: id, type: 'sale', from: item.operator_id, to: recipient.id, credits: price, platformFee: fee })
    return { item: viewItem(ctx.db, itemById(ctx.db, id)!), ...(pet ? { pet } : {}), ...(potion ? { potion } : {}) }
  })
}

export interface TransferInput {
  to?: unknown
  mode?: unknown
  price?: unknown
}

export function transferOperator(ctx: MintContext, operatorId: string, id: string, input: TransferInput): { item: ItemView; fee: number } {
  const item = ownedItem(ctx.db, operatorId, id)
  if (item.status === 'frozen') throw new HttpError(409, 'frozen', '冻结的作品不能转')
  if (typeof input.to !== 'string') throw new HttpError(400, 'invalid_input', '写清转给谁')
  const target = registeredUser(ctx.db, input.to)
  if (target.id === operatorId) throw new HttpError(409, 'conflict', '已经是作品主人')
  const mode = input.mode === 'gift' ? 'gift' : input.mode === 'sale' ? 'sale' : null
  if (!mode) throw new HttpError(400, 'invalid_input', 'mode 只能是 sale 或 gift')
  let price = 0
  let fee: number
  if (mode === 'sale') {
    if (!Number.isInteger(input.price) || (input.price as number) < 1) throw new HttpError(400, 'invalid_input', '卖作品要有整数价格')
    price = input.price as number
    fee = transferFee(price)
  } else {
    fee = transferFee(0)
  }

  const at = ctx.now()
  return ctx.tx(() => {
    if (ctx.credits.userBalance(target.id) < price + fee) {
      throw new HttpError(409, 'insufficient_credits', `对方点数不够，要 ${price + fee} 点`)
    }
    if (mode === 'gift' && ctx.credits.userBalance(operatorId) < fee) {
      throw new HttpError(409, 'insufficient_credits', `白送作品要付 ${fee} 点手续费`)
    }
    const changed = ctx.db.raw
      .prepare("UPDATE item_definitions SET operator_id = ?, operator_since = ?, version = version + 1 WHERE id = ? AND version = ? AND status = 'active'")
      .run(target.id, at, id, item.version)
    if (changed.changes === 0) throw new HttpError(409, 'conflict', '作品刚被别人改过，重试一次')

    ctx.credits.ensure(userAccount(target.id), target.id, 'user')
    ctx.credits.ensure(userAccount(operatorId), operatorId, 'user')
    const txId = randomUUID()
    if (mode === 'sale') {
      ctx.credits.entry(txId, userAccount(target.id), -price, 'operator_buy', id, at)
      ctx.credits.entry(txId, userAccount(operatorId), price, 'operator_sell', id, at)
    }
    const payer = mode === 'sale' ? target.id : operatorId
    ctx.credits.entry(txId, userAccount(payer), -fee, 'platform_fee', id, at)
    ctx.credits.entry(txId, 'burn', fee, 'platform_fee', id, at)
    ctx.credits.assertBalanced(txId)
    ctx.ledger.append(at, { definitionId: id, type: 'operator_transfer', from: operatorId, to: target.id, credits: price, platformFee: fee })
    return { item: viewItem(ctx.db, itemById(ctx.db, id)!), fee }
  })
}

export interface FreezeResult {
  item: ItemView
  petsRevoked: number
  potionsRevoked: number
}

export function freezeItem(ctx: MintContext, actorId: string, id: string): FreezeResult {
  const item = itemById(ctx.db, id)
  if (!item) throw new HttpError(404, 'not_found', '作品不存在')
  if (item.status === 'frozen') throw new HttpError(409, 'frozen', '已经冻结了')
  const at = ctx.now()
  return ctx.tx(() => {
    ctx.db.raw.prepare("UPDATE item_definitions SET status = 'frozen', listed = 0, version = version + 1 WHERE id = ?").run(id)
    const pets = ctx.db.raw
      .prepare("SELECT id FROM pets WHERE character_id = ? AND status = 'active'")
      .all(id) as unknown as { id: string }[]
    for (const pet of pets) {
      ctx.db.raw.prepare("UPDATE pets SET status = 'revoked' WHERE id = ?").run(pet.id)
      ctx.ledger.append(at, { definitionId: id, petId: pet.id, type: 'revoke', to: actorId })
    }
    const potions = ctx.db.raw
      .prepare("SELECT id FROM potions WHERE transform_id = ? AND status = 'unused'")
      .all(id) as unknown as { id: string }[]
    for (const potion of potions) {
      ctx.db.raw.prepare("UPDATE potions SET status = 'revoked' WHERE id = ?").run(potion.id)
      ctx.ledger.append(at, { definitionId: id, potionId: potion.id, type: 'revoke', to: actorId })
    }
    // Running drinks cannot settle on a frozen transform: hand them back after
    // the revoke pass, so they do not get revoked with the shelf.
    const running = ctx.db.raw
      .prepare("SELECT id, holder_id FROM potions WHERE transform_id = ? AND status = 'generating'")
      .all(id) as unknown as { id: string; holder_id: string }[]
    for (const potion of running) {
      ctx.db.raw.prepare("UPDATE potions SET status = 'unused', used_on_pet = NULL, used_at = NULL WHERE id = ? AND status = 'generating'").run(potion.id)
      ctx.db.addNotification({ id: randomUUID(), userId: potion.holder_id, kind: 'potion_failed', target: { type: 'potions' }, title: '变身没喝成', body: '变身被冻住了，药水还在背包里。' })
    }
    // Drunk clips of this transform come off, the pets themselves stay.
    ctx.db.raw.prepare('DELETE FROM pet_transforms WHERE transform_id = ?').run(id)
    ctx.db.raw.prepare("UPDATE clip_reuse SET status = 'revoked' WHERE transform_id = ? OR character_id = ?").run(id, id)
    ctx.ledger.append(at, { definitionId: id, type: 'freeze', to: actorId })
    return { item: viewItem(ctx.db, itemById(ctx.db, id)!), petsRevoked: pets.length, potionsRevoked: potions.length }
  })
}

export function unfreezeItem(ctx: MintContext, id: string): ItemView {
  const item = itemById(ctx.db, id)
  if (!item) throw new HttpError(404, 'not_found', '作品不存在')
  if (item.status === 'active') throw new HttpError(409, 'conflict', '没在冻结')
  ctx.db.raw.prepare("UPDATE item_definitions SET status = 'active', version = version + 1 WHERE id = ?").run(id)
  return viewItem(ctx.db, itemById(ctx.db, id)!)
}
