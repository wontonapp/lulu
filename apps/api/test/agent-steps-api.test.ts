import { afterEach, describe, expect, it } from 'vitest'

import type { ActivityStep } from '@cellar/shared'

import { toSessionUser } from '../src/auth.js'
import { admin, cleanup, harness, user, userIdOf } from './mint-helpers.js'

afterEach(cleanup)

async function setup() {
  const built = await harness()
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  built.db.createTask({ id: 't1', userId: aliceId, kind: 'group', title: '任务', prompt: '做点事', status: 'running' })
  built.db.raw.prepare('INSERT INTO groups (id, task_id, name, owner_id, created_at) VALUES (?, ?, ?, ?, ?)').run('g1', 't1', '群', aliceId, Date.now())
  for (const [id, role] of [[aliceId, 'owner'], [bobId, 'member']] as const) built.db.raw.prepare('INSERT INTO group_members (group_id, user_id, role, joined, created_at) VALUES (?, ?, ?, 1, ?)').run('g1', id, role, Date.now())
  built.db.createRound('r1', 't1', aliceId)
  built.db.finishRound('r1', 'done', { tools: 0, durationMs: 10, ok: true })
  built.db.addRoundStep({ id: 's1', callId: 'c1', roundId: 'r1', taskId: 't1', ownerUserId: aliceId, seq: 1, kind: 'search', title: '查了天气', startedAt: Date.now() })
  return { built, alice, bob, aliceId }
}

const step = (owner: string, id: string): ActivityStep => ({
  id,
  roundId: 'r1',
  ownerUserId: owner,
  seq: 2,
  kind: 'search',
  status: 'done',
  title: '查了天气',
  target: null,
  startedAt: new Date().toISOString(),
  endedAt: new Date().toISOString(),
  durationMs: 1,
  error: null,
  errorCode: null,
  detail: null,
  note: null,
})

describe('round step routes', () => {
  it('records the answering peer as the owner of a friend-chat round', async () => {
    const { built, aliceId } = await setup()
    const bobId = await userIdOf(built, 'bob')
    built.db.createTask({ id: 'dm1', userId: aliceId, kind: 'friend', title: '私聊', prompt: 'x', status: 'running' })
    built.db.raw.prepare('INSERT INTO dms (id, task_id, created_at) VALUES (?, ?, ?)').run('d1', 'dm1', Date.now())
    built.db.raw.prepare('INSERT INTO dm_members (dm_id, user_id, peer_id) VALUES (?, ?, ?), (?, ?, ?)').run('d1', aliceId, bobId, 'd1', bobId, aliceId)
    const dm = built.db.dmByTask('dm1')!
    const sent = await built.tasks.dmSay(dm, toSessionUser(built.db.user(aliceId)!), '在吗', undefined, false)
    expect(built.db.round(sent.roundId)?.agent_user_id).toBe(bobId)
  })

  it('attributes a tool call by its payload round when two agents run together', async () => {
    const { built, aliceId } = await setup()
    const bobId = await userIdOf(built, 'bob')
    built.db.createRound('ra', 't1', aliceId)
    built.db.createRound('rb', 't1', bobId)
    await built.tasks.emit('t1', 'tool.call', { taskId: 't1', roundId: 'ra', callId: 'same', name: 'web_search', args: { query: 'q' } })
    expect(built.db.roundSteps('ra').map((row) => row.owner_user_id)).toEqual([aliceId])
    expect(built.db.roundSteps('rb')).toHaveLength(0)
  })

  it('gives the owner the steps and keeps others out', async () => {
    const { built, alice, bob } = await setup()
    const own = await built.app.inject({ method: 'GET', url: '/api/tasks/t1/rounds/r1/steps', headers: { cookie: alice } })
    expect(own.statusCode, own.body).toBe(200)
    expect((own.json() as { steps: { id: string }[] }).steps.map((one) => one.id)).toEqual(['s1'])
    const other = await built.app.inject({ method: 'GET', url: '/api/tasks/t1/rounds/r1/steps', headers: { cookie: bob } })
    expect(other.statusCode).toBe(403)
  })

  it('scopes a step detail to its task and owner', async () => {
    const { built, alice, bob } = await setup()
    const own = await built.app.inject({ method: 'GET', url: '/api/tasks/t1/steps/s1', headers: { cookie: alice } })
    expect(own.statusCode, own.body).toBe(200)
    built.db.createTask({ id: 't2', userId: (await userIdOf(built, 'alice')), title: '别的', prompt: 'x', status: 'running' })
    const wrongTask = await built.app.inject({ method: 'GET', url: '/api/tasks/t2/steps/s1', headers: { cookie: alice } })
    expect(wrongTask.statusCode).toBe(404)
    const other = await built.app.inject({ method: 'GET', url: '/api/tasks/t1/steps/s1', headers: { cookie: bob } })
    expect(other.statusCode).toBe(403)
  })

  it('drops activity.step for non-owners in event history but keeps the rest', async () => {
    const { built, alice, bob, aliceId } = await setup()
    await built.log.append('t1', 'activity.step', { taskId: 't1', step: step(aliceId, 's2') })
    await built.log.append('t1', 'tool.call', { taskId: 't1', callId: 'c1', name: 'web_search', args: {} })
    const own = await built.app.inject({ method: 'GET', url: '/api/tasks/t1/events/history', headers: { cookie: alice } })
    expect(own.statusCode, own.body).toBe(200)
    expect((own.json() as { events: { kind: string }[] }).events.map((one) => one.kind)).toContain('activity.step')
    const other = await built.app.inject({ method: 'GET', url: '/api/tasks/t1/events/history', headers: { cookie: bob } })
    const kinds = (other.json() as { events: { kind: string }[] }).events.map((one) => one.kind)
    expect(kinds).toContain('tool.call')
    expect(kinds).not.toContain('activity.step')
  })

  it('filters activity.step out of the live replay for non-owners', async () => {
    const { built, bob, aliceId } = await setup()
    await built.log.append('t1', 'activity.step', { taskId: 't1', step: step(aliceId, 's9') })
    const until = await built.log.append('t1', 'tool.call', { taskId: 't1', callId: 'c9', name: 'web_search', args: {} })
    const response = await built.app.inject({ method: 'GET', url: `/api/tasks/t1/events?after=0&until=${until.seq}`, headers: { cookie: bob } })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.body).toContain('tool.call')
    expect(response.body).not.toContain('activity.step')
  })

  it('returns no steps to a non-owner on the activity feed', async () => {
    const { built, alice, bob } = await setup()
    const own = await built.app.inject({ method: 'GET', url: '/api/agent/activity?taskId=t1', headers: { cookie: alice } })
    expect(own.json()).toMatchObject({ roundId: 'r1' })
    const other = await built.app.inject({ method: 'GET', url: '/api/agent/activity?taskId=t1', headers: { cookie: bob } })
    expect((other.json() as { steps: unknown[] }).steps).toEqual([])
  })
})
