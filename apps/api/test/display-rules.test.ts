import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { save as saveGuide } from '../src/onboarding/checklist.js'
import { DISPLAY_TOOLS } from '../src/display/triggers.js'
import { TOOLS } from '@cellar/shared'
import { defaultsFixture } from './mint-helpers.js'

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const close of closers.splice(0)) await close()
})

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string; petId: string; mainId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-display-'))
  const defaults = await defaultsFixture(dir, [{ id: 'calico', name: '小花' }])
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({ config: { dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'), dbPath: path.join(dir, 'test.db'), defaultsDir: defaults, defaultPotionsDir: path.join(dir, 'potions'), sessionSecret: 's', previewSecret: 'p', apiKey: 'k', adminPasswordFile: passwordFile, modelApiKey: 'x', modelBaseUrl: 'http://127.0.0.1:1', execUrl: 'http://127.0.0.1:1' }, logger: false })
  await built.app.ready()
  await built.defaults.ensure()
  closers.push(async () => { await built.app.close().catch(() => undefined); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }) })
  const register = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `disp-${Math.random().toString(36).slice(2, 8)}`, password: 'password-123' } })
  const cookie = ((Array.isArray(register.headers['set-cookie']) ? register.headers['set-cookie'][0] : register.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const userId = (register.json() as { user: { id: string } }).user.id
  built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, issued, content_hash, manifest, clips, status, created_at) VALUES ('tr', 'transform', ?, ?, 1, 1, 'h', ?, ?, 'active', 1)").run(userId, userId, JSON.stringify({ name: '墨镜' }), JSON.stringify([{ name: 'wave', durationSec: 3, kind: 'video' }]))
  built.db.raw.prepare("UPDATE item_definitions SET clips = ? WHERE id = 'calico'").run(JSON.stringify([{ states: { idle: { durationSec: 1 }, working: { durationSec: 1 } } }]))
  built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES ('pet', ?, 'calico', '小花', 'default', 'active', 1)").run(userId)
  built.db.raw.prepare("INSERT INTO pet_transforms (id, pet_id, transform_id, clips, created_at) VALUES ('pt', 'pet', 'tr', ?, 1)").run(JSON.stringify([{ name: 'wave', durationSec: 3, kind: 'video' }]))
  built.db.updateAgent(userId, { activePetId: 'pet' })
  saveGuide(built.db, userId, { name: '阿泽' })
  const mainId = built.db.ensureMainTask(userId).id
  return { built, cookie, userId, petId: 'pet', mainId }
}

const post = (built: BuiltApp, cookie: string, body: unknown) => built.app.inject({ method: 'POST', url: '/api/display-rules', headers: { cookie }, payload: body as object })
const clipsFor = (built: BuiltApp, id: string) => built.log.history(id, 0).then((rows) => rows.filter((row) => row.kind === 'pet.clip'))

it('lists only the user rules and the unlocked transforms', async () => {
  const { built, cookie } = await harness()
  const empty = (await built.app.inject({ method: 'GET', url: '/api/display-rules', headers: { cookie } })).json() as { rules: unknown[]; options: { transforms: { id: string }[] } }
  expect(empty.rules).toEqual([])
  expect(empty.options.transforms.map((row) => row.id)).toContain('tr')
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })).statusCode).toBe(201)
  const filled = (await built.app.inject({ method: 'GET', url: '/api/display-rules', headers: { cookie } })).json() as { rules: { triggerKey: string; transformId: string }[] }
  expect(filled.rules).toMatchObject([{ triggerKey: 'file_read', transformId: 'tr' }])
})

it('derives idle, working and waiting from task rows', async () => {
  const { built, userId, mainId } = await harness()
  vi.useFakeTimers()
  const insert = built.db.raw.prepare('INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)')
  const settle = async (): Promise<string> => {
    await vi.advanceTimersByTimeAsync(1_600)
    return built.agentState.state(userId)
  }
  for (const status of ['queued', 'running', 'running', 'waiting_user'] as const) {
    insert.run(`task-${status}-${Math.random()}`, userId, '任务', '做件事', status)
    await built.agentState.refresh(userId, mainId)
    expect(await settle()).toBe(status === 'waiting_user' ? 'waiting' : 'working')
  }
  built.db.raw.prepare("UPDATE tasks SET status = 'done' WHERE user_id = ?").run(userId)
  await built.agentState.refresh(userId, mainId)
  expect(await settle()).toBe('idle')
})

it('binds a tool to the current pet transform and fires once per cooldown', async () => {
  const { built, cookie, userId, mainId } = await harness()
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })).statusCode).toBe(201)
  await built.agentState.rule(mainId, userId, 'file_read', {})
  await built.agentState.rule(mainId, userId, 'file_read', {})
  const events = await clipsFor(built, mainId)
  expect(events).toHaveLength(1)
  expect(events[0]?.payload).toMatchObject({ transformId: 'tr', clip: 'wave', minPlayMs: 3000 })
})

it('keeps an explicit six-second video for six seconds', async () => {
  const { built, cookie, userId, mainId } = await harness()
  const clips = JSON.stringify([{ name: 'wave', durationSec: 6, kind: 'video' }])
  built.db.raw.prepare("UPDATE item_definitions SET clips = ? WHERE id = 'tr'").run(clips)
  built.db.raw.prepare("UPDATE pet_transforms SET clips = ? WHERE id = 'pt'").run(clips)
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })).statusCode).toBe(201)
  await built.agentState.rule(mainId, userId, 'file_read', {})
  const events = await clipsFor(built, mainId)
  expect(events[0]?.payload).toMatchObject({ minPlayMs: 6000 })
})

it('switches after a three-second state clip', async () => {
  const { built, userId, mainId } = await harness()
  built.db.raw.prepare("UPDATE item_definitions SET clips = ? WHERE id = 'calico'").run(JSON.stringify([{ states: { idle: { durationSec: 3 }, working: { durationSec: 3 } } }]))
  vi.useFakeTimers()
  built.db.raw.prepare("INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at) VALUES ('live', ?, '任务', '做事', 'running', 1, 1)").run(userId)
  await built.agentState.refresh(userId, mainId)
  await vi.advanceTimersByTimeAsync(1_600)
  expect(await clipsFor(built, mainId)).toHaveLength(1)
  built.db.raw.prepare("UPDATE tasks SET status = 'done'").run()
  await built.agentState.refresh(userId, mainId)
  await vi.advanceTimersByTimeAsync(2_400)
  expect(await clipsFor(built, mainId)).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(800)
  expect((await clipsFor(built, mainId)).some((row) => (row.payload as { clip: string }).clip === 'idle')).toBe(true)
})

it('keeps a six-second state clip for six seconds', async () => {
  const { built, userId, mainId } = await harness()
  built.db.raw.prepare("UPDATE item_definitions SET clips = ? WHERE id = 'calico'").run(JSON.stringify([{ states: { idle: { durationSec: 6 }, working: { durationSec: 6 } } }]))
  vi.useFakeTimers()
  built.db.raw.prepare("INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at) VALUES ('live', ?, '任务', '做事', 'running', 1, 1)").run(userId)
  await built.agentState.refresh(userId, mainId)
  await vi.advanceTimersByTimeAsync(1_600)
  built.db.raw.prepare("UPDATE tasks SET status = 'done'").run()
  await built.agentState.refresh(userId, mainId)
  await vi.advanceTimersByTimeAsync(4_200)
  expect((await clipsFor(built, mainId)).some((row) => (row.payload as { clip: string }).clip === 'idle')).toBe(false)
  await vi.advanceTimersByTimeAsync(2_000)
  expect((await clipsFor(built, mainId)).some((row) => (row.payload as { clip: string }).clip === 'idle')).toBe(true)
})

it('requires a transform for tools and skills', async () => {
  const { built, cookie } = await harness()
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read' })).statusCode).toBe(400)
})

it('rejects wrong kind, dead skill, duplicate and missing transform', async () => {
  const { built, cookie } = await harness()
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'calico' })).statusCode).toBe(400)
  expect((await post(built, cookie, { triggerKind: 'skill', triggerKey: 'nope', transformId: 'tr' })).statusCode).toBe(404)
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })).statusCode).toBe(201)
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })).statusCode).toBe(409)
})

it('lets an explicit rule preempt a playing state clip', async () => {
  const { built, cookie, userId, mainId } = await harness()
  await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })
  built.db.raw.prepare("INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at) VALUES ('live', ?, '任务', '做事', 'running', 1, 1)").run(userId)
  await built.agentState.refresh(userId, mainId)
  await new Promise((resolve) => setTimeout(resolve, 1_600))
  expect(await clipsFor(built, mainId)).toHaveLength(1)
  await built.agentState.rule(mainId, userId, 'file_read', {})
  const events = await clipsFor(built, mainId)
  expect(events).toHaveLength(2)
  expect(events[1]?.payload).toMatchObject({ transformId: 'tr', clip: 'wave' })
})

it('does not rate-limit the same state across users', async () => {
  const { built, cookie, userId, mainId } = await harness()
  const register = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `disp-b-${Math.random().toString(36).slice(2, 8)}`, password: 'password-123' } })
  const cookieB = ((Array.isArray(register.headers['set-cookie']) ? register.headers['set-cookie'][0] : register.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const userB = (register.json() as { user: { id: string } }).user.id
  built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES ('pet-b', ?, 'calico', '小花', 'default', 'active', 1)").run(userB)
  built.db.raw.prepare("INSERT INTO pet_transforms (id, pet_id, transform_id, clips, created_at) VALUES ('pt-b', 'pet-b', 'tr', ?, 1)").run(JSON.stringify([{ name: 'wave', durationSec: 3, kind: 'video' }]))
  built.db.updateAgent(userB, { activePetId: 'pet-b' })
  const mainB = built.db.ensureMainTask(userB).id
  await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })
  await post(built, cookieB, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })
  const original = built.db.displayRules.bind(built.db)
  built.db.displayRules = (kind, key, ownerId) => original(kind, key, ownerId).map((row) => ({ ...row, id: 'shared' }))
  for (const row of [{ id: userId, main: mainId }, { id: userB, main: mainB }]) {
    built.db.raw.prepare("INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at) VALUES (?, ?, '任务', '做事', 'running', 1, 1)").run(`live-${row.id}`, row.id)
    await built.agentState.refresh(row.id, row.main)
  }
  await new Promise((resolve) => setTimeout(resolve, 1_600))
  await built.agentState.rule(mainId, userId, 'file_read', {})
  await built.agentState.rule(mainB, userB, 'file_read', {})
  expect((await clipsFor(built, mainId)).filter((row) => (row.payload as { transformId?: string }).transformId === 'tr')).toHaveLength(1)
  expect((await clipsFor(built, mainB)).filter((row) => (row.payload as { transformId?: string }).transformId === 'tr')).toHaveLength(1)
})


it('rejects a held potion and a still generating transform as not ready', async () => {
  const { built, cookie, userId } = await harness()
  for (const id of ['tr2', 'tr3']) built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, issued, content_hash, manifest, clips, status, created_at) VALUES (?, 'transform', ?, ?, 1, 1, 'h', '{}', '[]', 'active', 1)").run(id, userId, userId)
  built.db.raw.prepare("INSERT INTO potions (id, holder_id, transform_id, via, status, created_at) VALUES ('p2', ?, 'tr2', 'buy', 'unused', 1)").run(userId)
  built.db.raw.prepare("INSERT INTO pet_transforms (id, pet_id, transform_id, clips, created_at) VALUES ('pt3', 'pet', 'tr3', ?, 1)").run(JSON.stringify([{ name: 'later', pending: true, kind: 'video' }]))
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr2' })).json()).toMatchObject({ error: { code: 'not_ready' } })
  const pending = await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr3' })
  expect(pending.statusCode).toBe(409)
  expect((await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr2' })).statusCode).toBe(409)
})

it('patches targets with the same error classes and can still disable a stale rule', async () => {
  const { built, cookie, userId } = await harness()
  const created = (await post(built, cookie, { triggerKind: 'tool', triggerKey: 'file_read', transformId: 'tr' })).json() as { rule: { id: string } }
  const patch = (id: string, body: unknown) => built.app.inject({ method: 'PATCH', url: `/api/display-rules/${id}`, headers: { cookie }, payload: body as object })
  expect((await patch('nope', { enabled: false })).statusCode).toBe(404)
  expect((await patch(created.rule.id, { transformId: 'calico' })).statusCode).toBe(400)
  expect((await patch(created.rule.id, { transformId: null })).statusCode).toBe(400)
  expect((await patch(created.rule.id, { enabled: 'no' })).statusCode).toBe(400)
  built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, issued, content_hash, manifest, clips, status, created_at) VALUES ('tr2', 'transform', ?, ?, 1, 1, 'h', '{}', '[]', 'active', 1)").run(userId, userId)
  built.db.raw.prepare("INSERT INTO potions (id, holder_id, transform_id, via, status, created_at) VALUES ('p2', ?, 'tr2', 'buy', 'unused', 1)").run(userId)
  expect((await patch(created.rule.id, { transformId: 'tr2' })).statusCode).toBe(409)
  built.db.raw.prepare("UPDATE item_definitions SET status = 'retired' WHERE id = 'tr'").run()
  expect((await patch(created.rule.id, { enabled: false })).statusCode).toBe(200)
})

it('keeps the user tool list real and free of internal tools', () => {
  const known = new Set(TOOLS.map((row) => row.name))
  expect(DISPLAY_TOOLS.every((name) => known.has(name))).toBe(true)
  expect(DISPLAY_TOOLS).not.toEqual(expect.arrayContaining(['skill_load', 'onboarding_save', 'ask_user', 'task_finish']))
})
