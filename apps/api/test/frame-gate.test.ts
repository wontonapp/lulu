import { copyFile } from 'node:fs/promises'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { findingOf } from '../src/mint/audit-levels.js'

import { admin, call, cleanup, fakeAgent, FakeBackend, FakeImage, grant, harness, makeClip, until, user, userIdOf } from './mint-helpers.js'

afterEach(cleanup)

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)
const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'frames')
const GOOD = path.join(FIXTURES, 'good', '1-cat-greet.mp4')
const BAD = path.join(FIXTURES, 'bad', 'cat.mp4')
const PORTRAIT = path.join(FIXTURES, 'good', '1-cat-greet-portrait.png')

async function world(): Promise<{
  built: Awaited<ReturnType<typeof harness>>
  alice: string
  petId: string
  backend: FakeBackend
  agent: ReturnType<typeof fakeAgent>
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-frame-'))
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), await readFile(PORTRAIT))
  await writeFile(
    path.join(defaults, 'manifest.json'),
    JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: { idle: 'idle.mp4' }, source: 'test' }),
  )
  await writeFile(path.join(defaults, 'idle.mp4'), await readFile(await makeClip(root)))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const backend = new FakeBackend('b0', GOOD)
  backend.holdPolls = 0
  const agent = fakeAgent()
  const built = await harness({ agent, backends: [backend], images: [new FakeImage('img')], defaultsDir: path.join(root, 'defaults'), config: { frameGate: true } })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 100)
  await call(built, 'GET', '/api/mint/starter', alice)
  const petId = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as { id: string }).id
  return { built, alice, petId, backend, agent }
}

async function openTransform(built: Awaited<ReturnType<typeof world>>['built'], cookie: string, petId: string): Promise<string> {
  const opened = await call(built, 'POST', '/api/mint/orders', cookie, {
    kind: 'transform',
    payWith: 'credits',
    basePetId: petId,
    request: { name: '甩一甩', actions: [{ name: '甩一甩', durationSec: 3 }] },
  })
  expect(opened.statusCode, opened.body).toBe(201)
  return (opened.json().order as { id: string }).id
}

async function drive(w: Awaited<ReturnType<typeof world>>, done: () => boolean | Promise<boolean>): Promise<void> {
  await until(async () => {
    if (await done()) return true
    await w.built.genScheduler.tick()
    return false
  })
}

describe('frame gate', () => {
  it('re-rolls the seed once after a mismatched cut and then delivers', async () => {
    const w = await world()
    let fetches = 0
    const original = w.backend.fetch.bind(w.backend)
    w.backend.fetch = async (remoteId, videoUrl, dest) => {
      fetches += 1
      if (fetches === 1) {
        await copyFile(BAD, dest)
        return
      }
      await original(remoteId, videoUrl, dest)
    }
    const orderId = await openTransform(w.built, w.alice, w.petId)
    const started = await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    expect(started.statusCode, started.body).toBe(202)
    await drive(w, async () => {
      const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as { drafts?: unknown[] }
      return (order.drafts ?? []).length > 0
    })
    expect(w.backend.submitted).toHaveLength(2)
    expect(w.backend.submitted[1]!.seed).not.toBe(w.backend.submitted[0]!.seed)
    const job = w.built.db.raw.prepare("SELECT frame_tries, state FROM gen_jobs WHERE order_id = ?").get(orderId) as { frame_tries: number; state: string }
    expect(job).toEqual({ frame_tries: 1, state: 'done' })
  })

  it('fails the job with frame_off when the new seed is off too', async () => {
    const w = await world()
    w.backend.fetch = async (_remoteId, _videoUrl, dest) => {
      await copyFile(BAD, dest)
    }
    const orderId = await openTransform(w.built, w.alice, w.petId)
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    await drive(w, async () => {
      const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as { status: string }
      return order.status === 'review'
    })
    const job = w.built.db.raw.prepare('SELECT state, error_category, frame_tries, frame_check FROM gen_jobs WHERE order_id = ?').get(orderId) as {
      state: string
      error_category: string
      frame_tries: number
      frame_check: string
    }
    expect(job.state).toBe('failed')
    expect(job.error_category).toBe('frame_off')
    expect(job.frame_tries).toBe(1)
    expect(JSON.parse(job.frame_check).worst.color).toBeGreaterThan(38)
    const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as { status: string; drafts: { id: string; check: { ok: boolean }; files: { name: string; fileId: string }[] }[] }
    expect(order.status).toBe('review')
    expect(order.drafts).toHaveLength(1)
    expect(order.drafts[0]!.check.ok).toBe(false)
    const draft = order.drafts[0] as { id: string; files: { name: string; fileId: string }[] }
    expect(draft.files[0]!.name).toBe('frame.jpg')
    expect((await call(w.built, 'GET', `/api/mint/media/${draft.files[0]!.fileId}`, w.alice)).statusCode).toBe(200)
  })
})

describe('draft retry', () => {
  it('replaces the rejected draft with the retried cut instead of keeping it', async () => {
    const w = await world()
    const second = path.join(FIXTURES, 'good', '4-cat-work-a.mp4')
    let fetches = 0
    w.backend.fetch = async (_remoteId, _videoUrl, dest) => {
      fetches += 1
      await copyFile(fetches === 1 ? GOOD : second, dest)
    }
    let judges = 0
    w.agent.judge = async () => {
      judges += 1
      const issues = judges === 1 ? ['第一格有撕裂'] : []
      return { issues, warnings: [], findings: issues.map(findingOf), votes: [{ ok: issues.length === 0, issues, warnings: [] }] }
    }
    const orderId = await openTransform(w.built, w.alice, w.petId)
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    await drive(w, async () => {
      const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as { drafts?: { files: unknown[]; check?: { ok: boolean } }[] }
      return (order.drafts?.[0]?.files.length ?? 0) > 0
    })
    const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as {
      drafts: { files: { sha256: string }[]; check?: { ok: boolean } }[]
    }
    expect(order.drafts[0]!.check?.ok).toBe(true)
    expect(order.drafts).toHaveLength(1)
    expect(fetches).toBe(2)
    const job = w.built.db.raw.prepare("SELECT run, frame_tries, quality_tries, file_id FROM gen_jobs WHERE order_id = ? AND kind = 'video'").get(orderId) as { run: number; frame_tries: number; quality_tries: number; file_id: string }
    // The clip is re-drawn inside the same run; an audit re-draw has its own counter.
    expect(job).toMatchObject({ run: 1, frame_tries: 0, quality_tries: 1 })
    const stored = w.built.db.raw.prepare('SELECT sha256 FROM gen_files WHERE id = ?').get(job.file_id) as { sha256: string }
    expect(order.drafts[0]!.files[0]!.sha256).toBe(stored.sha256)
  })
})
