import { afterEach, describe, expect, it } from 'vitest'

import { admin, balance, call, cleanup, errorCode, grant, harness, login, mintItem, pipelineDouble, user, userIdOf } from './mint-helpers.js'

afterEach(cleanup)

async function setup(drinks: boolean[] = []): Promise<{
  built: Awaited<ReturnType<typeof harness>>
  adminCookie: string
  alice: string
  aliceId: string
}> {
  const built = await harness({ pipeline: pipelineDouble({ drink: drinks }).pipeline })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 300)
  return { built, adminCookie, alice, aliceId }
}

describe('transforms', () => {
  it('mints on a base pet, then a potion drinks onto another pet', async () => {
    const { built, alice, aliceId } = await setup([true])
    const first = await mintItem(built, alice, 'character', { name: '底宠' })
    const baseId = first.petId!
    const transform = await mintItem(built, alice, 'transform', { basePetId: baseId, actions: [{ name: 'jump', durationSec: 3 }], name: '跃起' })

    const base = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as Record<string, unknown>[]
    const own = base.find((pet) => pet.id === baseId) as { unlocked: { transformId: string; clips: unknown[] }[]; clips: unknown[]; portrait: string }
    expect(own.unlocked[0]!.transformId).toBe(transform.itemId)
    expect(own.unlocked[0]!.clips.length).toBe(1)
    expect(own.clips.length).toBe(3)
    const detail = (await call(built, 'GET', `/api/mint/items/${transform.itemId}`, alice)).json().item as Record<string, unknown>
    expect(detail).toMatchObject({ kind: 'transform', issued: 1, showcasePet: baseId, platformFee: 1 })

    const listed = await call(built, 'POST', `/api/mint/items/${transform.itemId}/list`, alice, { authorPrice: 6 })
    expect(listed.statusCode, listed.body).toBe(200)
    const bought = await call(built, 'POST', `/api/mint/items/${transform.itemId}/buy`, alice)
    expect(bought.statusCode, bought.body).toBe(201)

    const second = await mintItem(built, alice, 'character', { name: '第二只' })
    const potionId = (bought.json().potion as Record<string, unknown>).id as string
    const drunk = await call(built, 'POST', `/api/mint/potions/${potionId}/drink`, alice, { petId: second.petId })
    expect(drunk.statusCode, drunk.body).toBe(202)
    const pets = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as Record<string, unknown>[]
    const drunkPet = pets.find((pet) => pet.id === second.petId) as { unlocked: { transformId: string; clips: unknown[] }[]; clips: unknown[]; portrait: string }
    expect(drunkPet.unlocked[0]!.transformId).toBe(transform.itemId)
    expect(drunkPet.unlocked[0]!.clips.length).toBe(1)
    expect(drunkPet.clips.length).toBe(3)
    const potion = (await call(built, 'GET', '/api/mint/potions', alice)).json().potions as Record<string, unknown>[]
    expect(potion[0]).toMatchObject({ status: 'used', usedOnPet: second.petId })
    const twice = await call(built, 'POST', `/api/mint/potions/${potionId}/drink`, alice, { petId: second.petId })
    expect(twice.statusCode).toBe(409)
    expect(errorCode(twice)).toBe('conflict')
    expect(aliceId).toBeTruthy()
  })

  it('prices the fee from the duration table by tier', async () => {
    const { built, alice, aliceId } = await setup()
    const base = await mintItem(built, alice, 'character', { name: '底宠' })
    const transform = await mintItem(built, alice, 'transform', {
      basePetId: base.petId!,
      actions: [{ name: '落', durationSec: 8 }],
    })
    const detail = (await call(built, 'GET', `/api/mint/items/${transform.itemId}`, alice)).json().item as Record<string, unknown>
    expect(detail.platformFee).toBe(3)

    const before = await balance(built, aliceId)
    const tooLong = await call(built, 'POST', '/api/mint/orders', alice, {
      kind: 'transform',
      request: { name: '太长', actions: [{ name: '拖', durationSec: 9 }] },
      basePetId: base.petId,
    })
    expect(tooLong.statusCode).toBe(400)
    expect(errorCode(tooLong)).toBe('invalid_input')
    expect(await balance(built, aliceId)).toBe(before)

    const empty = await call(built, 'POST', '/api/mint/orders', alice, {
      kind: 'transform',
      request: { name: '没动作', actions: [] },
      basePetId: base.petId,
    })
    expect(errorCode(empty)).toBe('invalid_input')

    const two = await call(built, 'POST', '/api/mint/orders', alice, {
      kind: 'transform',
      request: { name: '两个', actions: [{ name: 'a', durationSec: 3 }, { name: 'b', durationSec: 3 }] },
      basePetId: base.petId,
    })
    expect(two.statusCode).toBe(400)
    expect(errorCode(two)).toBe('invalid_input')
    expect(await balance(built, aliceId)).toBe(before)

    const listed = await call(built, 'POST', `/api/mint/items/${transform.itemId}/list`, alice, { authorPrice: 0 })
    expect(listed.statusCode, listed.body).toBe(200)
    expect((listed.json().item as { price: number }).price).toBe(3)
    const priced = await call(built, 'POST', `/api/mint/items/${transform.itemId}/list`, alice, { authorPrice: 9 })
    expect(priced.statusCode, priced.body).toBe(200)
    expect((priced.json().item as { price: number }).price).toBe(12)
  })

  it('retries output moderation once, then succeeds without using another potion', async () => {
    const double = pipelineDouble({ drink: [false, true] })
    const built = await harness({ pipeline: double.pipeline })
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 300)
    const base = await mintItem(built, alice, 'character', { name: '底宠' })
    const transform = await mintItem(built, alice, 'transform', { basePetId: base.petId!, actions: [{ name: 'a', durationSec: 3 }] })
    await call(built, 'POST', `/api/mint/items/${transform.itemId}/list`, alice, { authorPrice: 4 })
    const bought = await call(built, 'POST', `/api/mint/items/${transform.itemId}/buy`, alice)
    const pet = await mintItem(built, alice, 'character', { name: '另一个' })
    const potionId = (bought.json().potion as Record<string, unknown>).id as string
    const drunk = await call(built, 'POST', `/api/mint/potions/${potionId}/drink`, alice, { petId: pet.petId })
    expect(drunk.statusCode, drunk.body).toBe(202)
    expect(double.drinkCalls).toBe(2)
  })

  it('keeps the potion unused when both moderation passes fail', async () => {
    const { built, alice } = await setup([false, false])
    const base = await mintItem(built, alice, 'character', { name: '底宠' })
    const transform = await mintItem(built, alice, 'transform', { basePetId: base.petId!, actions: [{ name: 'a', durationSec: 3 }] })
    await call(built, 'POST', `/api/mint/items/${transform.itemId}/list`, alice, { authorPrice: 4 })
    const bought = await call(built, 'POST', `/api/mint/items/${transform.itemId}/buy`, alice)
    const potionId = (bought.json().potion as Record<string, unknown>).id as string
    built.db.raw.prepare("UPDATE clip_reuse SET status = 'revoked'").run()
    const failed = await call(built, 'POST', `/api/mint/potions/${potionId}/drink`, alice, { petId: base.petId })
    expect(failed.statusCode).toBe(202)
    const potion = (await call(built, 'GET', '/api/mint/potions', alice)).json().potions as Record<string, unknown>[]
    expect(potion[0]!.status).toBe('unused')
    expect((potion[0]!.generation as Record<string, unknown>).error).toContain('画面糊了')
  })

  it('cascade-freezes pets and potions, and removes drunk clips', async () => {
    const { built, adminCookie, alice } = await setup([true])
    const base = await mintItem(built, alice, 'character', { name: '底宠' })
    const transform = await mintItem(built, alice, 'transform', { basePetId: base.petId!, actions: [{ name: 'a', durationSec: 3 }] })
    await call(built, 'POST', `/api/mint/items/${transform.itemId}/list`, alice, { authorPrice: 4 })
    const bought = await call(built, 'POST', `/api/mint/items/${transform.itemId}/buy`, alice)
    const pet = await mintItem(built, alice, 'character', { name: '另一个' })
    const potionId = (bought.json().potion as Record<string, unknown>).id as string
    // A second potion stays unused and must be revoked.
    const second = await call(built, 'POST', `/api/mint/items/${transform.itemId}/buy`, alice)
    expect(second.statusCode, second.body).toBe(201)
    await call(built, 'POST', `/api/mint/potions/${potionId}/drink`, alice, { petId: pet.petId })

    const frozen = await call(built, 'POST', `/api/mint/items/${transform.itemId}/freeze`, adminCookie)
    expect(frozen.statusCode, frozen.body).toBe(200)
    expect(frozen.json()).toMatchObject({ petsRevoked: 0, potionsRevoked: 1 })
    const freezeEvents = built.mint.ledger.export(transform.itemId).map((event) => event.type)
    expect(freezeEvents).toEqual(expect.arrayContaining(['freeze', 'revoke']))

    const pets = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as Record<string, unknown>[]
    expect(pets.find((row) => row.id === pet.petId)).toMatchObject({ status: 'active', unlocked: [] })
    const potions = (await call(built, 'GET', '/api/mint/potions', alice)).json().potions as Record<string, unknown>[]
    const statuses = potions.map((row) => row.status).sort()
    expect(statuses).toEqual(['revoked', 'used'])

    const buyFrozen = await call(built, 'POST', `/api/mint/items/${transform.itemId}/buy`, alice)
    expect(buyFrozen.statusCode).toBe(409)
    expect(errorCode(buyFrozen)).toBe('frozen')

    const characterFreeze = await call(built, 'POST', `/api/mint/items/${base.itemId}/freeze`, adminCookie)
    expect(characterFreeze.json()).toMatchObject({ petsRevoked: 1 })
    const after = (await call(built, 'GET', '/api/mint/pets', alice)).json().pets as Record<string, unknown>[]
    expect(after.find((row) => row.id === base.petId)).toMatchObject({ status: 'revoked' })
  })

  it('requires the base pet to be the caller own and active', async () => {
    const { built, adminCookie, alice } = await setup()
    const bob = await user(built, adminCookie, 'bob')
    const bobId = await userIdOf(built, 'bob')
    await grant(built, adminCookie, bobId, 50)
    const bobPet = await mintItem(built, bob, 'character', { name: '别人的' })
    const response = await call(built, 'POST', '/api/mint/orders', alice, {
      kind: 'transform',
      request: { name: '套上', actions: [{ name: 'a', durationSec: 3 }] },
      basePetId: bobPet.petId,
    })
    expect(response.statusCode).toBe(404)
    expect(errorCode(response)).toBe('not_found')
    await login(built, 'alice')
  })
})
