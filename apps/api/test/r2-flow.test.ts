import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { MintAgentModel, Collated } from '../src/mint/agent/model.js'
import { admin, call, cleanup, errorCode, fakeAgent, FakeBackend, FakeImage, grant, harness, makeClip, user, userIdOf, until } from './mint-helpers.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(cleanup)

async function world(options: { agent?: MintAgentModel; holdPolls?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-r2-'))
  const clip = await makeClip(root)
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), PNG)
  await writeFile(path.join(defaults, 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const backend = new FakeBackend('b0', clip)
  backend.holdPolls = options.holdPolls ?? 2
  const image = new FakeImage('img0', 'device')
  const built = await harness({ agent: options.agent ?? fakeAgent(), backends: [backend], images: [image], defaultsDir: path.join(root, 'defaults') })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 200)
  await call(built, 'GET', '/api/mint/starter', alice)
  const petId = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as Record<string, unknown>).id as string
  return { built, backend, image, adminCookie, alice, aliceId, petId }
}

type World = Awaited<ReturnType<typeof world>>

async function openCharacter(w: World, request: Record<string, unknown> = { name: '小狐狸', description: '一只橘色的小狐狸' }): Promise<string> {
  const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', payWith: 'credits', request })
  expect(response.statusCode, response.body).toBe(201)
  return (response.json().order as Record<string, unknown>).id as string
}

async function drive(w: World, done: () => boolean | Promise<boolean>): Promise<void> {
  await until(async () => {
    if (await done()) return true
    await w.built.genScheduler.tick()
    return false
  }, 20_000)
}

async function orderOf(w: World, id: string): Promise<Record<string, unknown>> {
  return (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as Record<string, unknown>
}

function jobRows(world: World, orderId: string): { id: string; action_index: number; kind: string; state: string; depends_on: string | null; attempts: number; started_at: number | null }[] {
  return world.built.db.raw.prepare('SELECT id, action_index, kind, state, depends_on, attempts, started_at FROM gen_jobs WHERE attempt_id = (SELECT id FROM mint_attempts WHERE order_id = ?) ORDER BY action_index').all(orderId) as never
}

describe('turnaround is display only', () => {
  it('keeps the version when the turnaround audit fails twice', async () => {
    const agent = fakeAgent()
    agent.turnaroundIssues.push(['背面多了一条尾巴'], ['还是多了一条尾巴'], ['又一次'], ['再一次'])
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => ((await orderOf(w, id)).drafts as unknown[]).length > 0)
    const order = await orderOf(w, id)
    const draft = (order.drafts as { id: string; files: { name: string }[]; check: { ok: boolean } }[])[0]!
    expect(draft.check.ok).toBe(true)
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png', 'turnaround.png', '3.mp4'])
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
  })

  it('does not make the idle clip wait on the turnaround', async () => {
    const w = await world()
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, () => jobRows(w, id).length === 3)
    const jobs = jobRows(w, id)
    expect(jobs[2]!.depends_on).toBe(jobs[0]!.id)
  })
})

describe('attempt ordinals after an upstream refund', () => {
  it('starts the next version on a fresh ordinal without a 502', async () => {
    const agent = fakeAgent({ judgeFails: 7 })
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => ((await orderOf(w, id)).drafts as unknown[]).length > 0)
    const first = await orderOf(w, id)
    expect((first.drafts as { check: { upstream?: string } }[])[0]!.check.upstream).toBeTruthy()
    expect(first.attempts).toBe(0)

    const second = await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    expect(second.statusCode, second.body).toBe(202)
    const rows = w.built.db.raw.prepare('SELECT ordinal FROM mint_attempts WHERE order_id = ? ORDER BY ordinal').all(id) as unknown as { ordinal: number }[]
    expect(rows.map((row) => row.ordinal)).toEqual([1, 2])
    expect((await orderOf(w, id)).attempts).toBe(1)
  })
})

describe('orphan states are settled', () => {
  it('turns a drafting order with no live attempt back to review on recover', async () => {
    const w = await world()
    const id = await openCharacter(w)
    const attemptId = randomUUID()
    w.built.db.raw.prepare("UPDATE mint_orders SET status = 'drafting' WHERE id = ?").run(id)
    w.built.db.raw
      .prepare("INSERT INTO mint_attempts (id, order_id, user_id, ordinal, run, plan, state, error_category, error, created_at, finished_at) VALUES (?, ?, ?, 1, 1, ?, 'failed', 'generator_failed', '中途断了', ?, ?)")
      .run(attemptId, id, w.aliceId, JSON.stringify({ portraitFile: 'x', actions: [] }), Date.now(), Date.now())
    w.built.genScheduler.recover()
    const order = await orderOf(w, id)
    expect(order.status).toBe('review')
    expect((order.generation as { state: string }).state).toBe('failed')
  })

  it('puts an orphan generating potion back in the bag on recover', async () => {
    const w = await world()
    const potionId = randomUUID()
    w.built.db.raw
      .prepare("INSERT INTO potions (id, transform_id, holder_id, via, status, created_at) VALUES (?, 'cat', ?, 'activity', 'generating', ?)")
      .run(potionId, w.aliceId, Date.now())
    w.built.genScheduler.recover()
    const potion = w.built.db.raw.prepare('SELECT status FROM potions WHERE id = ?').get(potionId) as { status: string }
    expect(potion.status).toBe('unused')
  })

  it('settles the order when the finalizer throws', async () => {
    const w = await world()
    const id = await openCharacter(w)
    const real = w.built.genScheduler.finalizer!
    w.built.genScheduler.finalizer = {
      finish: async () => { throw new Error('收尾炸了') },
      aborted: (attemptId) => real.aborted!(attemptId),
    }
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await orderOf(w, id)).status === 'review')
    const order = await orderOf(w, id)
    expect((order.generation as { state: string; error: string }).state).toBe('failed')
    expect((order.generation as { error: string }).error).toContain('收尾炸了')
  })
})

describe('closed orders stop burning the card', () => {
  it('keeps a redraw from claiming another dispatch attempt', async () => {
    const agent = fakeAgent()
    agent.portraitIssues.push(['眼睛不是台阶眼'])
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => jobRows(w, id)[0]!.state === 'queued' && jobRows(w, id)[0]!.attempts < 2)
    expect(jobRows(w, id)[0]!.attempts).toBe(0)
  })

  it('cancels an in-flight image and drops its files when the order is abandoned', async () => {
    const w = await world()
    const gate = Promise.withResolvers<void>()
    w.image.gate = gate.promise
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    const ticking = w.built.genScheduler.tick()
    await until(() => w.image.active > 0)
    const abandoned = await call(w.built, 'POST', `/api/mint/orders/${id}/abandon`, w.alice)
    expect(abandoned.statusCode, abandoned.body).toBe(200)
    gate.resolve()
    await ticking
    await drive(w, () => jobRows(w, id).every((job) => job.state === 'cancelled'))
    const files = w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_files WHERE order_id = ?').get(id) as { n: number }
    expect(files.n).toBe(0)
  })

  it('keeps the portrait files of a version waiting for the owner', async () => {
    const agent = fakeAgent()
    agent.portraitIssues.push(['眼睛不对'], ['还是没有台阶眼'], ['又一次'], ['再一次'], ['第五次'])
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await orderOf(w, id)).status === 'review')
    const job = w.built.db.raw.prepare("SELECT file_id, preview_file_id, cover_file_id, detail_file_id, small_file_id, preview_small_file_id FROM gen_jobs WHERE kind = 'image'").get() as Record<string, string | null>
    expect(Object.values(job).every((value) => value !== null)).toBe(true)
    const draft = ((await orderOf(w, id)).drafts as { files: { name: string }[] }[])[0]!
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png'])
    // Abandoning the parked order takes every file with it.
    await call(w.built, 'POST', `/api/mint/orders/${id}/abandon`, w.alice)
    const leftovers = w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_files WHERE order_id = ?').get(id) as { n: number }
    expect(leftovers.n).toBe(0)
  })
})

describe('image job times', () => {
  it('stamps started_at when the image is dispatched', async () => {
    const w = await world()
    const gate = Promise.withResolvers<void>()
    w.image.gate = gate.promise
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    const ticking = w.built.genScheduler.tick()
    await until(() => w.image.active > 0)
    expect(jobRows(w, id)[0]!.started_at).not.toBeNull()
    gate.resolve()
  })
})

describe('open order gates before model calls', () => {
  it('refuses for missing credits before collating', async () => {
    const agent = fakeAgent()
    const w = await world({ agent })
    const bob = await user(w.built, w.adminCookie, 'bob')
    const response = await call(w.built, 'POST', '/api/mint/orders', bob, { kind: 'character', payWith: 'credits', request: { name: '小狐狸', description: '一只狐狸' } })
    expect(response.statusCode, response.body).toBe(409)
    expect(errorCode(response)).toBe('insufficient_credits')
    expect(agent.collates).toBe(0)
  })

  it('lets the model fix its own small format mistakes before giving up', async () => {
    const agent = fakeAgent()
    const clean = agent.collate.bind(agent)
    let calls = 0
    agent.collate = async (input): Promise<Collated> => {
      calls += 1
      const design = await clean(input)
      if (calls === 1) design.actions[0]!.motion = design.actions[0]!.motion.replace(/^The character /, '')
      return design
    }
    const w = await world({ agent })
    const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, {
      kind: 'transform',
      basePetId: w.petId,
      payWith: 'credits',
      request: { name: '眨眼', description: '眨一下眼', actions: [{ name: '眨眼', durationSec: 3 }] },
    })
    expect(response.statusCode, response.body).toBe(201)
    expect(calls).toBe(2)
  })
})

