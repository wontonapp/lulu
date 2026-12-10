import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of closers.splice(0)) await close() })
function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-trust-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: { dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'), dbPath: path.join(dir, 'test.db'), sessionSecret: 'test-session-secret', previewSecret: 'test-preview-secret', apiKey: 'test-ops-key', adminPasswordFile: passwordFile, modelApiKey: 'test' },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => { await built.app.close().catch(() => undefined); await rm(dir, { recursive: true, force: true }) })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

async function user(built: BuiltApp, admin: string, name: string): Promise<{ cookie: string; id: string }> {
  await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username: name, password: 'password-123' } })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: name, password: 'password-123' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { cookie, id: (me.json() as { user: { id: string } }).user.id }
}

async function friends(built: BuiltApp, admin: string): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string }; dmTask: string }> {
  const a = await user(built, admin, 'alice')
  const b = await user(built, admin, 'bob')
  await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })
  await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${a.id}/accept`, headers: { cookie: b.cookie } })
  const dm = await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/dm`, headers: { cookie: a.cookie } })
  return { a, b, dmTask: (dm.json() as { taskId: string }).taskId }
}

async function group(built: BuiltApp, admin: string): Promise<{ a: { cookie: string; id: string }; b: { cookie: string; id: string }; groupId: string; taskId: string }> {
  const a = await user(built, admin, 'alice')
  const b = await user(built, admin, 'bob')
  for (const person of [a, b]) await built.app.inject({ method: 'POST', url: '/api/groups/face', headers: { cookie: person.cookie }, payload: { code: '2468' } })
  let groupId = ''
  for (const person of [a, b]) groupId = (await built.app.inject({ method: 'POST', url: '/api/groups/face/2468/enter', headers: { cookie: person.cookie } })).json().groupId ?? groupId
  return { a, b, groupId, taskId: built.db.groupById(groupId)!.task_id }
}

const patch = (built: BuiltApp, cookie: string, id: string, payload: Record<string, unknown>) =>
  built.app.inject({ method: 'PATCH', url: `/api/contacts/${id}`, headers: { cookie }, payload })
const trustGroup = (built: BuiltApp, cookie: string, id: string, trusted: unknown) =>
  built.app.inject({ method: 'PUT', url: `/api/groups/${id}/trust`, headers: { cookie }, payload: { trusted } })

it('stores friend trust only on the owner side and exposes it on reads', async () => {
  const { built, admin } = await harness()
  const { a, b, dmTask } = await friends(built, admin)
  const before = await built.app.inject({ method: 'GET', url: '/api/contacts', headers: { cookie: a.cookie } })
  expect((before.json() as { contacts: { userId: string; trusted: boolean }[] }).contacts.find((row) => row.userId === b.id)?.trusted).toBe(false)
  const changed = await patch(built, a.cookie, b.id, { trusted: true })
  expect(changed.statusCode).toBe(200)
  expect((changed.json() as { trusted: boolean }).trusted).toBe(true)
  const mine = await built.app.inject({ method: 'GET', url: '/api/contacts', headers: { cookie: a.cookie } })
  const theirs = await built.app.inject({ method: 'GET', url: '/api/contacts', headers: { cookie: b.cookie } })
  expect((mine.json() as { contacts: { userId: string; trusted: boolean }[] }).contacts.find((row) => row.userId === b.id)?.trusted).toBe(true)
  expect((theirs.json() as { contacts: { userId: string; trusted: boolean }[] }).contacts.find((row) => row.userId === a.id)?.trusted).toBe(false)
  expect(((await built.app.inject({ method: 'GET', url: `/api/dms/${dmTask}`, headers: { cookie: a.cookie } })).json() as { dm: { trusted: boolean } }).dm.trusted).toBe(true)
  expect(((await built.app.inject({ method: 'GET', url: `/api/contacts/${b.id}/card`, headers: { cookie: a.cookie } })).json() as { trusted: boolean }).trusted).toBe(true)
  expect(((await built.app.inject({ method: 'GET', url: '/api/contacts/search?q=bob', headers: { cookie: a.cookie } })).json() as { hits: { card: { userId: string }; trusted: boolean }[] }).hits.find((hit) => hit.card.userId === b.id)?.trusted).toBe(true)
})

it('validates friend trust input and friendship', async () => {
  const { built, admin } = await harness()
  const { a } = await friends(built, admin)
  const stranger = await user(built, admin, 'carol')
  expect((await patch(built, a.cookie, stranger.id, { trusted: true })).statusCode).toBe(404)
  expect((await patch(built, a.cookie, stranger.id, {})).statusCode).toBe(400)
  expect((await patch(built, a.cookie, stranger.id, { trusted: 'yes' })).statusCode).toBe(400)
  expect((await built.app.inject({ method: 'PATCH', url: `/api/contacts/${stranger.id}`, payload: { trusted: true } })).statusCode).toBe(401)
})

it('clears friend trust on block and keeps it cleared after re-adding', async () => {
  const { built, admin } = await harness()
  const { a, b } = await friends(built, admin)
  await patch(built, a.cookie, b.id, { trusted: true })
  await built.app.inject({ method: 'POST', url: `/api/contacts/${b.id}/block`, headers: { cookie: a.cookie } })
  expect(built.db.contact(a.id, b.id)?.trusted).toBe(0)
  await built.app.inject({ method: 'DELETE', url: `/api/contacts/${b.id}/block`, headers: { cookie: a.cookie } })
  await built.app.inject({ method: 'POST', url: '/api/contacts/requests', headers: { cookie: a.cookie }, payload: { userId: b.id } })
  await built.app.inject({ method: 'POST', url: `/api/contacts/requests/${a.id}/accept`, headers: { cookie: b.cookie } })
  expect(built.db.contact(a.id, b.id)?.trusted).toBe(0)
})

it('stores group trust per member and only for joined members', async () => {
  const { built, admin } = await harness()
  const { a, b, groupId } = await group(built, admin)
  const before = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
  expect((before.json() as { group: { trusted: boolean } }).group.trusted).toBe(false)
  const changed = await trustGroup(built, a.cookie, groupId, true)
  expect(changed.statusCode).toBe(200)
  const mine = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })
  const theirs = await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: b.cookie } })
  expect((mine.json() as { group: { trusted: boolean } }).group.trusted).toBe(true)
  expect((theirs.json() as { group: { trusted: boolean } }).group.trusted).toBe(false)
  expect(((await built.app.inject({ method: 'GET', url: '/api/groups', headers: { cookie: a.cookie } })).json() as { groups: { id: string; trusted: boolean }[] }).groups.find((row) => row.id === groupId)?.trusted).toBe(true)
  const outsider = await user(built, admin, 'dave')
  expect((await trustGroup(built, outsider.cookie, groupId, true)).statusCode).toBe(404)
  built.db.removeGroupMember(groupId, a.id)
  built.db.addGroupMember(groupId, a.id, 'member', true)
  expect(((await built.app.inject({ method: 'GET', url: `/api/groups/${groupId}`, headers: { cookie: a.cookie } })).json() as { group: { trusted: boolean } }).group.trusted).toBe(false)
})

it('rejects trust for an invited member who has not joined', async () => {
  const { built, admin } = await harness()
  const { groupId } = await group(built, admin)
  const invited = await user(built, admin, 'erin')
  built.db.addGroupMember(groupId, invited.id, 'member', false)
  const response = await trustGroup(built, invited.cookie, groupId, true)
  expect(response.statusCode).toBe(403)
  expect(response.json()).toMatchObject({ error: { code: 'join_required' } })
})

it('does not auto-resume a paused group when trust is enabled', async () => {
  const { built, admin } = await harness()
  const chat = await group(built, admin)
  built.db.pauseGroup(chat.taskId, chat.a.id, 'stopped')
  await trustGroup(built, chat.a.cookie, chat.groupId, true)
  expect(built.db.groupPaused(chat.taskId, chat.a.id)).toBe(true)
})

it('does not auto-resume a paused DM when trust is enabled', async () => {
  const { built, admin } = await harness()
  const chat = await friends(built, admin)
  built.db.pauseGroup(chat.dmTask, chat.a.id, 'stopped')
  await patch(built, chat.a.cookie, chat.b.id, { trusted: true })
  expect(built.db.groupPaused(chat.dmTask, chat.a.id)).toBe(true)
})
