import { expect, it } from 'vitest'

import { Db } from '../src/db.js'
import { nextBountyWake } from '../src/bounties/schedule.js'
import { expireBounties } from '../src/bounties/service.js'

const DAY = 86_400_000

function db(): Db {
  const one = new Db(':memory:')
  one.raw.exec("INSERT INTO users (id, username, display_name, email, created_at) VALUES ('u', 'u', 'u', 'u@x', 1)")
  return one
}

function bounty(one: Db, id: string, status: string, deadline: number, updated: number) {
  one.raw.prepare('INSERT INTO bounties (id, poster_id, title, description, credits, status, deadline_at, auto_settle_at, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, 1, ?)').run(id, 'u', id, '', status, deadline, deadline + 7 * DAY, updated)
}

it('wakes for open, disputed and cleanup', () => {
  const one = db()
  expect(nextBountyWake(one)).toEqual({ sweepAt: null, cleanupAt: null })
  bounty(one, 'o', 'open', 100 * DAY, 1)
  expect(nextBountyWake(one).sweepAt).toBe(100 * DAY)
  bounty(one, 'd', 'disputed', 1000, 1)
  one.raw.prepare("INSERT INTO bounty_disputes (id, bounty_id, delivery_id, opener_id, statement, created_at) VALUES ('q', 'd', 'x', 'u', 'x', 50)").run()
  expect(nextBountyWake(one).sweepAt).toBe(50 + 3 * DAY)
  one.close()
})

it('rechecks cleanup while a snapshot row remains', () => {
  const one = db()
  bounty(one, 's', 'settled', 1, 10)
  one.raw.prepare("INSERT INTO bounty_deliveries (id, bounty_id, taker_id, delivered_at, created_at) VALUES ('d', 's', 'u', 1, 1)").run()
  one.raw.prepare("INSERT INTO bounty_delivery_items (id, delivery_id, kind, source_ref, name, mime, bytes, path, created_at) VALUES ('i', 'd', 'file', 'x', 'x', 'text/plain', 1, 'x', 1)").run()
  expect(nextBountyWake(one).cleanupAt).toBe(10 + 30 * DAY)
  one.close()
})

it('does not wake in the past after the 3-day notice was sent', () => {
  const one = db()
  bounty(one, 'd', 'disputed', 10 * DAY, 1)
  one.raw.prepare("INSERT INTO bounty_disputes (id, bounty_id, delivery_id, opener_id, statement, created_at) VALUES ('q', 'd', 'x', 'u', 'x', 50)").run()
  expect(nextBountyWake(one).sweepAt).toBe(50 + 3 * DAY)
  one.raw.prepare('UPDATE bounty_disputes SET overdue_notified_at = ?').run(50 + 3 * DAY)
  expect(nextBountyWake(one).sweepAt).toBe(50 + 14 * DAY)
  expect(nextBountyWake(one).sweepAt).toBe(50 + 14 * DAY)
  one.raw.prepare('UPDATE bounty_disputes SET resolved_at = 1').run()
  expect(nextBountyWake(one).sweepAt).toBeNull()
  one.close()
})

it('keeps each dispute’s own notice time', () => {
  const one = db()
  bounty(one, 'a', 'disputed', 10 * DAY, 1)
  bounty(one, 'b', 'disputed', 10 * DAY, 1)
  one.raw.prepare("INSERT INTO bounty_disputes (id, bounty_id, delivery_id, opener_id, statement, created_at) VALUES ('qa', 'a', 'x', 'u', 'x', 50), ('qb', 'b', 'x', 'u', 'x', 500)").run()
  expect(nextBountyWake(one).sweepAt).toBe(50 + 3 * DAY)
  one.raw.prepare("UPDATE bounty_disputes SET overdue_notified_at = 1 WHERE id = 'qa'").run()
  expect(nextBountyWake(one).sweepAt).toBe(500 + 3 * DAY)
  one.close()
})

it('returns an overdue open bounty before a future one and clears it', () => {
  const one = db()
  bounty(one, 'late', 'open', 100, 1)
  bounty(one, 'later', 'open', 100 * DAY, 1)
  expect(nextBountyWake(one).sweepAt).toBe(100)
  const credits = {
    refund: () => undefined, assertBalanced: () => undefined, transfer: () => undefined,
  }
  expireBounties({ db: one, credits: credits as never, now: () => 1000, tx: (work) => work() }, 1000)
  expect(nextBountyWake(one).sweepAt).toBe(100 * DAY)
  expect(nextBountyWake(one).sweepAt).toBe(100 * DAY)
  one.close()
})
