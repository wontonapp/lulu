import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import { ensureBlindMachines } from '../src/mint/blind-seed.js'
import { drawTier } from '../src/mint/blind.js'
import { ensureBlindSchema } from '../src/mint/blind-schema.js'

import {
  admin, balance, call, cleanup, clock, defaultsFixture, dirs, errorCode, grant, guest, harness, mintItem, pipelineDouble, potionsFixture, user, userIdOf,
} from './mint-helpers.js'

afterEach(cleanup)

const CHARS = ['cat', 'cat-white', 'bunny', 'hamster', 'puppy', 'koala', 'panda', 'redpanda', 'hedgehog', 'bear', 'frog', 'piglet', 'lamb', 'owl', 'lion', 'ghost', 'otter', 'seal', 'penguin', 'chick', 'axolotl', 'dragon', 'fox', 'tiger', 'calico']
const POTS = ['nod', 'shake', 'sway', 'spin', 'stretch', 'squash', 'sparkle', 'startle']

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-blind-'))
  dirs.push(root)
  const defaults = await defaultsFixture(root, CHARS.map((id) => ({ id, name: id })))
  const potions = await potionsFixture(root, POTS.map((id) => ({ id, name: id })))
  const built = await harness({ pipeline: pipelineDouble().pipeline, clock: clock(), config: { defaultsDir: defaults, defaultPotionsDir: potions } })
  await built.defaults.ensure()
  await built.activities.ensureDefaults()
  ensureBlindMachines(built.db)
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  await grant(built, adminCookie, aliceId, 200_000)
  await grant(built, adminCookie, bobId, 200_000)
  return { built, adminCookie, alice, bob, aliceId, bobId }
}

function machineId(built: Awaited<ReturnType<typeof setup>>['built'], kind: 'character' | 'transform' = 'character'): string {
  const row = built.db.raw.prepare('SELECT id FROM blind_machines WHERE kind = ? ORDER BY ord LIMIT 1').get(kind) as { id: string }
  return row.id
}

async function opens(built: Awaited<ReturnType<typeof setup>>['built'], cookie: string, machine: string, times: number): Promise<any[]> {
  const out = []
  for (let i = 0; i < times; i += 1) {
    const response = await call(built, 'POST', `/api/mint/machines/${machine}/open`, cookie, { idempotencyKey: randomUUID() })
    expect(response.statusCode, response.body).toBe(200)
    out.push(response.json())
  }
  return out
}

/** The hidden slot ships without art; this is the portrait file marker the view checks. */
function withHidden(built: Awaited<ReturnType<typeof setup>>['built']): void {
  built.db.raw.prepare("UPDATE item_definitions SET clips = ? WHERE id = 'starry-white'")
    .run(JSON.stringify([{ portrait: { fileId: 'starry-file', url: '/starry.png' } }]))
}

describe('blind machine', () => {
  it('stocks one base machine, one potion machine and the idle theme machines', async () => {
    const { built, alice } = await setup()
    const machines = (await call(built, 'GET', '/api/mint/machines', alice)).json().machines as { id: string; title: string; category: string; price: number; total: number; entries: { id: string; tier: string; material: boolean }[] }[]
    expect(machines.map((machine) => machine.id)).toEqual(['basic', 'potions'])
    const base = machines[0]!
    expect(base).toMatchObject({ title: '基础款', category: 'basic', price: 10, total: 26 })
    expect(base.entries.find((entry) => entry.id === 'dragon')?.tier).toBe('rare')
    expect(base.entries.find((entry) => entry.id === 'redpanda')?.tier).toBe('common')
    expect(base.entries.find((entry) => entry.id === 'starry-white')).toMatchObject({ tier: 'hidden', material: false })
    const potions = machines[1]!
    expect(potions).toMatchObject({ category: 'potion', price: 3 })
    expect(potions.entries).toHaveLength(8)
    expect(potions.entries.find((entry) => entry.id === 'sparkle')?.tier).toBe('hidden')
  })

  it('folds old category machines into the new ones and keeps their records', async () => {
    const { built, alice, aliceId } = await setup()
    const at = Date.now()
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, price, enabled, ord, created_at) VALUES ('plush', '毛茸茸', 'character', 10, 1, 5, ?)").run(at)
    built.db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier) VALUES ('plush', 'cat', 'common')").run()
    built.db.raw.prepare("INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, 'plush', 4, 5)").run(aliceId)
    built.db.raw.prepare("INSERT INTO avatar_frames (user_id, machine_id, created_at) VALUES (?, 'plush', ?)").run(aliceId, at)
    built.db.raw.prepare("INSERT INTO blind_opens (id, user_id, machine_id, entry_item, tier, idem, created_at) VALUES ('old-open', ?, 'plush', 'cat', 'common', 'old', ?)").run(aliceId, at)

    ensureBlindMachines(built.db)
    expect(built.db.raw.prepare("SELECT 1 FROM blind_machines WHERE id = 'plush'").get()).toBeUndefined()
    expect(built.db.raw.prepare("SELECT machine_id FROM blind_opens WHERE id = 'old-open'").get()).toEqual({ machine_id: 'basic' })
    expect(built.db.raw.prepare("SELECT since_rare FROM blind_pity WHERE user_id = ? AND machine_id = 'basic'").get(aliceId)).toEqual({ since_rare: 4 })
    expect(built.db.raw.prepare('SELECT 1 FROM avatar_frames WHERE user_id = ? AND machine_id = ?').get(aliceId, 'basic')).toBeTruthy()
    expect(((await call(built, 'GET', '/api/mint/machines', alice)).json() as { machines: { id: string }[] }).machines.some((machine) => machine.id === 'plush')).toBe(false)
  })

  it('keeps the three tiers within statistical range over 100k draws', () => {
    const counts = { common: 0, rare: 0, hidden: 0 }
    const pity = { since_rare: 0, since_hidden: 0 }
    for (let i = 0; i < 100_000; i += 1) {
      const tier = drawTier(pity, ['common', 'rare', 'hidden'])
      counts[tier] += 1
      pity.since_rare = tier === 'common' ? pity.since_rare + 1 : 0
      pity.since_hidden = tier === 'hidden' ? 0 : pity.since_hidden + 1
    }
    const ratio = (n: number): number => (n / 100_000) * 100
    expect(ratio(counts.common)).toBeGreaterThan(70)
    expect(ratio(counts.common)).toBeLessThan(80)
    expect(ratio(counts.rare + counts.hidden)).toBeGreaterThan(20)
    expect(ratio(counts.hidden)).toBeGreaterThan(5)
    expect(ratio(counts.hidden)).toBeLessThan(8)
  })

  it('forces rare on the 10th and hidden on the 30th', async () => {
    const { built, alice, aliceId } = await setup()
    withHidden(built)
    const machine = machineId(built)
    built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, ?, 9, 29)').run(aliceId, machine)
    const [first] = await opens(built, alice, machine, 1)
    expect(first.tier).toBe('hidden')
    built.db.raw.prepare('UPDATE blind_pity SET since_rare = 9, since_hidden = 0 WHERE user_id = ? AND machine_id = ?').run(aliceId, machine)
    const [second] = await opens(built, alice, machine, 1)
    expect(['rare', 'hidden']).toContain(second.tier)
  })

  it('gives another pet on a duplicate and lets one be sold, traded or gifted', async () => {
    const { built, alice, bob, aliceId } = await setup()
    const machine = machineId(built)
    built.db.raw.prepare("DELETE FROM blind_entries WHERE machine_id = ? AND item_id != 'cat'").run(machine)
    const [first] = await opens(built, alice, machine, 1)
    const [again] = await opens(built, alice, machine, 1)
    expect(again.duplicate).toBe(true)
    const firstPet = first.pet!.id as string
    const secondPet = again.pet!.id as string
    expect(secondPet).not.toBe(firstPet)
    expect(built.db.raw.prepare("SELECT COUNT(*) AS n FROM pets WHERE owner_id = ? AND character_id = 'cat' AND status = 'active'").get(aliceId)).toEqual({ n: 2 })

    const listed = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: firstPet, price: 5 })
    expect(listed.statusCode, listed.body).toBe(201)
    const cancelled = await call(built, 'POST', `/api/mint/resale/${(listed.json() as { id: string }).id}/cancel`, alice)
    expect(cancelled.statusCode, cancelled.body).toBe(200)
    await mintItem(built, bob, 'character', { name: '备乙' })
    await mintItem(built, bob, 'character', { name: '乙' })
    const bobPet = await petNamed(built, bob, '乙')
    const offer = await call(built, 'POST', '/api/mint/trades', alice, { giveKind: 'pet', giveId: firstPet, wantKind: 'pet', wantId: bobPet, to: 'bob' })
    expect(offer.statusCode, offer.body).toBe(201)
    const sent = await call(built, 'POST', '/api/mint/gift', alice, { kind: 'pet', id: secondPet, to: 'bob' })
    expect(sent.statusCode, sent.body).toBe(200)
    expect((built.db.raw.prepare('SELECT owner_id FROM pets WHERE id = ?').get(firstPet) as { owner_id: string }).owner_id).toBe(aliceId)
    expect((built.db.raw.prepare('SELECT owner_id FROM pets WHERE id = ?').get(secondPet) as { owner_id: string }).owner_id).toBe(await userIdOf(built, 'bob'))
  })

  it('serves no shard endpoint or field anymore', async () => {
    const { built, alice } = await setup()
    const machine = machineId(built)
    const machines = await call(built, 'GET', '/api/mint/machines', alice)
    expect(machines.json()).not.toHaveProperty('shards')
    const opened = await call(built, 'POST', `/api/mint/machines/${machine}/open`, alice)
    expect(opened.json()).not.toHaveProperty('shards')
    const records = await call(built, 'GET', '/api/mint/opens', alice)
    expect(records.json()).not.toHaveProperty('shards')
    expect((await call(built, 'GET', '/api/mint/shards', alice)).statusCode).toBe(404)
    expect((await call(built, 'POST', '/api/mint/shards/exchange', alice, { itemId: 'cat' })).statusCode).toBe(404)
    built.db.raw.exec('CREATE TABLE shard_entries (user_id TEXT)')
    ensureBlindSchema(built.db.raw)
    expect(built.db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'shard_entries'").get()).toBeUndefined()
  })

  it('charges once for a double-click', async () => {
    const { built, alice, aliceId } = await setup()
    const machine = machineId(built)
    const before = await balance(built, aliceId)
    const key = randomUUID()
    const [a, b] = await Promise.all([
      call(built, 'POST', `/api/mint/machines/${machine}/open`, alice, { idempotencyKey: key }),
      call(built, 'POST', `/api/mint/machines/${machine}/open`, alice, { idempotencyKey: key }),
    ])
    expect(a.statusCode).toBe(200)
    expect(b.statusCode).toBe(200)
    expect(await balance(built, aliceId)).toBe(before - 10)
  })


  it('books both sides of a paid open and keeps the books at zero', async () => {
    const { built, alice, aliceId } = await setup()
    const machine = machineId(built)
    const burnBefore = built.mint.credits.balance('burn')
    await opens(built, alice, machine, 1)
    const rows = built.db.raw.prepare('SELECT tx_id, account_id, delta FROM credit_entries WHERE ref = ?').all(machine) as {
      tx_id: string
      account_id: string
      delta: number
    }[]
    expect(new Set(rows.map((row) => row.tx_id)).size).toBe(1)
    expect(rows.reduce((sum, row) => sum + row.delta, 0)).toBe(0)
    expect(rows.find((row) => row.account_id === `user:${aliceId}`)?.delta).toBe(-10)
    expect(built.mint.credits.balance('burn')).toBe(burnBefore + 10)
    const total = built.db.raw.prepare('SELECT COALESCE(SUM(delta), 0) AS total FROM credit_entries').get() as { total: number }
    expect(total.total).toBe(0)
  })

  it('keeps the unstocked hidden slot out of the draw and re-normalizes the odds', async () => {
    const { built, alice, aliceId } = await setup()
    const machine = machineId(built)
    const view = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json().machine as {
      total: number
      pity: { hiddenIn: number | null }
      entries: { tier: string; material: boolean; probability: number; portrait: string | null }[]
    }
    const hidden = view.entries.find((entry) => entry.tier === 'hidden')!
    expect(hidden).toMatchObject({ material: false, probability: 0, portrait: null })
    expect(view.pity.hiddenIn).toBeNull()
    expect(view.total).toBe(26)
    const percent = view.entries.reduce((sum, entry) => sum + entry.probability, 0)
    expect(percent).toBeGreaterThan(99)
    expect(percent).toBeLessThan(101)

    built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, ?, 0, 29)').run(aliceId, machine)
    const [opened] = await opens(built, alice, machine, 1)
    expect(opened.tier).not.toBe('hidden')
  })

  it('draws the hidden as soon as its art exists', async () => {
    const { built, alice, aliceId } = await setup()
    withHidden(built)
    const machine = machineId(built)
    const view = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json().machine as { total: number; pity: { hiddenIn: number | null } }
    expect(view.total).toBe(26)
    expect(view.pity.hiddenIn).toBe(30)
    built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, ?, 0, 29)').run(aliceId, machine)
    const [opened] = await opens(built, alice, machine, 1)
    expect(opened.tier).toBe('hidden')
    expect(opened.item.id).toBe('starry-white')
  })

  it('refuses a short purse and a closed machine', async () => {
    const { built, alice, adminCookie } = await setup()
    const machine = machineId(built)

    const dave = await user(built, adminCookie, 'dave')
    const daveId = await userIdOf(built, 'dave')
    const short = await call(built, 'POST', `/api/mint/machines/${machine}/open`, dave)
    expect(short.statusCode).toBe(409)
    expect(await balance(built, daveId)).toBe(0)
    expect(built.db.raw.prepare('SELECT COUNT(*) AS n FROM blind_opens WHERE user_id = ?').get(daveId)).toEqual({ n: 0 })

    built.db.raw.prepare('UPDATE blind_machines SET enabled = 0 WHERE id = ?').run(machine)
    const closed = await call(built, 'POST', `/api/mint/machines/${machine}/open`, alice)
    expect(closed.statusCode).toBe(404)
  })

  it('never falls to an empty tier when admin stock changes mid-flight', async () => {
    const { built, alice, aliceId } = await setup()
    const machine = machineId(built)
    built.db.raw.prepare("UPDATE blind_entries SET tier = 'common' WHERE machine_id = ? AND tier = 'rare'").run(machine)
    built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, ?, 9, 0)').run(aliceId, machine)
    const [opened] = await opens(built, alice, machine, 1)
    expect(opened.tier).toBe('common')
    expect(opened.item.id).toBeTruthy()
  })

  it('gives the daily task its points instead of a ticket', async () => {
    const { built, alice, aliceId } = await setup()
    const before = await balance(built, aliceId)
    // A used task today makes the daily activity eligible.
    const created = await call(built, 'POST', '/api/tasks', alice, { prompt: '你好' })
    expect(created.statusCode).toBeLessThan(300)
    const taskId = (created.json() as { task: { id: string } }).task.id
    built.db.addMessage({ id: randomUUID(), taskId, role: 'assistant', text: '好', seq: 1 })
    const claim = await call(built, 'POST', '/api/activities/daily-task/claim', alice)
    expect(claim.statusCode, claim.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(before + 1)
    const again = await call(built, 'POST', '/api/activities/daily-task/claim', alice)
    expect(again.statusCode).toBe(409)
    const credits = await call(built, 'GET', '/api/mint/credits', alice)
    expect(credits.json()).not.toHaveProperty('vouchers')
  })
})

describe('gift trade resale', () => {
  it('sells only user designs directly; an opened official pet can still be resold', async () => {
    const { built, alice, aliceId } = await setup()
    const before = await balance(built, aliceId)
    const direct = await call(built, 'POST', '/api/mint/items/puppy/buy', alice)
    expect(errorCode(direct)).toBe('gacha_only')
    expect(await balance(built, aliceId)).toBe(before)

    const [opened] = await opens(built, alice, machineId(built), 2)
    expect(await balance(built, aliceId)).toBe(before - 20)
    const listed = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: opened.pet.id, price: 5 })
    expect(listed.statusCode, listed.body).toBe(201)
  })

  it('gifts a pet, refuses the last pet and the starter', async () => {
    const { built, alice, bob, adminCookie } = await setup()
    const carol = await user(built, adminCookie, 'carol')
    await grant(built, adminCookie, await userIdOf(built, 'carol'), 200)
    const starter = await call(built, 'GET', '/api/mint/starter', alice)
    const role = (starter.json() as { roles: { id: string }[] }).roles[0]!
    const picked = await call(built, 'POST', `/api/mint/starter/${role.id}`, alice)
    expect(picked.statusCode, picked.body).toBe(201)
    const starterPet = (picked.json() as { pet: { id: string } }).pet.id
    await mintItem(built, alice, 'character', { name: '备' })
    const starterGift = await call(built, 'POST', '/api/mint/gift', alice, { kind: 'pet', id: starterPet, to: 'bob' })
    expect(starterGift.statusCode).toBe(409)
    const first = await mintItem(built, alice, 'character', { name: '甲' })
    const second = await mintItem(built, alice, 'character', { name: '乙' })
    const before = (await call(built, 'GET', '/api/mint/pets', bob)).json() as { pets: unknown[] }
    const sent = await call(built, 'POST', '/api/mint/gift', alice, { kind: 'pet', id: second.petId, to: 'bob' })
    expect(sent.statusCode, sent.body).toBe(200)
    const after = (await call(built, 'GET', '/api/mint/pets', bob)).json() as { pets: unknown[] }
    expect(after.pets.length).toBe(before.pets.length + 1)
    void first
    const solo = await mintItem(built, carol, 'character', { name: '独苗' })
    const lasted = await call(built, 'POST', '/api/mint/gift', carol, { kind: 'pet', id: solo.petId, to: 'alice' })
    expect(lasted.statusCode).toBe(409)
  })

  it('swaps two pets on accept and voids when one is gone', async () => {
    const { built, alice, bob } = await setup()
    const warm = await mintItem(built, alice, 'character', { name: '备' })
    const petCount = ((await call(built, 'GET', '/api/mint/pets', alice)).json() as { pets: unknown[] }).pets.length
    expect(petCount, JSON.stringify(warm)).toBeGreaterThan(0)
    const a = await mintItem(built, alice, 'character', { name: '甲' })
    await mintItem(built, bob, 'character', { name: '备乙' })
    const b = await mintItem(built, bob, 'character', { name: '乙' })
    const alicePetsNow = ((await call(built, 'GET', '/api/mint/pets', alice)).json() as { pets: unknown[] }).pets.length
    expect(alicePetsNow).toBeGreaterThan(1)
    const offer = await call(built, 'POST', '/api/mint/trades', alice, { giveKind: 'pet', giveId: a.petId!, wantKind: 'pet', wantId: b.petId!, to: 'bob' })
    expect(offer.statusCode, offer.body).toBe(201)
    const id = (offer.json() as { id: string }).id
    const accepted = await call(built, 'POST', `/api/mint/trades/${id}`, bob, { accept: true })
    expect(accepted.statusCode, accepted.body).toBe(200)
    const alicePets = ((await call(built, 'GET', '/api/mint/pets', alice)).json() as { pets: { id: string }[] }).pets
    expect(alicePets.some((pet) => pet.id === b.petId)).toBe(true)

    const c = await mintItem(built, alice, 'character', { name: '丙' })
    const d = await mintItem(built, bob, 'character', { name: '丁' })
    const second = await call(built, 'POST', '/api/mint/trades', alice, { giveKind: 'pet', giveId: c.petId!, wantKind: 'pet', wantId: d.petId!, to: 'bob' })
    const secondId = (second.json() as { id: string }).id
    built.db.raw.prepare('DELETE FROM pets WHERE id = ?').run(c.petId!)
    const voided = await call(built, 'POST', `/api/mint/trades/${secondId}`, bob, { accept: true })
    expect(voided.statusCode).toBe(409)
    expect(built.db.raw.prepare('SELECT status FROM trades WHERE id = ?').get(secondId)).toEqual({ status: 'void' })
    const again = await call(built, 'POST', `/api/mint/trades/${secondId}`, bob, { accept: true })
    expect(again.statusCode).toBe(404)
  })

  it('sells a pet once, credits both sides, second buyer loses', async () => {
    const { built, alice, bob, aliceId, bobId, adminCookie } = await setup()
    const carol = await user(built, adminCookie, 'carol')
    const carolId = await userIdOf(built, 'carol')
    await grant(built, adminCookie, carolId, 1000)
    await mintItem(built, alice, 'character', { name: '备' })
    const pet = await mintItem(built, alice, 'character', { name: '戊' })
    const listed = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: pet.petId!, price: 30 })
    expect(listed.statusCode, listed.body).toBe(201)
    const id = (listed.json() as { id: string }).id
    const aliceBefore = await balance(built, aliceId)
    const bobBefore = await balance(built, bobId)
    const [one, two] = await Promise.all([
      call(built, 'POST', `/api/mint/resale/${id}/buy`, bob),
      call(built, 'POST', `/api/mint/resale/${id}/buy`, carol),
    ])
    const codes = [one.statusCode, two.statusCode].sort()
    expect(codes).toEqual([200, 409])
    expect(await balance(built, aliceId)).toBe(aliceBefore + 30)
    const winner = one.statusCode === 200 ? bobId : carolId
    expect(await balance(built, winner)).toBe((one.statusCode === 200 ? bobBefore : 1000) - 30)
  }, 60_000)

  it('declines or cancels a trade and keeps the assets put', async () => {
    const { built, alice, bob, adminCookie } = await setup()
    const carol = await user(built, adminCookie, 'carol')
    await mintItem(built, alice, 'character', { name: '备' })
    await mintItem(built, alice, 'character', { name: '要换' })
    await mintItem(built, bob, 'character', { name: '备二' })
    await mintItem(built, bob, 'character', { name: '换到' })
    const giveId = await petNamed(built, alice, '要换')
    const wantId = await petNamed(built, bob, '换到')
    const offer = await call(built, 'POST', '/api/mint/trades', alice, { giveKind: 'pet', giveId, wantKind: 'pet', wantId, to: 'bob' })
    const id = (offer.json() as { id: string }).id

    const outsider = await call(built, 'POST', `/api/mint/trades/${id}`, carol, { accept: true })
    expect(outsider.statusCode).toBe(403)
    const declined = await call(built, 'POST', `/api/mint/trades/${id}`, bob, { accept: false })
    expect(declined.statusCode, declined.body).toBe(200)
    expect(built.db.raw.prepare('SELECT status FROM trades WHERE id = ?').get(id)).toEqual({ status: 'declined' })
    const pets = (await call(built, 'GET', '/api/mint/pets', alice)).json() as { pets: { id: string }[] }
    expect(pets.pets.some((pet) => pet.id === giveId)).toBe(true)

    const second = await call(built, 'POST', '/api/mint/trades', alice, { giveKind: 'pet', giveId, wantKind: 'pet', wantId, to: 'bob' })
    const secondId = (second.json() as { id: string }).id
    const byTarget = await built.app.inject({ method: 'DELETE', url: `/api/mint/trades/${secondId}`, headers: { cookie: bob } })
    expect(byTarget.statusCode).toBe(404)
    const cancelled = await built.app.inject({ method: 'DELETE', url: `/api/mint/trades/${secondId}`, headers: { cookie: alice } })
    expect(cancelled.statusCode, cancelled.body).toBe(200)
    expect(built.db.raw.prepare('SELECT status FROM trades WHERE id = ?').get(secondId)).toEqual({ status: 'cancelled' })
  }, 60_000)

  it('gifts a potion and resells one', async () => {
    const { built, alice, bob } = await setup()
    const moves = machineId(built, 'transform')
    await opens(built, alice, moves, 1)
    const inventory = (await call(built, 'GET', '/api/mint/potions', alice)).json() as { potions: { id: string }[] }
    expect(inventory.potions.length).toBe(1)
    const potionId = inventory.potions[0]!.id
    const sent = await call(built, 'POST', '/api/mint/gift', alice, { kind: 'potion', id: potionId, to: 'bob' })
    expect(sent.statusCode, sent.body).toBe(200)
    const bobPots = (await call(built, 'GET', '/api/mint/potions', bob)).json() as { potions: { id: string }[] }
    expect(bobPots.potions.some((potion) => potion.id === potionId)).toBe(true)

    await opens(built, alice, moves, 1)
    const again = (await call(built, 'GET', '/api/mint/potions', alice)).json() as { potions: { id: string }[] }
    const sellId = again.potions[0]!.id
    const listed = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'potion', id: sellId, price: 4 })
    expect(listed.statusCode, listed.body).toBe(201)
    const listingId = (listed.json() as { id: string }).id
    const bought = await call(built, 'POST', `/api/mint/resale/${listingId}/buy`, bob)
    expect(bought.statusCode, bought.body).toBe(200)
    const after = (await call(built, 'GET', '/api/mint/potions', bob)).json() as { potions: { id: string }[] }
    expect(after.potions.some((potion) => potion.id === sellId)).toBe(true)
  })

  it('refuses a short buyer, the seller and a second listing', async () => {
    const { built, alice, adminCookie } = await setup()
    const broke = await user(built, adminCookie, 'frank')
    await mintItem(built, alice, 'character', { name: '备' })
    const pet = await mintItem(built, alice, 'character', { name: '在卖' })
    const listed = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: pet.petId!, price: 30 })
    const id = (listed.json() as { id: string }).id
    const short = await call(built, 'POST', `/api/mint/resale/${id}/buy`, broke)
    expect(short.statusCode).toBe(409)
    const self = await call(built, 'POST', `/api/mint/resale/${id}/buy`, alice)
    expect(self.statusCode).toBe(409)
    const twice = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: pet.petId!, price: 5 })
    expect(twice.statusCode).toBe(409)
  })
})


async function petNamed(built: Awaited<ReturnType<typeof setup>>['built'], cookie: string, name: string): Promise<string> {
  const pets = (await call(built, 'GET', '/api/mint/pets', cookie)).json() as { pets: { id: string; name: string }[] }
  return pets.pets.find((pet) => pet.name === name)!.id
}

describe('hand-over surfaces', () => {
  it('reports the collection progress with each open', async () => {
    const { built, alice } = await setup()
    const machine = machineId(built)
    const [first] = await opens(built, alice, machine, 1)
    const view = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json() as { machine: { entries: { owned: boolean }[] } }
    expect(first.progress.total).toBe(view.machine.entries.length)
    expect(first.progress.owned).toBe(1)
    expect(view.machine.entries.filter((entry) => entry.owned)).toHaveLength(1)
  })

  it('lists your own listing and cancels it', async () => {
    const { built, alice, bob } = await setup()
    await mintItem(built, alice, 'character', { name: '备' })
    await mintItem(built, alice, 'character', { name: '在卖' })
    const petId = await petNamed(built, alice, '在卖')
    const listed = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: petId, price: 8 })
    expect(listed.statusCode, listed.body).toBe(201)
    const id = (listed.json() as { id: string }).id
    const mine = (await call(built, 'GET', '/api/mint/resale', alice)).json() as { listings: { id: string; mine: boolean; price: number }[] }
    expect(mine.listings).toContainEqual(expect.objectContaining({ id, mine: true, price: 8 }))
    const theirs = (await call(built, 'GET', '/api/mint/resale', bob)).json() as { listings: { id: string; mine: boolean }[] }
    expect(theirs.listings.find((row) => row.id === id)?.mine).toBe(false)
    const cancelled = await call(built, 'POST', `/api/mint/resale/${id}/cancel`, alice)
    expect(cancelled.statusCode, cancelled.body).toBe(200)
    const after = (await call(built, 'GET', '/api/mint/resale', alice)).json() as { listings: { id: string }[] }
    expect(after.listings.some((row) => row.id === id)).toBe(false)
  })

  it('shows both sides of a trade and names them in the notification', async () => {
    const { built, alice, bob, bobId } = await setup()
    await mintItem(built, alice, 'character', { name: '备' })
    await mintItem(built, alice, 'character', { name: '小松鼠' })
    await mintItem(built, bob, 'character', { name: '三花的备' })
    await mintItem(built, bob, 'character', { name: '三花' })
    const giveId = await petNamed(built, alice, '小松鼠')
    const wantId = await petNamed(built, bob, '三花')
    const offer = await call(built, 'POST', '/api/mint/trades', alice, { giveKind: 'pet', giveId, wantKind: 'pet', wantId, to: 'bob' })
    expect(offer.statusCode, offer.body).toBe(201)
    const list = (await call(built, 'GET', '/api/mint/trades', bob)).json() as { trades: { give: { name: string; portrait: unknown }; want: { name: string } }[] }
    expect(list.trades[0]?.give.name).toBe('小松鼠')
    expect(list.trades[0]?.want.name).toBe('三花')
    expect(list.trades[0]?.give).toHaveProperty('portrait')
    const note = built.db.raw.prepare('SELECT body FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(bobId) as { body: string }
    expect(note.body).toContain('小松鼠')
    expect(note.body).toContain('三花')
  })

  it('flags the starter cat before a transfer is attempted', async () => {
    const { built, alice, bob } = await setup()
    const starter = await call(built, 'GET', '/api/mint/starter', alice)
    const role = (starter.json() as { roles: { id: string }[] }).roles[0]!
    expect(starter.statusCode, starter.body).toBe(200)
    const picked = await call(built, 'POST', `/api/mint/starter/${role.id}`, alice)
    expect(picked.statusCode, picked.body).toBe(201)
    const starterPet = (picked.json() as { pet: { id: string } }).pet.id
    await mintItem(built, alice, 'character', { name: '别的' })
    const otherId = await petNamed(built, alice, '别的')
    const listed = (await call(built, 'GET', '/api/mint/users/alice/assets', bob)).json() as { pets: { id: string; transferable: boolean; reason: string | null }[] }
    expect(listed.pets.find((pet) => pet.id === starterPet)).toMatchObject({ transferable: false, reason: '小花、小白、小灰不能转手' })
    expect(listed.pets.find((pet) => pet.id === otherId)?.transferable).toBe(true)
  })

  it('returns the bought name for the toast', async () => {
    const { built, alice, bob, adminCookie } = await setup()
    await grant(built, adminCookie, await userIdOf(built, 'bob'), 100)
    await mintItem(built, alice, 'character', { name: '备' })
    await mintItem(built, alice, 'character', { name: '买到' })
    const petId = await petNamed(built, alice, '买到')
    const listed = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: petId, price: 5 })
    expect(listed.statusCode, listed.body).toBe(201)
    const id = (listed.json() as { id: string }).id
    const bought = await call(built, 'POST', `/api/mint/resale/${id}/buy`, bob)
    expect(bought.statusCode, bought.body).toBe(200)
    expect((bought.json() as { name: string }).name).toBe('买到')
  })
})

describe('admin machines', () => {
  it('lists entries with a 384 thumbnail', async () => {
    const { built, adminCookie } = await setup()
    const response = await call(built, 'GET', '/api/admin/blind/machines', adminCookie)
    expect(response.statusCode, response.body).toBe(200)
    const machines = (response.json() as { machines: { entries: { itemId: string; portrait: string; portraitSmall: string | null }[] }[] }).machines
    const entry = machines.flatMap((machine) => machine.entries).find((one) => one.itemId === 'cat')!
    expect(entry.portraitSmall).toBeTruthy()
    expect(entry.portraitSmall).not.toBe(entry.portrait)
    const thumb = await built.app.inject({ method: 'GET', url: entry.portraitSmall!, headers: { cookie: adminCookie } })
    expect(thumb.statusCode).toBe(200)
    expect(thumb.headers['content-type']).toBe('image/webp')
  })
  it('lets an admin build, colour, stock and toggle a theme machine; users cannot', async () => {
    const { built, adminCookie, alice } = await setup()
    const body = { title: '测试主题', kind: 'character', category: 'theme', color: '#123456', price: 10, enabled: false }
    const forbidden = await call(built, 'POST', '/api/admin/blind/machines', alice, body)
    expect(forbidden.statusCode).toBe(403)

    const created = await call(built, 'POST', '/api/admin/blind/machines', adminCookie, body)
    expect(created.statusCode, created.body).toBe(201)
    const id = (created.json() as { id: string }).id
    const hidden = await call(built, 'POST', `/api/admin/blind/machines/${id}/entry`, adminCookie, { itemId: 'cat', tier: 'hidden' })
    expect(hidden.statusCode, hidden.body).toBe(200)
    expect(((await call(built, 'GET', '/api/mint/machines', alice)).json() as { machines: { id: string }[] }).machines.some((machine) => machine.id === id)).toBe(false)

    const edited = await call(built, 'POST', '/api/admin/blind/machines', adminCookie, { ...body, id, title: '改名主题', color: '#654321', enabled: true })
    expect(edited.statusCode, edited.body).toBe(201)
    const listed = (await call(built, 'GET', '/api/mint/machines', alice)).json().machines as { id: string; title: string; color: string; entries: { id: string; tier: string }[] }[]
    const machine = listed.find((row) => row.id === id)!
    expect(machine).toMatchObject({ title: '改名主题', color: '#654321' })
    expect(machine.entries).toEqual([expect.objectContaining({ id: 'cat', tier: 'hidden' })])
    const opened = await call(built, 'POST', `/api/mint/machines/${id}/open`, alice)
    expect(opened.statusCode, opened.body).toBe(200)
    expect(opened.json()).toMatchObject({ tier: 'hidden', item: { id: 'cat' } })
  })
})
