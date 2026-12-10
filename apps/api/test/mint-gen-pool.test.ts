import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  admin,
  balance,
  call,
  cleanup,
  FakeBackend,
  fakeAgent,
  grant,
  harness,
  makeClip,
  until,
  user,
  userIdOf,
} from './mint-helpers.js'

vi.setConfig({ testTimeout: 90_000, hookTimeout: 180_000 })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(cleanup)

async function world(backends: number, options: { holdPolls?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-pool-'))
  const clip = await makeClip(root)
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), PNG)
  await writeFile(path.join(defaults, 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const list = Array.from({ length: backends }, (_, index) => new FakeBackend(`b${index}`, clip))
  for (const backend of list) backend.holdPolls = options.holdPolls ?? 0
  const built = await harness({ agent: fakeAgent(), backends: list, defaultsDir: path.join(root, 'defaults') })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 100)
  await call(built, 'GET', '/api/mint/starter', alice)
  const petId = ((await call(built, 'POST', '/api/mint/starter/cat', alice)).json().pet as Record<string, unknown>).id as string
  return { built, backends: list, adminCookie, alice, aliceId, petId, portrait: path.join(defaults, 'portrait.png') }
}

async function open(w: Awaited<ReturnType<typeof world>>, cookie: string, petId: string) {
  const response = await call(w.built, 'POST', '/api/mint/orders', cookie, {
    kind: 'transform',
    basePetId: petId,
    request: { name: '眨眼', description: '眨一下眼', actions: [{ name: '眨眼', durationSec: 3 }] },
  })
  expect(response.statusCode, response.body).toBe(201)
  return (response.json().order as Record<string, unknown>).id as string
}

async function settle<T>(w: Awaited<ReturnType<typeof world>>, work: Promise<T>): Promise<T> {
  let done = false
  const guarded = work.finally(() => {
    done = true
  })
  while (!done) {
    await w.built.genScheduler.tick()
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return guarded
}

async function drive(w: Awaited<ReturnType<typeof world>>, done: () => boolean | Promise<boolean>): Promise<void> {
  await until(async () => {
    if (await done()) return true
    await w.built.genScheduler.tick()
    return false
  })
}

describe('offline gate', () => {
  it('refuses an order before any point moves and names each offline backend', async () => {
    const w = await world(2)
    w.backends[0]!.online = false
    w.backends[1]!.online = false
    const before = await balance(w.built, w.aliceId)
    const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, {
      kind: 'transform',
      basePetId: w.petId,
      request: { name: '眨眼', description: '眨一下眼', actions: [{ name: '眨眼', durationSec: 3 }] },
    })
    expect(response.statusCode, response.body).toBe(502)
    const body = response.json() as { error: { code: string; message: string } }
    expect(body.error.code).toBe('backend_unavailable')
    expect(body.error.message).toContain('b0：拒连')
    expect(body.error.message).toContain('b1：拒连')
    expect(await balance(w.built, w.aliceId)).toBe(before)
  })

  it('probes once for callers that arrive together', async () => {
    const w = await world(1)
    const gate = Promise.withResolvers<void>()
    let calls = 0
    w.backends[0]!.probe = async () => {
      calls += 1
      await gate.promise
      return { ok: true }
    }
    const first = w.built.genScheduler.probeNow()
    const second = w.built.genScheduler.probeNow()
    gate.resolve()
    await Promise.all([first, second])
    expect(calls).toBe(1)
  })

  it('lets the order through once the reconnect probe succeeds', async () => {
    const w = await world(1)
    w.backends[0]!.online = false
    expect((await call(w.built, 'POST', '/api/mint/orders', w.alice, {
      kind: 'transform',
      basePetId: w.petId,
      request: { name: '眨眼', description: '眨一下眼', actions: [{ name: '眨眼', durationSec: 3 }] },
    })).statusCode).toBe(502)
    w.backends[0]!.online = true
    const view = (await call(w.built, 'POST', '/api/mint/queue/probe', w.adminCookie)).json() as { backends: { id: string; online: boolean; lastOnlineAt: string | null; reason?: string }[] }
    expect(view.backends[0]).toMatchObject({ id: 'b0', online: true })
    expect(view.backends[0]!.lastOnlineAt).not.toBeNull()
    expect(view.backends[0]!.reason).toBeUndefined()
    await open(w, w.alice, w.petId)
  })

  it('reports why a backend is offline and when it was last seen', async () => {
    const w = await world(1)
    await call(w.built, 'POST', '/api/mint/queue/probe', w.adminCookie)
    w.backends[0]!.online = false
    await w.built.genScheduler.probeNow()
    const view = (await call(w.built, 'GET', '/api/mint/queue', w.adminCookie)).json() as { backends: { online: boolean; reason?: string; lastOnlineAt: string | null }[] }
    expect(view.backends[0]!.online).toBe(false)
    expect(view.backends[0]!.reason).toContain('拒连')
    expect(view.backends[0]!.lastOnlineAt).not.toBeNull()
  })
})

describe('backend pool', () => {
  it('never sends to an offline backend', async () => {
    const w = await world(2)
    w.backends[0]!.online = false
    const orderId = await open(w, w.alice, w.petId)
    const pending = call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    await drive(w, () => w.backends[1]!.submitted.length > 0)
    const response = await settle(w, pending)
    expect(response.statusCode, response.body).toBe(202)
    expect(w.backends[0]!.trials).toBe(0)
    expect(w.backends[1]!.submitted).toHaveLength(1)
  })

  it('fails a job before the backend when its duration is out of range', async () => {
    const w = await world(1)
    const portrait = await w.built.media.store(w.portrait, { name: 'portrait.png', mime: 'image/png' })
    const attempt = w.built.genScheduler.createAttempt({
      userId: w.aliceId,
      ordinal: 1,
      plan: { portraitFile: portrait.id, actions: [{ name: '太长', motion: 'The character blinks.', tail: 'once', durationSec: 9, petId: '' }] },
    })
    const jobId = w.built.genScheduler.jobs(attempt.id)[0]!.id
    await drive(w, () => (w.built.db.raw.prepare('SELECT state FROM gen_jobs WHERE id = ?').get(jobId) as { state: string }).state === 'failed')
    const job = w.built.db.raw.prepare('SELECT error FROM gen_jobs WHERE id = ?').get(jobId) as { error: string }
    expect(job.error).toContain('3–8 秒')
    expect(w.backends[0]!.submitted).toHaveLength(0)
  })

  it('retries a transport failure on the other backend', async () => {
    const w = await world(2)
    w.backends[0]!.failSubmit = 1
    const orderId = await open(w, w.alice, w.petId)
    const pending = call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    await until(async () => {
      await w.built.genScheduler.tick()
      return w.backends[1]!.submitted.length > 0
    })
    const response = await settle(w, pending)
    expect(response.statusCode, response.body).toBe(202)
    expect(w.backends[0]!.trials).toBe(1)
    expect(w.backends[1]!.submitted).toHaveLength(1)
    const tries = w.built.db.raw.prepare('SELECT backend_id, error_category FROM gen_job_tries').all() as unknown as { backend_id: string; error_category: string }[]
    expect(tries[0]).toMatchObject({ backend_id: 'b0', error_category: 'backend_unavailable' })
  })

  it('fails with backend_unavailable after three dispatches', async () => {
    const w = await world(1)
    w.backends[0]!.failSubmit = 10
    const orderId = await open(w, w.alice, w.petId)
    const pending = call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    const response = await settle(w, pending)
    expect(response.statusCode).toBe(202)
    await drive(w, () => (w.built.db.raw.prepare("SELECT state FROM gen_jobs").get() as { state: string }).state === 'failed')
    const job = w.built.db.raw.prepare('SELECT state, attempts FROM gen_jobs').get() as { state: string; attempts: number }
    expect(job).toEqual({ state: 'failed', attempts: 3 })
    const detail = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as Record<string, unknown>
    expect(detail.status).toBe('review')
    expect((detail.generation as Record<string, unknown>).category).toBe('backend_unavailable')
  })

  it('waits while someone else has work in the backend queue', async () => {
    const w = await world(1)
    w.backends[0]!.foreign = ['other-job']
    w.backends[0]!.holdPolls = 0
    const orderId = await open(w, w.alice, w.petId)
    const pending = call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get() as { n: number }).n > 0)
    for (let index = 0; index < 3; index += 1) await w.built.genScheduler.tick()
    expect(w.backends[0]!.submitted).toHaveLength(0)
    expect((w.built.db.raw.prepare('SELECT state FROM gen_jobs').get() as { state: string }).state).toBe('queued')
    w.backends[0]!.foreign = []
    await drive(w, () => w.backends[0]!.submitted.length > 0)
    expect((await settle(w, pending)).statusCode).toBe(202)
  })

  it('resumes a running job after a restart', async () => {
    const w = await world(1, { holdPolls: 5 })
    const orderId = await open(w, w.alice, w.petId)
    const pending = call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE state = 'running'").get() as { n: number }).n > 0)
    const before = (w.built.db.raw.prepare('SELECT attempts, remote_id FROM gen_jobs').get() as { attempts: number; remote_id: string })
    w.built.genScheduler.stop()
    w.built.genScheduler.recover()
    await drive(w, async () => {
      const detail = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as { drafts?: unknown[] }
      return (detail.drafts ?? []).length > 0
    })
    expect((await settle(w, pending)).statusCode).toBe(202)
    const after = (w.built.db.raw.prepare('SELECT attempts, remote_id FROM gen_jobs').get() as { attempts: number; remote_id: string })
    expect(after.remote_id).toBe(before.remote_id)
    expect(after.attempts).toBe(1)
  })
})

describe('public queue', () => {
  it('hides other prompts and shows positions, progress and shrinking ETAs', async () => {
    const w = await world(1, { holdPolls: 6 })
    const bob = await user(w.built, w.adminCookie, 'bob')
    await grant(w.built, w.adminCookie, await userIdOf(w.built, 'bob'), 100)
    await call(w.built, 'GET', '/api/mint/starter', bob)
    const bobPet = ((await call(w.built, 'POST', '/api/mint/starter/cat', bob)).json().pet as Record<string, unknown>).id as string

    const aliceOrder = await open(w, w.alice, w.petId)
    const alicePending = call(w.built, 'POST', `/api/mint/orders/${aliceOrder}/drafts`, w.alice)
    await drive(w, () => w.backends[0]!.jobs.size > 0)
    const bobOrder = await open(w, bob, bobPet)
    const bobPending = call(w.built, 'POST', `/api/mint/orders/${bobOrder}/drafts`, bob)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get() as { n: number }).n >= 2)
    await drive(w, () => (w.built.db.raw.prepare("SELECT progress FROM gen_jobs WHERE state = 'running'").get() as { progress: number } | undefined)?.progress === 40)

    const view = (await call(w.built, 'GET', '/api/mint/queue', w.adminCookie)).json() as { jobs: Record<string, unknown>[] }
    if (view.jobs.length !== 2) console.error('DBG', JSON.stringify(w.built.db.raw.prepare('SELECT id,kind,state,backend_id,error,error_category FROM gen_jobs').all()), JSON.stringify(view.jobs))
    expect(view.jobs).toHaveLength(2)
    expect(view.jobs[0]).toMatchObject({ mine: false, position: 1 })
    expect(view.jobs[0]!.motion).toBeUndefined()
    expect(view.jobs[0]).toMatchObject({ mine: false, user: 'alice', orderId: aliceOrder })
    expect(view.jobs[1]).toMatchObject({ mine: false, position: 2, user: 'bob', orderId: bobOrder })
    expect(view.jobs[1]!.motion).toBeUndefined()
    expect(view.jobs[1]!.etaSeconds as number).toBeGreaterThan(view.jobs[0]!.etaSeconds as number)

    const firstEta = view.jobs[1]!.etaSeconds as number
    await drive(w, () => w.backends[0]!.jobs.size >= 1 && (w.built.db.raw.prepare('SELECT progress FROM gen_jobs ORDER BY created_at').get() as { progress: number }).progress >= 60)
    const later = (await call(w.built, 'GET', '/api/mint/queue', w.adminCookie)).json() as { jobs: Record<string, unknown>[] }
    expect(later.jobs.map((job) => job.position)).toEqual([1, 2])
    expect(later.jobs[1]!.etaSeconds as number).toBeLessThan(firstEta)

    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE state IN ('queued', 'dispatched', 'running')").get() as { n: number }).n === 0)
    expect((await settle(w, alicePending)).statusCode).toBe(202)
    expect((await settle(w, bobPending)).statusCode).toBe(202)
    const empty = (await call(w.built, 'GET', '/api/mint/queue', w.adminCookie)).json() as { jobs: unknown[] }
    expect(empty.jobs).toHaveLength(0)
    await until(() => true)
  })

  it('streams a queue snapshot over SSE', async () => {
    const w = await world(1)
    await w.built.genScheduler.tick()
    const address = await w.built.app.listen({ host: '127.0.0.1', port: 0 })
    const controller = new AbortController()
    const response = await fetch(`${address}/api/mint/queue/events`, { headers: { cookie: w.adminCookie }, signal: controller.signal })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')
    const reader = response.body!.getReader()
    const chunk = await reader.read()
    const text = new TextDecoder().decode(chunk.value)
    expect(text).toContain('"type":"queue"')
    expect(text).toContain('"backends"')
    expect(text).toContain('"online":true')
    const adminId = w.built.db.userByUsername('admin')!.id
    w.built.db.deleteUserSessions(adminId)
    const closed = await Promise.race([
      (async () => {
        for (;;) {
          try {
            const next = await reader.read()
            if (next.done) return true
          } catch {
            return true
          }
        }
      })(),
      new Promise((resolve) => setTimeout(() => resolve(false), 60_000)),
    ])
    expect(closed).toBe(true)
  }, 90_000)

  it('lists offline backends for everyone', async () => {
    const w = await world(1)
    w.backends[0]!.online = false
    await w.built.genScheduler.tick()
    const view = (await call(w.built, 'GET', '/api/mint/queue', w.adminCookie)).json() as { backends: Record<string, unknown>[] }
    expect(view.backends[0]).toMatchObject({ id: 'b0', online: false, running: 0 })
  })
})
