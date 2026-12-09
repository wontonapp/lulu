import { afterEach, describe, expect, it, vi } from 'vitest'

import { cancelBounty, createBounty, deliverBounty, expireBounties, rejectDelivery, settleBounty, takeBounty } from '../src/mint/bounties.js'
import { admin, balance, cleanup, clock, fakeAgent, grant, harness, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

const DAY = 86_400_000

type View = Record<string, unknown> & { id: string; status: string; bestDeliveryId: string | null; deliveries: { id: string; rejected: boolean }[] }

async function world() {
  const moving = clock()
  const built = await harness({ agent: fakeAgent(), clock: moving })
  const adminCookie = await admin(built)
  const poster = await user(built, adminCookie, 'poster')
  const first = await user(built, adminCookie, 'first')
  const second = await user(built, adminCookie, 'second')
  const posterId = await userIdOf(built, 'poster')
  const firstId = await userIdOf(built, 'first')
  const secondId = await userIdOf(built, 'second')
  await grant(built, adminCookie, posterId, 50)
  const escrow = (): number => built.mint.credits.balance('escrow')
  const at = (): number => built.mint.now()
  const bounty = createBounty(built.mint, posterId, '工', 10).id as string
  return { built, posterId, firstId, secondId, bounty, escrow, at, moving, poster, first, second }
}

function deliver(w: Awaited<ReturnType<typeof world>>, takerId: string, ref: string, bounty = w.bounty): string {
  const view = deliverBounty(w.built.mint, takerId, bounty, ref) as View
  return view.deliveries.at(-1)!.id
}

describe('multi-taker bounty money', () => {
  it('pays eighty percent to the chosen delivery and splits the rest', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    takeBounty(w.built.mint, w.secondId, w.bounty)
    const first = deliver(w, w.firstId, 'first')
    const second = deliver(w, w.secondId, 'second')
    const settled = settleBounty(w.built.mint, w.posterId, w.bounty, second) as View
    expect(settled.status).toBe('settled')
    expect(settled.bestDeliveryId).toBe(second)
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.secondId)).toBe(8)
    expect(await balance(w.built, w.firstId)).toBe(2)
    expect(settled.deliveries).toHaveLength(2)
  })

  it('rounds each participant down and gives the remainder to the best delivery', async () => {
    const w = await world()
    // 11 points: 20% is 2.2, one point to each of two others, best keeps 9.
    const rich = createBounty(w.built.mint, w.posterId, '大单', 11).id as string
    takeBounty(w.built.mint, w.firstId, rich)
    takeBounty(w.built.mint, w.secondId, rich)
    deliverBounty(w.built.mint, w.firstId, rich, 'a')
    const last = deliverBounty(w.built.mint, w.secondId, rich, 'b') as View
    settleBounty(w.built.mint, w.posterId, rich, last.deliveries.at(-1)!.id)
    expect(await balance(w.built, w.secondId)).toBe(9)
    expect(await balance(w.built, w.firstId)).toBe(2)
    expect(w.escrow()).toBe(10) // the first bounty is still open
  })

  it('gives everything to the only delivery', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    const only = deliver(w, w.firstId, 'only')
    settleBounty(w.built.mint, w.posterId, w.bounty, only)
    expect(await balance(w.built, w.firstId)).toBe(10)
    expect(w.escrow()).toBe(0)
  })

  it('folds an unsuitable delivery share into the best one', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    takeBounty(w.built.mint, w.secondId, w.bounty)
    const bad = deliver(w, w.firstId, 'bad')
    const good = deliver(w, w.secondId, 'good')
    const list = rejectDelivery(w.built.mint, w.posterId, w.bounty, bad) as View
    expect(list.deliveries.find((row) => row.id === bad)?.rejected).toBe(true)
    const settled = settleBounty(w.built.mint, w.posterId, w.bounty, good) as View
    expect(settled.status).toBe('settled')
    expect(await balance(w.built, w.secondId)).toBe(10)
    expect(await balance(w.built, w.firstId)).toBe(0)
    expect(() => settleBounty(w.built.mint, w.posterId, w.bounty, bad)).toThrow(/结算/)
  })

  it('refuses a rejected delivery as the best', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    const only = deliver(w, w.firstId, 'only')
    rejectDelivery(w.built.mint, w.posterId, w.bounty, only)
    expect(() => settleBounty(w.built.mint, w.posterId, w.bounty, only)).toThrow(/不合适/)
  })

  it('stops taking and delivering once settled', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    const only = deliver(w, w.firstId, 'only')
    settleBounty(w.built.mint, w.posterId, w.bounty, only)
    expect(() => takeBounty(w.built.mint, w.secondId, w.bounty)).toThrow(/结束/)
    expect(() => deliver(w, w.firstId, 'again')).toThrow(/结束/)
  })

  it('refuses a second take by the same person and a take by the poster', async () => {
    const w = await world()
    expect(() => takeBounty(w.built.mint, w.posterId, w.bounty)).toThrow(/自己/)
    takeBounty(w.built.mint, w.firstId, w.bounty)
    expect(() => takeBounty(w.built.mint, w.firstId, w.bounty)).toThrow(/接过/)
  })

  it('lets two people take and deliver concurrently', async () => {
    const w = await world()
    await Promise.all([takeBounty(w.built.mint, w.firstId, w.bounty), takeBounty(w.built.mint, w.secondId, w.bounty)])
    const deliveries = await Promise.all([
      Promise.resolve(deliverBounty(w.built.mint, w.firstId, w.bounty, 'a')),
      Promise.resolve(deliverBounty(w.built.mint, w.secondId, w.bounty, 'b')),
    ])
    expect(deliveries.map((row) => (row as View).deliveries.length)).toEqual([1, 2])
  })

  it('refunds a bounty with no delivery at the deadline, once', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    expect(w.escrow()).toBe(10)
    expect(expireBounties(w.built.mint, w.at() + 7 * DAY)).toBe(1)
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.posterId)).toBe(50)
    expect(expireBounties(w.built.mint, w.at() + 8 * DAY)).toBe(0)
  })

  it('auto-settles the earliest suitable delivery seven days after the deadline', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    takeBounty(w.built.mint, w.secondId, w.bounty)
    const early = deliver(w, w.firstId, 'early')
    w.moving.advance(DAY)
    const late = deliver(w, w.secondId, 'late')
    rejectDelivery(w.built.mint, w.posterId, w.bounty, early)
    w.moving.advance(12 * DAY)
    expect(expireBounties(w.built.mint, w.at())).toBe(0)
    expect(expireBounties(w.built.mint, w.at() + DAY)).toBe(1)
    const row = w.built.db.raw.prepare('SELECT status, best_delivery_id FROM bounties WHERE id = ?').get(w.bounty) as { status: string; best_delivery_id: string }
    expect(row.status).toBe('settled')
    expect(row.best_delivery_id).toBe(late)
    expect(await balance(w.built, w.secondId)).toBe(10)
    const notes = w.built.db.raw.prepare("SELECT user_id, title FROM notifications WHERE kind = 'mint_bounty' ORDER BY title").all() as { user_id: string; title: string }[]
    expect(notes.map((note) => note.title)).toContain('悬赏结算')
    expect(notes.some((note) => note.user_id === w.posterId && note.title.includes('结算'))).toBe(true)
  })

  it('picks the earliest suitable delivery on a restart sweep', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    takeBounty(w.built.mint, w.secondId, w.bounty)
    const early = deliver(w, w.firstId, 'early')
    deliver(w, w.secondId, 'late')
    w.moving.advance(20 * DAY)
    expect(w.built.mint.sweep()).toBeGreaterThanOrEqual(1)
    const row = w.built.db.raw.prepare('SELECT best_delivery_id FROM bounties WHERE id = ?').get(w.bounty) as { best_delivery_id: string }
    expect(row.best_delivery_id).toBe(early)
    expect(w.escrow()).toBe(0)
  })

  it('voids the escrow when every delivery was marked unsuitable', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    takeBounty(w.built.mint, w.secondId, w.bounty)
    const one = deliver(w, w.firstId, 'one')
    const two = deliver(w, w.secondId, 'two')
    rejectDelivery(w.built.mint, w.posterId, w.bounty, one)
    rejectDelivery(w.built.mint, w.posterId, w.bounty, two)
    w.moving.advance(15 * DAY)
    expect(expireBounties(w.built.mint, w.at())).toBe(1)
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.posterId)).toBe(40)
    expect(await balance(w.built, w.firstId)).toBe(0)
    const row = w.built.db.raw.prepare('SELECT status, best_delivery_id FROM bounties WHERE id = ?').get(w.bounty) as { status: string; best_delivery_id: string | null }
    expect(row).toEqual({ status: 'settled', best_delivery_id: null })
    const burn = w.built.db.raw.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM credit_entries WHERE account_id = 'burn'").get() as { n: number }
    expect(burn.n).toBe(10)
  })

  it('refunds a cancel and refuses a second one', async () => {
    const w = await world()
    cancelBounty(w.built.mint, w.posterId, w.bounty)
    expect(w.escrow()).toBe(0)
    expect(() => cancelBounty(w.built.mint, w.posterId, w.bounty)).toThrow(/结束/)
  })

  it('will not cancel after someone took or delivered', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    expect(() => cancelBounty(w.built.mint, w.posterId, w.bounty)).toThrow(/接/)
    deliver(w, w.firstId, 'ref')
    expect(() => cancelBounty(w.built.mint, w.posterId, w.bounty)).toThrow(/交付/)
    expect(w.escrow()).toBe(10)
  })

  it('folds a rejected share into the best even with three deliveries', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    takeBounty(w.built.mint, w.secondId, w.bounty)
    const adminCookie = await admin(w.built)
    await user(w.built, adminCookie, 'third')
    const thirdId = await userIdOf(w.built, 'third')
    takeBounty(w.built.mint, thirdId, w.bounty)
    const best = deliver(w, w.firstId, 'best')
    const suitable = deliver(w, w.secondId, 'suitable')
    const rejected = deliver(w, thirdId, 'rejected')
    rejectDelivery(w.built.mint, w.posterId, w.bounty, rejected)
    settleBounty(w.built.mint, w.posterId, w.bounty, best)
    expect(await balance(w.built, w.firstId)).toBe(9)
    expect(await balance(w.built, w.secondId)).toBe(1)
    expect(await balance(w.built, thirdId)).toBe(0)
    expect(suitable).not.toBe(rejected)
  })

  it('treats the exact deadline instant as closed', async () => {
    const w = await world()
    const other = createBounty(w.built.mint, w.posterId, '第二单', 1).id as string
    takeBounty(w.built.mint, w.firstId, w.bounty)
    w.moving.advance(7 * DAY)
    expect(() => takeBounty(w.built.mint, w.secondId, other)).toThrow(/截止/)
    expect(() => deliver(w, w.firstId, 'ref')).toThrow(/截止/)
    w.moving.advance(-1)
    expect(() => deliver(w, w.firstId, 'ref')).not.toThrow()
  })

  it('refuses a late decision once the auto-settle instant passed', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    const only = deliver(w, w.firstId, 'only')
    w.moving.advance(14 * DAY)
    expect(() => rejectDelivery(w.built.mint, w.posterId, w.bounty, only)).toThrow(/自动结算/)
    expect(() => settleBounty(w.built.mint, w.posterId, w.bounty, only)).toThrow(/自动结算/)
  })

  it('says participation award in the notice for non-best payments', async () => {
    const w = await world()
    takeBounty(w.built.mint, w.firstId, w.bounty)
    takeBounty(w.built.mint, w.secondId, w.bounty)
    const best = deliver(w, w.firstId, 'best')
    deliver(w, w.secondId, 'other')
    settleBounty(w.built.mint, w.posterId, w.bounty, best)
    const notes = w.built.db.raw.prepare("SELECT user_id, body FROM notifications WHERE user_id = ? AND kind = 'mint_bounty'").all(w.secondId) as { body: string }[]
    expect(notes[0]?.body).toContain('参与奖')
  })
})
