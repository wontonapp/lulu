import { afterEach, describe, expect, it, vi } from 'vitest'

import { acceptBounty, cancelBounty, createBounty, deliverBounty, expireBounties, takeBounty } from '../src/mint/bounties.js'
import { admin, balance, cleanup, fakeAgent, grant, harness, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

/** Escrow is the held bounty money; nothing may be refunded or paid twice. */
async function world() {
  const built = await harness({ agent: fakeAgent() })
  const adminCookie = await admin(built)
  const poster = await user(built, adminCookie, 'poster')
  const taker = await user(built, adminCookie, 'taker')
  const posterId = await userIdOf(built, 'poster')
  const takerId = await userIdOf(built, 'taker')
  await grant(built, adminCookie, posterId, 50)
  const escrow = (): number => built.mint.credits.balance('escrow')
  const at = (): number => built.mint.now()
  const bounty = createBounty(built.mint, posterId, '工', 10).id as string
  return { built, posterId, takerId, bounty, escrow, at }
}

describe('bounty money', () => {
  it('refunds an expired open bounty exactly once', async () => {
    const w = await world()
    expect(w.escrow()).toBe(10)
    expect(expireBounties(w.built.mint, w.at() + 8 * 86_400_000)).toBe(1)
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.posterId)).toBe(50)
    expect(expireBounties(w.built.mint, w.at() + 9 * 86_400_000)).toBe(0)
    expect(await balance(w.built, w.posterId)).toBe(50)
  })

  it('pays a delivered bounty once and clears escrow', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.takerId, w.bounty)
    deliverBounty(w.built.mint, w.takerId, w.bounty, 'ref')
    acceptBounty(w.built.mint, w.posterId, w.bounty)
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.takerId)).toBe(10)
    expect(() => acceptBounty(w.built.mint, w.posterId, w.bounty)).toThrow(/还没交付/)
    expect(w.escrow()).toBe(0)
  })

  it('refunds instead of paying when the deadline passes after delivery', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.takerId, w.bounty)
    deliverBounty(w.built.mint, w.takerId, w.bounty, 'ref')
    expireBounties(w.built.mint, w.at() + 8 * 86_400_000)
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.takerId)).toBe(0)
    expect(await balance(w.built, w.posterId)).toBe(50)
    expect(() => acceptBounty(w.built.mint, w.posterId, w.bounty)).toThrow(/还没交付/)
  })

  it('refunds a cancel and refuses a second one', async () => {
    const w = await world()
    cancelBounty(w.built.mint, w.posterId, w.bounty)
    expect(w.escrow()).toBe(0)
    expect(() => cancelBounty(w.built.mint, w.posterId, w.bounty)).toThrow(/已经有人接了/)
  })
})
