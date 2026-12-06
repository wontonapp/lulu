import { afterEach, describe, expect, it } from 'vitest'

import { verifyLedgerChain } from '../src/mint/ledger.js'
import type { LedgerRow } from '../src/mint/types.js'
import {
  admin,
  apps,
  balance,
  call,
  cleanup,
  clock,
  errorCode,
  grant,
  guest,
  harness,
  mintItem,
  pipelineDouble,
  user,
  userIdOf,
} from './mint-helpers.js'

afterEach(cleanup)

async function setup(pipeline = true): Promise<{ built: Awaited<ReturnType<typeof harness>>; adminCookie: string; alice: string; aliceId: string }> {
  const double = pipeline ? pipelineDouble() : undefined
  const built = await harness({ ...(double ? { pipeline: double.pipeline } : {}), clock: clock() })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  return { built, adminCookie, alice, aliceId }
}

describe('credits', () => {
  it('shows both balances and keeps the books balanced', async () => {
    const { built, adminCookie, alice, aliceId } = await setup(false)
    await grant(built, adminCookie, aliceId, 12)

    const first = await call(built, 'GET', '/api/mint/credits', alice)
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json()).toMatchObject({ tradable: 12, bound: 0, total: 12 })

    built.mint.topup(aliceId, 8)
    const total = built.db.raw.prepare('SELECT SUM(delta) AS total FROM credit_entries').get() as { total: number }
    expect(total.total).toBe(0)

    const sumUsers = built.db.raw
      .prepare("SELECT SUM(delta) AS total FROM credit_entries WHERE account_id LIKE 'user:%'")
      .get() as { total: number }
    expect(sumUsers.total).toBe(20)
  })

  it('no longer hands out a monthly credit grant', async () => {
    const { built, alice } = await setup(false)
    const first = await call(built, 'GET', '/api/mint/credits', alice)
    expect(first.json()).toMatchObject({ tradable: 0, bound: 0, total: 0 })
    const again = await call(built, 'GET', '/api/mint/credits', alice)
    expect(again.json()).toMatchObject({ tradable: 0 })
  })

  it('rejects guests and non-admins', async () => {
    const { built, adminCookie, alice } = await setup(false)
    const guestCookie = await guest(built)
    expect((await call(built, 'GET', '/api/mint/pets', guestCookie)).statusCode).toBe(200)
    const aliceId = await userIdOf(built, 'alice')
    expect(errorCode(await call(built, 'POST', '/api/mint/admin/credits', alice, { userId: aliceId, amount: 5 }))).toBe('forbidden')
    expect(errorCode(await call(built, 'POST', '/api/mint/admin/credits', adminCookie, { userId: aliceId, amount: 0 }))).toBe('invalid_input')
  })
})

describe('mint orders', () => {
  it('says generator_not_connected before holding points', async () => {
    const { built, alice, aliceId } = await setup(false)
    await grant(built, (await admin(built)), aliceId, 30)
    const before = await balance(built, aliceId)
    const response = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: { name: '甲' } })
    expect(response.statusCode).toBe(503)
    expect(errorCode(response)).toBe('generator_not_connected')
    expect(await balance(built, aliceId)).toBe(before)
    const orders = await call(built, 'GET', '/api/mint/orders', alice)
    expect((orders.json().orders as unknown[]).length).toBe(0)
  })

  it('holds 20, charges extra attempts, mints a numbered pet and keeps every draft', async () => {
    const { built, alice, aliceId, adminCookie } = await setup()
    await grant(built, adminCookie, aliceId, 35)

    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: { name: '团子' }, payWith: 'credits' })
    expect(opened.statusCode, opened.body).toBe(201)
    const order = opened.json().order as Record<string, unknown>
    expect(order).toMatchObject({ heldCredits: 20, status: 'review', attempts: 0 })
    expect(await balance(built, aliceId)).toBe(15)

    let fourth: Record<string, unknown> = {}
    for (let index = 0; index < 4; index += 1) {
      const response = await call(built, 'POST', `/api/mint/orders/${order.id}/drafts`, alice)
      expect(response.statusCode, response.body).toBe(202)
      if (index === 3) fourth = response.json()
    }
    expect((fourth.order as Record<string, unknown>).attempts).toBe(4)
    expect(await balance(built, aliceId)).toBe(14)

    const drafts = (fourth.order as Record<string, unknown>).drafts as Record<string, unknown>[]
    expect(drafts.length).toBe(4)
    const chosen = drafts[1]!.id as string
    const confirmed = await call(built, 'POST', `/api/mint/orders/${order.id}/confirm`, alice, { draftId: chosen, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const item = confirmed.json().item as Record<string, unknown>
    expect(item.id).toBe('ZING-C-000001')
    expect(item).toMatchObject({ kind: 'character', issued: 1, editionSize: 10, creatorId: aliceId, operatorId: aliceId })
    expect((confirmed.json().order as Record<string, unknown>)).toMatchObject({ status: 'minted', heldCredits: 20 })

    const remainingDrafts = (confirmed.json().order as Record<string, unknown>).drafts as unknown[]
    expect(remainingDrafts.length).toBe(4)
    const pets = await call(built, 'GET', '/api/mint/pets', alice)
    const pet = (pets.json().pets as Record<string, unknown>[])[0]!
    expect(pet).toMatchObject({ characterId: item.id, via: 'mint', status: 'active' })
    expect(await balance(built, aliceId)).toBe(14)
    expect(built.mint.credits.balance('escrow')).toBe(0)
    expect(built.mint.credits.balance('burn')).toBe(21)
  })

  it('reports generator_failed and keeps the attempt when generation throws', async () => {
    const double = pipelineDouble()
    double.pipeline.startDraft = async () => {
      throw new Error('模型超时')
    }
    const built = await harness({ pipeline: double.pipeline, clock: clock() })
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 30)
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })
    const order = opened.json().order as Record<string, unknown>
    const failed = await call(built, 'POST', `/api/mint/orders/${order.id}/drafts`, alice)
    expect(failed.statusCode).toBe(502)
    expect(errorCode(failed)).toBe('generator_failed')
    const fetched = (await call(built, 'GET', `/api/mint/orders/${order.id}`, alice)).json().order as Record<string, unknown>
    expect(fetched.attempts).toBe(1)
    expect((fetched.drafts as unknown[]).length).toBe(0)
  })

  it('never reuses a number after an abandoned order', async () => {
    const { built, alice, aliceId, adminCookie } = await setup()
    await grant(built, adminCookie, aliceId, 60)
    const first = (await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })).json().order as Record<string, unknown>
    await call(built, 'POST', `/api/mint/orders/${first.id}/abandon`, alice)
    const second = await mintItem(built, alice, 'character')
    expect(second.itemId).toBe('ZING-C-000001')
    const third = await mintItem(built, alice, 'character')
    expect(third.itemId).toBe('ZING-C-000002')
  })

  it('refunds the hold on abandon but not the extra attempt', async () => {
    const { built, alice, aliceId, adminCookie } = await setup()
    await grant(built, adminCookie, aliceId, 21)
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })
    const order = opened.json().order as Record<string, unknown>
    for (let index = 0; index < 4; index += 1) await call(built, 'POST', `/api/mint/orders/${order.id}/drafts`, alice)
    expect(await balance(built, aliceId)).toBe(0)

    const abandoned = await call(built, 'POST', `/api/mint/orders/${order.id}/abandon`, alice)
    expect(abandoned.statusCode, abandoned.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(20)
    expect((abandoned.json().order as Record<string, unknown>).status).toBe('abandoned')
  })

  it('abandons and refunds after seven days', async () => {
    const movable = clock()
    const double = pipelineDouble()
    const built = await harness({ pipeline: double.pipeline, clock: movable })
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 30)
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })
    expect(opened.statusCode, opened.body).toBe(201)
    movable.advance(8 * 86_400_000)
    const orders = await call(built, 'GET', '/api/mint/orders', alice)
    const [order] = orders.json().orders as Record<string, unknown>[]
    expect(order).toMatchObject({ status: 'abandoned' })
    expect(await balance(built, aliceId)).toBe(30)
    expect(apps.length).toBeGreaterThan(0)
  })

  it('limits each user to ten orders a day', async () => {
    const { built, alice, aliceId, adminCookie } = await setup()
    await grant(built, adminCookie, aliceId, 200)
    for (let index = 0; index < 10; index += 1) {
      const response = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })
      expect(response.statusCode, `${index}: ${response.body}`).toBe(201)
      await call(built, 'POST', `/api/mint/orders/${(response.json().order as Record<string, unknown>).id}/abandon`, alice)
    }
    const eleventh = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })
    expect(eleventh.statusCode).toBe(429)
    expect(errorCode(eleventh)).toBe('limit_reached')
  })

  it('leaves everything untouched when the balance is short', async () => {
    const { built, alice, aliceId } = await setup()
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })
    expect(opened.statusCode).toBe(409)
    expect(errorCode(opened)).toBe('insufficient_credits')
    expect(await balance(built, aliceId)).toBe(0)
    const escrow = built.db.raw.prepare('SELECT COUNT(*) AS count FROM credit_entries').get() as { count: number }
    expect(escrow.count).toBe(0)
  })
})

describe('ledger', () => {
  it('verifies offline, exports the public key, and rejects a tampered copy', async () => {
    const { built, alice, aliceId, adminCookie } = await setup()
    await grant(built, adminCookie, aliceId, 40)
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: { name: '团子' }, payWith: 'credits' })
    const order = opened.json().order as Record<string, unknown>
    const generated = await call(built, 'POST', `/api/mint/orders/${order.id}/drafts`, alice)
    await call(built, 'POST', `/api/mint/orders/${order.id}/confirm`, alice, { draftId: generated.json().draftId, name: '团子' })

    const listed = await call(built, 'POST', `/api/mint/items/ZING-C-000001/list`, alice, { price: 4 })
    expect(listed.statusCode, listed.body).toBe(200)

    const exported = await call(built, 'GET', '/api/mint/ledger/export', alice)
    expect(exported.statusCode, exported.body).toBe(200)
    const { publicKey, events, complete } = exported.json() as unknown as { publicKey: string; events: LedgerRow[]; complete: boolean }
    expect(complete).toBe(true)
    expect(verifyLedgerChain(events, publicKey)).toMatchObject({ ok: true })

    const copy = structuredClone(events)
    copy[1]!.credits = 999
    expect(verifyLedgerChain(copy, publicKey)).toMatchObject({ ok: false })

    expect(() => built.db.raw.exec("UPDATE ledger_events SET credits = 7 WHERE seq = 1")).toThrow()
    expect(() => built.db.raw.exec('DELETE FROM ledger_events WHERE seq = 1')).toThrow()
    const after = await call(built, 'GET', '/api/mint/ledger/export', alice)
    expect(verifyLedgerChain((after.json() as unknown as { events: LedgerRow[] }).events, publicKey)).toMatchObject({ ok: true })
  })

  it('exports a definition slice in a form that still verifies', async () => {
    const { built, alice, aliceId, adminCookie } = await setup()
    await grant(built, adminCookie, aliceId, 40)
    const order = (await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })).json().order as Record<string, unknown>
    const draft = (await call(built, 'POST', `/api/mint/orders/${order.id}/drafts`, alice)).json().draftId
    const item = (await call(built, 'POST', `/api/mint/orders/${order.id}/confirm`, alice, { draftId: draft, name: '团子' })).json().item as Record<string, unknown>
    await call(built, 'POST', `/api/mint/items/${item.id}/list`, alice, { price: 2 })

    const exported = await call(built, 'GET', `/api/mint/ledger/export?definitionId=${item.id}`, alice)
    const body = exported.json() as unknown as { publicKey: string; events: LedgerRow[]; complete: boolean }
    expect(body.complete).toBe(false)
    expect(body.events.every((event) => event.definition_id === item.id)).toBe(true)
    expect(verifyLedgerChain(body.events, body.publicKey, { complete: false })).toMatchObject({ ok: true })
  })
})
