import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import { BODY_CHARACTERS } from '../src/mint/body-characters.js'
import { Defaults } from '../src/gen/defaults.js'
import { ensureBlindMachines } from '../src/mint/blind-seed.js'
import { drawTier, HIDDEN_PITY, RARE_PITY } from '../src/mint/blind.js'
import { ensureBlindSchema } from '../src/mint/blind-schema.js'
import type { BuiltApp } from '../src/app.js'

import {
  admin, balance, boundBalance, call, cleanup, clock, defaultsFixture, dirs, errorCode, grant, guest, harness, mintItem, pipelineDouble, potionsFixture, user, userIdOf,
} from './mint-helpers.js'

afterEach(cleanup)

const CHARS = ['theme-zodiac-1-shu', 'theme-zodiac-2-niu', 'theme-zodiac-3-she', 'theme-zodiac-4-ma', 'theme-zodiac-5-hou', 'theme-zodiac-6-zhongguolong', 'theme-zodiac-7-ji', 'theme-forest-8-songshu', 'theme-forest-9-xiaolu', 'theme-ocean-8-heto', 'theme-ocean-9-shuimu', 'theme-ocean-10-xiaojingyu', 'cat', 'cat-white', 'bunny', 'hamster', 'puppy', 'koala', 'panda', 'redpanda', 'hedgehog', 'bear', 'frog', 'piglet', 'lamb', 'owl', 'lion', 'ghost', 'otter', 'seal', 'penguin', 'chick', 'axolotl', 'dragon', 'fox', 'tiger', 'calico']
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

/** Restock a hidden slot on the base machine for pity tests. */
function withHidden(built: Awaited<ReturnType<typeof setup>>['built']): void {
  built.db.raw.prepare("UPDATE blind_entries SET tier = 'hidden' WHERE machine_id = 'basic' AND item_id = 'bunny'").run()
}

describe('blind machine', () => {
  it('opens with bound points only and spends bound money first', async () => {
    const { built, alice, bob, adminCookie } = await setup()
    const aliceId = await userIdOf(built, 'alice')
    const bobId = await userIdOf(built, 'bob')
    const machine = machineId(built)
    const aliceBefore = await balance(built, aliceId)
    expect((await call(built, 'POST', '/api/mint/admin/credits', adminCookie, { userId: aliceId, amount: 25, tradable: false })).statusCode).toBe(200)
    const onlyBound = await call(built, 'POST', `/api/mint/machines/${machine}/open`, alice, { idempotencyKey: randomUUID() })
    expect(onlyBound.statusCode, onlyBound.body).toBe(200)
    expect(await boundBalance(built, aliceId)).toBe(15)
    expect(await balance(built, aliceId)).toBe(aliceBefore)

    const bobBefore = await balance(built, bobId)
    expect((await call(built, 'POST', '/api/mint/admin/credits', adminCookie, { userId: bobId, amount: 3, tradable: false })).statusCode).toBe(200)
    const mixed = await call(built, 'POST', `/api/mint/machines/${machine}/open`, bob, { idempotencyKey: randomUUID() })
    expect(mixed.statusCode, mixed.body).toBe(200)
    expect(await boundBalance(built, bobId)).toBe(0)
    expect(await balance(built, bobId)).toBe(bobBefore - 7)
  })

  it('takes one copy per draw and drops a sold-out item from the pool', async () => {
    const { built, alice, adminCookie } = await setup()
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 100)
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, category, price, enabled, ord, created_at) VALUES ('single', '单款', 'character', 'theme', 1, 1, 99, ?)").run(Date.now())
    built.db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier) VALUES ('single', 'puppy', 'common')").run()
    built.db.raw.prepare("UPDATE item_definitions SET edition_size = 1 WHERE id = 'puppy'").run()

    const first = await call(built, 'POST', '/api/mint/machines/single/open', alice, { idempotencyKey: randomUUID() })
    expect(first.statusCode, first.body).toBe(200)
    const result = first.json() as { item: { id: string; issued: number; remaining: number }; progress: { owned: number; total: number } }
    expect(result.item.id).toBe('puppy')
    expect(result.item).toMatchObject({ issued: 1, remaining: 0 })
    expect(result.progress).toEqual({ owned: 1, total: 1 })
    expect(built.db.raw.prepare("SELECT issued, edition_size FROM item_definitions WHERE id = 'puppy'").get()).toEqual({ issued: 1, edition_size: 1 })
    const second = await call(built, 'POST', '/api/mint/machines/single/open', alice, { idempotencyKey: randomUUID() })
    expect(second.statusCode).toBe(409)
    expect(errorCode(second)).toBe('sold_out')
    expect(built.db.raw.prepare("SELECT issued FROM item_definitions WHERE id = 'puppy'").get()).toEqual({ issued: 1 })
  })

  it('stocks base, potions and the three round theme machines', async () => {
    const { built, alice } = await setup()
    const machines = (await call(built, 'GET', '/api/mint/machines', alice)).json().machines as { id: string; title: string; category: string; price: number; total: number; entries: { id: string; tier: string; material: boolean }[] }[]
    expect(machines.map((machine) => machine.id)).toEqual(['basic', 'potions', 'theme-zodiac', 'theme-forest', 'theme-ocean'])
    const base = machines[0]!
    expect(base).toMatchObject({ title: '基础款', category: 'basic', price: 10, total: 22 })
    expect(base.entries.find((entry) => entry.id === 'dragon')?.tier).toBe('rare')
    expect(base.entries.find((entry) => entry.id === 'redpanda')?.tier).toBe('common')
    expect(base.entries.some((entry) => entry.id === 'starry-white')).toBe(false)
    const potions = machines[1]!
    expect(potions).toMatchObject({ category: 'potion', price: 3 })
    expect(potions.entries).toHaveLength(8)
    expect(potions.entries.find((entry) => entry.id === 'sparkle')?.tier).toBe('hidden')

    const [zodiac, forest, ocean] = machines.slice(2)
    expect(zodiac).toMatchObject({ title: '十二生肖', total: 12 })
    expect(zodiac!.entries.find((entry) => entry.id === 'theme-zodiac-6-zhongguolong')?.tier).toBe('hidden')
    expect(zodiac!.entries.find((entry) => entry.id === 'tiger')?.tier).toBe('rare')
    expect(forest).toMatchObject({ title: '森林动物', total: 8 })
    expect(forest!.entries.find((entry) => entry.id === 'theme-forest-9-xiaolu')?.tier).toBe('hidden')
    expect(forest!.entries.find((entry) => entry.id === 'redpanda')?.tier).toBe('rare')
    expect(ocean).toMatchObject({ title: '水里的朋友', total: 8 })
    expect(ocean!.entries.find((entry) => entry.id === 'theme-ocean-9-shuimu')?.tier).toBe('hidden')
    expect(ocean!.entries.find((entry) => entry.id === 'otter')?.tier).toBe('rare')
    const expected: Record<string, string[]> = {
      'theme-zodiac': ['theme-zodiac-1-shu', 'theme-zodiac-2-niu', 'theme-zodiac-3-she', 'theme-zodiac-4-ma', 'theme-zodiac-5-hou', 'theme-zodiac-6-zhongguolong', 'theme-zodiac-7-ji', 'tiger', 'bunny', 'lamb', 'piglet', 'puppy'],
      'theme-forest': ['theme-forest-8-songshu', 'theme-forest-9-xiaolu', 'bear', 'fox', 'owl', 'hedgehog', 'redpanda', 'panda'],
      'theme-ocean': ['theme-ocean-8-heto', 'theme-ocean-9-shuimu', 'theme-ocean-10-xiaojingyu', 'penguin', 'seal', 'otter', 'axolotl', 'frog'],
    }
    for (const machine of [zodiac!, forest!, ocean!]) expect(machine.entries.map((entry) => entry.id).sort()).toEqual(expected[machine.id]!.sort())
    for (const machine of machines) expect(machine.entries.some((entry) => ['cat', 'calico', 'cat-white'].includes(entry.id))).toBe(false)
  })

  it('imports, shows and draws a manifest with no clips', async () => {
    const { built, alice } = await setup()
    const id = 'theme-zodiac-8-noclip'
    const dir = `${built.config.defaultsDir}/${id}`
    await mkdir(dir, { recursive: true })
    await writeFile(`${dir}/portrait.png`, await readFile(`${built.config.defaultsDir}/theme-zodiac-1-shu/portrait.png`))
    await writeFile(`${dir}/manifest.json`, JSON.stringify({ id, name: '静图', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
    const indexPath = `${built.config.defaultsDir}/index.json`
    const index = JSON.parse(await readFile(indexPath, 'utf8')) as { characters: Record<string, unknown>[] }
    index.characters.push({ id, name: '静图', order: index.characters.length, clips: [], pending: false })
    await writeFile(indexPath, JSON.stringify(index))
    await new Defaults(built.db, built.media, { characters: built.config.defaultsDir, potions: built.config.defaultPotionsDir }).ensure()
    const machine = 'theme-zodiac'
    built.db.raw.prepare('DELETE FROM blind_entries WHERE machine_id = ? AND item_id != ?').run(machine, id)
    built.db.raw.prepare("INSERT OR IGNORE INTO blind_entries (machine_id, item_id, tier) VALUES (?, ?, 'common')").run(machine, id)
    const view = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json().machine as { entries: { id: string; material: boolean; clip: unknown }[]; total: number }
    expect(view.total).toBe(1)
    expect(view.entries[0]).toMatchObject({ id, material: true, clip: null })
    const opened = await call(built, 'POST', `/api/mint/machines/${machine}/open`, alice, { idempotencyKey: randomUUID() })
    expect(opened.statusCode, opened.body).toBe(200)
    expect((opened.json() as { item: { id: string } }).item.id).toBe(id)
  })

  it('shows zero odds for sold-out entries and keeps progress on all slots', async () => {
    const { built, alice, adminCookie } = await setup()
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 100)
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, category, price, enabled, ord, created_at) VALUES ('odds', '概率', 'character', 'theme', 1, 1, 99, ?)").run(Date.now())
    built.db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier) VALUES ('odds', 'puppy', 'rare'), ('odds', 'cat', 'common')").run()
    built.db.raw.prepare("UPDATE item_definitions SET edition_size = 1, issued = 1 WHERE id = 'puppy'").run()
    built.db.raw.prepare("UPDATE item_definitions SET edition_size = 1, issued = 0 WHERE id = 'cat'").run()
    const machine = ((await call(built, 'GET', '/api/mint/machines/odds', alice)).json() as { machine: { entries: { id: string; probability: number }[]; pity: { rareIn: number | null } } }).machine
    expect(machine.entries.find((entry) => entry.id === 'puppy')!.probability).toBe(0)
    expect(machine.entries.find((entry) => entry.id === 'cat')!.probability).toBe(100)
    expect(machine.pity.rareIn).toBeNull()
    const opened = await call(built, 'POST', '/api/mint/machines/odds/open', alice, { idempotencyKey: randomUUID() })
    expect(opened.statusCode, opened.body).toBe(200)
    expect((opened.json() as { progress: { owned: number; total: number } }).progress).toEqual({ owned: 1, total: 2 })
    // cat is now sold out too: the machine still has slots, but nothing can be drawn.
    const empty = ((await call(built, 'GET', '/api/mint/machines/odds', alice)).json() as { machine: { entries: { probability: number }[]; pity: { rareIn: number | null; hiddenIn: number | null } } }).machine
    expect(empty.entries.map((entry) => entry.probability), JSON.stringify(empty.entries)).toEqual([0, 0])
    expect(empty.pity).toEqual({ rareIn: null, hiddenIn: null })
    const sold = await call(built, 'POST', '/api/mint/machines/odds/open', alice, { idempotencyKey: randomUUID() })
    expect(sold.statusCode).toBe(409)
    expect(errorCode(sold)).toBe('sold_out')
  })

  it('never draws a retired entry and cannot draw from a retired-only machine', async () => {
    const { built, alice, aliceId } = await setup()
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, category, price, enabled, ord, created_at) VALUES ('dead', '死款', 'character', 'theme', 1, 1, 99, ?), ('mixed', '混款', 'character', 'theme', 1, 1, 99, ?)").run(Date.now(), Date.now())
    built.db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier) VALUES ('dead', 'bunny', 'common'), ('mixed', 'bunny', 'rare'), ('mixed', 'panda', 'common')").run()
    built.db.raw.prepare("UPDATE item_definitions SET status = 'retired' WHERE id = 'bunny'").run()
    built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, ?, 9, 0)').run(aliceId, 'mixed')
    const dead = await call(built, 'POST', '/api/mint/machines/dead/open', alice, { idempotencyKey: randomUUID() })
    expect(dead.statusCode).toBe(409)
    const mixed = await call(built, 'POST', '/api/mint/machines/mixed/open', alice, { idempotencyKey: randomUUID() })
    expect(mixed.statusCode, mixed.body).toBe(200)
    expect((mixed.json() as { item: { id: string } }).item.id).toBe('panda')
    const view = ((await call(built, 'GET', '/api/mint/machines/mixed', alice)).json() as { machine: { total: number; entries: { id: string }[] } }).machine
    expect(view.total).toBe(1)
    expect(view.entries.some((entry) => entry.id === 'bunny')).toBe(false)
  })

  it('cleans a manually added retired entry on restart but keeps it if active', async () => {
    const { built, adminCookie } = await setup()
    const created = await call(built, 'POST', '/api/admin/blind/machines', adminCookie, { title: '手动', kind: 'character', category: 'theme', price: 10 })
    const id = (created.json() as { id: string }).id
    await call(built, 'POST', `/api/admin/blind/machines/${id}/entry`, adminCookie, { itemId: 'panda', tier: 'common' })
    built.db.raw.prepare("UPDATE item_definitions SET status = 'retired' WHERE id = 'panda'").run()
    ensureBlindMachines(built.db)
    expect(built.db.raw.prepare("SELECT 1 FROM blind_entries WHERE machine_id = ? AND item_id = 'panda'").get(id)).toBeUndefined()
    expect(built.db.raw.prepare("SELECT 1 FROM item_definitions WHERE id = 'panda'").get()).toBeTruthy()
  })

  it('rejects stocking a retired or frozen item', async () => {
    const { built, adminCookie } = await setup()
    const created = await call(built, 'POST', '/api/admin/blind/machines', adminCookie, { title: '拒绝', kind: 'character', category: 'theme', price: 10 })
    const id = (created.json() as { id: string }).id
    for (const status of ['retired', 'frozen']) {
      built.db.raw.prepare('UPDATE item_definitions SET status = ? WHERE id = ?').run(status, status === 'retired' ? 'panda' : 'bunny')
      const response = await call(built, 'POST', `/api/admin/blind/machines/${id}/entry`, adminCookie, { itemId: status === 'retired' ? 'panda' : 'bunny', tier: 'common' })
      expect(errorCode(response)).toBe('invalid_input')
    }
  })

  it('returns null hidden pity and keeps since_hidden still without a hidden tier', async () => {
    const { built, alice, aliceId } = await setup()
    const machine = machineId(built)
    built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, ?, 9, 5) ON CONFLICT(user_id, machine_id) DO UPDATE SET since_rare = 9, since_hidden = 5').run(aliceId, machine)
    const key = randomUUID()
    const opened = await call(built, 'POST', `/api/mint/machines/${machine}/open`, alice, { idempotencyKey: key })
    expect(opened.statusCode, opened.body).toBe(200)
    const body = opened.json() as { tier: string; item: { id: string }; pity: { rareIn: number | null; hiddenIn: number | null } }
    expect(body.tier).toBe('rare')
    expect(body.item.id).toBe('dragon')
    expect(body.pity.hiddenIn).toBeNull()
    expect(built.db.raw.prepare('SELECT since_hidden FROM blind_pity WHERE user_id = ? AND machine_id = ?').get(aliceId, machine)).toEqual({ since_hidden: 5 })
    const replay = await call(built, 'POST', `/api/mint/machines/${machine}/open`, alice, { idempotencyKey: key })
    expect((replay.json() as { pity: { hiddenIn: number | null } }).pity.hiddenIn).toBeNull()
    expect(built.db.raw.prepare('SELECT since_hidden FROM blind_pity WHERE user_id = ? AND machine_id = ?').get(aliceId, machine)).toEqual({ since_hidden: 5 })
  })

  it('does not award the frame while a sold-out slot is still missing', async () => {
    const { built, alice, adminCookie } = await setup()
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 10)
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, category, price, enabled, ord, created_at) VALUES ('frame', '框', 'character', 'theme', 1, 1, 99, ?)").run(Date.now())
    built.db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier) VALUES ('frame', 'cat', 'common'), ('frame', 'puppy', 'common'), ('frame', 'bunny', 'common')").run()
    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, source, created_at) VALUES ('mine', ?, 'cat', '小灰', 'gift', 'active', 'blind', ?)").run(aliceId, Date.now())
    built.db.raw.prepare("UPDATE item_definitions SET edition_size = 1 WHERE id IN ('cat','puppy','bunny')").run()
    built.db.raw.prepare("UPDATE item_definitions SET issued = 1 WHERE id IN ('cat','puppy')").run()
    const opened = await call(built, 'POST', '/api/mint/machines/frame/open', alice, { idempotencyKey: randomUUID() })
    expect(opened.statusCode, opened.body).toBe(200)
    expect((opened.json() as { frame: boolean }).frame).toBe(false)
    expect(built.db.raw.prepare("SELECT 1 FROM avatar_frames WHERE user_id = ? AND machine_id = 'frame'").get(aliceId)).toBeUndefined()
  })

  it('lets exactly one of two concurrent draws take the last copy', async () => {
    const { built, alice, bob, adminCookie } = await setup()
    const aliceId = await userIdOf(built, 'alice')
    const bobId = await userIdOf(built, 'bob')
    await grant(built, adminCookie, aliceId, 10)
    await grant(built, adminCookie, bobId, 10)
    const before = (await balance(built, aliceId)) + (await balance(built, bobId))
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, category, price, enabled, ord, created_at) VALUES ('race', '抢', 'character', 'theme', 1, 1, 99, ?)").run(Date.now())
    built.db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier) VALUES ('race', 'puppy', 'common')").run()
    built.db.raw.prepare("UPDATE item_definitions SET edition_size = 1 WHERE id = 'puppy'").run()
    const both = await Promise.all([
      call(built, 'POST', '/api/mint/machines/race/open', alice, { idempotencyKey: randomUUID() }),
      call(built, 'POST', '/api/mint/machines/race/open', bob, { idempotencyKey: randomUUID() }),
    ])
    expect(both.map((one) => one.statusCode).sort()).toEqual([200, 409])
    expect(await balance(built, aliceId) + await balance(built, bobId)).toBe(before - 1)
  })

  it('keeps a configured official edition across a restart', async () => {
    const { built, alice } = await setup()
    built.db.raw.prepare("UPDATE item_definitions SET edition_size = 100 WHERE id = 'puppy'").run()
    ensureBlindMachines(built.db)
    expect(((await call(built, 'GET', '/api/mint/items/puppy', alice)).json().item as { editionSize: number }).editionSize).toBe(100)
  })

  it('keeps the three starter cats out of every pool and leaves owned pets alone', async () => {
    const { built, alice, aliceId } = await setup()
    const starters = ['calico', 'cat', 'cat-white']
    const seeded = built.db.raw.prepare('SELECT DISTINCT item_id FROM blind_entries').all() as { item_id: string }[]
    expect(seeded.filter((row) => (BODY_CHARACTERS as readonly string[]).includes(row.item_id))).toEqual([])
    const machine = machineId(built)
    const pool = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json().machine as { entries: { id: string; probability: number }[]; total: number }
    expect(pool.total).toBe(22)
    expect(pool.entries.filter((entry) => starters.includes(entry.id))).toEqual([])
    for (let i = 0; i < 40; i += 1) {
      const opened = await call(built, 'POST', `/api/mint/machines/${machine}/open`, alice, { idempotencyKey: randomUUID() })
      expect(starters).not.toContain((opened.json() as { item: { id: string } }).item.id)
    }
    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, source, created_at) VALUES ('owned-starter', ?, 'cat', '小灰', 'default', 'active', 'cat', ?)").run(aliceId, Date.now())
    ensureBlindMachines(built.db)
    expect(built.db.raw.prepare("SELECT 1 FROM pets WHERE id = 'owned-starter'").get()).toBeTruthy()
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

  it('clears body pool entries without touching definitions, pets, opens or listed, twice', async () => {
    const { built, alice, aliceId } = await setup()
    const machine = machineId(built)
    const found = built.db.raw.prepare("SELECT id, listed, issued FROM item_definitions WHERE id = 'starry-white'").get() as { id: string; listed: number; issued: number }
    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, source, created_at) VALUES ('starry-pet', ?, 'starry-white', '星空小白', 'gift', 'active', 'blind', ?)").run(aliceId, Date.now())
    built.db.raw.prepare("INSERT INTO blind_opens (id, user_id, machine_id, entry_item, tier, idem, created_at) VALUES ('starry-open', ?, ?, 'starry-white', 'hidden', 'old', ?)").run(aliceId, machine, Date.now())
    ensureBlindMachines(built.db)
    ensureBlindMachines(built.db)
    expect(built.db.raw.prepare('SELECT 1 FROM blind_entries WHERE item_id = ?').get('starry-white')).toBeUndefined()
    expect(built.db.raw.prepare("SELECT listed, issued FROM item_definitions WHERE id = 'starry-white'").get()).toEqual({ listed: found.listed, issued: found.issued })
    expect(built.db.raw.prepare("SELECT 1 FROM pets WHERE id = 'starry-pet'").get()).toBeTruthy()
    expect(built.db.raw.prepare("SELECT 1 FROM blind_opens WHERE id = 'starry-open'").get()).toBeTruthy()
  })

  it('awards the frame on a complete machine without a hidden tier', async () => {
    const { built, alice, aliceId } = await setup()
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, category, price, enabled, ord, created_at) VALUES ('last', '最后', 'character', 'theme', 1, 1, 99, ?)").run(Date.now())
    built.db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier) VALUES ('last', 'panda', 'common')").run()
    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, source, created_at) VALUES ('owned-panda', ?, 'panda', '滚滚', 'gift', 'active', 'blind', ?)").run(aliceId, Date.now())
    const opened = await call(built, 'POST', '/api/mint/machines/last/open', alice, { idempotencyKey: randomUUID() })
    expect(opened.statusCode, opened.body).toBe(200)
    expect((opened.json() as { frame: boolean }).frame).toBe(true)
    expect(built.db.raw.prepare("SELECT 1 FROM avatar_frames WHERE user_id = ? AND machine_id = 'last'").get(aliceId)).toBeTruthy()
  })

  it('migrates an old theme layout once without touching custom machines or opens', async () => {
    const { built, alice, aliceId } = await setup()
    const at = Date.now()
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, category, price, enabled, ord, created_at) VALUES ('theme-cats', '喵星人', 'character', 'theme', 10, 1, 9, ?)").run(at)
    built.db.raw.prepare("INSERT INTO blind_machines (id, title, kind, category, price, enabled, ord, created_at) VALUES ('custom', '自定义', 'character', 'theme', 10, 1, 99, ?)").run(at)
    built.db.raw.prepare("UPDATE blind_machines SET title = '海洋', enabled = 0 WHERE id = 'theme-ocean'").run()
    built.db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier, manual) VALUES ('basic', 'theme-zodiac-1-shu', 'common', 0)").run()
    built.db.raw.prepare("INSERT INTO blind_opens (id, user_id, machine_id, entry_item, tier, idem, created_at) VALUES ('old-open', ?, 'theme-cats', 'cat', 'common', 'old', ?)").run(aliceId, at)
    built.db.raw.prepare("DELETE FROM meta WHERE key = 'theme_machines_v2'").run()
    ensureBlindMachines(built.db)
    ensureBlindMachines(built.db)
    const machines = built.db.raw.prepare("SELECT id, title, enabled FROM blind_machines WHERE id IN ('theme-cats','theme-forest','theme-ocean','custom') ORDER BY id").all()
    expect(machines).toEqual([
      { id: 'custom', title: '自定义', enabled: 1 },
      { id: 'theme-cats', title: '喵星人', enabled: 0 },
      { id: 'theme-forest', title: '森林动物', enabled: 1 },
      { id: 'theme-ocean', title: '水里的朋友', enabled: 1 },
    ])
    expect(built.db.raw.prepare("SELECT 1 FROM blind_opens WHERE id = 'old-open'").get()).toBeTruthy()
    expect(built.db.raw.prepare("SELECT 1 FROM blind_entries WHERE machine_id = 'basic' AND item_id = 'theme-zodiac-1-shu'").get()).toBeUndefined()
    void alice
  })

  it('falls back to the common tier when rare and hidden are exhausted', () => {
    expect(drawTier({ since_rare: RARE_PITY - 1, since_hidden: HIDDEN_PITY - 1 }, ['common'])).toBe('common')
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
    built.db.raw.prepare("DELETE FROM blind_entries WHERE machine_id = ? AND item_id != 'bunny'").run(machine)
    const [first] = await opens(built, alice, machine, 1)
    const [again] = await opens(built, alice, machine, 1)
    expect(again.duplicate).toBe(true)
    const firstPet = first.pet!.id as string
    const secondPet = again.pet!.id as string
    expect(secondPet).not.toBe(firstPet)
    expect(built.db.raw.prepare("SELECT COUNT(*) AS n FROM pets WHERE owner_id = ? AND character_id = 'bunny' AND status = 'active'").get(aliceId)).toEqual({ n: 2 })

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

  it('has no hidden tier in the base pool and still normalizes the odds', async () => {
    const { built, alice, aliceId } = await setup()
    const machine = machineId(built)
    const view = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json().machine as {
      total: number
      pity: { hiddenIn: number | null }
      entries: { tier: string; probability: number }[]
    }
    expect(view.entries.find((entry) => entry.tier === 'hidden')).toBeUndefined()
    expect(view.pity.hiddenIn).toBeNull()
    expect(view.total).toBe(22)
    const percent = view.entries.reduce((sum, entry) => sum + entry.probability, 0)
    expect(percent).toBeGreaterThan(99)
    expect(percent).toBeLessThan(101)

    built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, ?, 0, 29)').run(aliceId, machine)
    const [opened] = await opens(built, alice, machine, 1)
    expect(opened.tier).not.toBe('hidden')
  })

  it('draws a manually restocked hidden tier', async () => {
    const { built, alice, aliceId } = await setup()
    const machine = machineId(built)
    built.db.raw.prepare("UPDATE blind_entries SET tier = 'hidden' WHERE machine_id = ? AND item_id = 'bunny'").run(machine)
    const view = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json().machine as { total: number; pity: { hiddenIn: number | null } }
    expect(view.total).toBe(22)
    expect(view.pity.hiddenIn).toBe(30)
    built.db.raw.prepare('INSERT INTO blind_pity (user_id, machine_id, since_rare, since_hidden) VALUES (?, ?, 0, 29)').run(aliceId, machine)
    const [opened] = await opens(built, alice, machine, 1)
    expect(opened.tier).toBe('hidden')
    expect(opened.item.id).toBe('bunny')
  })

  it('drops a retired character from the pool on restart', async () => {
    const { built, alice } = await setup()
    const machine = machineId(built)
    built.db.raw.prepare("UPDATE item_definitions SET status = 'retired' WHERE id = 'bunny'").run()
    ensureBlindMachines(built.db)
    const view = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json().machine as { total: number; entries: { id: string }[] }
    expect(view.entries.some((entry) => entry.id === 'bunny')).toBe(false)
    expect(view.total).toBe(21)
    expect(built.db.raw.prepare("SELECT 1 FROM blind_entries WHERE item_id = 'bunny'").get()).toBeUndefined()
    // Owned round characters keep counting in the reduced pool.
    const aliceId = await userIdOf(built, 'alice')
    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, source, created_at) VALUES ('round-owned', ?, 'panda', '滚滚', 'default', 'active', 'panda', ?)").run(aliceId, Date.now())
    const again = (await call(built, 'GET', `/api/mint/machines/${machine}`, alice)).json().machine as { total: number; entries: { owned: boolean }[] }
    expect(again.total).toBe(21)
    expect(again.entries.filter((entry) => entry.owned)).toHaveLength(1)
  })

  it('switches the active pet without renaming and blocks transferring it', async () => {
    const { built, alice, bob, adminCookie } = await setup()
    const mine = (await mintItem(built, alice, 'character', { name: '甲' })).petId!
    const other = (await mintItem(built, alice, 'character', { name: '乙' })).petId!
    await mintItem(built, alice, 'character', { name: '备' })
    const bobPet = (await mintItem(built, bob, 'character', { name: '丙' })).petId!
    await mintItem(built, bob, 'character', { name: '备乙' })

    expect((await call(built, 'PATCH', '/api/agent', alice, { name: '阿噜' })).statusCode).toBe(200)
    expect((await call(built, 'PATCH', '/api/agent', alice, { activePetId: mine })).statusCode).toBe(200)
    expect((await call(built, 'PATCH', '/api/agent', alice, { activePetId: other })).statusCode).toBe(200)
    const agent = (await call(built, 'GET', '/api/agent', alice)).json().agent as { name: string; activePetId: string }
    expect(agent.activePetId).toBe(other)
    expect(agent.name).toBe('阿噜')

    const gift = await call(built, 'POST', '/api/mint/gift', alice, { kind: 'pet', id: other, to: 'bob', confirmActive: true })
    expect(errorCode(gift)).toBe('active_pet')
    const sell = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: other, price: 5 })
    expect(errorCode(sell)).toBe('active_pet')
    const trade = await call(built, 'POST', '/api/mint/trades', alice, { giveKind: 'pet', giveId: other, wantKind: 'pet', wantId: bobPet, to: 'bob' })
    expect(errorCode(trade)).toBe('active_pet')

    await call(built, 'PATCH', '/api/agent', alice, { activePetId: mine })
    const ok = await call(built, 'POST', '/api/mint/resale', alice, { kind: 'pet', id: other, price: 5 })
    expect(ok.statusCode, ok.body).toBe(201)
    await grant(built, adminCookie, await userIdOf(built, 'bob'), 100)
    await call(built, 'PATCH', '/api/agent', alice, { activePetId: other })
    const listed = (ok.json() as { id: string }).id
    const buy = await call(built, 'POST', `/api/mint/resale/${listed}/buy`, bob)
    expect(errorCode(buy)).toBe('active_pet')
    expect(built.db.raw.prepare('SELECT status FROM resale_listings WHERE id = ?').get(listed)).toEqual({ status: 'open' })
    const foreign = await call(built, 'PATCH', '/api/agent', alice, { activePetId: bobPet })
    expect(foreign.statusCode).toBe(404)
  })

  it('keeps a trade open when either active pet must switch first', async () => {
    const { built, alice, bob } = await setup()
    const a = (await mintItem(built, alice, 'character', { name: '甲' })).petId!
    const b = (await mintItem(built, bob, 'character', { name: '乙' })).petId!
    await mintItem(built, alice, 'character', { name: '备甲' })
    await mintItem(built, bob, 'character', { name: '备乙' })
    const offer = await call(built, 'POST', '/api/mint/trades', alice, { giveKind: 'pet', giveId: a, wantKind: 'pet', wantId: b, to: 'bob' })
    expect(offer.statusCode, offer.body).toBe(201)
    const tradeId = (offer.json() as { id: string }).id

    await call(built, 'PATCH', '/api/agent', alice, { activePetId: a })
    const senderActive = await call(built, 'POST', `/api/mint/trades/${tradeId}`, bob, { accept: true })
    expect(errorCode(senderActive)).toBe('active_pet')
    expect(built.db.raw.prepare('SELECT status FROM trades WHERE id = ?').get(tradeId)).toEqual({ status: 'open' })

    await call(built, 'PATCH', '/api/agent', alice, { activePetId: null })
    await call(built, 'PATCH', '/api/agent', bob, { activePetId: b })
    const receiverActive = await call(built, 'POST', `/api/mint/trades/${tradeId}`, bob, { accept: true })
    expect(errorCode(receiverActive)).toBe('active_pet')
    expect(built.db.raw.prepare('SELECT status FROM trades WHERE id = ?').get(tradeId)).toEqual({ status: 'open' })

    await call(built, 'PATCH', '/api/agent', bob, { activePetId: null })
    expect((await call(built, 'POST', `/api/mint/trades/${tradeId}`, bob, { accept: true })).statusCode).toBe(200)
  })

  it('keeps a switched-away starter untransferable in the asset list', async () => {
    const { built, alice, bob } = await setup()
    const starter = ((await call(built, 'GET', '/api/mint/starter', alice)).json() as { roles: { id: string }[] }).roles[0]!.id
    const picked = (await call(built, 'POST', `/api/mint/starter/${starter}`, alice)).json().pet as { id: string }
    const other = (await mintItem(built, alice, 'character', { name: '别的' })).petId!
    await call(built, 'PATCH', '/api/agent', alice, { activePetId: other })
    const listed = (await call(built, 'GET', '/api/mint/users/alice/assets', bob)).json() as { pets: { id: string; transferable: boolean; reason: string | null }[] }
    expect(listed.pets.find((pet) => pet.id === picked.id)).toMatchObject({ transferable: false, reason: '初始默认猫不能转手' })
    expect(listed.pets.find((pet) => pet.id === other)).toMatchObject({ transferable: false, reason: '正在用的形象，先换一只' })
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
    // The prompt itself is a line of the reader's today.
    const created = await call(built, 'POST', '/api/tasks', alice, { prompt: '你好' })
    expect(created.statusCode).toBeLessThan(300)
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
    expect(built.db.raw.prepare('SELECT source FROM potions WHERE id = ?').get(potionId)).toEqual({ source: 'gift' })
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
    expect(listed.pets.find((pet) => pet.id === starterPet)).toMatchObject({ transferable: false, reason: '正在用的形象，先换一只' })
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

describe('trade history and results', () => {
  async function pair() {
    const { built, alice, bob } = await setup()
    await mintItem(built, alice, 'character', { name: '备' })
    await mintItem(built, alice, 'character', { name: '送出' })
    await mintItem(built, bob, 'character', { name: '备二' })
    await mintItem(built, bob, 'character', { name: '换来' })
    const offer = await call(built, 'POST', '/api/mint/trades', alice, {
      giveKind: 'pet', giveId: await petNamed(built, alice, '送出'), wantKind: 'pet', wantId: await petNamed(built, bob, '换来'), to: 'bob',
    })
    expect(offer.statusCode, offer.body).toBe(201)
    return { built, alice, bob, id: (offer.json() as { id: string }).id }
  }

  interface TradeRow { id: string; status: string; give: { name: string }; want: { name: string } }
  interface TradeList { trades: TradeRow[] }

  async function listTrades(built: BuiltApp, cookie: string): Promise<TradeList> {
    const response = await call(built, 'GET', '/api/mint/trades', cookie)
    return response.json() as unknown as TradeList
  }

  it('keeps an accepted trade in both histories and tells both sides', async () => {
    const { built, alice, bob, id } = await pair()
    const aliceId = await userIdOf(built, 'alice')
    const bobId = await userIdOf(built, 'bob')
    const accepted = await call(built, 'POST', `/api/mint/trades/${id}`, bob, { accept: true })
    expect(accepted.statusCode, accepted.body).toBe(200)

    for (const cookie of [alice, bob]) {
      const row = (await listTrades(built, cookie)).trades.find((trade) => trade.id === id)!
      expect(row.status).toBe('accepted')
      expect(row.give.name).toBe('送出')
      expect(row.want.name).toBe('换来')
    }
    expect(built.db.raw.prepare('SELECT source FROM pets WHERE name IN (?, ?) ORDER BY name').all('送出', '换来')).toEqual([{ source: 'trade' }, { source: 'trade' }])
    for (const userId of [aliceId, bobId]) {
      const note = built.db.raw.prepare('SELECT kind, body FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(userId) as { kind: string; body: string }
      expect(note.kind).toBe('mint_trade')
      expect(note.body).toContain('换到了')
    }
  })

  it('keeps a declined offer and tells the sender', async () => {
    const { built, alice, bob, id } = await pair()
    const aliceId = await userIdOf(built, 'alice')
    const declined = await call(built, 'POST', `/api/mint/trades/${id}`, bob, { accept: false })
    expect(declined.statusCode, declined.body).toBe(200)
    for (const cookie of [alice, bob]) {
      expect((await listTrades(built, cookie)).trades.find((trade) => trade.id === id)?.status).toBe('declined')
    }
    const note = built.db.raw.prepare('SELECT kind, body FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(aliceId) as { kind: string; body: string }
    expect(note.kind).toBe('mint_trade')
    expect(note.body).toContain('没换')
  })

  it('tells the receiver when the sender withdraws', async () => {
    const { built, alice, bob, id } = await pair()
    const bobId = await userIdOf(built, 'bob')
    const cancelled = await built.app.inject({ method: 'DELETE', url: `/api/mint/trades/${id}`, headers: { cookie: alice } })
    expect(cancelled.statusCode, cancelled.body).toBe(200)
    for (const cookie of [alice, bob]) {
      expect((await listTrades(built, cookie)).trades.find((trade) => trade.id === id)?.status).toBe('cancelled')
    }
    const note = built.db.raw.prepare('SELECT kind, body FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(bobId) as { kind: string; body: string }
    expect(note.kind).toBe('mint_trade')
    expect(note.body).toContain('撤回')
  })
})

describe('admin machines', () => {
  it('lists entries with a 384 thumbnail', async () => {
    const { built, adminCookie } = await setup()
    const response = await call(built, 'GET', '/api/admin/blind/machines', adminCookie)
    expect(response.statusCode, response.body).toBe(200)
    const machines = (response.json() as { machines: { entries: { itemId: string; portrait: string; portraitSmall: string | null }[] }[] }).machines
    const entry = machines.flatMap((machine) => machine.entries).find((one) => one.itemId === 'bunny')!
    expect(entry.portraitSmall).toBeTruthy()
    expect(entry.portraitSmall).not.toBe(entry.portrait)
    const thumb = await built.app.inject({ method: "GET", url: entry.portraitSmall!, headers: { cookie: adminCookie } })
    expect(thumb.statusCode).toBe(200)
    expect(thumb.headers['content-type']).toBe('image/webp')
  })
  it('refuses to stock any starter cat', async () => {
    const { built, adminCookie } = await setup()
    const created = await call(built, 'POST', '/api/admin/blind/machines', adminCookie, { title: '猫', kind: 'character', category: 'theme', price: 10, enabled: false })
    const id = (created.json() as { id: string }).id
    for (const itemId of ['calico', 'cat', 'cat-white']) {
      const response = await call(built, 'POST', `/api/admin/blind/machines/${id}/entry`, adminCookie, { itemId, tier: 'common' })
      expect(errorCode(response)).toBe('invalid_input')
      expect(built.db.raw.prepare('SELECT 1 FROM blind_entries WHERE machine_id = ? AND item_id = ?').get(id, itemId)).toBeUndefined()
    }
  })

  it('lets an admin build, colour, stock and toggle a theme machine; users cannot', async () => {
    const { built, adminCookie, alice } = await setup()
    const body = { title: '测试主题', kind: 'character', category: 'theme', color: '#123456', price: 10, enabled: false }
    const forbidden = await call(built, 'POST', '/api/admin/blind/machines', alice, body)
    expect(forbidden.statusCode).toBe(403)

    const created = await call(built, 'POST', '/api/admin/blind/machines', adminCookie, body)
    expect(created.statusCode, created.body).toBe(201)
    const id = (created.json() as { id: string }).id
    const hidden = await call(built, 'POST', `/api/admin/blind/machines/${id}/entry`, adminCookie, { itemId: 'bunny', tier: 'hidden' })
    expect(hidden.statusCode, hidden.body).toBe(200)
    expect(((await call(built, 'GET', '/api/mint/machines', alice)).json() as { machines: { id: string }[] }).machines.some((machine) => machine.id === id)).toBe(false)

    const edited = await call(built, 'POST', '/api/admin/blind/machines', adminCookie, { ...body, id, title: '改名主题', color: '#654321', enabled: true })
    expect(edited.statusCode, edited.body).toBe(201)
    const listed = (await call(built, 'GET', '/api/mint/machines', alice)).json().machines as { id: string; title: string; color: string; entries: { id: string; tier: string }[] }[]
    const machine = listed.find((row) => row.id === id)!
    expect(machine).toMatchObject({ title: '改名主题', color: '#654321' })
    expect(machine.entries).toEqual([expect.objectContaining({ id: 'bunny', tier: 'hidden' })])
    const opened = await call(built, 'POST', `/api/mint/machines/${id}/open`, alice)
    expect(opened.statusCode, opened.body).toBe(200)
    expect(opened.json()).toMatchObject({ tier: 'hidden', item: { id: 'bunny' } })
  })
})
