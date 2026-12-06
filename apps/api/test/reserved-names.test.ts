import { afterEach, describe, expect, it } from 'vitest'

import type { BuiltApp } from '../src/app.js'
import { admin, call, cleanup, errorCode, grant, harness, pipelineDouble, user, userIdOf } from './mint-helpers.js'

afterEach(cleanup)

interface Fixture {
  built: BuiltApp
  adminCookie: string
  alice: string
  aliceId: string
  bob: string
  bobId: string
}

async function setup(): Promise<Fixture> {
  const built = await harness({ pipeline: pipelineDouble().pipeline })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  return { built, adminCookie, alice, aliceId: await userIdOf(built, 'alice'), bob, bobId: await userIdOf(built, 'bob') }
}

async function patch(built: BuiltApp, url: string, cookie: string, payload: Record<string, unknown>): Promise<{ statusCode: number; json: () => Record<string, unknown> }> {
  const response = await built.app.inject({ method: 'PATCH', url, headers: { cookie }, payload })
  return { statusCode: response.statusCode, json: () => response.json() as Record<string, unknown> }
}

/** Alice asks Bob; Bob accepts. */
async function befriend({ built, alice, aliceId, bob, bobId }: Fixture): Promise<void> {
  expect((await call(built, 'POST', '/api/contacts/requests', alice, { userId: bobId })).statusCode).toBe(201)
  expect((await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${aliceId}/accept`, headers: { cookie: bob } })).statusCode).toBe(200)
}

describe('reserved names', () => {
  it('refuses reserved usernames and display names at sign-up', async () => {
    const built = await harness()
    for (const username of ['admin', 'adm1n', 'аdmin', 'r00t']) {
      const created = await call(built, 'POST', '/api/auth/register', '', { username, password: 'password-123' })
      expect(created.statusCode, username).toBe(400)
      expect(errorCode(created)).toBe('invalid_input')
    }
    for (const displayName of ['管理员', '管理員', 'ＡＤＭＩＮ', '噜噜', '群主']) {
      const username = `n${Math.random().toString(36).slice(2, 8)}`
      const created = await call(built, 'POST', '/api/auth/register', '', { username, password: 'password-123', displayName })
      expect(created.statusCode, displayName).toBe(400)
      expect(errorCode(created)).toBe('invalid_input')
    }
  })

  it('lets ordinary names through at sign-up', async () => {
    const built = await harness()
    const named = await call(built, 'POST', '/api/auth/register', '', { username: 'qunzhu', password: 'password-123', displayName: '群主小明' })
    expect(named.statusCode, named.body).toBe(201)
    const plain = await call(built, 'POST', '/api/auth/register', '', { username: 'xiaoguanjia', password: 'password-123', displayName: '小管家' })
    expect(plain.statusCode, plain.body).toBe(201)
  })

  it('refuses a reserved display name on the self profile and allows a normal one', async () => {
    const { built, alice } = await setup()
    const blocked = await patch(built, '/api/auth/me', alice, { displayName: '管理员' })
    expect(blocked.statusCode).toBe(400)
    expect(errorCode(blocked)).toBe('invalid_input')
    const allowed = await patch(built, '/api/auth/me', alice, { displayName: '小管家' })
    expect(allowed.statusCode).toBe(200)
  })

  it('guards the Lulu name and keeps a normal one', async () => {
    const { built, alice } = await setup()
    const blocked = await patch(built, '/api/agent', alice, { name: '噜噜 官方' })
    expect(blocked.statusCode).toBe(400)
    expect(errorCode(blocked)).toBe('invalid_input')
    const allowed = await patch(built, '/api/agent', alice, { name: '小管家' })
    expect(allowed.statusCode).toBe(200)
  })

  it('guards group names on create and rename', async () => {
    const fixture = await setup()
    const { built, alice, bobId } = fixture
    await befriend(fixture)
    const blocked = await call(built, 'POST', '/api/groups', alice, { name: '官方', memberIds: [bobId] })
    expect(blocked.statusCode).toBe(400)
    expect(errorCode(blocked)).toBe('invalid_input')
    const created = await call(built, 'POST', '/api/groups', alice, { name: '群主小明', memberIds: [bobId] })
    expect(created.statusCode, created.body).toBe(201)
    const groupId = String(created.json().groupId)
    const renamed = await patch(built, `/api/groups/${groupId}`, alice, { name: '管理員群' })
    expect(renamed.statusCode).toBe(400)
    const renamedOk = await patch(built, `/api/groups/${groupId}`, alice, { name: '周五午饭' })
    expect(renamedOk.statusCode).toBe(200)
  })

  it('guards the design name when opening a mint order', async () => {
    const { built, adminCookie, alice, aliceId } = await setup()
    await grant(built, adminCookie, aliceId, 100)
    for (const name of ['admin', '管理員', 'Lulu']) {
      const blocked = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: { name }, payWith: 'credits' })
      expect(blocked.statusCode, name).toBe(400)
      expect(errorCode(blocked)).toBe('invalid_input')
    }
    const allowed = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: { name: '猫猫' }, payWith: 'credits' })
    expect(allowed.statusCode, allowed.body).toBe(201)
  })

  it('guards admin edits of usernames and display names', async () => {
    const { built, adminCookie, aliceId } = await setup()
    const username = await patch(built, `/api/admin/users/${aliceId}/profile`, adminCookie, { username: 'root' })
    expect(username.statusCode).toBe(400)
    const displayName = await patch(built, `/api/admin/users/${aliceId}/profile`, adminCookie, { displayName: '管理员' })
    expect(displayName.statusCode).toBe(400)
    const direct = await patch(built, `/api/admin/users/${aliceId}`, adminCookie, { displayName: '安全中心' })
    expect(direct.statusCode).toBe(400)
    expect(errorCode(direct)).toBe('invalid_input')
    const allowed = await patch(built, `/api/admin/users/${aliceId}/profile`, adminCookie, { username: 'alice2', displayName: '小管家' })
    expect(allowed.statusCode).toBe(200)
  })

  it('lets an existing reserved name stay when other fields change', async () => {
    const { built, adminCookie, aliceId } = await setup()
    const adminId = await userIdOf(built, 'admin')
    // The built-in admin still signs in as `admin`; saving the form unchanged must work.
    expect((await patch(built, '/api/auth/me', adminCookie, { displayName: '管理员' })).statusCode).toBe(200)
    expect((await patch(built, `/api/admin/users/${adminId}/profile`, adminCookie, { username: 'admin', displayName: '管理员' })).statusCode).toBe(200)
    expect((await patch(built, `/api/admin/users/${adminId}/profile`, adminCookie, { username: 'admin', displayName: '老板' })).statusCode).toBe(200)
    // A Lulu still called 噜噜 can get a new persona without renaming.
    built.db.ensureAgent(adminId)
    built.db.raw.prepare('UPDATE agents SET name = ? WHERE user_id = ?').run('噜噜', adminId)
    expect((await patch(built, '/api/agent', adminCookie, { name: '噜噜', persona: '新性格' })).statusCode).toBe(200)
  })
})
