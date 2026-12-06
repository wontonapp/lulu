import { randomUUID } from 'node:crypto'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { insertItem } from '../src/mint/items.js'
import { resaleList, sellAsset, giftAsset, offerTrade, decideTrade } from '../src/mint/blind.js'
import { freezeItem } from '../src/mint/shop.js'
import { startDrink } from '../src/mint/start-generation.js'
import { admin, cleanup, fakeAgent, grant, harness, pipelineDouble, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

function at(): number {
  return Date.now()
}

/** A listed potion and a listed pet, both bob's. */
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
  const adminId = built.db.userByUsername('admin')!.id
  await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: bob } })
  await grant(built, adminCookie, aliceId, 200)
  const item = insertItem(built.db, {
    id: 'ZING-T-910001',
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
  const petId = randomUUID()
  built.db.raw
    .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, '雾', 'gift', 'active', ?)")
    .run(petId, bobId, item.id, at())
  // A second pet so the first is transferable (the last one cannot leave).
  built.db.raw
    .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, '备用', 'gift', 'active', ?)")
    .run(randomUUID(), bobId, item.id, at())
  const potionId = randomUUID()
  built.db.raw
    .prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, created_at) VALUES (?, ?, ?, 'gift', 'unused', ?)")
    .run(potionId, item.id, bobId, at())
  const carolPotion = randomUUID()
  built.db.raw
    .prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, created_at) VALUES (?, ?, ?, 'gift', 'unused', ?)")
    .run(carolPotion, item.id, carolId, at())
  const potionListing = sellAsset(built.mint, bobId, 'potion', potionId, 5).id
  const petListing = sellAsset(built.mint, bobId, 'pet', petId, 5).id
  const statusOf = (id: string): string => {
    // The listing always exists here; the row shape is the table's six columns.
    const row = built.db.raw.prepare('SELECT status FROM resale_listings WHERE id = ?').get(id) as { status: string }
    return row.status
  }
  return { built, double, alice, bob, carol, aliceId, bobId, carolId, adminId, item, petId, potionId, carolPotion, potionListing, petListing, statusOf }
}

describe('an open resale listing follows its asset', () => {
  it('cancels the listing when the potion is gifted, and the new holder can list again', async () => {
    const w = await world()
    expect(() => giftAsset(w.built.mint, w.bobId, 'potion', w.potionId, 'carol', false)).not.toThrow()

    expect(w.statusOf(w.potionListing)).toBe('cancelled')
    const listed = resaleList(w.built.db, w.carolId).map((row) => row.id)
    expect(listed).toContain(w.petListing)
    expect(listed).not.toContain(w.potionListing)
    expect(() => sellAsset(w.built.mint, w.carolId, 'potion', w.potionId, 7)).not.toThrow()

    const buyer = await w.built.app.inject({ method: 'POST', url: `/api/mint/resale/${w.potionListing}/buy`, headers: { cookie: w.alice } })
    expect(buyer.statusCode).toBe(409)
  })

  it('cancels the listing when the potion is drunk', async () => {
    const w = await world()
    await startDrink(w.built.mint, w.bobId, w.potionId, w.petId)
    expect(w.double.drinkCalls).toBe(1)
    expect(w.statusOf(w.potionListing)).toBe('cancelled')
  })

  it('cancels the potion listing when it moves in an accepted trade', async () => {
    const w = await world()
    const want = sellAsset(w.built.mint, w.carolId, 'potion', w.carolPotion, 5).id
    const trade = offerTrade(w.built.mint, w.bobId, { giveKind: 'potion', giveId: w.potionId, wantKind: 'potion', wantId: w.carolPotion, to: 'carol' })
    expect(() => decideTrade(w.built.mint, w.carolId, trade.id, true)).not.toThrow()
    expect(w.statusOf(w.potionListing)).toBe('cancelled')
    expect(w.statusOf(want)).toBe('cancelled')
  })

  it('cancels the pet listing when the pet is deleted from the agent', async () => {
    const w = await world()
    const deleted = await w.built.app.inject({ method: 'DELETE', url: `/api/agent/pets/${w.petId}`, headers: { cookie: w.bob } })
    expect(deleted.statusCode, deleted.body).toBe(200)
    expect(w.statusOf(w.petListing)).toBe('cancelled')
  })

  it('cancels the listing when the pet is gifted', async () => {
    const w = await world()
    expect(() => giftAsset(w.built.mint, w.bobId, 'pet', w.petId, 'carol', false)).not.toThrow()
    expect(w.statusOf(w.petListing)).toBe('cancelled')
  })

  it('lets the buyer relist at once after buying', async () => {
    const w = await world()
    const bought = await w.built.app.inject({ method: 'POST', url: `/api/mint/resale/${w.potionListing}/buy`, headers: { cookie: w.alice } })
    expect(bought.statusCode, bought.body).toBe(200)
    expect(() => sellAsset(w.built.mint, w.aliceId, 'potion', w.potionId, 9)).not.toThrow()
  })

  it('cancels the listing when the pet moves in an accepted trade', async () => {
    const w = await world()
    const trade = offerTrade(w.built.mint, w.bobId, { giveKind: 'pet', giveId: w.petId, wantKind: 'potion', wantId: w.carolPotion, to: 'carol' })
    expect(() => decideTrade(w.built.mint, w.carolId, trade.id, true)).not.toThrow()
    expect(w.statusOf(w.petListing)).toBe('cancelled')
    expect(resaleList(w.built.db, w.carolId).map((row) => row.id)).not.toContain(w.petListing)
  })

  it('cancels the listing when the transform is frozen and its potions are revoked', async () => {
    const w = await world()
    freezeItem(w.built.mint, w.adminId, w.item.id)
    expect(w.statusOf(w.potionListing)).toBe('cancelled')
    expect(w.statusOf(w.petListing)).toBe('cancelled')
  })
})
