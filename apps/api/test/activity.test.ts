import { randomUUID } from 'node:crypto'

import { afterEach, describe, expect, it } from 'vitest'

import { verifyLedgerChain } from '../src/mint/ledger.js'
import type { LedgerRow } from '../src/mint/types.js'
import {
  admin,
  balance,
  boundBalance,
  call,
  cleanup,
  clock,
  errorCode,
  grant,
  guest,
  harness,
  login,
  mintItem,
  pipelineDouble,
  user,
  userIdOf,
} from './mint-helpers.js'

afterEach(cleanup)

async function setup(start = Date.parse('2026-12-04T15:59:00Z')): Promise<{
  built: Awaited<ReturnType<typeof harness>>
  moving: ReturnType<typeof clock>
  adminCookie: string
  alice: string
  aliceId: string
  bob: string
  bobId: string
}> {
  const moving = clock(start)
  const built = await harness({ pipeline: pipelineDouble().pipeline, clock: moving })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  return { built, moving, adminCookie, alice, aliceId, bob, bobId }
}

/** Inserts a platform design: no edition cap, never listed. */
export function platformDesign(built: Awaited<ReturnType<typeof harness>>, kind: 'character' | 'transform', name = '平台款'): string {
  const id = kind === 'character' ? `ZING-C-9${Math.floor(Math.random() * 90 + 10)}` : `ZING-T-9${Math.floor(Math.random() * 90 + 10)}`
  built.db.raw
    .prepare(
      `INSERT INTO item_definitions
        (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, clips, price, listed, status, version, created_at)
       VALUES (?, ?, 'platform', 'platform', ?, NULL, 0, 'hash', ?, '[]', NULL, 0, 'active', 0, ?)`,
    )
    .run(id, kind, Date.now(), JSON.stringify({ name, description: '', attributes: {}, actions: kind === 'transform' ? [{ name: 'a', durationSec: 1 }] : [], styleVersion: null, model: null, aiGenerated: true }), Date.now())
  return id
}

async function createActivity(
  built: Awaited<ReturnType<typeof harness>>,
  adminCookie: string,
  payload: Record<string, unknown>,
): Promise<string> {
  const response = await call(built, 'POST', '/api/admin/activities', adminCookie, payload)
  expect(response.statusCode, response.body).toBe(201)
  return (response.json().activity as Record<string, unknown>).id as string
}

function addTask(built: Awaited<ReturnType<typeof harness>>, userId: string, kind = 'main', opts: { agentCheck?: boolean; depth?: number } = {}): string {
  const id = randomUUID()
  const now = built.mint.now()
  built.db.raw
    .prepare('INSERT INTO tasks (id, user_id, kind, title, prompt, status, agent_check, depth, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, userId, kind, 't', 'p', 'done', opts.agentCheck ? 1 : 0, opts.depth ?? 0, now, now)
  return id
}

function sendMessage(
  built: Awaited<ReturnType<typeof harness>>,
  taskId: string,
  senderId: string | null,
  role = 'user',
  at = built.mint.now(),
  seq = 1,
  dynamic = '{}',
): void {
  built.db.raw
    .prepare('INSERT INTO messages (id, task_id, role, text, attachments, sender_id, created_at, seq, dynamic) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(randomUUID(), taskId, role, 'hi', '[]', senderId, at, seq, dynamic)
}

describe('checkin and daily task', () => {
  it('grants a checkin once per Shanghai day, including across midnight', async () => {
    const { built, moving, alice, aliceId } = await setup()
    const list = await call(built, 'GET', '/api/activities', alice)
    expect(list.statusCode, list.body).toBe(200)
    const activities = list.json().activities as Record<string, unknown>[]
    expect(activities.map((row) => row.id).sort()).toEqual(['daily-checkin', 'daily-task'])
    expect(activities.find((row) => row.id === 'daily-checkin')).toMatchObject({ eligible: true })
    expect(activities.find((row) => row.id === 'daily-task')).toMatchObject({ eligible: false })

    const first = await call(built, 'POST', '/api/activities/daily-checkin/claim', alice)
    expect(first.statusCode, first.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(1)
    expect(errorCode(await call(built, 'POST', '/api/activities/daily-checkin/claim', alice))).toBe('already_claimed')

    // 15:59Z is 23:59 in Shanghai; two minutes later the Shanghai date moved
    // while the UTC date did not.
    moving.advance(2 * 60_000)
    expect(new Date(moving.now()).toISOString().slice(0, 10)).toBe('2026-12-04')
    const second = await call(built, 'POST', '/api/activities/daily-checkin/claim', alice)
    expect(second.statusCode, second.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(2)
  })

  it('lets only one of two simultaneous claims through', async () => {
    const { built, alice, aliceId } = await setup()
    const results = await Promise.all([
      call(built, 'POST', '/api/activities/daily-checkin/claim', alice),
      call(built, 'POST', '/api/activities/daily-checkin/claim', alice),
    ])
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409])
    expect(await balance(built, aliceId)).toBe(1)
    const claims = built.db.raw.prepare('SELECT COUNT(*) AS n FROM activity_claims WHERE activity_id = ?').get('daily-checkin') as { n: number }
    expect(claims.n).toBe(1)
    const books = built.db.raw.prepare('SELECT COALESCE(SUM(delta), 0) AS total FROM credit_entries').get() as { total: number }
    expect(books.total).toBe(0)
  })

  it('counts an own line and resets on the Shanghai midnight', async () => {
    const { built, moving, alice, aliceId } = await setup()
    const main = addTask(built, aliceId)
    sendMessage(built, main, aliceId, 'user', built.mint.now() - 24 * 3_600_000)
    expect(errorCode(await call(built, 'POST', '/api/activities/daily-task/claim', alice))).toBe('not_eligible')

    sendMessage(built, main, aliceId)
    const claimed = await call(built, 'POST', '/api/activities/daily-task/claim', alice)
    expect(claimed.statusCode, claimed.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(1)

    // 15:59Z is 23:59 in Shanghai; two minutes on is a new Shanghai day on
    // the same UTC date, and yesterday's line must not carry over.
    moving.advance(2 * 60_000)
    expect(new Date(moving.now()).toISOString().slice(0, 10)).toBe('2026-12-04')
    const listed = async (): Promise<boolean> =>
      ((await call(built, 'GET', '/api/activities', alice)).json().activities as { id: string; eligible: boolean }[]).find((row) => row.id === 'daily-task')!.eligible
    expect(await listed()).toBe(false)
    expect(errorCode(await call(built, 'POST', '/api/activities/daily-task/claim', alice))).toBe('not_eligible')

    sendMessage(built, main, aliceId)
    expect(await listed()).toBe(true)
    expect((await call(built, 'POST', '/api/activities/daily-task/claim', alice)).statusCode).toBe(200)

    const guestCookie = await guest(built)
    expect(errorCode(await call(built, 'POST', '/api/activities/daily-task/claim', guestCookie))).toBe('not_eligible')
  })

  it('counts side, friend and group lines, also in a chat someone else owns', async () => {
    const { built, moving, bobId, alice, aliceId } = await setup()
    sendMessage(built, addTask(built, aliceId, 'side'), aliceId)
    const side = await call(built, 'POST', '/api/activities/daily-task/claim', alice)
    expect(side.statusCode, side.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(1)

    // Fresh days; the DM and group tasks sit on Bob's account, Alice speaks.
    moving.advance(24 * 3_600_000)
    sendMessage(built, addTask(built, bobId, 'friend'), aliceId)
    expect((await call(built, 'POST', '/api/activities/daily-task/claim', alice)).statusCode).toBe(200)

    moving.advance(24 * 3_600_000)
    sendMessage(built, addTask(built, bobId, 'group'), aliceId)
    const group = await call(built, 'POST', '/api/activities/daily-task/claim', alice)
    expect(group.statusCode, group.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(3)
  })

  it('ignores assistant lines, other users and system-written rows', async () => {
    const { built, bobId, alice, aliceId } = await setup()
    sendMessage(built, addTask(built, aliceId, 'side'), null, 'assistant')
    const guestCookie = await guest(built)
    const guestId = ((await call(built, 'GET', '/api/auth/me', guestCookie)).json().user as Record<string, unknown>).id as string
    sendMessage(built, addTask(built, guestId), guestId)
    expect(errorCode(await call(built, 'POST', '/api/activities/daily-task/claim', alice))).toBe('not_eligible')

    // Every automatic writer leaves a user-role line; none of it is the reader.
    sendMessage(built, addTask(built, aliceId, 'task', { agentCheck: true }), aliceId)
    sendMessage(built, addTask(built, aliceId, 'task', { depth: 1 }), aliceId)
    sendMessage(built, addTask(built, aliceId, 'task'), aliceId, 'user', built.mint.now(), 1, '{"systemWake":1}')
    const scheduleId = randomUUID()
    built.db.raw
      .prepare("INSERT INTO schedules (id, user_id, title, prompt, cron, timezone, created_at, updated_at) VALUES (?, ?, 's', 'p', '0 8 * * *', 'Asia/Shanghai', ?, ?)")
      .run(scheduleId, aliceId, built.mint.now(), built.mint.now())
    const scheduled = addTask(built, aliceId, 'task')
    built.db.raw
      .prepare("INSERT INTO schedule_runs (id, schedule_id, task_id, scheduled_for, status, trigger, created_at) VALUES (?, ?, ?, ?, 'created', 'schedule', ?)")
      .run(randomUUID(), scheduleId, scheduled, built.mint.now(), built.mint.now())
    sendMessage(built, scheduled, aliceId)
    expect(errorCode(await call(built, 'POST', '/api/activities/daily-task/claim', alice))).toBe('not_eligible')

    // A manual run is the reader's own doing, and a follow-up in a spawned
    // card is a real line.
    const manual = addTask(built, aliceId, 'task')
    built.db.raw
      .prepare("INSERT INTO schedule_runs (id, schedule_id, task_id, scheduled_for, status, trigger, created_at) VALUES (?, ?, ?, ?, 'created', 'manual', ?)")
      .run(randomUUID(), scheduleId, manual, built.mint.now(), built.mint.now())
    sendMessage(built, manual, aliceId)
    sendMessage(built, addTask(built, aliceId, 'task', { depth: 1 }), aliceId, 'user', built.mint.now(), 2)
    const claimed = await call(built, 'POST', '/api/activities/daily-task/claim', alice)
    expect(claimed.statusCode, claimed.body).toBe(200)
  })

  it('moves the daily order limit on the Shanghai midnight', async () => {
    const { built, moving, adminCookie, alice, aliceId } = await setup()
    await grant(built, adminCookie, aliceId, 200)
    for (let index = 0; index < 10; index += 1) {
      const response = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {} })
      expect(response.statusCode, `${index}: ${response.body}`).toBe(201)
      await call(built, 'POST', `/api/mint/orders/${(response.json().order as Record<string, unknown>).id}/abandon`, alice)
    }
    const blocked = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {} })
    expect(errorCode(blocked)).toBe('limit_reached')
    moving.advance(2 * 60_000)
    const allowed = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {} })
    expect(allowed.statusCode, allowed.body).toBe(201)
  })


})

describe('campaigns and rewards', () => {
  it('grants a platform potion to everyone once and keeps the design unlimited', async () => {
    const { built, adminCookie, alice, bob } = await setup()
    const transformId = platformDesign(built, 'transform', '圣诞款')
    const id = await createActivity(built, adminCookie, {
      kind: 'campaign',
      title: '圣诞礼物',
      period: 'once',
      rewards: [{ type: 'potion', transformId }],
    })

    const targets = async (): Promise<number> => {
      const listed = await call(built, 'GET', '/api/admin/activities', adminCookie)
      return (listed.json().activities as { id: string; grantTargets: number }[]).find((one) => one.id === id)!.grantTargets
    }
    expect(await targets()).toBe(3)
    const first = await call(built, 'POST', `/api/admin/activities/${id}/grant-all`, adminCookie)
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json()).toMatchObject({ granted: 3, skipped: 0 })
    expect(await targets()).toBe(0)
    const second = await call(built, 'POST', `/api/admin/activities/${id}/grant-all`, adminCookie)
    expect(second.json()).toMatchObject({ granted: 0, skipped: 3 })

    for (const cookie of [alice, bob]) {
      const potions = (await call(built, 'GET', '/api/mint/potions', cookie)).json().potions as Record<string, unknown>[]
      expect(potions.length).toBe(1)
      expect(potions[0]).toMatchObject({ transformId, via: 'activity', source: id, status: 'unused' })
    }
    const design = built.db.raw.prepare('SELECT issued, edition_size, listed FROM item_definitions WHERE id = ?').get(transformId) as {
      issued: number
      edition_size: number | null
      listed: number
    }
    expect(design).toMatchObject({ issued: 3, edition_size: null, listed: 0 })
    const listed = await call(built, 'POST', `/api/mint/items/${transformId}/list`, adminCookie, { authorPrice: 5 })
    expect(errorCode(listed)).toBe('not_operator')

    const exported = await call(built, 'GET', '/api/mint/ledger/export', adminCookie)
    const body = exported.json() as unknown as { publicKey: string; events: LedgerRow[] }
    expect(body.events.filter((event) => event.type === 'grant').length).toBe(3)
    expect(verifyLedgerChain(body.events, body.publicKey)).toMatchObject({ ok: true })
  })

  it('stops at ten when the campaign points at a user design', async () => {
    const { built, adminCookie, alice, aliceId } = await setup()
    await grant(built, adminCookie, aliceId, 30)
    const { itemId } = await mintItem(built, alice, 'character')
    built.db.raw.prepare('UPDATE item_definitions SET issued = 10 WHERE id = ?').run(itemId)
    const id = await createActivity(built, adminCookie, {
      kind: 'campaign',
      title: '限量款',
      period: 'once',
      rewards: [{ type: 'pet', characterId: itemId }],
    })
    const response = await call(built, 'POST', `/api/admin/activities/${id}/grant-all`, adminCookie)
    expect(response.statusCode).toBe(409)
    expect(errorCode(response)).toBe('sold_out')
  })


  it('lets everyone claim an unlimited festival pet', async () => {
    const { built, adminCookie, alice, bob } = await setup()
    const characterId = platformDesign(built, 'character', '节日限定')
    const id = await createActivity(built, adminCookie, {
      kind: 'campaign',
      title: '节日登录就送',
      period: 'once',
      rewards: [{ type: 'pet', characterId }],
    })
    for (const cookie of [alice, bob]) {
      const response = await call(built, 'POST', `/api/activities/${id}/claim`, cookie)
      expect(response.statusCode, response.body).toBe(200)
      expect((response.json().rewards as { delivered: boolean }[])[0]!.delivered).toBe(true)
    }
    const pets = (await call(built, 'GET', '/api/mint/pets', bob)).json().pets as { characterId: string }[]
    expect(pets.map((pet) => pet.characterId)).toEqual([characterId])
  })

  it('stops a limited festival pet at zero and rolls the whole claim back', async () => {
    const { built, adminCookie, alice, aliceId, bob, bobId } = await setup()
    const characterId = platformDesign(built, 'character', '只有一个')
    built.db.raw.prepare('UPDATE item_definitions SET edition_size = 1 WHERE id = ?').run(characterId)
    const id = await createActivity(built, adminCookie, {
      kind: 'campaign',
      title: '先到先得',
      period: 'once',
      rewards: [{ type: 'credits', amount: 7 }, { type: 'pet', characterId }],
    })
    const first = await call(built, 'POST', `/api/activities/${id}/claim`, alice)
    expect(first.statusCode, first.body).toBe(200)
    expect(await balance(built, aliceId)).toBe(7)

    const before = await balance(built, bobId)
    const second = await call(built, 'POST', `/api/activities/${id}/claim`, bob)
    expect(second.statusCode).toBe(409)
    expect(errorCode(second)).toBe('sold_out')
    expect(await balance(built, bobId)).toBe(before)
    const claims = built.db.raw.prepare('SELECT COUNT(*) AS n FROM activity_claims WHERE activity_id = ?').get(id) as { n: number }
    expect(claims.n).toBe(1)
  })
  it('gives bound credits that only pay platform consumption', async () => {
    const { built, adminCookie, alice, aliceId, bob, bobId } = await setup()
    const id = await createActivity(built, adminCookie, {
      kind: 'campaign',
      title: '不可交易额度',
      period: 'once',
      rewards: [{ type: 'credits', amount: 25, tradable: false }],
    })
    expect((await call(built, 'POST', `/api/activities/${id}/claim`, alice)).statusCode).toBe(200)
    expect(await boundBalance(built, aliceId)).toBe(25)
    const view = (await call(built, 'GET', '/api/mint/credits', alice)).json()
    expect(view).toMatchObject({ tradable: 0, bound: 25, total: 25 })

    // Shop, rights and bounties only take tradable money.
    await grant(built, adminCookie, bobId, 100)
    const { itemId } = await mintItem(built, bob, 'character', { authorPrice: 2 })
    const buy = await call(built, 'POST', `/api/mint/items/${itemId}/buy`, alice)
    expect(errorCode(buy)).toBe('insufficient_credits')
    const bounty = await call(built, 'POST', '/api/bounties', alice, { title: 'b', description: 'x', reward: 1 })
    expect(errorCode(bounty)).toBe('insufficient_credits')
    const rights = await call(built, 'POST', `/api/mint/items/${itemId}/operator`, bob, { to: 'alice', mode: 'sale', price: 3 })
    expect(errorCode(rights)).toBe('insufficient_credits')
    expect(await boundBalance(built, aliceId)).toBe(25)
    expect(await balance(built, aliceId)).toBe(0)
    const item = built.db.raw.prepare('SELECT issued, operator_id FROM item_definitions WHERE id = ?').get(itemId) as { issued: number; operator_id: string }
    expect(item).toEqual({ issued: 1, operator_id: bobId })

    // Opening an order spends bound first; abandoning returns it to bound.
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {} })
    expect(opened.statusCode, opened.body).toBe(201)
    expect(await boundBalance(built, aliceId)).toBe(5)
    expect(await balance(built, aliceId)).toBe(0)
    const abandoned = await call(built, 'POST', `/api/mint/orders/${(opened.json().order as Record<string, unknown>).id}/abandon`, alice)
    expect(abandoned.statusCode, abandoned.body).toBe(200)
    expect(await boundBalance(built, aliceId)).toBe(25)
    expect(await balance(built, aliceId)).toBe(0)
  })

  it('reports ended and absent activities', async () => {
    const { built, adminCookie, alice } = await setup()
    const id = await createActivity(built, adminCookie, { kind: 'campaign', title: '短活动', period: 'once', rewards: [{ type: 'credits', amount: 1 }] })
    await call(built, 'POST', `/api/admin/activities/${id}/end`, adminCookie)
    const ended = await call(built, 'POST', `/api/activities/${id}/claim`, alice)
    expect(ended.statusCode).toBe(409)
    expect(errorCode(ended)).toBe('activity_ended')
    expect(errorCode(await call(built, 'POST', '/api/activities/nope/claim', alice))).toBe('not_found')
    const list = await call(built, 'GET', '/api/activities', alice)
    expect((list.json().activities as Record<string, unknown>[]).some((row) => row.id === id)).toBe(false)
  })

  it('burns bound credits for extra drafts before tradable ones', async () => {
    const { built, adminCookie, alice, aliceId } = await setup()
    const id = await createActivity(built, adminCookie, {
      kind: 'campaign',
      title: '额外草稿',
      period: 'once',
      rewards: [{ type: 'credits', amount: 25, tradable: false }],
    })
    await call(built, 'POST', `/api/activities/${id}/claim`, alice)
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {} })
    const order = opened.json().order as Record<string, unknown>
    for (let index = 0; index < 4; index += 1) {
      expect((await call(built, 'POST', `/api/mint/orders/${order.id}/drafts`, alice)).statusCode).toBe(202)
    }
    expect(await boundBalance(built, aliceId)).toBe(4)
    expect(await balance(built, aliceId)).toBe(0)
    await call(built, 'POST', `/api/mint/orders/${order.id}/abandon`, alice)
    expect(await boundBalance(built, aliceId)).toBe(24)
  })
})

describe('no vouchers', () => {
  it('signs a new user up without vouchers and charges points', async () => {
    const { built, adminCookie, alice, aliceId } = await setup()
    const guestCookie = await guest(built)
    const guestView = (await call(built, 'GET', '/api/mint/credits', guestCookie)).json()
    expect(guestView).toMatchObject({ total: 0 })
    expect(guestView).not.toHaveProperty('vouchers')
    await grant(built, adminCookie, aliceId, 100)
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {} })
    expect(opened.statusCode, opened.body).toBe(201)
    expect(await balance(built, aliceId)).toBe(80)
  })

  it('strips stored voucher rewards and ends a campaign left empty', async () => {
    const { built } = await setup()
    const insert = built.db.raw.prepare("INSERT INTO activities (id, kind, title, starts_at, ends_at, period, condition, rewards, auto_grant, status, created_by, created_at) VALUES (?, 'campaign', '旧活动', 0, NULL, 'once', NULL, ?, 0, 'active', 'system', 0)")
    insert.run('only-voucher', JSON.stringify([{ type: 'mint_voucher', count: 3 }]))
    insert.run('mixed', JSON.stringify([{ type: 'mint_voucher', count: 1 }, { type: 'credits', amount: 2, tradable: true }]))
    built.activities.ensureDefaults()
    const only = built.db.raw.prepare('SELECT rewards, status FROM activities WHERE id = ?').get('only-voucher') as { rewards: string; status: string }
    expect(only).toEqual({ rewards: '[]', status: 'ended' })
    const mixed = built.db.raw.prepare('SELECT rewards, status FROM activities WHERE id = ?').get('mixed') as { rewards: string; status: string }
    expect(mixed).toEqual({ rewards: JSON.stringify([{ type: 'credits', amount: 2, tradable: true }]), status: 'active' })
  })

  it('rejects the old voucher reward when creating an activity', async () => {
    const { built, adminCookie } = await setup()
    const response = await call(built, 'POST', '/api/admin/activities', adminCookie, {
      title: '新活动',
      kind: 'campaign',
      period: 'once',
      rewards: [{ type: 'mint_voucher', count: 1 }],
    })
    expect(response.statusCode).toBe(400)
  })
})
