import { mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { Db } from '../src/db.js'
import { HttpError } from '../src/tasks.js'
import { abandonOrder } from '../src/mint/orders.js'
import { insertItem } from '../src/mint/items.js'
import { listItem, freezeItem, unfreezeItem } from '../src/mint/shop.js'
import { attachReuse, petById } from '../src/mint/pets.js'
import { itemById } from '../src/mint/items.js'
import { createBounty, takeBounty, settleBounty, cancelBounty, expireBountiesForMint } from '../src/bounties/service.js'
import { buyResale, cancelResale, decideTrade, giftAsset, offerTrade, openMachine, sellAsset } from '../src/mint/blind.js'
import { Mint } from '../src/mint/service.js'
import type { MintMedia } from '../src/gen/media.js'

/**
 * Model test over the real service layer and a real (in-memory) SQLite. Random
 * operation sequences run; after every step the global economy invariants are
 * checked. Domain refusals (409/404) are fine steps; anything else is a bug.
 */

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'r35-model-'))
const FC_RUNS = Number(process.env.FC_RUNS ?? 12)
const terminal: Record<string, Set<string>> = {
  order: new Set(['minted', 'abandoned']),
  bounty: new Set(['settled', 'cancelled', 'expired', 'part_settled']),
  listing: new Set(['sold', 'cancelled']),
  trade: new Set(['accepted', 'declined', 'cancelled', 'void']),
  potion: new Set(['revoked']),
  pet: new Set(['revoked']),
}

interface Model {
  world: World
  clock: { now: number }
  seen: Map<string, string>
}

interface World {
  db: Db
  mint: Mint
  users: string[]
  items: string[]
  pets: string[]
  potions: string[]
  machine: string
}

const now = (real: World): number => real.mint.now()

function user(real: World, slot: number): string {
  return real.users[slot % real.users.length]!
}

function refused(work: () => void): void {
  try {
    work()
  } catch (error) {
    if (error instanceof HttpError) return
    throw error
  }
}

function ids(real: World, sql: string, ...args: string[]): string[] {
  return (real.db.raw.prepare(sql).all(...args) as { id: string }[]).map((row) => row.id)
}

/** All economy invariants; called after every command. */
function check(real: World, model: Model): void {
  const one = (sql: string, ...args: (string | number)[]): number =>
    (real.db.raw.prepare(sql).get(...args) as { n: number }).n

  if (one('SELECT COALESCE(SUM(delta), 0) AS n FROM credit_entries') !== 0) throw new Error('money appeared or vanished')
  if (one('SELECT COUNT(*) AS n FROM (SELECT account_id, SUM(delta) s FROM credit_entries GROUP BY account_id HAVING s < 0 AND account_id LIKE \'user:%\')') > 0) {
    throw new Error('negative user balance')
  }
  if (one('SELECT COALESCE(SUM(delta), 0) AS n FROM credit_entries WHERE account_id = \'escrow\'') < 0) throw new Error('negative escrow')
  if (one('SELECT COUNT(*) AS n FROM item_definitions WHERE issued < 0 OR issued > edition_size') > 0) throw new Error('stock over edition')
  if (one('SELECT COUNT(*) AS n FROM blind_pity WHERE since_rare < 0 OR since_hidden < 0') > 0) throw new Error('negative pity')
  const staleListing = one(
    `SELECT COUNT(*) AS n FROM resale_listings r
     LEFT JOIN pets p ON r.kind = 'pet' AND p.id = r.asset_id
     LEFT JOIN potions o ON r.kind = 'potion' AND o.id = r.asset_id
     WHERE r.status = 'open' AND (COALESCE(p.owner_id, o.holder_id) IS NOT r.seller_id
       OR COALESCE(p.status, o.status) != CASE r.kind WHEN 'pet' THEN 'active' ELSE 'unused' END)`,
  )
  if (staleListing > 0) throw new Error('open listing without its usable asset')
  const staleTrade = one(
    `SELECT COUNT(*) AS n FROM trades t
     LEFT JOIN pets gp ON t.give_kind = 'pet' AND gp.id = t.give_id
     LEFT JOIN potions go ON t.give_kind = 'potion' AND go.id = t.give_id
     LEFT JOIN pets wp ON t.want_kind = 'pet' AND wp.id = t.want_id
     LEFT JOIN potions wo ON t.want_kind = 'potion' AND wo.id = t.want_id
     WHERE t.status = 'open' AND (COALESCE(gp.owner_id, go.holder_id) != t.from_user
       OR COALESCE(wp.owner_id, wo.holder_id) != t.to_user)`,
  )
  if (staleTrade > 0) throw new Error('open trade without its assets')
  if (one("SELECT COUNT(*) AS n FROM (SELECT give_id FROM trades WHERE status = 'open' GROUP BY give_id HAVING COUNT(*) > 1)") > 0) {
    throw new Error('asset offered twice')
  }
  if (one("SELECT COUNT(*) AS n FROM pets p WHERE p.status = 'active' AND (SELECT COUNT(*) FROM pets o WHERE o.owner_id = p.owner_id AND o.status = 'active') = 0") > 0) {
    throw new Error('active pet of an empty bag')
  }

  const tables: [string, string][] = [
    ['order', 'mint_orders'],
    ['bounty', 'bounties'],
    ['listing', 'resale_listings'],
    ['trade', 'trades'],
    ['potion', 'potions'],
    ['pet', 'pets'],
  ]
  for (const [kind, table] of tables) {
    const rows = real.db.raw.prepare(`SELECT id, status FROM ${table}`).all() as { id: string; status: string }[]
    for (const row of rows) {
      const key = `${kind}:${row.id}`
      const before = model.seen.get(key)
      if (before !== undefined && terminal[kind]!.has(before) && before !== row.status) {
        throw new Error(`${key} left terminal state ${before} for ${row.status}`)
      }
      model.seen.set(key, row.status)
    }
  }
}

/** Builds the small world used by every property run. */
function build(): { model: Model; real: World } {
  const db = new Db(':memory:')
  const clock = { now: Date.parse('2026-12-01T00:00:00Z') }
  const mint = new Mint({ db, dataDir, storageRoot: dataDir, media: {} as MintMedia, options: { now: () => clock.now } })
  const users = ['m-a', 'm-b', 'm-c']
  for (const [index, id] of users.entries()) {
    db.createUser({ id, username: id, displayName: id, passwordHash: `h${index}`, role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1024, maxCpu: 1, maxMemoryMb: 128 } })
  }
  const items: string[] = []
  for (const id of ['m-i1', 'm-i2']) {
    items.push(
      insertItem(db, {
        id,
        kind: 'transform',
        creatorId: users[0]!,
        manifest: { name: id, actions: [{ name: 'a', durationSec: 3, motion: 'm' }] } as never,
        contentHash: id,
        embedding: null,
        clips: [],
        showcasePet: null,
        at: clock.now,
        editionSize: 5,
        issued: 0,
      }).id,
    )
  }
  const pets: string[] = []
  const potions: string[] = []
  for (const [slot, owner] of users.entries()) {
    for (let round = 0; round < 2; round += 1) {
      const pet = `m-pet-${slot}-${round}`
      db.raw
        .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES (?, ?, ?, 'p', 'gift', 'active', ?)")
        .run(pet, owner, items[slot % 2]!, clock.now)
      pets.push(pet)
      const potion = `m-potion-${slot}-${round}`
      db.raw
        .prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, created_at) VALUES (?, ?, ?, 'gift', 'unused', ?)")
        .run(potion, items[slot % 2]!, owner, clock.now)
      potions.push(potion)
    }
    mint.adminGrant('system', owner, 100)
  }
  const machine = 'm-machine'
  db.raw.prepare("INSERT INTO blind_machines (id, title, kind, price, enabled, created_at) VALUES (?, 'm', 'transform', 2, 1, ?)").run(machine, clock.now)
  db.raw.prepare("INSERT INTO blind_entries (machine_id, item_id, tier) VALUES (?, ?, 'common')").run(machine, items[0]!)
  db.raw
    .prepare("INSERT INTO clip_reuse (id, character_id, transform_id, status, source, clips, created_at) VALUES ('m-reuse', ?, ?, 'ready', 'drink', '[]', ?)")
    .run(items[0]!, items[0]!, clock.now)
  const world: World = { db, mint, users, items, pets, potions, machine }
  return { model: { world, clock, seen: new Map() }, real: world }
}

class Base {
  check(_model: Model): boolean {
    return true
  }

  run(_model: Model, _real: World): void {}

  finish(real: World, model: Model): void {
    check(real, model)
  }
}

class Grant extends Base {
  constructor(readonly slot: number, readonly amount: number) {
    super()
  }

  override run(model: Model, real: World): void {
    real.mint.adminGrant('system', user(real, this.slot), this.amount)
    this.finish(real, model)
  }
}

class PostBounty extends Base {
  constructor(readonly slot: number, readonly amount: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return real.mint.credits.userBalance(user(real, this.slot)) >= this.amount
  }

  override run(model: Model, real: World): void {
    refused(() => createBounty(real.mint, user(real, this.slot), { title: 'job', description: 'x', reward: this.amount }))
    this.finish(real, model)
  }
}

class TakeBounty extends Base {
  constructor(readonly slot: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM bounties WHERE status = 'open'").length > 0
  }

  override run(model: Model, real: World): void {
    const open = ids(real, "SELECT id FROM bounties WHERE status = 'open'")
    refused(() => takeBounty(real.mint, user(real, this.slot), open[this.slot % open.length]!))
    this.finish(real, model)
  }
}

class DeliverBounty extends Base {
  override check(model: Model): boolean {
    const real = model.world
    return ids(real, `SELECT b.id FROM bounties b JOIN bounty_takers t ON t.bounty_id = b.id
      WHERE b.status = 'open' AND NOT EXISTS (SELECT 1 FROM bounty_deliveries d WHERE d.bounty_id = b.id AND d.taker_id = t.user_id)`).length > 0
  }

  override run(model: Model, real: World): void {
    const row = real.db.raw.prepare(`SELECT b.id, t.user_id FROM bounties b JOIN bounty_takers t ON t.bounty_id = b.id
      WHERE b.status = 'open' AND NOT EXISTS (SELECT 1 FROM bounty_deliveries d WHERE d.bounty_id = b.id AND d.taker_id = t.user_id) LIMIT 1`)
      .get() as { id: string; user_id: string } | undefined
    refused(() => {
      const at = real.mint.now()
      real.db.raw.prepare("INSERT INTO bounty_deliveries (id, bounty_id, taker_id, note, rejected, delivered_at, created_at) VALUES (?, ?, ?, 'ref', 0, ?, ?)").run(`d-${real.db.raw.prepare('SELECT COUNT(*) AS n FROM bounty_deliveries').get()!.n}`, row!.id, row!.user_id, at, at)
    })
    this.finish(real, model)
  }
}

class AcceptBounty extends Base {
  override check(model: Model): boolean {
    const real = model.world
    return ids(real, `SELECT d.id FROM bounty_deliveries d JOIN bounties b ON b.id = d.bounty_id
      WHERE b.status = 'open' AND d.rejected = 0`).length > 0
  }

  override run(model: Model, real: World): void {
    const row = real.db.raw.prepare(`SELECT d.id AS delivery_id, b.id, b.poster_id FROM bounty_deliveries d JOIN bounties b ON b.id = d.bounty_id
      WHERE b.status = 'open' AND d.rejected = 0 LIMIT 1`).get() as { delivery_id: string; id: string; poster_id: string }
    refused(() => settleBounty(real.mint, row.poster_id, row.id, row.delivery_id))
    this.finish(real, model)
  }
}

class CancelBounty extends Base {
  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM bounties WHERE status = 'open'").length > 0
  }

  override run(model: Model, real: World): void {
    const row = real.db.raw.prepare("SELECT id, poster_id FROM bounties WHERE status = 'open' LIMIT 1").get() as { id: string; poster_id: string }
    refused(() => cancelBounty(real.mint, row.poster_id, row.id))
    this.finish(real, model)
  }
}

class Expire extends Base {
  constructor(readonly days: number) {
    super()
  }

  override run(model: Model, real: World): void {
    real.mint.now // keep the shape stable
    model.clock.now += this.days * 86_400_000
    expireBountiesForMint(real.mint, model.clock.now)
    this.finish(real, model)
  }
}

class Sell extends Base {
  constructor(readonly slot: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM potions WHERE status = 'unused' AND holder_id = ?", user(real, this.slot)).length > 0
  }

  override run(model: Model, real: World): void {
    const owned = ids(real, "SELECT id FROM potions WHERE status = 'unused' AND holder_id = ?", user(real, this.slot))
    refused(() => sellAsset(real.mint, user(real, this.slot), 'potion', owned[0]!, 5))
    this.finish(real, model)
  }
}

class BuyListing extends Base {
  constructor(readonly slot: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM resale_listings WHERE status = 'open'").length > 0
  }

  override run(model: Model, real: World): void {
    const row = real.db.raw.prepare("SELECT id, price, seller_id FROM resale_listings WHERE status = 'open' LIMIT 1").get() as { id: string; price: number; seller_id: string } | undefined
    const buyer = user(real, this.slot)
    if (buyer === row?.seller_id || real.mint.credits.userBalance(buyer) < row!.price) {
      this.finish(real, model)
      return
    }
    refused(() => buyResale(real.mint, buyer, row!.id))
    this.finish(real, model)
  }
}

class CancelListing extends Base {
  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM resale_listings WHERE status = 'open'").length > 0
  }

  override run(model: Model, real: World): void {
    const row = real.db.raw.prepare("SELECT id, seller_id FROM resale_listings WHERE status = 'open' LIMIT 1").get() as { id: string; seller_id: string }
    refused(() => cancelResale(real.mint, row.seller_id, row.id))
    this.finish(real, model)
  }
}

class Gift extends Base {
  constructor(readonly slot: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM potions WHERE status = 'unused' AND holder_id = ?", user(real, this.slot)).length > 0
  }

  override run(model: Model, real: World): void {
    const owned = ids(real, "SELECT id FROM potions WHERE status = 'unused' AND holder_id = ?", user(real, this.slot))
    const to = user(real, this.slot + 1)
    refused(() => giftAsset(real.mint, user(real, this.slot), 'potion', owned[0]!, to))
    this.finish(real, model)
  }
}

class Offer extends Base {
  constructor(readonly from: number, readonly to: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return (
      ids(real, "SELECT id FROM potions WHERE status = 'unused' AND holder_id = ?", user(real, this.from)).length > 0 &&
      ids(real, "SELECT id FROM potions WHERE status = 'unused' AND holder_id = ?", user(real, this.to)).length > 0 &&
      this.from !== this.to
    )
  }

  override run(model: Model, real: World): void {
    const give = ids(real, "SELECT id FROM potions WHERE status = 'unused' AND holder_id = ?", user(real, this.from))[0]
    const want = ids(real, "SELECT id FROM potions WHERE status = 'unused' AND holder_id = ?", user(real, this.to))[0]
    const to = real.db.user(user(real, this.to))!
    refused(() => offerTrade(real.mint, user(real, this.from), { giveKind: 'potion', giveId: give!, wantKind: 'potion', wantId: want!, to: to.username }))
    this.finish(real, model)
  }
}

class Decide extends Base {
  constructor(readonly accept: boolean) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM trades WHERE status = 'open'").length > 0
  }

  override run(model: Model, real: World): void {
    const row = real.db.raw.prepare("SELECT id, to_user FROM trades WHERE status = 'open' LIMIT 1").get() as { id: string; to_user: string }
    refused(() => decideTrade(real.mint, row.to_user, row.id, this.accept))
    this.finish(real, model)
  }
}

class Drink extends Base {
  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM potions WHERE status = 'unused'").length > 0
  }

  override run(model: Model, real: World): void {
    const potion = ids(real, "SELECT id FROM potions WHERE status = 'unused' LIMIT 1")[0]
    const row = real.db.raw.prepare('SELECT holder_id, transform_id FROM potions WHERE id = ?').get(potion!) as { holder_id: string; transform_id: string }
    const pet = ids(real, "SELECT id FROM pets WHERE owner_id = ? AND status = 'active' LIMIT 1", row.holder_id)[0]
    if (!pet) return this.finish(real, model)
    const reuse = real.db.raw.prepare("SELECT * FROM clip_reuse WHERE status = 'ready' LIMIT 1").get()
    if (!reuse) return this.finish(real, model)
    refused(() => attachReuse(real.mint, petById(real.db, pet)!, real.db.raw.prepare('SELECT * FROM potions WHERE id = ?').get(potion!) as never, itemById(real.db, row.transform_id)!, reuse as never))
    this.finish(real, model)
  }
}

class OpenBox extends Base {
  constructor(readonly slot: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return real.mint.credits.userBalance(user(real, this.slot)) >= 2
  }

  override run(model: Model, real: World): void {
    refused(() => openMachine(real.mint, user(real, this.slot), real.machine, {}))
    this.finish(real, model)
  }
}

class Freeze extends Base {
  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM item_definitions WHERE status = 'active'").length > 0
  }

  override run(model: Model, real: World): void {
    const id = ids(real, "SELECT id FROM item_definitions WHERE status = 'active' LIMIT 1")[0]
    refused(() => freezeItem(real.mint, 'system', id!))
    this.finish(real, model)
  }
}

class Unfreeze extends Base {
  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM item_definitions WHERE status = 'frozen'").length > 0
  }

  override run(model: Model, real: World): void {
    const id = ids(real, "SELECT id FROM item_definitions WHERE status = 'frozen' LIMIT 1")[0]
    unfreezeItem(real.mint, id!)
    this.finish(real, model)
  }
}

class OrderAndAbandon extends Base {
  constructor(readonly slot: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return real.mint.credits.totalBalance(user(real, this.slot)) >= 10
  }

  override run(model: Model, real: World): void {
    const owner = user(real, this.slot)
    const id = `m-order-${Math.random().toString(36).slice(2)}`
    refused(() => {
      real.mint.tx(() => {
        real.mint.credits.spendSplit(`tx-${id}`, owner, 10, 'mint_hold', id, model.clock.now)
        real.db.raw
          .prepare("INSERT INTO mint_orders (id, user_id, kind, request, held_credits, bound_held, status, deadline_at, created_at) VALUES (?, ?, 'transform', '{}', 10, 0, 'review', ?, ?)")
          .run(id, owner, model.clock.now + 60_000, model.clock.now)
      })
      abandonOrder(real.mint, owner, id)
    })
    this.finish(real, model)
  }
}

class List extends Base {
  constructor(readonly slot: number) {
    super()
  }

  override check(model: Model): boolean {
    const real = model.world
    return ids(real, "SELECT id FROM item_definitions WHERE operator_id = ? AND status = 'active' AND listed = 0 AND issued < edition_size", user(real, this.slot)).length > 0
  }

  override run(model: Model, real: World): void {
    const id = ids(real, "SELECT id FROM item_definitions WHERE operator_id = ? AND status = 'active' AND listed = 0 AND issued < edition_size LIMIT 1", user(real, this.slot))[0]
    refused(() => listItem(real.mint, user(real, this.slot), id!, 3))
    this.finish(real, model)
  }
}

const command: fc.Arbitrary<fc.Command<Model, World>> = fc.oneof(
  fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 1, max: 20 })).map(([slot, amount]) => new Grant(slot, amount)),
  fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 1, max: 15 })).map(([slot, amount]) => new PostBounty(slot, amount)),
  fc.integer({ min: 0, max: 2 }).map((slot) => new TakeBounty(slot)),
  fc.constant(new DeliverBounty()),
  fc.constant(new AcceptBounty()),
  fc.constant(new CancelBounty()),
  fc.integer({ min: 1, max: 9 }).map((days) => new Expire(days)),
  fc.integer({ min: 0, max: 2 }).map((slot) => new Sell(slot)),
  fc.integer({ min: 0, max: 2 }).map((slot) => new BuyListing(slot)),
  fc.constant(new CancelListing()),
  fc.integer({ min: 0, max: 2 }).map((slot) => new Gift(slot)),
  fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 1, max: 2 })).map(([from, step]) => new Offer(from, (from + step) % 3)),
  fc.boolean().map((accept) => new Decide(accept)),
  fc.constant(new Drink()),
  fc.integer({ min: 0, max: 2 }).map((slot) => new OpenBox(slot)),
  fc.constant(new Freeze()),
  fc.constant(new Unfreeze()),
  fc.integer({ min: 0, max: 2 }).map((slot) => new OrderAndAbandon(slot)),
  fc.integer({ min: 0, max: 2 }).map((slot) => new List(slot)),
)

describe('economy model', () => {
  it('keeps money, stock, ownership and terminal states sound', () => {
    vi.setConfig({ testTimeout: 120_000 })
    fc.assert(
      fc.property(fc.commands([command], { maxCommands: 14, size: 'small' }), (cmds) => {
        const { model, real } = build()
        fc.modelRun(() => ({ model, real }), cmds)
        expect((real.db.raw.prepare('SELECT COALESCE(SUM(delta), 0) AS n FROM credit_entries').get() as { n: number }).n).toBe(0)
        real.db.close()
      }),
      { numRuns: FC_RUNS, verbose: 1 },
    )
  })
})

afterAll(() => {
  // Temp dir is small (one ledger key); the OS cleans it up.
})
