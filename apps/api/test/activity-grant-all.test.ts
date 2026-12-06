import { afterEach, describe, expect, it, vi } from 'vitest'

import { admin, balance, cleanup, clock, fakeAgent, harness, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

describe('grant-all of a daily activity', () => {
  it('grants once per user per day, again the next day', async () => {
    const moving = clock()
    const built = await harness({ agent: fakeAgent(), clock: moving })
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const bob = await user(built, adminCookie, 'bob')
    void alice
    void bob
    const aliceId = await userIdOf(built, 'alice')
    const bobId = await userIdOf(built, 'bob')

    const created = await built.app.inject({
      method: 'POST',
      url: '/api/admin/activities',
      headers: { cookie: adminCookie },
      payload: { kind: 'daily_task', title: '签到', period: 'daily', rewards: [{ type: 'credits', amount: 1 }] },
    })
    expect(created.statusCode, created.body).toBe(201)
    const id = created.json().activity.id

    const grantAll = (): { granted: number; skipped: number } =>
      built.activities.grantAll(id)
    expect(grantAll().granted).toBeGreaterThanOrEqual(2)
    const dayOne = [await balance(built, aliceId), await balance(built, bobId)]
    expect(grantAll().granted).toBe(0)

    moving.advance(24 * 60 * 60 * 1000)
    expect(grantAll().granted).toBeGreaterThanOrEqual(2)
    expect(await balance(built, aliceId)).toBe(dayOne[0]! + 1)
    expect(await balance(built, bobId)).toBe(dayOne[1]! + 1)
  })
})
