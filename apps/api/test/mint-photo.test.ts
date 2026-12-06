import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { characterPrompt } from '../src/gen/image-prompt.js'
import { admin, balance, call, cleanup, errorCode, fakeAgent, FakeBackend, FakeImage, grant, harness, makeClip, mintItem, until, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGUlEQVR4nGO8IyLCQApgIkn1qIZRDUNKAwBPPQEk9Gy6AQAAAABJRU5ErkJggg==',
  'base64',
)

afterEach(cleanup)

type World = {
  built: Awaited<ReturnType<typeof harness>>
  agent: ReturnType<typeof fakeAgent>
  images: FakeImage[]
  adminCookie: string
  alice: string
  aliceId: string
}

async function world(options: { agent?: ReturnType<typeof fakeAgent> } = {}): Promise<World> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-photo-'))
  const clip = await makeClip(root)
  const dir = path.join(root, 'defaults', 'cat')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'portrait.png'), PNG)
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'cat', name: 'cat', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
  await writeFile(path.join(root, 'defaults', 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: 'cat', order: 0 }] }))
  const images = [new FakeImage('img0', 'device')]
  const agent = options.agent ?? fakeAgent()
  const built = await harness({ agent, backends: [new FakeBackend('b0', clip, 1, 'device')], images, defaultsDir: path.join(root, 'defaults') })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const aliceId = await userIdOf(built, 'alice')
  await grant(built, adminCookie, aliceId, 500)
  await call(built, 'GET', '/api/mint/starter', alice)
  return { built, agent, images, adminCookie, alice, aliceId }
}

async function photoOf(w: World): Promise<string> {
  const file = await w.built.media.storeBytes(PNG, { name: 'photo.png', mime: 'image/png' })
  return file.id
}

type OpenedOrder = { id: string; request: Record<string, unknown> }

async function openCharacter(w: World, request: Record<string, unknown>): Promise<{ response: Awaited<ReturnType<typeof call>>; order: OpenedOrder }> {
  const response = await call(w.built, 'POST', '/api/mint/orders', w.alice, { kind: 'character', payWith: 'credits', request: { name: '团子', ...request } })
  const body = response.json() as { order: OpenedOrder }
  return { response, order: body.order }
}

async function draftOf(w: World, orderId: string) {
  const detail = (await call(w.built, 'GET', `/api/mint/orders/${orderId}`, w.alice)).json().order as {
    drafts?: { id: string; similarTo?: string[] }[]
  }
  return detail.drafts?.[0]
}

describe('photo reference', () => {
  it('sends the photo as the third reference and writes the looked-up look into the design', async () => {
    const w = await world()
    const photo = await photoOf(w)
    const { response, order } = await openCharacter(w, { description: '照这张照片做', photo })
    expect(response.statusCode, response.body).toBe(201)
    const normalized = order.request
    expect(normalized.photo).not.toBe(photo)
    expect((normalized.appearance as { animal: string }).animal).toBe('cat')
    expect(w.agent.photoCalls).toBe(1)

    await call(w.built, 'POST', `/api/mint/orders/${order.id}/drafts`, w.alice)
    await until(async () => {
      await w.built.genScheduler.tick()
      return w.images[0]!.edits.length > 0
    })
    expect(w.images[0]!.edits[0]!.references).toBe(3)
    expect(w.images[0]!.edits[0]!.names[2]).toBe('photo.jpg')
    expect(w.images[0]!.edits[0]!.prompt).toContain('Picture 3 is a photo')

    await until(async () => {
      await w.built.genScheduler.tick()
      return w.images[0]!.edits.some((edit) => edit.prompt.includes('turnaround sheet'))
    })
    expect(w.images[0]!.edits.find((edit) => edit.prompt.includes('turnaround sheet'))!.references).toBe(1)
  })

  it('strips words that grow extra parts from the photo slots', async () => {
    const w = await world({ agent: fakeAgent({ photo: { colors: ['white fur', 'black paws'], features: ['one ear folded'] } }) })
    const photo = await photoOf(w)
    const { response, order } = await openCharacter(w, { description: '照这张照片做', photo })
    expect(response.statusCode, response.body).toBe(201)
    const appearance = (order.request as { appearance: { colors: string[] } }).appearance
    expect(appearance.colors).toEqual(['white fur', 'black', 'one ear folded'])
    const prompt = characterPrompt({ animal: 'cat', colors: appearance.colors, accessories: [] }, false, true)
    expect(prompt).toContain("the photo's body, legs, paws, tail, face, eyes and fur texture stay out")
    expect(prompt.slice(prompt.indexOf('one round fur ball:'))).not.toMatch(/\b(no|not|never|without|body|legs?|mouth|nose|paws?)\b/i)
  })

  it('refuses a photo that is not a cat or a dog without charging or opening an order', async () => {
    const w = await world({ agent: fakeAgent({ photo: { animal: 'other', colors: [], description: '一只兔子' } }) })
    const photo = await photoOf(w)
    const before = await balance(w.built, w.aliceId)
    const { response } = await openCharacter(w, { description: '照这张照片做', photo })
    expect(response.statusCode).toBe(400)
    expect(errorCode(response)).toBe('invalid_input')
    const error = response.json().error as { message: string }
    expect(error.message).toContain('换一张')
    expect(await balance(w.built, w.aliceId)).toBe(before)
    expect(((await call(w.built, 'GET', '/api/mint/orders', w.alice)).json().orders as unknown[])).toHaveLength(0)
  })

  it('refuses a photo file that is gone', async () => {
    const w = await world()
    const { response } = await openCharacter(w, { description: '照这张照片做', photo: 'no-such-file' })
    expect(response.statusCode).toBe(409)
    expect(errorCode(response)).toBe('conflict')
    expect(((await call(w.built, 'GET', '/api/mint/orders', w.alice)).json().orders as unknown[])).toHaveLength(0)
  })

  it('shows the stored photo to its owner and admins only', async () => {
    const w = await world()
    const photo = await photoOf(w)
    const { order } = await openCharacter(w, { description: '照这张照片做', photo })
    const stored = order.request.photo as string
    const bob = await user(w.built, w.adminCookie, 'bob')
    expect((await call(w.built, 'GET', `/api/mint/media/${stored}`, w.alice)).statusCode).toBe(200)
    expect((await call(w.built, 'GET', `/api/mint/media/${stored}`, bob)).statusCode).toBe(403)
    expect((await call(w.built, 'GET', `/api/mint/media/${stored}`, w.adminCookie)).statusCode).toBe(200)
  })
})

describe('cat and dog designs may repeat', () => {
  it('skips the text duplicate gate for a cat', async () => {
    const w = await world({ agent: fakeAgent({ animal: 'cat' }) })
    w.agent.similarText = true
    const { response } = await openCharacter(w, { description: '一只橘猫' })
    expect(response.statusCode, response.body).toBe(201)
  })

  it('skips the portrait duplicate gate for a dog', async () => {
    const w = await world({ agent: fakeAgent({ animal: 'dog' }) })
    w.agent.similarPortrait = true
    const { response, order } = await openCharacter(w, { description: '一只柴犬' })
    expect(response.statusCode, response.body).toBe(201)
    await call(w.built, 'POST', `/api/mint/orders/${order.id}/drafts`, w.alice)
    await until(async () => {
      await w.built.genScheduler.tick()
      return (await draftOf(w, order.id)) !== undefined
    })
    expect((await draftOf(w, order.id))!.similarTo).toHaveLength(0)
  })

  it('still runs the duplicate gates for a rabbit', async () => {
    const w = await world({ agent: fakeAgent({ animal: 'rabbit' }) })
    await mintItem(w.built, w.alice, 'character', { name: '灰兔子' })
    w.agent.similarText = true
    const { response } = await openCharacter(w, { description: '一只白兔子' })
    expect(response.statusCode, response.body).toBe(409)
    expect(errorCode(response)).toBe('similar_exists')
  })
})

async function stage(w: World, name = 'photo.png', bytes: Buffer = PNG): Promise<string> {
  const rel = `staging/${w.aliceId}/${randomUUID()}/${name}`
  const target = path.join(w.built.config.storageRoot, rel)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, bytes)
  return rel
}

async function draftFor(w: World, orderId: string): Promise<{ id: string }> {
  expect((await call(w.built, 'POST', `/api/mint/orders/${orderId}/drafts`, w.alice)).statusCode).toBe(202)
  await until(async () => {
    await w.built.genScheduler.tick()
    return (await draftOf(w, orderId)) !== undefined
  })
  return (await draftOf(w, orderId))!
}

describe('photo upload', () => {
  it('stores a staged upload as a small jpeg on the order', async () => {
    const w = await world()
    const staged = await stage(w)
    const { response, order } = await openCharacter(w, { description: '照这张照片做', photo: staged })
    expect(response.statusCode, response.body).toBe(201)
    const id = order.request.photo as string
    expect(id).not.toBe(staged)
    const row = w.built.db.raw.prepare('SELECT name, mime, order_id FROM gen_files WHERE id = ?').get(id) as { name: string; mime: string; order_id: string }
    expect(row).toEqual({ name: 'photo.jpg', mime: 'image/jpeg', order_id: order.id })
    expect((await call(w.built, 'GET', `/api/mint/media/${id}`, w.alice)).statusCode).toBe(200)
    const bob = await user(w.built, w.adminCookie, 'bob')
    expect((await call(w.built, 'GET', `/api/mint/media/${id}`, bob)).statusCode).toBe(403)
    const seen = (await call(w.built, 'GET', `/api/mint/orders/${order.id}`, w.alice)).json().order as { photoUrl: string }
    expect(seen.photoUrl).toBe(`/api/mint/media/${id}`)
  })

  it("refuses another user's staged file", async () => {
    const w = await world()
    const staged = await stage(w)
    const foreign = staged.replace(`staging/${w.aliceId}/`, `staging/${randomUUID()}/`)
    const { response } = await openCharacter(w, { description: '照这张照片做', photo: foreign })
    expect(response.statusCode).toBe(403)
  })

  it('refuses a staged file that is not an image', async () => {
    const w = await world()
    const staged = await stage(w, 'notes.txt', Buffer.from('hello'))
    const { response } = await openCharacter(w, { description: '照这张照片做', photo: staged })
    expect(response.statusCode).toBe(400)
    expect(errorCode(response)).toBe('invalid_input')
  })

  it('drops the stored photo when the order is not opened', async () => {
    const w = await world()
    w.agent.moderate = async () => ({ ok: false, issues: ['画面太乱'] })
    const { response } = await openCharacter(w, { description: '照这张照片做', photo: await stage(w) })
    expect(response.statusCode).toBe(400)
    expect((w.built.db.raw.prepare("SELECT COUNT(*) AS n FROM gen_files WHERE name LIKE 'photo.%'").get() as { n: number }).n).toBe(0)
  })
})

describe('confirmation name', () => {
  it('refuses a confirmation without a name', async () => {
    const w = await world()
    const { order } = await openCharacter(w, { description: '一只狐狸' })
    const draft = await draftFor(w, order.id)
    const response = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id })
    expect(response.statusCode, response.body).toBe(400)
    expect(errorCode(response)).toBe('invalid_input')
    const later = (await call(w.built, 'GET', `/api/mint/orders/${order.id}`, w.alice)).json().order as { status: string }
    expect(later.status).toBe('review')
  })

  it('lets two cats carry the same name', async () => {
    const w = await world({ agent: fakeAgent({ animal: 'cat' }) })
    await mintItem(w.built, w.alice, 'character', { name: '小白' })
    const { order } = await openCharacter(w, { description: '另一只猫', name: '小白' })
    const draft = await draftFor(w, order.id)
    expect((await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: '小白' })).statusCode).toBe(200)
  })

  it('refuses a second fox with a taken name', async () => {
    const w = await world()
    const { order } = await openCharacter(w, { description: '另一只狐狸', name: '灰灰' })
    await mintItem(w.built, w.alice, 'character', { name: '灰灰' })
    const draft = await draftFor(w, order.id)
    const response = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: '灰灰' })
    expect(response.statusCode, response.body).toBe(409)
  })

  it('names the item with the confirmed name and refuses an overlong one', async () => {
    const w = await world()
    const { order } = await openCharacter(w, { description: '一只狐狸' })
    const draft = await draftFor(w, order.id)
    const long = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: '一二三四五六七八九十一二三四五六七八九十一' })
    expect(long.statusCode).toBe(400)
    const done = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: ' 新名字 ' })
    expect(done.statusCode, done.body).toBe(200)
    expect(((done.json().item as { manifest: { name: string } }).manifest.name)).toBe('新名字')
    const saved = (await call(w.built, 'GET', `/api/mint/orders/${order.id}`, w.alice)).json().order as { request: { name: string } }
    expect(saved.request.name).toBe('新名字')
  })

  it('refuses a name that passes for the platform', async () => {
    const w = await world()
    const { order } = await openCharacter(w, { description: '一只狐狸' })
    const draft = await draftFor(w, order.id)
    const refused = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: '管理员' })
    expect(refused.statusCode).toBe(400)
    expect(errorCode(refused)).toBe('invalid_input')
  })
})

describe('photo cleanup and privacy', () => {
  it('deletes the photo when the order is abandoned', async () => {
    const w = await world()
    const { order } = await openCharacter(w, { description: '照这张照片做', photo: await stage(w) })
    const id = order.request.photo as string
    const file = w.built.media.file(id)!
    await call(w.built, 'POST', `/api/mint/orders/${order.id}/abandon`, w.alice)
    expect(w.built.media.file(id)).toBeUndefined()
    await expect(stat(file.path)).rejects.toThrow()
    expect((await call(w.built, 'GET', `/api/mint/media/${id}`, w.alice)).statusCode).toBe(404)
    const later = (await call(w.built, 'GET', `/api/mint/orders/${order.id}`, w.alice)).json().order as { photoUrl: string | null }
    expect(later.photoUrl).toBeNull()
  })

  it('keeps the photo out of the shop, the item and its detail', async () => {
    const w = await world()
    const { order } = await openCharacter(w, { description: '照这张照片做', photo: await stage(w) })
    const draft = await draftFor(w, order.id)
    const confirmed = await call(w.built, 'POST', `/api/mint/orders/${order.id}/confirm`, w.alice, { draftId: draft.id, name: '团子' })
    expect(confirmed.statusCode, confirmed.body).toBe(200)
    const photo = order.request.photo as string
    const item = confirmed.json().item as { id: string }
    for (const url of ['/api/mint/shop', `/api/mint/items/${item.id}`]) {
      const text = (await call(w.built, 'GET', url, w.alice)).body
      expect(text).not.toContain(photo)
      expect(text).not.toContain('photo.')
    }
    const admin = (await call(w.built, 'GET', `/api/mint/orders/${order.id}`, w.adminCookie)).json().order as { photoUrl: string }
    expect(admin.photoUrl).toBe(`/api/mint/media/${photo}`)
  })
})
