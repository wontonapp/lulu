import { randomUUID } from 'node:crypto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { decideTrade, giftAsset, offerTrade, sellAsset, buyResale } from '../src/mint/blind.js'
import { insertItem } from '../src/mint/items.js'
import { startDrink } from '../src/mint/start-generation.js'
import { admin, cleanup, fakeAgent, grant, harness, pipelineDouble, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

function at(): number {
  return Date.now()
}

/** bob's pet (plus a spare), alice's and carol's potions, carol's pet to drink on. */
async function world() {
  const double = pipelineDouble()
  const built = await harness({ agent: fakeAgent(), pipeline: double.pipeline })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const carol = await user(built, adminCookie, 'carol')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  const carolId = await userIdOf(built, 'carol')
  await grant(built, adminCookie, aliceId, 200)
  const item = insertItem(built.db, {
    id: 'ZING-T-920001',
    kind: 'transform',
    creatorId: bobId,
    manifest: { name: '雾', actions: [{ name: 'a', durationSec: 3, motion: 'm' }] } as never,
    contentHash: 'h',
    embedding: null,
    clips: [],
    showcasePet: null,
    at: at(),
    editionSize: null,
  })
  const pet = (owner: string, name: string): string => {
    const id = randomUUID()
    built.db.raw
      .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, ?, 'gift', 'active', ?)")
      .run(id, owner, item.id, name, at())
    return id
  }
  const potion = (holder: string): string => {
    const id = randomUUID()
    built.db.raw
      .prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, created_at) VALUES (?, ?, ?, 'gift', 'unused', ?)")
      .run(id, item.id, holder, at())
    return id
  }
  const givePet = pet(bobId, '给')
  pet(bobId, '备')
  const wantPotion = potion(carolId)
  const alicePotion = potion(aliceId)
  return { built, alice, bob, carol, aliceId, bobId, carolId, item, givePet, wantPotion, alicePotion, potion, double }
}

function statusOf(built: Awaited<ReturnType<typeof world>>['built'], id: string): string {
  // The trade always exists here; the row shape is the table's.
  const row = built.db.raw.prepare('SELECT status FROM trades WHERE id = ?').get(id) as { status: string }
  return row.status
}

describe('an asset is in at most one open trade', () => {
  it('refuses to offer the same pet twice', async () => {
    const w = await world()
    const first = offerTrade(w.built.mint, w.bobId, { giveKind: 'pet', giveId: w.givePet, wantKind: 'potion', wantId: w.wantPotion, to: 'carol' })
    expect(() => offerTrade(w.built.mint, w.bobId, { giveKind: 'pet', giveId: w.givePet, wantKind: 'potion', wantId: w.alicePotion, to: 'alice' })).toThrow(/交换/)
    expect(statusOf(w.built, first.id)).toBe('open')
  })

  it('voids the open trade when the pet is gifted away', async () => {
    const w = await world()
    const trade = offerTrade(w.built.mint, w.bobId, { giveKind: 'pet', giveId: w.givePet, wantKind: 'potion', wantId: w.wantPotion, to: 'carol' })
    expect(() => giftAsset(w.built.mint, w.bobId, 'pet', w.givePet, 'alice', false)).not.toThrow()
    expect(statusOf(w.built, trade.id)).toBe('void')
  })

  it('voids the trade when the wanted potion is drunk', async () => {
    const w = await world()
    const trade = offerTrade(w.built.mint, w.bobId, { giveKind: 'pet', giveId: w.givePet, wantKind: 'potion', wantId: w.wantPotion, to: 'carol' })
    const carolPet = randomUUID()
    w.built.db.raw
      .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, '喝', 'gift', 'active', ?)")
      .run(carolPet, w.carolId, w.item.id, at())
    await startDrink(w.built.mint, w.carolId, w.wantPotion, carolPet)
    expect(w.double.drinkCalls).toBe(1)
    expect(statusOf(w.built, trade.id)).toBe('void')
  })

  it('voids the trade when the pet is bought from its listing', async () => {
    const w = await world()
    sellAsset(w.built.mint, w.bobId, 'pet', w.givePet, 5)
    const listing = w.built.db.raw.prepare("SELECT id FROM resale_listings WHERE asset_id = ? AND status = 'open'").get(w.givePet) as { id: string }
    const trade = offerTrade(w.built.mint, w.bobId, { giveKind: 'pet', giveId: w.givePet, wantKind: 'potion', wantId: w.wantPotion, to: 'carol' })
    buyResale(w.built.mint, w.aliceId, listing.id)
    expect(statusOf(w.built, trade.id)).toBe('void')
  })
})
