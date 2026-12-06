import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { admin, call, cleanup, errorCode, FakeBackend, FakeImage, fakeAgent, grant, harness, makeClip, mintItem, PNG, until, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

afterEach(cleanup)

/** A minted character whose background states run on the real scheduler. */
async function world(judgeIssues: string[][]) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-states-'))
  const clip = await makeClip(root)
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), PNG)
  await writeFile(path.join(defaults, 'idle.mp4'), await readFile(clip))
  await writeFile(path.join(defaults, 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: { idle: 'idle.mp4' }, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const served = path.join(root, 'served.mp4')
  await copyFile(clip, served)
  const backend = new FakeBackend('b0', served)
  backend.holdPolls = 0
  const image = new FakeImage('img0')
  const agent = fakeAgent({ judgeIssues })
  const built = await harness({ agent, backends: [backend], images: [image], defaultsDir: path.join(root, 'defaults') })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 500)
  await call(built, 'GET', '/api/mint/starter', alice)
  await call(built, 'POST', '/api/mint/starter/cat', alice)
  const minted = await mintItem(built, alice, 'character', { name: '团子' })
  return { built, backend, agent, alice, bob, itemId: minted.itemId, mintedPet: minted.petId! }
}

type World = Awaited<ReturnType<typeof world>>

function statesOf(built: World['built'], itemId: string): Record<string, Record<string, unknown>> {
  const row = built.db.raw.prepare('SELECT clips FROM item_definitions WHERE id = ?').get(itemId) as { clips: string }
  return (JSON.parse(row.clips) as { states?: Record<string, Record<string, unknown>> }[])[0]?.states ?? {}
}

function stateAttempts(built: World['built'], itemId: string) {
  return built.db.raw.prepare('SELECT * FROM mint_attempts WHERE plan LIKE ?').all(`%"itemId":"${itemId}"%`) as unknown as { id: string; state: string; error: string | null }[]
}

async function settle(built: World['built'], itemId: string): Promise<void> {
  await until(async () => {
    await built.genScheduler.tick()
    return stateAttempts(built, itemId).every((attempt) => attempt.state === 'done' || attempt.state === 'failed')
  }, 20_000)
}

describe('background character states', () => {
  it('audits working and signature like the idle clip and redraws a blocked one', async () => {
    // idle passes, working is blocked once and redrawn, signature passes.
    const w = await world([[], ['画面糊了'], []])
    await settle(w.built, w.itemId)
    // One judgeImage for the portrait; video audits: idle, working (blocked),
    // signature, then the blocked working again after its re-draw.
    expect(w.agent.judges).toBe(5)
    const states = statesOf(w.built, w.itemId)
    expect(states.working?.fileId).toBeTruthy()
    expect(states.signature?.fileId).toBeTruthy()
    const working = w.built.db.raw.prepare("SELECT quality_tries FROM gen_jobs WHERE attempt_id = ? AND action_name = '干活'").get(stateAttempts(w.built, w.itemId)[0]!.id) as { quality_tries: number }
    expect(working.quality_tries).toBe(1)
  })

  it('marks a state failed truthfully and retries it without a new mint', async () => {
    const w = await world([[], ['坏了'], ['坏了'], ['坏了'], ['坏了'], []])
    await settle(w.built, w.itemId)
    const states = statesOf(w.built, w.itemId)
    expect(states.working).toMatchObject({ failed: true })
    expect(typeof states.working?.error).toBe('string')
    expect(states.signature).toMatchObject({ failed: true })

    const pet = ((await call(w.built, 'GET', '/api/mint/pets', w.alice)).json().pets as { id: string; clips: Record<string, unknown>[] }[]).find((row) => row.id === w.mintedPet)!
    const failedClip = pet.clips.find((clip) => clip.name === 'working.mp4')!
    expect(failedClip.failed).toBe(true)
    expect(failedClip.error).toBeTruthy()

    const retried = await call(w.built, 'POST', `/api/mint/items/${w.itemId}/states/working/retry`, w.alice)
    expect(retried.statusCode, retried.body).toBe(200)
    const shooting = (retried.json().item as { clips: Record<string, unknown>[] }).clips.find((clip) => clip.name === 'working.mp4')!
    expect(shooting.pending).toBe(true)
    expect(shooting.failed).toBeUndefined()
    await until(async () => {
      await w.built.genScheduler.tick()
      return statesOf(w.built, w.itemId).working?.fileId !== undefined
    }, 20_000)
    const after = statesOf(w.built, w.itemId)
    expect(after.working?.failed).toBeUndefined()
    expect(after.signature?.failed).toBe(true)
  })

  it('lets only the creator or an admin retry a state', async () => {
    const w = await world([[], ['坏了'], ['坏了'], ['坏了'], ['坏了']])
    await settle(w.built, w.itemId)
    const other = await call(w.built, 'POST', `/api/mint/items/${w.itemId}/states/working/retry`, w.bob)
    expect(other.statusCode).toBe(403)
    expect(errorCode(other)).toBe('forbidden')
    const mine = await call(w.built, 'POST', `/api/mint/items/${w.itemId}/states/working/retry`, w.alice)
    expect(mine.statusCode, mine.body).toBe(200)
  })
})
