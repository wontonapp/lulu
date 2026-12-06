import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { admin, apps, call, cleanup, dirs, fakeAgent, FakeBackend, grant, harness, makeClip, potionsFixture, until, user, userIdOf, PNG } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

async function baseWorld(agentIssues: string[][] = []) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-reuse-'))
  dirs.push(root)
  const clip = await makeClip(root)
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), PNG)
  await writeFile(path.join(defaults, 'idle.mp4'), await readFile(clip))
  await writeFile(path.join(defaults, 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: { idle: 'idle.mp4' }, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const potions = await potionsFixture(root, [{ id: 'shine', name: '闪光', price: 2 }])
  const served = path.join(root, 'served.mp4')
  await copyFile(clip, served)
  const backend = new FakeBackend('b0', served)
  const agent = fakeAgent({ judgeIssues: agentIssues })
  const built = await harness({ agent, backends: [backend], defaultsDir: path.join(root, 'defaults'), potionsDir: potions })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  await grant(built, adminCookie, aliceId, 100)
  await grant(built, adminCookie, bobId, 100)
  await call(built, 'GET', '/api/mint/starter', alice)
  const petA = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as Record<string, unknown>).id as string
  // A second pet on the same character: the two drinks then share one clip.
  const petB = 'pet-b'
  built.db.raw
    .prepare("INSERT INTO pets (id, owner_id, character_id, name, via, paid_by, status, created_at) VALUES (?, ?, 'cat', ?, 'buy', ?, 'active', ?)")
    .run(petB, bobId, '二号', bobId, Date.now())
  const potionA = 'potion-a'
  const potionB = 'potion-b'
  const at = Date.now()
  built.db.raw.prepare("INSERT INTO potions (id, transform_id, holder_id, via, paid_by, status, created_at) VALUES (?, 'shine', ?, 'buy', ?, 'unused', ?)").run(potionA, aliceId, aliceId, at)
  built.db.raw.prepare("INSERT INTO potions (id, transform_id, holder_id, via, paid_by, status, created_at) VALUES (?, 'shine', ?, 'buy', ?, 'unused', ?)").run(potionB, bobId, bobId, at)
  return { root, built, backend, agent, adminCookie, alice, bob, aliceId, bobId, petA, petB, potionA, potionB }
}

/** The seeded ready row would answer every drink; revoke it so a real job runs. */
function forceRender(built: BuiltApp): void {
  built.db.raw.prepare("UPDATE clip_reuse SET status = 'revoked' WHERE status = 'ready'").run()
}

function potion(built: BuiltApp, id: string) {
  return built.db.raw.prepare('SELECT * FROM potions WHERE id = ?').get(id) as unknown as { status: string; used_at: number | null; used_on_pet: string | null }
}

function transforms(built: BuiltApp, petId: string) {
  return built.db.raw.prepare('SELECT * FROM pet_transforms WHERE pet_id = ?').all(petId) as unknown as { clips: string; reuse_id: string | null }[]
}

function reuseStatus(built: BuiltApp): string | undefined {
  const row = built.db.raw.prepare('SELECT status FROM clip_reuse ORDER BY created_at DESC LIMIT 1').get() as { status: string } | undefined
  return row?.status
}

async function drive(built: BuiltApp, done: () => boolean): Promise<void> {
  await until(async () => {
    if (done()) return true
    await built.genScheduler.tick()
    return false
  }, 20_000)
}

describe('shared potion render', () => {
  it('serves a lone drinker from the finished clip', async () => {
    const w = await baseWorld()
    forceRender(w.built)
    const drunk = await call(w.built, 'POST', `/api/mint/potions/${w.potionA}/drink`, w.alice, { petId: w.petA })
    expect(drunk.statusCode, drunk.body).toBe(202)
    await drive(w.built, () => potion(w.built, w.potionA).status === 'used')
    expect(transforms(w.built, w.petA)[0]?.clips).toContain('.mp4')
    expect(reuseStatus(w.built)).toBe('ready')
  })

  it('settles every rider when the shared render succeeds', async () => {
    const w = await baseWorld()
    forceRender(w.built)
    w.backend.holdPolls = 3
    const first = await call(w.built, 'POST', `/api/mint/potions/${w.potionA}/drink`, w.alice, { petId: w.petA })
    expect(first.statusCode, first.body).toBe(202)
    const riding = await call(w.built, 'POST', `/api/mint/potions/${w.potionB}/drink`, w.bob, { petId: w.petB })
    expect(riding.statusCode, riding.body).toBe(202)
    // The rider waits on the first drink instead of starting another render.
    expect(potion(w.built, w.potionB).status).toBe('generating')
    expect(w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM mint_attempts').get()).toEqual({ n: 1 })
    await drive(w.built, () => potion(w.built, w.potionA).status === 'used' && potion(w.built, w.potionB).status === 'used')
    expect(transforms(w.built, w.petB)[0]?.clips).toContain('.mp4')
    expect(reuseStatus(w.built)).toBe('ready')
    const drinks = w.built.db.raw.prepare("SELECT pet_id FROM ledger_events WHERE type = 'drink' ORDER BY seq").all() as unknown as { pet_id: string }[]
    expect(drinks.map((row) => row.pet_id).sort()).toEqual([w.petA, w.petB].sort())
  })

  it('returns every potion and frees the lock when the shared render fails', async () => {
    const w = await baseWorld([['画面糊了'], ['画面糊了']])
    forceRender(w.built)
    w.backend.holdPolls = 2
    await call(w.built, 'POST', `/api/mint/potions/${w.potionA}/drink`, w.alice, { petId: w.petA })
    await call(w.built, 'POST', `/api/mint/potions/${w.potionB}/drink`, w.bob, { petId: w.petB })
    await drive(w.built, () => potion(w.built, w.potionA).status === 'unused' && potion(w.built, w.potionB).status === 'unused')
    expect(transforms(w.built, w.petA)).toHaveLength(0)
    expect(transforms(w.built, w.petB)).toHaveLength(0)
    expect(reuseStatus(w.built)).toBe('revoked')
    const told = w.built.db.raw.prepare("SELECT user_id FROM notifications WHERE kind = 'potion_failed' ORDER BY created_at").all() as unknown as { user_id: string }[]
    expect(told.map((row) => row.user_id).sort()).toEqual([w.aliceId, w.bobId].sort())

    // The dead row must not swallow the next drink.
    const again = await call(w.built, 'POST', `/api/mint/potions/${w.potionB}/drink`, w.bob, { petId: w.petB })
    expect(again.statusCode, again.body).toBe(202)
    expect(w.backend.submitted.length).toBe(2)
  })
})

describe('freeze while a shared render runs', () => {
  it('hands every waiting potion back instead of revoking it', async () => {
    const w = await baseWorld()
    forceRender(w.built)
    w.backend.holdPolls = 5
    await call(w.built, 'POST', `/api/mint/potions/${w.potionA}/drink`, w.alice, { petId: w.petA })
    await call(w.built, 'POST', `/api/mint/potions/${w.potionB}/drink`, w.bob, { petId: w.petB })
    const frozen = await call(w.built, 'POST', '/api/mint/items/shine/freeze', w.adminCookie)
    expect(frozen.statusCode, frozen.body).toBe(200)
    await drive(w.built, () => potion(w.built, w.potionA).status === 'unused' && potion(w.built, w.potionB).status === 'unused')
    expect(potion(w.built, w.potionA).used_on_pet).toBeNull()
    expect(potion(w.built, w.potionB).used_on_pet).toBeNull()
    expect(reuseStatus(w.built)).toBe('revoked')
    expect(transforms(w.built, w.petA)).toHaveLength(0)
  })
})

describe('restart leftovers', () => {
  /** Same data dir, fresh process: the second boot has to repair the orphans. */
  async function boot(built: BuiltApp, backend: FakeBackend): Promise<BuiltApp> {
    await built.app.close()
    apps.splice(apps.indexOf(built), 1)
    const again = await buildApp({
      config: { ...built.config },
      backendFactory: (config) => backend,
      agent: fakeAgent(),
      logger: false,
    })
    await again.app.ready()
    apps.push(again)
    return again
  }

  it('gives a potion back when the process died before the job existed', async () => {
    const w = await baseWorld()
    forceRender(w.built)
    // Crash window: the row and the claim were written, the attempt never was.
    const at = Date.now()
    w.built.db.raw.prepare("UPDATE potions SET status = 'generating' WHERE id = ?").run(w.potionA)
    w.built.db.raw
      .prepare("INSERT INTO clip_reuse (id, character_id, transform_id, status, source, potion_id, created_at) VALUES ('r1', 'cat', 'shine', 'generating', 'drink', ?, ?)")
      .run(w.potionA, at)
    w.built.db.raw
      .prepare("INSERT INTO pet_transforms (id, pet_id, transform_id, potion_id, clips, public, reuse_id, created_at) VALUES ('t1', ?, 'shine', ?, ?, 0, 'r1', ?)")
      .run(w.petB, w.potionB, JSON.stringify([{ name: 'pending.mp4', label: '闪光', pending: true }]), at)
    w.built.db.raw.prepare("UPDATE potions SET status = 'generating' WHERE id = ?").run(w.potionB)

    const built = await boot(w.built, w.backend)
    expect(potion(built, w.potionA).status).toBe('unused')
    expect(potion(built, w.potionB).status).toBe('unused')
    expect(transforms(built, w.petB)).toHaveLength(0)
    expect((built.db.raw.prepare("SELECT status FROM clip_reuse WHERE id = 'r1'").get() as { status: string }).status).toBe('revoked')

    const again = await call(built, 'POST', `/api/mint/potions/${w.potionB}/drink`, w.bob, { petId: w.petB })
    expect(again.statusCode, again.body).toBe(202)
    await drive(built, () => potion(built, w.potionB).status === 'used')
    expect(transforms(built, w.petB)[0]?.clips).toContain('.mp4')
  })

  it('finishes the drink and settles the rider after a restart', async () => {
    const w = await baseWorld()
    forceRender(w.built)
    w.backend.holdPolls = 1_000
    await call(w.built, 'POST', `/api/mint/potions/${w.potionA}/drink`, w.alice, { petId: w.petA })
    await call(w.built, 'POST', `/api/mint/potions/${w.potionB}/drink`, w.bob, { petId: w.petB })
    await w.built.genScheduler.tick()

    w.backend.holdPolls = 1
    const built = await boot(w.built, w.backend)
    await drive(built, () => potion(built, w.potionA).status === 'used' && potion(built, w.potionB).status === 'used')
    expect(transforms(built, w.petB)[0]?.clips).toContain('.mp4')
  })
})
