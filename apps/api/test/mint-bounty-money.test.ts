import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { cancelBounty, createBounty, deliverBounty, viewBounty, expireBounties, expireBountiesForMint, rejectDelivery, settleBounty, takeBounty } from '../src/bounties/service.js'
import { admin, balance, cleanup, clock, fakeAgent, grant, harness, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

const DAY = 86_400_000

type View = Record<string, unknown> & { id: string; status: string; bestDeliveryId: string | null; deliveries: { id: string; rejected: boolean }[] }

async function world() {
  const moving = clock()
  const built = await harness({ agent: fakeAgent(), clock: moving, config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
  const adminCookie = await admin(built)
  const poster = await user(built, adminCookie, 'poster')
  const first = await user(built, adminCookie, 'first')
  const second = await user(built, adminCookie, 'second')
  const posterId = await userIdOf(built, 'poster')
  const firstId = await userIdOf(built, 'first')
  const secondId = await userIdOf(built, 'second')
  const ctx: import('../src/bounties/service.js').BountyCtx = {
    db: built.db, credits: built.mint.credits, tasks: built.tasks,
    artifactsDir: built.config.artifactsDir, bountyDir: path.join(built.config.dataDir, 'bounties'), mintMediaDir: built.config.mintMediaDir,
    now: () => built.mint.now(), tx: (work) => built.mint.tx(work),
  }
  await grant(built, adminCookie, posterId, 50)
  const escrow = (): number => built.mint.credits.balance('escrow')
  const at = (): number => built.mint.now()
  const bounty = createBounty(ctx, posterId, { title: '工', description: 'x', reward: 10 }).id as string
  return { built, ctx, posterId, firstId, secondId, bounty, escrow, at, moving, poster, first, second }
}

async function deliver(w: Awaited<ReturnType<typeof world>>, takerId: string, ref: string, bounty = w.bounty): Promise<string> {
  const taskId = `t-${randomUUID()}`
  w.built.db.createTask({ id: taskId, userId: takerId, title: ref, prompt: ref, status: 'done' })
  const file = path.join(w.built.config.storageRoot, `${taskId}.txt`)
  await writeFile(file, ref)
  w.built.db.addDeliverable({ id: `d-${taskId}`, taskId, path: file, name: `${ref}.txt`, size: ref.length, mime: 'text/plain' })
  const delivery = await deliverBounty(w.ctx, takerId, bounty, { items: [{ kind: 'file', ref: `deliverable:d-${taskId}` }] }) as { id: string }
  return delivery.id
}

describe('multi-taker bounty money', () => {
  it('pays eighty percent to the chosen delivery and splits the rest', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    takeBounty(w.ctx, w.secondId, w.bounty)
    const first = await deliver(w, w.firstId, 'first')
    const second = await deliver(w, w.secondId, 'second')
    const settled = settleBounty(w.ctx, w.posterId, w.bounty, second) as unknown as { bounty: View; payouts: { to: { id: string } | 'poster'; amount: number; reason: string }[] }
    expect(settled.bounty.status).toBe('settled')
    expect(settled.payouts[0]).toMatchObject({ to: { id: w.secondId }, reason: 'best' })
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.secondId)).toBe(8)
    expect(await balance(w.built, w.firstId)).toBe(2)
  })

  it('rounds each participant down and gives the remainder to the best delivery', async () => {
    const w = await world()
    // 11 points: 20% is 2.2, one point to each of two others, best keeps 9.
    const rich = createBounty(w.ctx, w.posterId, { title: '大单', description: 'x', reward: 11 }).id as string
    takeBounty(w.ctx, w.firstId, rich)
    takeBounty(w.ctx, w.secondId, rich)
    await deliver(w, w.firstId, 'a', rich)
    const last = await deliver(w, w.secondId, 'b', rich)
    settleBounty(w.ctx, w.posterId, rich, last)
    expect(await balance(w.built, w.secondId)).toBe(9)
    expect(await balance(w.built, w.firstId)).toBe(2)
    expect(w.escrow()).toBe(10) // the first bounty is still open
  })

  it('gives everything to the only delivery', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    const only = await deliver(w, w.firstId, 'only')
    settleBounty(w.ctx, w.posterId, w.bounty, only)
    expect(await balance(w.built, w.firstId)).toBe(10)
    expect(w.escrow()).toBe(0)
  })

  it('folds an unsuitable delivery share into the best one', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    takeBounty(w.ctx, w.secondId, w.bounty)
    const bad = await deliver(w, w.firstId, 'bad')
    const good = await deliver(w, w.secondId, 'good')
    rejectDelivery(w.ctx, w.posterId, w.bounty, bad, '不合适')
    expect((w.ctx.db.raw.prepare('SELECT rejected FROM bounty_deliveries WHERE id = ?').get(bad) as { rejected: number }).rejected).toBe(1)
    const settled = settleBounty(w.ctx, w.posterId, w.bounty, good) as unknown as { bounty: View; payouts: unknown[] }
    expect(settled.bounty.status).toBe('settled')
    expect(await balance(w.built, w.secondId)).toBe(10)
    expect(await balance(w.built, w.firstId)).toBe(0)
    expect(() => settleBounty(w.ctx, w.posterId, w.bounty, bad)).toThrow(/结算/)
  })

  it('refuses a rejected delivery as the best', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    const only = await deliver(w, w.firstId, 'only')
    rejectDelivery(w.ctx, w.posterId, w.bounty, only, '不合适')
    expect(() => settleBounty(w.ctx, w.posterId, w.bounty, only)).toThrow(/不合适/)
  })

  it('stops taking and delivering once settled', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    const only = await deliver(w, w.firstId, 'only')
    settleBounty(w.ctx, w.posterId, w.bounty, only)
    expect(() => takeBounty(w.ctx, w.secondId, w.bounty)).toThrow(/结束/)
    await expect(deliver(w, w.firstId, 'again')).rejects.toThrow(/结束/)
  })

  it('refuses a second take by the same person and a take by the poster', async () => {
    const w = await world()
    expect(() => takeBounty(w.ctx, w.posterId, w.bounty)).toThrow(/自己/)
    takeBounty(w.ctx, w.firstId, w.bounty)
    expect(() => takeBounty(w.ctx, w.firstId, w.bounty)).toThrow(/接过/)
  })

  it('lets two people take and deliver concurrently', async () => {
    const w = await world()
    await Promise.all([takeBounty(w.ctx, w.firstId, w.bounty), takeBounty(w.ctx, w.secondId, w.bounty)])
    await Promise.all([deliver(w, w.firstId, 'a'), deliver(w, w.secondId, 'b')])
    const view = viewBounty(w.ctx, w.built.db.raw.prepare('SELECT * FROM bounties WHERE id = ?').get(w.bounty) as never, w.posterId) as unknown as View
    expect(view.deliveries).toBe(2)
  })

  it('refunds a bounty with no delivery at the deadline, once', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    expect(w.escrow()).toBe(10)
    expect(expireBounties(w.ctx, w.at() + 7 * DAY)).toBe(1)
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.posterId)).toBe(50)
    expect(expireBounties(w.ctx, w.at() + 8 * DAY)).toBe(0)
  })

  it('auto-settles the earliest suitable delivery seven days after the deadline', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    takeBounty(w.ctx, w.secondId, w.bounty)
    const early = await deliver(w, w.firstId, 'early')
    w.moving.advance(DAY)
    const late = await deliver(w, w.secondId, 'late')
    rejectDelivery(w.ctx, w.posterId, w.bounty, early, '不合适')
    w.moving.advance(12 * DAY)
    expect(expireBounties(w.ctx, w.at())).toBe(0)
    expect(expireBounties(w.ctx, w.at() + DAY)).toBe(1)
    const row = w.built.db.raw.prepare('SELECT status, best_delivery_id FROM bounties WHERE id = ?').get(w.bounty) as { status: string; best_delivery_id: string }
    expect(row.status).toBe('settled')
    expect(row.best_delivery_id).toBe(late)
    expect(await balance(w.built, w.secondId)).toBe(10)
    const notes = w.built.db.raw.prepare("SELECT user_id, title FROM notifications WHERE kind = 'bounty_settled' ORDER BY title").all() as { user_id: string; title: string }[]
    expect(notes.map((note) => note.title)).toContain('悬赏结算')
    expect(notes.some((note) => note.user_id === w.posterId && note.title.includes('结算'))).toBe(true)
  })

  it('picks the earliest suitable delivery on a restart sweep', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    takeBounty(w.ctx, w.secondId, w.bounty)
    const early = await deliver(w, w.firstId, 'early')
    await deliver(w, w.secondId, 'late')
    w.moving.advance(20 * DAY)
    expect(w.built.mint.sweep()).toBeGreaterThanOrEqual(1)
    const row = w.built.db.raw.prepare('SELECT best_delivery_id FROM bounties WHERE id = ?').get(w.bounty) as { best_delivery_id: string }
    expect(row.best_delivery_id).toBe(early)
    expect(w.escrow()).toBe(0)
  })

  it('voids the escrow when every delivery was marked unsuitable', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    takeBounty(w.ctx, w.secondId, w.bounty)
    const one = await deliver(w, w.firstId, 'one')
    const two = await deliver(w, w.secondId, 'two')
    rejectDelivery(w.ctx, w.posterId, w.bounty, one, '不合适')
    rejectDelivery(w.ctx, w.posterId, w.bounty, two, '不合适')
    w.moving.advance(15 * DAY)
    expect(expireBounties(w.ctx, w.at())).toBe(1)
    expect(w.escrow()).toBe(0)
    expect(await balance(w.built, w.posterId)).toBe(50)
    expect(await balance(w.built, w.firstId)).toBe(0)
    const row = w.built.db.raw.prepare('SELECT status, best_delivery_id FROM bounties WHERE id = ?').get(w.bounty) as { status: string; best_delivery_id: string | null }
    expect(row).toEqual({ status: 'expired', best_delivery_id: null })
  })

  it('refunds a cancel and refuses a second one', async () => {
    const w = await world()
    cancelBounty(w.ctx, w.posterId, w.bounty)
    expect(w.escrow()).toBe(0)
    expect(() => cancelBounty(w.ctx, w.posterId, w.bounty)).toThrow(/结束/)
  })

  it('will not cancel after someone took or delivered', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    expect(() => cancelBounty(w.ctx, w.posterId, w.bounty)).toThrow(/接/)
    await deliver(w, w.firstId, 'ref')
    expect(() => cancelBounty(w.ctx, w.posterId, w.bounty)).toThrow(/交付/)
    expect(w.escrow()).toBe(10)
  })

  it('folds a rejected share into the best even with three deliveries', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    takeBounty(w.ctx, w.secondId, w.bounty)
    const adminCookie = await admin(w.built)
    await user(w.built, adminCookie, 'third')
    const thirdId = await userIdOf(w.built, 'third')
    takeBounty(w.ctx, thirdId, w.bounty)
    const best = await deliver(w, w.firstId, 'best')
    const suitable = await deliver(w, w.secondId, 'suitable')
    const rejected = await deliver(w, thirdId, 'rejected')
    rejectDelivery(w.ctx, w.posterId, w.bounty, rejected, '不合适')
    settleBounty(w.ctx, w.posterId, w.bounty, best)
    expect(await balance(w.built, w.firstId)).toBe(9)
    expect(await balance(w.built, w.secondId)).toBe(1)
    expect(await balance(w.built, thirdId)).toBe(0)
    expect(suitable).not.toBe(rejected)
  })

  it('treats the exact deadline instant as closed', async () => {
    const w = await world()
    const other = createBounty(w.ctx, w.posterId, { title: '第二单', description: 'x', reward: 1 }).id as string
    takeBounty(w.ctx, w.firstId, w.bounty)
    w.moving.advance(7 * DAY)
    expect(() => takeBounty(w.ctx, w.secondId, other)).toThrow(/截止/)
    await expect(deliver(w, w.firstId, 'ref')).rejects.toThrow(/截止/)
    w.moving.advance(-1)
    await expect(deliver(w, w.firstId, 'ref')).resolves.toEqual(expect.any(String))
  })

  it('refuses a late decision once the auto-settle instant passed', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    const only = await deliver(w, w.firstId, 'only')
    w.moving.advance(14 * DAY)
    expect(() => rejectDelivery(w.ctx, w.posterId, w.bounty, only, '不合适')).toThrow(/自动结算/)
    expect(() => settleBounty(w.ctx, w.posterId, w.bounty, only)).toThrow(/自动结算/)
  })

  it('says participation award in the notice for non-best payments', async () => {
    const w = await world()
    takeBounty(w.ctx, w.firstId, w.bounty)
    takeBounty(w.ctx, w.secondId, w.bounty)
    const best = await deliver(w, w.firstId, 'best')
    await deliver(w, w.secondId, 'other')
    settleBounty(w.ctx, w.posterId, w.bounty, best)
    const notes = w.built.db.raw.prepare("SELECT user_id, body FROM notifications WHERE user_id = ? AND kind = 'bounty_settled'").all(w.secondId) as { body: string }[]
    expect(notes[0]?.body).toContain('参与奖')
  })
})
