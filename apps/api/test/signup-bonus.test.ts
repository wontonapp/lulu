import { afterEach, describe, expect, it, vi } from 'vitest'

import { balance, call, cleanup, harness, userIdOf } from './mint-helpers.js'

async function register(built: Awaited<ReturnType<typeof harness>>, username: string): Promise<{ cookie: string; id: string }> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'password-123' } })
  expect(response.statusCode, response.body).toBe(201)
  const setCookie = response.headers['set-cookie']
  return { cookie: Array.isArray(setCookie) ? setCookie[0]! : String(setCookie), id: await userIdOf(built, username) }
}

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

describe('signup bonus', () => {
  it('grants ten tradable points once and never backfills old accounts', async () => {
    const built = await harness()
    built.db.raw.prepare("DELETE FROM activities WHERE id = 'signup-bonus'").run()
    const old = await register(built, 'old')
    expect(await balance(built, old.id)).toBe(0)

    built.activities.ensureDefaults()
    const fresh = await register(built, 'fresh')
    const freshId = fresh.id
    expect(await balance(built, freshId)).toBe(10)
    const entry = built.db.raw.prepare('SELECT reason, delta, ref FROM credit_entries WHERE account_id = ? ORDER BY seq DESC LIMIT 1').get(`user:${freshId}`) as { reason: string; delta: number; ref: string }
    expect(entry).toEqual({ reason: 'signup_bonus', delta: 10, ref: 'signup-bonus' })
    const credits = (await call(built, 'GET', '/api/mint/credits', fresh.cookie)).json() as { tradable: number; bound: number }
    expect(credits).toMatchObject({ tradable: 10, bound: 0 })

    built.activities.grantSignup(freshId)
    built.activities.grantSignup(freshId)
    expect(await balance(built, freshId)).toBe(10)

    // An old account opening the credits page later does not collect it.
    ;(await call(built, 'GET', '/api/mint/credits', old.cookie)).json()
    expect(await balance(built, old.id)).toBe(0)
  })

  it('gives every concurrent registration its own single bonus', async () => {
    const built = await harness()
    built.activities.ensureDefaults()
    const names = ['one', 'two', 'three']
    const responses = await Promise.all(names.map((username) =>
      built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username, password: 'password-123' } }),
    ))
    for (const response of responses) expect(response.statusCode, response.body).toBe(201)
    for (const username of names) {
      const id = await userIdOf(built, username)
      built.activities.onAccess(id)
      expect(await balance(built, id)).toBe(10)
    }
    const claims = built.db.raw.prepare("SELECT COUNT(*) AS n FROM activity_claims WHERE activity_id = 'signup-bonus'").get() as { n: number }
    expect(claims.n).toBe(3)
  })
})
