import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { admin, balance, call, cleanup, fakeAgent, FakeBackend, FakeImage, grant, harness, makeClip, until, user, userIdOf, type FakeAgent } from './mint-helpers.js'

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(cleanup)

async function world(options: { agent?: FakeAgent } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-r2r-'))
  const clip = await makeClip(root)
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), PNG)
  await writeFile(path.join(defaults, 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const backend = new FakeBackend('b0', clip)
  const image = new FakeImage('img0', 'device')
  const agent = options.agent ?? fakeAgent()
  const built = await harness({ agent, backends: [backend], images: [image], defaultsDir: path.join(root, 'defaults') })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 200)
  await call(built, 'GET', '/api/mint/starter', alice)
  const petId = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as Record<string, unknown>).id as string
  return { built, backend, image, agent, adminCookie, alice, aliceId, petId }
}

type World = Awaited<ReturnType<typeof world>>

async function openCharacter(w: World): Promise<string> {
  const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', payWith: 'credits', request: { name: '小狐狸', description: '一只橘色的小狐狸' } })
  expect(response.statusCode, response.body).toBe(201)
  return (response.json().order as Record<string, unknown>).id as string
}

async function orderOf(w: World, id: string): Promise<Record<string, unknown>> {
  return (await call(w.built, 'GET', `/api/mint/orders/${id}`, w.alice)).json().order as Record<string, unknown>
}

async function draftOf(w: World, id: string) {
  const order = (await orderOf(w, id)) as { drafts?: { id: string; files: { name: string; fileId?: string }[]; check: { ok: boolean; release?: string; issues: string[]; reports?: { level: string; text: string }[] } | null }[] }
  return order.drafts?.[0]
}

async function drive(w: World, done: () => boolean | Promise<boolean>): Promise<void> {
  await until(async () => {
    if (await done()) return true
    await w.built.genScheduler.tick()
    return false
  }, 30_000)
}

/** Runs a character draft whose portrait gets blocked after every re-draw. */
async function blockedPortrait(w: World): Promise<{ id: string; draftId: string }> {
  w.agent.imageIssues.push(...Array.from({ length: 10 }, () => ['眼睛不是台阶眼']))
  const id = await openCharacter(w)
  await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
  await drive(w, async () => (await draftOf(w, id)) !== undefined)
  const draft = (await draftOf(w, id))!
  expect(draft.check?.release).toBe('portrait')
  return { id, draftId: draft.id }
}

describe('a blocked portrait waits for the owner', () => {
  it('parks the version on review with only the portrait, clips cancelled', async () => {
    const w = await world()
    const { id } = await blockedPortrait(w)
    const order = await orderOf(w, id)
    expect(order.status).toBe('review')
    expect((order.generation as { state: string }).state).toBe('done')
    expect((order.attempts as number)).toBe(1)
    const draft = (await draftOf(w, id))!
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png'])
    expect(draft.check?.ok).toBe(false)
    expect(draft.check?.issues.length).toBeGreaterThan(0)
    const jobs = w.built.db.raw.prepare('SELECT kind, state FROM gen_jobs ORDER BY action_index').all() as unknown as { kind: string; state: string }[]
    expect(jobs[1]!.state).toBe('cancelled')
    expect(jobs[2]!.state).toBe('cancelled')
    // Nothing is confirmable yet: there is no clip.
    const early = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(early.statusCode).toBe(409)
  })

  it('continues into the clip on the released picture and records who released it', async () => {
    const w = await world()
    const { id, draftId } = await blockedPortrait(w)
    const resumed = await call(w.built, 'POST', `/api/mint/orders/${id}/drafts/${draftId}/continue`, w.alice)
    expect(resumed.statusCode, resumed.body).toBe(200)
    await drive(w, async () => ((await draftOf(w, id))?.files.length ?? 0) > 1)
    const draft = (await draftOf(w, id))!
    if (!draft.check?.ok) console.log('CHECK', JSON.stringify(draft.check))
    expect(draft.check?.ok).toBe(true)
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png', 'turnaround.png', '3.mp4'])
    const releases = w.built.db.raw.prepare('SELECT user_id, stage, ordinal FROM mint_releases WHERE order_id = ?').all(id) as unknown as { user_id: string; stage: string; ordinal: number }[]
    expect(releases).toEqual([{ user_id: w.aliceId, stage: 'portrait', ordinal: 1 }])
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
  })

  it('starts another version with the normal attempt count when the owner says 重来', async () => {
    const w = await world()
    const { id } = await blockedPortrait(w)
    const again = await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    expect(again.statusCode, again.body).toBe(202)
    expect((await orderOf(w, id)).attempts).toBe(2)
  })
})

describe('a blocked clip can be confirmed', () => {
  it('keeps the blocked version confirmable and records the release', async () => {
    const agent = fakeAgent()
    agent.judgeIssues.push(...Array.from({ length: 6 }, () => ['眼睛不是台阶眼']))
    const w = await world({ agent })
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id)) !== undefined)
    const draft = (await draftOf(w, id))!
    expect(draft.check?.ok).toBe(false)
    expect(draft.files.map((file) => file.name)).toEqual(['portrait.png', 'turnaround.png', '3.mp4'])
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const releases = w.built.db.raw.prepare('SELECT stage, issues FROM mint_releases WHERE order_id = ?').all(id) as unknown as { stage: string; issues: string }[]
    expect(releases).toHaveLength(1)
    expect(releases[0]!.stage).toBe('video')
    expect(releases[0]!.issues).toContain('眼睛不是台阶眼')
  })
})

describe('one shot at the money', () => {
  it('refunds once when abandon runs twice', async () => {
    const w = await world()
    const id = await openCharacter(w)
    const before = await balance(w.built, w.aliceId)
    const [one, two] = await Promise.all([
      call(w.built, 'POST', `/api/mint/orders/${id}/abandon`, w.alice),
      call(w.built, 'POST', `/api/mint/orders/${id}/abandon`, w.alice),
    ])
    expect([one.statusCode, two.statusCode].sort()).toEqual([200, 409])
    expect(await balance(w.built, w.aliceId)).toBe(before + 20)
  })

  it('settles once when confirm runs twice on the same draft', async () => {
    const w = await world()
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id))?.check?.ok === true)
    expect(await w.built.genScheduler.drain(15_000)).toBe(true)
    const draft = (await draftOf(w, id))!
    const [one, two] = await Promise.all([
      call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' }),
      call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' }),
    ])
    expect([one.statusCode, two.statusCode].sort()).toEqual([200, 409])
    const settles = w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM credit_entries WHERE reason = 'mint_settle'").get() as { n: number }
    expect(settles.n).toBe(2) // one settle tx writes the bound and tradable sides
  })

  it('keeps the mint when its state clips cannot be queued', async () => {
    const w = await world()
    const id = await openCharacter(w)
    await call(w.built, 'POST', `/api/mint/orders/${id}/drafts`, w.alice)
    await drive(w, async () => (await draftOf(w, id))?.check?.ok === true)
    expect(await w.built.genScheduler.drain(15_000)).toBe(true)
    const draft = (await draftOf(w, id))!
    w.built.mint.pipeline!.backgroundStates = async () => {
      throw new Error('queue down')
    }
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const body = confirmed.json() as { item: { id: string } }
    const row = w.built.db.raw.prepare('SELECT clips FROM item_definitions WHERE id = ?').get(body.item.id) as { clips: string }
    const states = (JSON.parse(row.clips) as { states: Record<string, { failed?: boolean; pending?: boolean; motion?: string; error?: string }> }[])[0]!.states
    for (const key of ['working', 'signature']) {
      expect(states[key]).toMatchObject({ failed: true })
      expect(states[key]!.motion).toBeTruthy()
      expect(states[key]!.error).toContain('queue down')
      expect(states[key]!.pending).toBeUndefined()
      const retried = await call(w.built, 'POST', `/api/mint/items/${body.item.id}/states/${key}/retry`, w.alice)
      expect(retried.statusCode, retried.body).toBe(200)
    }
  })

  it('does not refund twice when expiry and abandon race', async () => {
    const w = await world()
    const id = await openCharacter(w)
    const before = await balance(w.built, w.aliceId)
    w.built.db.raw.prepare('UPDATE mint_orders SET deadline_at = ? WHERE id = ?').run(Date.now() - 1, id)
    w.built.mint.sweep()
    const late = await call(w.built, 'POST', `/api/mint/orders/${id}/abandon`, w.alice)
    expect(late.statusCode).toBe(409)
    expect(await balance(w.built, w.aliceId)).toBe(before + 20)
  })
})
