import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  admin,
  balance,
  call,
  cleanup,
  errorCode,
  fakeAgent,
  FakeBackend,
  grant,
  harness,
  makeClip,
  mintItem,
  until,
  user,
  userIdOf,
  pipelineDouble,
} from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(cleanup)

/** A real scheduler behind a fake backend, so requests return while jobs run. */
async function world(options: { holdPolls?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-async-'))
  const clip = await makeClip(root)
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), PNG)
  await writeFile(path.join(defaults, 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const backend = new FakeBackend('b0', clip)
  backend.holdPolls = options.holdPolls ?? 2
  const built = await harness({ agent: fakeAgent(), backends: [backend], defaultsDir: path.join(root, 'defaults') })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 100)
  void (await call(built, 'GET', '/api/mint/starter', alice))
  const petId = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as Record<string, unknown>).id as string
  return { built, backend, adminCookie, alice, aliceId, petId }
}

async function open(w: Awaited<ReturnType<typeof world>>) {
  const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, {
    kind: 'transform',
    basePetId: w.petId,
    request: { name: '眨眼', description: '眨一下眼', actions: [{ name: '眨眼', durationSec: 3 }] },
  })
  expect(response.statusCode, response.body).toBe(201)
  return (response.json().order as Record<string, unknown>).id as string
}

async function drive(w: Awaited<ReturnType<typeof world>>, done: () => boolean | Promise<boolean>): Promise<void> {
  await until(async () => {
    if (await done()) return true
    await w.built.genScheduler.tick()
    return false
  }, 20_000)
}

describe('async draft starts', () => {
  it('answers 202 with the order and queued jobs, then finishes into review', async () => {
    const w = await world()
    const id = await open(w)
    const started = await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    expect(started.statusCode, started.body).toBe(202)
    const order = started.json().order as Record<string, unknown>
    expect(order.status).toBe('drafting')
    expect(order.attempts).toBe(1)
    expect((order.jobs as unknown[]).length).toBe(1)

    await drive(w, async () => {
      const detail = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as Record<string, unknown>
      return (detail.drafts as unknown[]).length > 0
    })
    const done = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as Record<string, unknown>
    expect(done.status).toBe('review')
    expect((done.generation as Record<string, unknown>).state).toBe('done')
  })

  it('a second submit while drafting neither dispatches nor charges again', async () => {
    const w = await world()
    const id = await open(w)
    expect((await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)).statusCode).toBe(202)
    const attemptsBefore = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as Record<string, unknown>
    const again = await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    expect(again.statusCode).toBe(409)
    expect(errorCode(again)).toBe('conflict')
    const after = (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as Record<string, unknown>
    expect(after.attempts).toBe(attemptsBefore.attempts)
    expect((after.jobs as unknown[]).length).toBe(1)
    expect(w.backend.submitted.length).toBeLessThanOrEqual(1)

    await drive(w, () => w.backend.submitted.length > 0 || (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get() as { n: number }).n > 0)
    expect((w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get() as { n: number }).n).toBe(1)
  })

  it('a burst of extra attempts charges one point once and the blocked one charges nothing', async () => {
    const double = pipelineDouble()
    const built = await harness({ pipeline: double.pipeline })
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 40)
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })
    const id = (opened.json().order as Record<string, unknown>).id as string
    // Doubles finish inline, so each call waits for the previous one in turn.
    for (let index = 0; index < 4; index += 1) {
      expect((await call(built, 'POST', `/api/mint/orders/${id}/drafts`, alice)).statusCode).toBe(202)
    }
    expect(await balance(built, aliceId)).toBe(19)
    expect(double.generateCalls).toBe(4)
  })

  it('a failed attempt leaves the order in review with the error visible', async () => {
    const double = pipelineDouble()
    double.pipeline.startDraft = async () => {
      throw new Error('模型超时')
    }
    const built = await harness({ pipeline: double.pipeline })
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 30)
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: {}, payWith: 'credits' })
    const id = (opened.json().order as Record<string, unknown>).id as string
    const failed = await call(built, 'POST', `/api/mint/orders/${id}/drafts`, alice)
    expect(failed.statusCode).toBe(502)
    expect(errorCode(failed)).toBe('generator_failed')
    const order = (await call(built, 'GET', `/api/mint/orders/${id}`, alice)).json().order as Record<string, unknown>
    expect(order.status).toBe('review')
    expect(order.attempts).toBe(1)
  })
})

describe('async potion drinks', () => {
  async function potionWorld(drinks: boolean[]) {
    const double = pipelineDouble({ drink: drinks })
    const built = await harness({ pipeline: double.pipeline })
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = await userIdOf(built, 'alice')
    await grant(built, adminCookie, aliceId, 60)
    const base = await mintItem(built, alice, 'character', { name: '底宠' })
    const transform = await mintItem(built, alice, 'transform', { basePetId: base.petId!, actions: [{ name: 'a', durationSec: 3 }] })
    built.db.raw.prepare("UPDATE clip_reuse SET status = 'revoked'").run()
    await call(built, 'POST', `/api/mint/items/${transform.itemId}/list`, alice, { authorPrice: 3 })
    const bought = await call(built, 'POST', `/api/mint/items/${transform.itemId}/buy`, alice)
    return { built, double, alice, petId: base.petId!, potionId: (bought.json().potion as Record<string, unknown>).id as string }
  }

  it('claims the potion, refuses a second drink, then uses it', async () => {
    const w = await potionWorld([true])
    const first = await call(w.built, 'POST', `/api/mint/potions/${w.potionId}/drink`, w.alice, { petId: w.petId })
    expect(first.statusCode, first.body).toBe(202)
    const used = (first.json().potion as Record<string, unknown>).status
    expect(used).toBe('used')
    const again = await call(w.built, 'POST', `/api/mint/potions/${w.potionId}/drink`, w.alice, { petId: w.petId })
    expect(again.statusCode).toBe(409)
    expect(w.double.drinkCalls).toBe(1)
  })

  it('puts the potion back with the reason when both passes fail, and allows a retry', async () => {
    const w = await potionWorld([false, false, true])
    const failed = await call(w.built, 'POST', `/api/mint/potions/${w.potionId}/drink`, w.alice, { petId: w.petId })
    expect(failed.statusCode).toBe(202)
    const potion = (failed.json().potion as Record<string, unknown>)
    expect(potion.status).toBe('unused')
    expect((potion.generation as Record<string, unknown>).error).toContain('画面糊了')
    expect(w.double.drinkCalls).toBe(2)

    const retried = await call(w.built, 'POST', `/api/mint/potions/${w.potionId}/drink`, w.alice, { petId: w.petId })
    expect(retried.statusCode, retried.body).toBe(202)
    expect((retried.json().potion as Record<string, unknown>).status).toBe('used')
    expect(w.double.drinkCalls).toBe(3)
  })
})
