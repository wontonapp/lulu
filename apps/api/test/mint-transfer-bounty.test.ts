import { randomUUID } from 'node:crypto'
import os from 'node:os'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { admin, balance, call, cleanup, clock, errorCode, grant, guest, harness, login, mintItem, pipelineDouble, user, userIdOf } from './mint-helpers.js'

afterEach(cleanup)

async function setup(): Promise<{
  built: Awaited<ReturnType<typeof harness>>
  adminCookie: string
  alice: string
  aliceId: string
  bob: string
  bobId: string
  carol: string
  carolId: string
}> {
  const built = await harness({ pipeline: pipelineDouble().pipeline, config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const carol = await user(built, adminCookie, 'carol')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  const carolId = await userIdOf(built, 'carol')
  for (const id of [aliceId, bobId, carolId]) await grant(built, adminCookie, id, 100)
  return { built, adminCookie, alice, aliceId, bob, bobId, carol, carolId }
}

describe('operator transfer', () => {
  it('sells the rights, burns the fee and keeps creator and copies', async () => {
    const { built, alice, aliceId, bob, bobId } = await setup()
    const { itemId } = await mintItem(built, alice, 'character', { authorPrice: 3 })
    const sellerBefore = await balance(built, aliceId)
    const buyerBefore = await balance(built, bobId)
    const burnBefore = built.mint.credits.balance('burn')
    const before = (await call(built, 'GET', `/api/mint/items/${itemId}`, alice)).json().item as Record<string, unknown>

    const sold = await call(built, 'POST', `/api/mint/items/${itemId}/operator`, alice, { to: 'bob', mode: 'sale', price: 10 })
    expect(sold.statusCode, sold.body).toBe(200)
    expect(sold.json()).toMatchObject({ fee: 1 })
    const item = sold.json().item as Record<string, unknown>
    expect(item).toMatchObject({ creatorId: aliceId, operatorId: bobId, issued: before.issued, price: 6, listed: true })
    expect(await balance(built, aliceId)).toBe(sellerBefore + 10)
    expect(await balance(built, bobId)).toBe(buyerBefore - 11)
    expect(built.mint.credits.balance('burn')).toBe(burnBefore + 1)

    const alicePets = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as unknown[]
    expect(alicePets.length).toBe(1)
    const listBySeller = await call(built, 'POST', `/api/mint/items/${itemId}/delist`, alice)
    expect(errorCode(listBySeller)).toBe('not_operator')
  })

  it('carries the remaining copies with the rights, even when sold out', async () => {
    const { built, alice, bob } = await setup()
    const { itemId } = await mintItem(built, alice, 'character', { authorPrice: 2 })
    for (let index = 0; index < 9; index += 1) {
      const bought = await call(built, 'POST', `/api/mint/items/${itemId}/buy`, bob)
      expect(bought.statusCode, bought.body).toBe(201)
    }
    const soldOut = await call(built, 'POST', `/api/mint/items/${itemId}/operator`, alice, { to: 'bob', mode: 'gift' })
    expect(soldOut.statusCode, soldOut.body).toBe(200)
    expect(soldOut.json().item).toMatchObject({ issued: 10, remaining: 0 })
  })

  it('gifts the rights and the sender pays the minimum fee', async () => {
    const { built, alice, bob, bobId, carol, carolId } = await setup()
    const { itemId } = await mintItem(built, alice, 'character')
    const bobBefore = await balance(built, bobId)
    await call(built, 'POST', `/api/mint/items/${itemId}/operator`, alice, { to: 'bob', mode: 'gift' })
    const gifted = await call(built, 'POST', `/api/mint/items/${itemId}/operator`, bob, { to: 'carol', mode: 'gift' })
    expect(gifted.statusCode, gifted.body).toBe(200)
    expect((gifted.json().item as Record<string, unknown>).operatorId).toBe(carolId)
    expect(await balance(built, bobId)).toBe(bobBefore - 1)
  })

  it('lets only one of two concurrent transfers win', async () => {
    const { built, alice, bob, carol } = await setup()
    const { itemId } = await mintItem(built, alice, 'character')
    const results = await Promise.all([
      call(built, 'POST', `/api/mint/items/${itemId}/operator`, alice, { to: 'bob', mode: 'gift' }),
      call(built, 'POST', `/api/mint/items/${itemId}/operator`, alice, { to: 'carol', mode: 'gift' }),
    ])
    const statuses = results.map((result) => result.statusCode).sort()
    expect(statuses[0]).toBe(200)
    expect([403, 409]).toContain(statuses[1])
    expect(['not_operator', 'conflict']).toContain(((results.find((result) => result.statusCode !== 200)!.json().error as Record<string, unknown>).code))
  })
})

async function deliverWithFile(built: Awaited<ReturnType<typeof setup>>['built'], bountyId: string, cookie: string, userId: string, ref: string) {
  const taskId = `t-${ref}`
  built.db.createTask({ id: taskId, userId, title: ref, prompt: ref, status: 'done' })
  const file = path.join(built.config.storageRoot, `${ref}.txt`)
  await writeFile(file, ref)
  built.db.addDeliverable({ id: `d-${ref}`, taskId, path: file, name: `${ref}.txt`, size: ref.length, mime: 'text/plain' })
  return call(built, 'POST', `/api/bounties/${bountyId}/deliveries`, cookie, { items: [{ kind: 'file', ref: `deliverable:d-${ref}` }] })
}

describe('bounties', () => {
  it('holds, pays on acceptance and zeroes escrow', async () => {
    const { built, alice, aliceId, bob, bobId, carol } = await setup()
    const bobBefore = await balance(built, bobId)
    const created = await call(built, 'POST', '/api/bounties', alice, { title: '画一只猫', description: 'x', reward: 10 })
    expect(created.statusCode, created.body).toBe(201)
    const bountyId = (created.json().bounty as Record<string, unknown>).id as string
    expect(await balance(built, aliceId)).toBe(90)

    expect((await call(built, 'POST', `/api/bounties/${bountyId}/take`, bob)).statusCode).toBe(200)
    const delivered = await deliverWithFile(built, bountyId, bob, bobId, 'a')
    expect(delivered.statusCode, delivered.body).toBe(201)
    const deliveryId = (delivered.json().delivery as { id: string }).id
    const paid = await call(built, 'POST', `/api/bounties/${bountyId}/settle`, alice, { deliveryId })
    expect(paid.statusCode, paid.body).toBe(200)
    expect(await balance(built, bobId)).toBe(bobBefore + 10)
    expect(built.mint.credits.balance('escrow')).toBe(0)
    expect((paid.json().bounty as Record<string, unknown>).status).toBe('settled')
    const payout = (paid.json().payouts as { to: unknown; amount: number; reason: string; userId?: string }[])[0]!
    expect(payout).toMatchObject({ to: { id: bobId }, amount: 10, reason: 'best' })
    expect(payout.userId).toBeUndefined()
    for (const cookie of [alice, bob, carol]) {
      const shown = (await call(built, 'GET', `/api/bounties/${bountyId}`, cookie)).json().bounty as { payouts: unknown[] }
      expect(shown.payouts).toEqual(paid.json().payouts)
    }
  })

  it('pays a taker who never held a point', async () => {
    const { built, adminCookie, alice } = await setup()
    await user(built, adminCookie, 'dave')
    const dave = await login(built, 'dave')
    const created = await call(built, 'POST', '/api/bounties', alice, { title: '新来的', description: 'x', reward: 4 })
    const id = (created.json().bounty as Record<string, unknown>).id as string
    await call(built, 'POST', `/api/bounties/${id}/take`, dave)
    const delivered = await deliverWithFile(built, id, dave, await userIdOf(built, 'dave'), 'b')
    const deliveryId = (delivered.json().delivery as { id: string }).id
    const paid = await call(built, 'POST', `/api/bounties/${id}/settle`, alice, { deliveryId })
    expect(paid.statusCode, paid.body).toBe(200)
    expect(await balance(built, await userIdOf(built, 'dave'))).toBe(4)
  })

  it('refunds a cancelled open bounty and an expired one', async () => {
    const movable = clock()
    const built = await harness({ pipeline: pipelineDouble().pipeline, clock: movable, config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 50)

    const first = await call(built, 'POST', '/api/bounties', alice, { title: '一', description: 'x', reward: 10 })
    const firstId = (first.json().bounty as Record<string, unknown>).id as string
    const cancelled = await call(built, 'POST', `/api/bounties/${firstId}/cancel`, alice)
    expect(cancelled.statusCode, cancelled.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(50)

    const second = await call(built, 'POST', '/api/bounties', alice, { title: '二', description: 'x', reward: 10 })
    expect(second.statusCode, second.body).toBe(201)
    movable.advance(8 * 86_400_000)
    const list = await call(built, 'GET', '/api/bounties', alice)
    expect((list.json().bounties as unknown[]).length).toBe(0)
    expect(await balance(built, aliceId)).toBe(50)
  })

  it('rejects a new account and the poster taking its own bounty', async () => {
    const { built, alice } = await setup()
    const guestCookie = await guest(built)
    expect(errorCode(await call(built, 'POST', '/api/bounties', guestCookie, { title: 'x', description: 'x', reward: 1 }))).toBe('insufficient_credits')
    const created = await call(built, 'POST', '/api/bounties', alice, { title: 'x', description: 'x', reward: 5 })
    const id = (created.json().bounty as Record<string, unknown>).id as string
    expect(errorCode(await call(built, 'POST', `/api/bounties/${id}/take`, alice))).toBe('conflict')
  })
})

describe('pets and potions', () => {
  it('has no transfer endpoint: a bought pet stays put', async () => {
    const { built, alice, bob } = await setup()
    const { itemId } = await mintItem(built, alice, 'character', { authorPrice: 2 })
    await call(built, 'POST', `/api/mint/items/${itemId}/buy`, bob)
    const pets = (await call(built, 'GET', '/api/mint/pets', bob)).json().pets as Record<string, unknown>[]
    expect(pets.length).toBe(1)
    await login(built, 'bob')
    // No transfer route: posting a pet somewhere is a 404.
    const nowhere = await call(built, 'POST', `/api/mint/pets/${pets[0]!.id}/transfer`, bob, { to: 'alice' })
    expect(nowhere.statusCode).toBe(404)
  })
})
