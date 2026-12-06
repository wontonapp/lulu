import { randomUUID } from 'node:crypto'

import { afterEach, describe, expect, it } from 'vitest'

import { admin, balance, call, cleanup, errorCode, grant, harness, user, userIdOf } from './mint-helpers.js'

afterEach(cleanup)

async function setup(): Promise<{
  built: Awaited<ReturnType<typeof harness>>
  adminCookie: string
  alice: string
  aliceId: string
  bob: string
  bobId: string
}> {
  const built = await harness()
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  await grant(built, adminCookie, bobId, 100)
  await call(built, 'GET', '/api/mint/starter', bob)
  return { built, adminCookie, alice, aliceId, bob, bobId }
}

/** Inserts a listed item with an explicit author share and computed total. */
function design(
  built: Awaited<ReturnType<typeof harness>>,
  kind: 'character' | 'transform',
  options: { author: number; taxDurations?: number[]; durationSec?: number; official?: boolean; price?: number } = { author: 0 },
): string {
  const id = `${kind === 'character' ? 'ZING-C' : 'ZING-T'}-9${Math.floor(Math.random() * 90 + 10)}`
  const actions = kind === 'transform' ? [{ name: 'jump', durationSec: options.durationSec ?? 3 }] : []
  const manifest = JSON.stringify({ name: id, description: '', attributes: {}, actions, aiGenerated: true, ...(options.taxDurations ? { taxDurations: options.taxDurations } : {}) })
  const owner = built.db.userByUsername('alice')!.id
  built.db.raw
    .prepare(
      `INSERT INTO item_definitions
        (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, clips, price, author_price, listed, status, version, created_at)
       VALUES (?, ?, ?, ?, ?, 10, 0, 'h', ?, '[]', ?, ?, 1, 'active', 0, ?)`,
    )
    .run(id, kind, options.official ? 'platform' : owner, options.official ? 'platform' : owner, Date.now(), manifest, options.price ?? options.author, options.official ? null : options.author, Date.now())
  return id
}

async function setTax(built: Awaited<ReturnType<typeof harness>>, adminCookie: string, kind: 'character' | 'transform', slot: number, amount: number): Promise<void> {
  const response = await call(built, 'POST', '/api/admin/mint/taxes', adminCookie, { kind, slot, amount })
  expect(response.statusCode, response.body).toBe(200)
}

describe('compute tax', () => {
  it('lets an author list at zero and charges the buyer only the tax', async () => {
    const { built, adminCookie, aliceId, bob, bobId, alice } = await setup()
    await setTax(built, adminCookie, 'transform', 4, 2)
    const id = design(built, 'transform', { author: 0, durationSec: 3 })
    const list = await call(built, 'POST', `/api/mint/items/${id}/list`, alice, { authorPrice: 0 })
    expect(list.statusCode, list.body).toBe(200)
    expect((list.json().item as { price: number }).price).toBe(2)

    const bought = await call(built, 'POST', `/api/mint/items/${id}/buy`, bob, { expectedPrice: 2 })
    expect(bought.statusCode, bought.body).toBe(201)
    expect(await balance(built, bobId)).toBe(98)
    expect(await balance(built, aliceId)).toBe(0)
    const burn = built.db.raw.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM credit_entries WHERE account_id = 'burn'").get() as { n: number }
    expect(burn.n).toBe(2)
  })

  it('splits a sale into tax and the author share', async () => {
    const { built, adminCookie, alice, aliceId, bob, bobId } = await setup()
    await setTax(built, adminCookie, 'transform', 4, 1)
    const id = design(built, 'transform', { author: 5, durationSec: 3 })
    await call(built, 'POST', `/api/mint/items/${id}/list`, alice, { authorPrice: 5 })
    const bought = await call(built, 'POST', `/api/mint/items/${id}/buy`, bob, { expectedPrice: 6 })
    expect(bought.statusCode, bought.body).toBe(201)
    expect(await balance(built, bobId)).toBe(94)
    expect(await balance(built, aliceId)).toBe(5)
  })

  it('moves the buyer total with the tax and keeps the author share fixed', async () => {
    const { built, adminCookie, alice, bob } = await setup()
    await setTax(built, adminCookie, 'transform', 4, 1)
    const id = design(built, 'transform', { author: 5, durationSec: 3 })
    await call(built, 'POST', `/api/mint/items/${id}/list`, alice, { authorPrice: 5 })

    await setTax(built, adminCookie, 'transform', 4, 4)
    const view = (await call(built, 'GET', `/api/mint/items/${id}`, bob)).json().item as { price: number; authorPrice: number; platformFee: number }
    expect(view).toMatchObject({ price: 9, authorPrice: 5, platformFee: 4 })

    const stale = await call(built, 'POST', `/api/mint/items/${id}/buy`, bob, { expectedPrice: 6 })
    expect(stale.statusCode).toBe(409)
    expect(errorCode(stale)).toBe('price_changed')
    expect(stale.json()).toMatchObject({ error: { price: 9 } })

    const bought = await call(built, 'POST', `/api/mint/items/${id}/buy`, bob, { expectedPrice: 9 })
    expect(bought.statusCode, bought.body).toBe(201)
  })

  it('charges characters per default clip', async () => {
    const { built, adminCookie, alice } = await setup()
    await setTax(built, adminCookie, 'character', 4, 1)
    await setTax(built, adminCookie, 'character', 8, 3)
    const short = design(built, 'character', { author: 0, taxDurations: [4, 4, 3] })
    const long = design(built, 'character', { author: 0, taxDurations: [4, 4, 8] })
    expect(((await call(built, 'GET', `/api/mint/items/${short}`, alice)).json().item as { platformFee: number }).platformFee).toBe(3)
    expect(((await call(built, 'GET', `/api/mint/items/${long}`, alice)).json().item as { platformFee: number }).platformFee).toBe(5)
  })

  it('keeps official totals fixed when the tax changes', async () => {
    const { built, adminCookie, alice, bob } = await setup()
    const character = design(built, 'character', { author: 0, official: true, price: 20, taxDurations: [4, 4, 4] })
    await setTax(built, adminCookie, 'character', 4, 6)
    const view = (await call(built, 'GET', `/api/mint/items/${character}`, alice)).json().item as { price: number; platformFee: number }
    expect(view.price).toBe(20)
    expect(view.platformFee).toBe(18)
    const bought = await call(built, 'POST', `/api/mint/items/${character}/buy`, bob, { expectedPrice: 20 })
    // Official roles leave the direct shop; the visible total still has to ignore tax moves.
    expect(errorCode(bought)).toBe('gacha_only')
    const platform = built.db.raw.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM credit_entries WHERE account_id = 'user:platform'").get() as { n: number }
    expect(platform.n).toBe(0)
    const burn = built.db.raw.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM credit_entries WHERE account_id = 'burn'").get() as { n: number }
    expect(burn.n).toBe(0)
  })

  it('records every change and honours a per-item override', async () => {
    const { built, adminCookie, alice } = await setup()
    await setTax(built, adminCookie, 'transform', 4, 2)
    const id = design(built, 'transform', { author: 0, durationSec: 3 })
    const tax = (await call(built, 'GET', '/api/admin/mint/taxes', adminCookie)).json() as { changes: { slot: number; newAmount: number }[] }
    expect(tax.changes[0]).toMatchObject({ slot: 4, newAmount: 2 })

    const override = await call(built, 'POST', `/api/admin/mint/items/${id}/tax`, adminCookie, { amount: 1 })
    expect(override.statusCode).toBe(200)
    expect(((await call(built, 'GET', `/api/mint/items/${id}`, alice)).json().item as { platformFee: number }).platformFee).toBe(1)
    await call(built, 'POST', `/api/admin/mint/items/${id}/tax`, adminCookie, { amount: null })
    expect(((await call(built, 'GET', `/api/mint/items/${id}`, alice)).json().item as { platformFee: number }).platformFee).toBe(2)
  })

  it('saves the whole table in one call and records each row', async () => {
    const { built, adminCookie } = await setup()
    const saved = await call(built, 'POST', '/api/admin/mint/taxes/bulk', adminCookie, {
      changes: [{ kind: 'character', slot: 6, amount: 2 }, { kind: 'character', slot: 8, amount: 3 }],
    })
    expect(saved.statusCode, saved.body).toBe(200)
    const rates = (saved.json() as { rates: { kind: string; slot: number; amount: number }[] }).rates
    expect(rates.filter((rate) => rate.kind === 'character')).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 6, amount: 2 }),
      expect.objectContaining({ slot: 8, amount: 3 }),
    ]))
    const history = (saved.json() as { changes: { slot: number; newAmount: number }[] }).changes
    expect(history.slice(0, 2)).toEqual(expect.arrayContaining([expect.objectContaining({ slot: 6, newAmount: 2 }), expect.objectContaining({ slot: 8, newAmount: 3 })]))
    const empty = await call(built, 'POST', '/api/admin/mint/taxes/bulk', adminCookie, { changes: [] })
    expect(empty.statusCode).toBe(400)
  })
})
