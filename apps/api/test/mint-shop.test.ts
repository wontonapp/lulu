import { afterEach, describe, expect, it } from 'vitest'

import { admin, balance, call, cleanup, errorCode, grant, guest, harness, login, mintItem, pipelineDouble, user, userIdOf } from './mint-helpers.js'

afterEach(cleanup)

async function setup(): Promise<{
  built: Awaited<ReturnType<typeof harness>>
  adminCookie: string
  seller: string
  sellerId: string
  bob: string
  bobId: string
  carol: string
}> {
  const built = await harness({ pipeline: pipelineDouble().pipeline })
  const adminCookie = await admin(built)
  const seller = await user(built, adminCookie, 'seller')
  const bob = await user(built, adminCookie, 'bob')
  await user(built, adminCookie, 'carol')
  const carol = await login(built, 'carol')
  const sellerId = await userIdOf(built, 'seller')
  const bobId = await userIdOf(built, 'bob')
  await grant(built, adminCookie, sellerId, 100)
  await grant(built, adminCookie, bobId, 100)
  return { built, adminCookie, seller, sellerId, bob, bobId, carol }
}

describe('shop', () => {
  it('lets the author list at zero and charges the buyer the tax', async () => {
    const { built, seller } = await setup()
    const { itemId } = await mintItem(built, seller, 'character')
    const free = await call(built, 'POST', `/api/mint/items/${itemId}/list`, seller, { authorPrice: 0 })
    expect(free.statusCode, free.body).toBe(200)
    expect((free.json().item as { price: number }).price).toBe(3)
  })

  it('sells to self and burns the fee, credits the operator', async () => {
    const { built, seller, sellerId, bob, bobId } = await setup()
    const { itemId } = await mintItem(built, seller, 'character', { authorPrice: 5 })
    const operatorBefore = await balance(built, sellerId)
    const buyerBefore = await balance(built, bobId)
    const burnBefore = built.mint.credits.balance('burn')

    const sold = await call(built, 'POST', `/api/mint/items/${itemId}/buy`, bob)
    expect(sold.statusCode, sold.body).toBe(201)
    expect(sold.json().pet).toMatchObject({ owner_id: bobId, via: 'buy', paid_by: bobId })
    expect(await balance(built, bobId)).toBe(buyerBefore - 8)
    expect(await balance(built, sellerId)).toBe(operatorBefore + 5)
    expect(built.mint.credits.balance('burn')).toBe(burnBefore + 3)
    expect((await call(built, 'GET', '/api/mint/items/' + itemId, bob)).json().item).toMatchObject({ issued: 2, remaining: 8 })
  })

  it('gifts to another registered user', async () => {
    const { built, seller, bob, carol } = await setup()
    const carolId = await userIdOf(built, 'carol')
    const { itemId } = await mintItem(built, seller, 'character', { authorPrice: 3 })
    const gift = await call(built, 'POST', `/api/mint/items/${itemId}/buy`, bob, { recipient: 'carol' })
    expect(gift.statusCode, gift.body).toBe(201)
    expect(gift.json().pet).toMatchObject({ owner_id: carolId, via: 'gift', paid_by: bob ? (await userIdOf(built, 'bob')) : '' })
    const carolPets = await call(built, 'GET', '/api/mint/pets', carol)
    expect((carolPets.json().pets as unknown[]).length).toBe(1)
  })

  it('runs out after ten copies and reports sold_out', async () => {
    const { built, seller, bob } = await setup()
    const { itemId } = await mintItem(built, seller, 'character', { authorPrice: 1 })
    for (let index = 0; index < 9; index += 1) {
      const bought = await call(built, 'POST', `/api/mint/items/${itemId}/buy`, bob)
      expect(bought.statusCode, `${index}: ${bought.body}`).toBe(201)
    }
    const extra = await call(built, 'POST', `/api/mint/items/${itemId}/buy`, bob)
    expect(extra.statusCode).toBe(409)
    expect(errorCode(extra)).toBe('sold_out')
    const shop = await call(built, 'GET', '/api/mint/shop', bob)
    expect((shop.json().items as unknown[]).length).toBe(0)
  })

  it('lets exactly one of two buyers take the last copy', async () => {
    const { built, seller, sellerId, bob } = await setup()
    const adminCookie = await admin(built)
    await user(built, adminCookie, 'dave')
    const dave = await login(built, 'dave')
    const daveId = await userIdOf(built, 'dave')
    await grant(built, adminCookie, daveId, 20)
    const { itemId } = await mintItem(built, seller, 'character', { authorPrice: 2 })
    built.db.raw.prepare('UPDATE item_definitions SET issued = 9 WHERE id = ?').run(itemId)

    const results = await Promise.all([
      call(built, 'POST', `/api/mint/items/${itemId}/buy`, bob),
      call(built, 'POST', `/api/mint/items/${itemId}/buy`, dave),
    ])
    expect(results.map((result) => result.statusCode).sort()).toEqual([201, 409])
    expect(results.find((result) => result.statusCode === 409)!.json()).toMatchObject({ error: { code: 'sold_out' } })
    const item = built.db.raw.prepare('SELECT issued FROM item_definitions WHERE id = ?').get(itemId) as { issued: number }
    expect(item.issued).toBe(10)
    expect(await balance(built, sellerId)).toBeGreaterThan(0)
  })

  it('lets a new account buy', async () => {
    const { built, seller, adminCookie } = await setup()
    const { itemId } = await mintItem(built, seller, 'character', { authorPrice: 2 })
    const buyer = await user(built, adminCookie, 'buyer')
    await grant(built, adminCookie, await userIdOf(built, 'buyer'), 10)
    const response = await call(built, 'POST', `/api/mint/items/${itemId}/buy`, buyer)
    expect(response.statusCode, response.body).toBe(201)
  })

  it('blocks non-operators', async () => {
    const { built, seller, bob } = await setup()
    const { itemId } = await mintItem(built, seller, 'character')
    const notOperator = await call(built, 'POST', `/api/mint/items/${itemId}/list`, bob, { authorPrice: 4 })
    expect(notOperator.statusCode).toBe(403)
    expect(errorCode(notOperator)).toBe('not_operator')
    const newcomer = await call(built, 'POST', `/api/mint/items/${itemId}/list`, await guest(built), { authorPrice: 4 })
    expect(newcomer.statusCode).toBe(403)
    expect(errorCode(newcomer)).toBe('not_operator')
  })
})
