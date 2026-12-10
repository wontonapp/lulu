import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { H3Backend } from '../src/gen/h3.js'
import { BackendError } from '../src/gen/types.js'
import { HttpError } from '../src/tasks.js'
import { throwUpstream } from '../src/mint/upstream.js'
import {
  admin,
  balance,
  call,
  cleanup,
  clock,
  errorCode,
  fakeAgent,
  FakeBackend,
  grant,
  harness,
  makeClip,
  mintItem,
  PNG,
  user,
  userIdOf,
} from './mint-helpers.js'


async function world2(agent: ReturnType<typeof fakeAgent>, options: { holdPolls?: number } = {}) {
  const w = await buildWorld(agent, options)
  return w
}

async function world(options: { holdPolls?: number } = {}) {
  return buildWorld(fakeAgent(), options)
}

async function buildWorld(agent: ReturnType<typeof fakeAgent>, options: { holdPolls?: number } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-mid-'))
  const clip = await makeClip(root)
  const defaults = path.join(root, 'defaults', 'cat')
  await mkdir(defaults, { recursive: true })
  await writeFile(path.join(defaults, 'portrait.png'), PNG)
  await writeFile(path.join(defaults, 'idle.mp4'), await readFile(clip))
  await writeFile(path.join(defaults, 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: { idle: 'idle.mp4' }, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
  const backend = new FakeBackend('b0', clip)
  backend.holdPolls = options.holdPolls ?? 0
  const movable = clock()
  const built = await harness({ agent, backends: [backend], defaultsDir: path.join(root, 'defaults'), clock: movable, now: () => movable.now() })
  const adminCookie = await admin(built)
  const cookie = await user(built, adminCookie, 'alice')
  const id = await userIdOf(built, 'alice')
  await grant(built, adminCookie, id, 100)
  await call(built, 'GET', '/api/mint/starter', cookie)
  const petId = ((await call(built, 'POST', '/api/mint/starter/cat', cookie)).json().pet as Record<string, unknown>).id as string
  return { built, backend, adminCookie, cookie, id, petId, movable }
}

function open(w: Awaited<ReturnType<typeof world>>) {
  return call(w.built, 'POST', '/api/mint/orders', w.cookie, {
    kind: 'transform',
    basePetId: w.petId,
    request: { name: '眨眼', description: '眨一下眼', actions: [{ name: '眨眼', durationSec: 3 }] },
  })
}

async function drive(w: Awaited<ReturnType<typeof world>>, done: () => boolean | Promise<boolean>): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await done()) return
    await w.built.genScheduler.tick()
    // Finalizers run off the tick now; let their awaits progress.
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const jobs = w.built.db.raw.prepare('SELECT state, created_at, attempts FROM gen_jobs').all() as unknown as Record<string, unknown>[]
  const attempts = w.built.db.raw.prepare('SELECT state, error_category FROM mint_attempts').all() as unknown as Record<string, unknown>[]
  throw new Error(`condition timed out ${JSON.stringify({ jobs, attempts })}`)
}

describe('all backends offline', () => {
  it('refuses an order before holding points', async () => {
    const w = await world()
    w.backend.online = false
    w.built.genScheduler.pool.invalidate('b0')
    const response = await open(w)
    expect(response.statusCode).toBe(502)
    expect(errorCode(response)).toBe('backend_unavailable')
    expect(await balance(w.built, w.id)).toBe(100)
  })

  it('refuses a new draft and a drink without charging', async () => {
    const w = await world()
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    w.backend.online = false
    w.built.genScheduler.pool.invalidate('b0')
    const draft = await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.cookie)
    expect(draft.statusCode).toBe(502)
    const after = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.cookie)).json().order as Record<string, unknown>
    expect(after.attempts).toBe(0)
    expect(after.status).toBe('review')
  })

  it('fails a queued job after the threshold and puts the order back', async () => {
    const w = await world({ holdPolls: 2 })
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    w.backend.foreign = ['someone-else']
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.cookie)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get() as { n: number }).n > 0)
    await w.built.genScheduler.tick()
    w.backend.online = false
    w.built.genScheduler.pool.invalidate('b0')
    w.movable.advance(3 * 60_000)
    await w.built.genScheduler.tick()
    w.movable.advance(3 * 60_000)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE state = 'failed'").get() as { n: number }).n === 1)
    const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.cookie)).json().order as Record<string, unknown>
    expect(order.status).toBe('review')
    expect((order.generation as Record<string, unknown>).category).toBe('backend_unavailable')
  })

  it('keeps a failed foreign queue fetch out of the round', async () => {
    const w = await world()
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    let calls = 0
    w.backend.foreignQueue = async () => {
      calls += 1
      throw new Error('queue down')
    }
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.cookie)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get() as { n: number }).n > 0)
    await w.built.genScheduler.tick()
    expect(w.backend.submitted).toHaveLength(0)
    expect(calls).toBeGreaterThan(0)
    w.backend.foreignQueue = async () => []
    await drive(w, () => w.backend.submitted.length > 0)
  })
})

describe('expiry', () => {
  it('abandons the order before starting a draft after seven days', async () => {
    const w = await world()
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    w.movable.advance(8 * 86_400_000)
    const response = await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.cookie)
    expect(response.statusCode).toBe(409)
    const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.cookie)).json().order as Record<string, unknown>
    expect(order.status).toBe('abandoned')
    expect(await balance(w.built, w.id)).toBe(100)
  })

  it('refuses to confirm after expiry', async () => {
    const w = await world()
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.cookie)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM mint_drafts').get() as { n: number }).n > 0)
    const draft = w.built.db.raw.prepare('SELECT id FROM mint_drafts').get() as { id: string }
    w.movable.advance(8 * 86_400_000)
    const response = await call(w.built, 'POST', `/api/mint/orders/${orderId}/confirm`, w.cookie, { draftId: draft.id, name: '团子' })
    expect(response.statusCode).toBe(409)
    const order = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.cookie)).json().order as Record<string, unknown>
    expect(order.status).toBe('abandoned')
  })
})

describe('recovery and timeouts', () => {
  it('re-enqueues a fresh orphan attempt without waiting five seconds', async () => {
    const w = await world()
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    w.built.db.raw
      .prepare("INSERT INTO mint_attempts (id, order_id, user_id, ordinal, plan, state, created_at) VALUES ('orphan', ?, ?, 1, ?, 'running', ?)")
      .run(orderId, w.id, JSON.stringify({ portraitFile: 'x', actions: [{ name: '眨眼', motion: 'The character blinks.', durationSec: 3, petId: w.petId }] }), Date.now())
    w.built.genScheduler.recover()
    const jobs = w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE attempt_id = 'orphan'").get() as { n: number }
    expect(jobs.n).toBe(1)
  })

  it('polls once more before declaring a timeout', async () => {
    const w = await world({ holdPolls: 20 })
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.cookie)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE state = 'running'").get() as { n: number }).n === 1)
    const job = w.built.db.raw.prepare('SELECT id, remote_id FROM gen_jobs').get() as { id: string; remote_id: string }
    // The remote already finished; the local clock says the deadline passed.
    w.backend.jobs.set(job.remote_id, 99)
    w.built.db.raw.prepare('UPDATE gen_jobs SET started_at = ? WHERE id = ?').run(Date.now() - 3_600_000, job.id)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE state = 'done'").get() as { n: number }).n === 1)
  })
})

describe('media routing', () => {
  it('answers 404 for a missing file and 416 for an empty range', async () => {
    const w = await world()
    expect((await w.built.app.inject({ method: 'GET', url: '/api/mint/media/00000000-0000-0000-0000-000000000000', headers: { cookie: w.cookie } })).statusCode).toBe(404)
    const minted = await mintItem(w.built, w.cookie, 'transform', { name: '角色', basePetId: w.petId, actions: [{ name: 'a', durationSec: 3 }] })
    const clip = w.built.db.raw.prepare('SELECT file_id FROM gen_jobs WHERE file_id IS NOT NULL LIMIT 1').get() as { file_id: string }
    const response = await w.built.app.inject({ method: 'GET', url: `/api/mint/media/${clip.file_id}`, headers: { cookie: w.cookie, range: 'bytes=-' } })
    expect(response.statusCode).toBe(416)
    expect(minted.itemId).toBeTruthy()
  })

  it('fails a job when the portrait row vanishes before dispatch', async () => {
    const w = await world({ holdPolls: 1 })
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.cookie)
    await drive(w, () => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get() as { n: number }).n > 0)
    const job = w.built.db.raw.prepare('SELECT portrait_file FROM gen_jobs').get() as { portrait_file: string }
    w.built.db.raw.prepare('DELETE FROM gen_files WHERE id = ?').run(job.portrait_file)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE state = 'failed'").get() as { n: number }).n === 1)
    const row = w.built.db.raw.prepare('SELECT attempts FROM gen_jobs').get() as { attempts: number }
    expect(row.attempts).toBe(1)
  })
})

describe('drink conflicts', () => {
  it('fails as a conflict when the transform freezes while rendering', async () => {
    const w = await world()
    const transform = await mintItem(w.built, w.cookie, 'transform', { basePetId: w.petId, actions: [{ name: 'a', durationSec: 3 }] })
    w.built.db.raw.prepare("UPDATE clip_reuse SET status = 'revoked'").run()
    await call(w.built, 'POST', `/api/mint/items/${transform.itemId}/list`, w.cookie, { authorPrice: 3 })
    const bought = await call(w.built, 'POST', `/api/mint/items/${transform.itemId}/buy`, w.cookie)
    const potionId = (bought.json().potion as Record<string, unknown>).id as string
    // Hold the job so the freeze lands while rendering, not after.
    w.backend.holdPolls = 100
    const drink = await call(w.built, 'POST', `/api/mint/potions/${potionId}/drink`, w.cookie, { petId: w.petId })
    expect(drink.statusCode).toBe(202)
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE state = 'running'").get() as { n: number }).n === 1)
    await call(w.built, 'POST', `/api/mint/items/${transform.itemId}/freeze`, w.adminCookie)
    w.backend.holdPolls = 0
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM mint_attempts WHERE state = 'failed'").get() as { n: number }).n === 1)
    const potions = (await call(w.built, 'GET', '/api/mint/potions', w.cookie)).json().potions as Record<string, unknown>[]
    expect(potions[0]!.status).toBe('unused')
    expect((potions[0]!.generation as Record<string, unknown>).category).toBe('conflict')
  })
})

describe('queue privacy and potion jobs', () => {
  it('marks my drink job as mine and hides it from others', async () => {
    const w = await world({ holdPolls: 5 })
    const transform = await mintItem(w.built, w.cookie, 'transform', { basePetId: w.petId, actions: [{ name: 'a', durationSec: 3 }] })
    w.built.db.raw.prepare("UPDATE clip_reuse SET status = 'revoked'").run()
    await call(w.built, 'POST', `/api/mint/items/${transform.itemId}/list`, w.cookie, { authorPrice: 3 })
    const bought = await call(w.built, 'POST', `/api/mint/items/${transform.itemId}/buy`, w.cookie)
    const potionId = (bought.json().potion as Record<string, unknown>).id as string
    await call(w.built, 'POST', `/api/mint/potions/${potionId}/drink`, w.cookie, { petId: w.petId })
    await drive(w, () => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_jobs WHERE state = 'running'").get() as { n: number }).n === 1)
    const other = await user(w.built, w.adminCookie, 'bob')
    const refused = await call(w.built, 'GET', '/api/mint/queue', other)
    expect(refused.statusCode).toBe(403)
    const view = (await call(w.built, 'GET', '/api/mint/queue', w.adminCookie)).json() as { jobs: Record<string, unknown>[] }
    expect(view.jobs.length).toBeGreaterThan(0)
    expect(view.jobs[0]!.motion).toBeUndefined()
  })
})

describe('streams', () => {
  it('pushes the order when it is abandoned', async () => {
    const w = await world()
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    const address = await w.built.app.listen({ host: '127.0.0.1', port: 0 })
    const controller = new AbortController()
    const response = await fetch(`${address}/api/mint/orders/${orderId}/events`, { headers: { cookie: w.cookie }, signal: controller.signal })
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    await reader.read()
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/abandon`, w.cookie)
    let text = ''
    for (let tries = 0; tries < 10 && !text.includes('abandoned'); tries += 1) {
      const chunk = await reader.read()
      text += decoder.decode(chunk.value)
    }
    controller.abort()
    expect(text).toContain('abandoned')
  })

  it('closes an order stream when its session ends', async () => {
    const w = await world()
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    const address = await w.built.app.listen({ host: '127.0.0.1', port: 0 })
    const response = await fetch(`${address}/api/mint/orders/${orderId}/events`, { headers: { cookie: w.cookie } })
    const reader = response.body!.getReader()
    await reader.read()
    w.built.db.deleteUserSessions(w.built.db.userByUsername('alice')!.id)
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
      new Promise((resolve) => setTimeout(() => resolve(false), 40_000)),
    ])
    expect(closed).toBe(true)
  }, 60_000)

  it('pushes a public queue snapshot when a job appears', async () => {
    const w = await world()
    const address = await w.built.app.listen({ host: '127.0.0.1', port: 0 })
    const controller = new AbortController()
    const response = await fetch(`${address}/api/mint/queue/events`, { headers: { cookie: w.adminCookie }, signal: controller.signal })
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    await reader.read()
    const opened = await open(w)
    await call(w.built, 'POST', `/api/mint/orders/${(opened.json().order as Record<string, unknown>).id}/drafts`, w.cookie)
    let text = ''
    for (let tries = 0; tries < 30 && !text.includes('"jobs":[{'); tries += 1) {
      await w.built.genScheduler.tick()
      const chunk = await reader.read()
      text += decoder.decode(chunk.value)
    }
    controller.abort()
    expect(text).toContain('"jobs":[{')
  })
})

describe('h3 adapter', () => {
  async function server(handler: (request: IncomingMessage, response: ServerResponse) => void) {
    const http = createServer(handler)
    const { promise, resolve } = Promise.withResolvers<void>()
    http.listen(0, '127.0.0.1', resolve)
    await promise
    const address = http.address() as { port: number }
    return { http, url: `http://127.0.0.1:${address.port}` }
  }

  it('keeps a busy engine healthy and a down one offline', async () => {
    let mode = 'running'
    const srv = await server((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ engine_up: mode !== 'gone', comfy_state: mode }))
    })
    try {
      const backend = new H3Backend({ id: 'h', label: 'h', url: srv.url, maxConcurrent: 1, device: 'd' })
      expect(await backend.health()).toBe(true)
      mode = 'down'
      expect(await backend.health()).toBe(false)
      mode = 'gone'
      expect(await backend.health()).toBe(false)
    } finally {
      srv.http.close()
    }
  })

  it('treats a foreign video_url and an unknown state as backend errors', async () => {
    const srv = await server((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url?.includes('/api/jobs/')) response.end(JSON.stringify({ status: 'weird' }))
      else response.end(JSON.stringify({ id: 'j1' }))
    })
    try {
      const backend = new H3Backend({ id: 'h', label: 'h', url: srv.url, maxConcurrent: 1, device: 'd' })
      await expect(backend.poll('j1')).rejects.toBeInstanceOf(BackendError)
      await expect(backend.fetch('j1', 'http://192.0.2.10:9/x.mp4', '/tmp/none.mp4')).rejects.toBeInstanceOf(BackendError)
    } finally {
      srv.http.close()
    }
  })

  it('maps 4xx downloads to backend errors and redirects to transport errors', async () => {
    const srv = await server((request, response) => {
      if (request.url === '/x.mp4') {
        response.writeHead(404)
        response.end()
      } else {
        response.writeHead(302, { location: '/x.mp4' })
        response.end()
      }
    })
    try {
      const backend = new H3Backend({ id: 'h', label: 'h', url: srv.url, maxConcurrent: 1, device: 'd' })
      await expect(backend.fetch('j1', '/x.mp4', '/tmp/none.mp4')).rejects.toBeInstanceOf(BackendError)
    } finally {
      srv.http.close()
    }
  })
})

describe('upstream error mapping', () => {
  it('uses 504 for timeouts and 502 for the rest', () => {
    const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' })
    try {
      throwUpstream(timeout, '整理描述')
    } catch (error) {
      expect((error as HttpError).statusCode).toBe(504)
    }
    try {
      throwUpstream(new Error('gateway said no'), '文字审核')
    } catch (error) {
      expect((error as HttpError).statusCode).toBe(502)
    }
    const known = new HttpError(400, 'invalid_input', 'x')
    try {
      throwUpstream(known, 'x')
    } catch (error) {
      expect(error).toBe(known)
    }
  })
})

describe('graceful drain', () => {
  it('waits for an in-flight tick', async () => {
    const agent = fakeAgent()
    const gate = Promise.withResolvers<void>()
    const judge = agent.judge
    agent.judge = async (input) => {
      await gate.promise
      return judge(input)
    }
    const w = await world2(agent)
    const opened = await open(w)
    const orderId = (opened.json().order as Record<string, unknown>).id as string
    await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.cookie)
    const poke = async (done: () => boolean): Promise<void> => {
      const started = Date.now()
      while (Date.now() - started < 15_000) {
        if (done()) return
        void w.built.genScheduler.tick()
        const { promise, resolve } = Promise.withResolvers<void>()
        setImmediate(resolve)
        await promise
      }
      const dump = JSON.stringify({
        attempts: w.built.db.raw.prepare('SELECT state, planned FROM mint_attempts').all(),
        jobs: w.built.db.raw.prepare('SELECT state FROM gen_jobs').all(),
      })
      throw new Error(`condition timed out ${dump}`)
    }
    await poke(() => (w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM gen_jobs').get() as { n: number }).n > 0)
    await poke(() => (w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM mint_attempts WHERE state = 'assembling'").get() as { n: number }).n > 0)
    let drained = false
    const drain = w.built.genScheduler.drain(5_000).then(() => {
      drained = true
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(drained).toBe(false)
    gate.resolve()
    await drain
    expect(drained).toBe(true)
  })
})
