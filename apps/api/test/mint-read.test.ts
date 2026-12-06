import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { BuiltApp } from '../src/app.js'

import {
  admin,
  apps,
  balance,
  boundBalance,
  call,
  cleanup,
  clock,
  defaultsFixture,
  dirs,
  errorCode,
  grant,
  guest,
  harness,
  mintItem,
  pipelineDouble,
  user,
  userIdOf,
} from './mint-helpers.js'

afterEach(cleanup)

async function setup(roles: { id: string; name: string; pending?: boolean }[] = []) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-defaults-'))
  dirs.push(root)
  const defaultsDir = await defaultsFixture(root, roles)
  const built = await harness({ pipeline: pipelineDouble().pipeline, clock: clock(), config: { defaultsDir } })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  await grant(built, adminCookie, aliceId, 200)
  await grant(built, adminCookie, bobId, 200)
  return { built, dir: root, adminCookie, alice, bob, aliceId, bobId }
}

async function writeMedia(built: BuiltApp, scope: 'items' | 'drafts' | 'pets', id: string, name: string, bytes: number[]): Promise<void> {
  const file = path.join(built.config.dataDir, 'mint', 'media', scope, id, name)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, Buffer.from(bytes))
}

describe('operator item list', () => {
  it('returns unlisted, sold out and frozen designs, and nobody elses', async () => {
    const { built, adminCookie, alice, bob } = await setup()
    const listed = await mintItem(built, alice, 'character', { name: '上架的' })
    await call(built, 'POST', `/api/mint/items/${listed.itemId}/list`, alice, { price: 5 })
    const unlisted = await mintItem(built, alice, 'transform', { name: '没上架的', basePetId: listed.petId })
    const frozen = await mintItem(built, alice, 'character', { name: '冻住的' })
    await call(built, 'POST', `/api/mint/items/${frozen.itemId}/freeze`, adminCookie)
    built.db.raw.prepare('UPDATE item_definitions SET issued = 10 WHERE id = ?').run(unlisted.itemId)
    const bobs = await mintItem(built, bob, 'character', { name: '鲍勃的' })

    const response = await call(built, 'GET', '/api/mint/items?mine=operator', alice)
    expect(response.statusCode, response.body).toBe(200)
    const ids = (response.json().items as { id: string }[]).map((item) => item.id)
    expect(ids).toContain(listed.itemId)
    expect(ids).toContain(unlisted.itemId)
    expect(ids).toContain(frozen.itemId)
    expect(ids).not.toContain(bobs.itemId)
    const frozenView = (response.json().items as { id: string; status: string }[]).find((item) => item.id === frozen.itemId)
    expect(frozenView?.status).toBe('frozen')

    expect((await call(built, 'GET', '/api/mint/items?mine=operator', await guest(built))).json().items).toEqual([])
    expect(errorCode(await call(built, 'GET', '/api/mint/items', alice))).toBe('invalid_input')
  })
})

describe('media', () => {
  it('serves item clips to any member and only to the owner for drafts and pets', async () => {
    const { built, alice, bob } = await setup()
    const minted = await mintItem(built, alice, 'character', { name: '小灰' })
    const file = 'idle.mp4'
    await writeMedia(built, 'items', minted.itemId, file, [0x89, 0x50, 0x4e, 0x47, 9])

    const own = await call(built, 'GET', `/api/mint/media/items/${minted.itemId}/${file}`, alice)
    expect(own.statusCode, own.body).toBe(200)
    expect(own.body.length).toBeGreaterThan(0)
    expect((await call(built, 'GET', `/api/mint/media/items/${minted.itemId}/${file}`, bob)).statusCode).toBe(200)
    expect((await call(built, 'GET', `/api/mint/media/items/${minted.itemId}/nope.png`, alice)).statusCode).toBe(404)

    const opened = await call(built, 'POST', '/api/mint/orders', alice, {
      kind: 'transform',
      request: { name: '跳', actions: [{ name: 'jump', durationSec: 3 }] },
      basePetId: minted.petId,
    })
    const orderId = (opened.json().order as { id: string }).id
    const draft = await call(built, 'POST', `/api/mint/orders/${orderId}/drafts`, alice)
    const draftId = draft.json().draftId as string
    await writeMedia(built, 'drafts', draftId, 'draft-2.png', [1, 2, 3])
    expect((await call(built, 'GET', `/api/mint/media/drafts/${draftId}/draft-2.png`, alice)).statusCode).toBe(200)
    expect((await call(built, 'GET', `/api/mint/media/drafts/${draftId}/draft-2.png`, bob)).statusCode).toBe(404)

    expect((await call(built, 'GET', `/api/mint/media/pets/${minted.petId}/${file}`, alice)).statusCode).toBe(200)
    expect((await call(built, 'GET', `/api/mint/media/pets/${minted.petId}/${file}`, bob)).statusCode).toBe(404)
    expect((await call(built, 'GET', `/api/mint/media/pets/${minted.petId}/missing.png`, alice)).statusCode).toBe(404)
  })

  it('supports a byte range', async () => {
    const { built, alice } = await setup()
    const minted = await mintItem(built, alice, 'character')
    await writeMedia(built, 'items', minted.itemId, 'portrait.png', [10, 11, 12, 13])
    const response = await built.app.inject({
      method: 'GET',
      url: `/api/mint/media/items/${minted.itemId}/portrait.png`,
      headers: { cookie: alice, range: 'bytes=1-2' },
    })
    expect(response.statusCode).toBe(206)
    expect([...response.rawPayload]).toEqual([11, 12])
  })
})

describe('starter cats', () => {
  it('offers starter cards, picks once and serves their media', async () => {
    const { built, alice } = await setup([
      { id: 'cat', name: '灰猫' },
      { id: 'ghost', name: '幽灵', pending: true },
    ])
    const listed = await call(built, 'GET', '/api/mint/starter', alice)
    expect(listed.statusCode, listed.body).toBe(200)
    const view = listed.json() as { available: boolean; picked: string | null; roles: { id: string; portrait: string; clips: unknown[] }[] }
    expect(view.available).toBe(true)
    expect(view.picked).toBeNull()
    expect(view.roles.map((one) => one.id)).toEqual(['cat'])
    expect(view.roles[0]!.portrait).toContain('/api/mint/media/items/cat/portrait.png')
    expect(view.roles[0]!.clips).toHaveLength(1)

    const guestCookie = await guest(built)
    expect(((await call(built, 'GET', '/api/mint/starter', guestCookie)).json() as { available: boolean }).available).toBe(true)
    expect((await call(built, 'POST', '/api/mint/starter/cat', guestCookie)).statusCode).toBe(201)
    expect(errorCode(await call(built, 'POST', '/api/mint/starter/ghost', alice))).toBe('invalid_input')

    const adopted = await call(built, 'POST', '/api/mint/starter/cat', alice)
    expect(adopted.statusCode, adopted.body).toBe(201)
    expect((adopted.json().pet as { via: string }).via).toBe('default')
    expect(errorCode(await call(built, 'POST', '/api/mint/starter/cat', alice))).toBe('starter_taken')
    expect(((await call(built, 'GET', '/api/mint/starter', alice)).json() as { available: boolean; picked: string }).available).toBe(false)
    expect(((await call(built, 'GET', '/api/mint/starter', alice)).json() as { picked: string }).picked).toBe('cat')

    const grants = built.db.raw.prepare("SELECT COUNT(*) AS n FROM ledger_events WHERE type = 'grant' AND definition_id = 'cat'").get() as { n: number }
    expect(grants.n).toBe(2)
    const item = built.db.raw.prepare('SELECT edition_size, issued, listed FROM item_definitions WHERE id = ?').get('cat') as {
      edition_size: number | null
      issued: number
      listed: number
    }
    expect(item).toMatchObject({ edition_size: null, issued: 2, listed: 0 })

    expect((await call(built, 'GET', '/api/mint/media/items/cat/portrait.png', alice)).statusCode).toBe(200)
    expect((await call(built, 'GET', '/api/mint/media/items/cat/idle.mp4', alice)).statusCode).toBe(200)
    expect((await call(built, 'GET', '/api/mint/media/items/cat/manifest.json', alice)).statusCode).toBe(404)
  })
})

describe('credit entries', () => {
  it('pages newest first with account and reason fields', async () => {
    const { built, adminCookie, alice, aliceId } = await setup()
    await grant(built, adminCookie, aliceId, 5)
    await grant(built, adminCookie, aliceId, 7)
    await call(built, 'POST', '/api/mint/admin/credits', adminCookie, { username: 'alice', amount: 3, tradable: false })

    const first = await call(built, 'GET', '/api/mint/credits/entries?limit=2', alice)
    expect(first.statusCode, first.body).toBe(200)
    const page = first.json().entries as { seq: number; account: string; amount: number; reason: string; createdAt: string }[]
    expect(page).toHaveLength(2)
    expect(page[0]).toMatchObject({ account: 'bound', amount: 3, reason: 'grant' })
    expect(page[1]).toMatchObject({ account: 'tradable', amount: 7 })
    expect(Date.parse(page[0]!.createdAt)).toBeGreaterThan(0)
    expect(first.json().nextCursor).toBe(page[1]!.seq)

    const second = await call(built, 'GET', `/api/mint/credits/entries?limit=2&cursor=${page[1]!.seq}`, alice)
    expect((second.json().entries as { seq: number }[]).every((row) => row.seq < page[1]!.seq)).toBe(true)
    expect(await balance(built, aliceId)).toBe(212)
    expect(await boundBalance(built, aliceId)).toBe(3)
  })
})

describe('bounties', () => {
  it('shows poster and taker names and filters by side', async () => {
    const { built, alice, bob, aliceId, bobId } = await setup()
    const created = await call(built, 'POST', '/api/mint/bounties', bob, { title: '做个动作', credits: 5 })
    expect(created.statusCode, created.body).toBe(201)
    const bounty = created.json().bounty as { id: string; posterName: string; takerName: string | null }
    expect(bounty.posterName).toBe('bob')
    expect(bounty.takerName).toBeNull()
    await call(built, 'POST', `/api/mint/bounties/${bounty.id}/take`, alice)

    const minePoster = await call(built, 'GET', '/api/mint/bounties?status=all&mine=poster', bob)
    expect((minePoster.json().bounties as { id: string }[]).map((one) => one.id)).toEqual([bounty.id])
    const mineTaker = await call(built, 'GET', '/api/mint/bounties?status=all&mine=taker', alice)
    expect((mineTaker.json().bounties as { takerName: string }[])[0]!.takerName).toBe('alice')
    const all = await call(built, 'GET', '/api/mint/bounties?status=all', alice)
    expect((all.json().bounties as { id: string }[]).length).toBe(1)
    expect((await call(built, 'GET', '/api/mint/bounties?mine=bogus', alice)).statusCode).toBe(400)
    expect(bobId).toBeTruthy()
    expect(aliceId).toBeTruthy()
  })
})

describe('admin queries', () => {
  it('searches items and activities, and grants to a username as bound', async () => {
    const { built, adminCookie, alice, aliceId } = await setup([{ id: 'cat', name: '灰猫' }])
    const minted = await mintItem(built, alice, 'character', { name: '歪头思考' })
    await call(built, 'POST', `/api/mint/items/${minted.itemId}/freeze`, adminCookie)

    const frozen = await call(built, 'GET', '/api/admin/mint/items?status=frozen', adminCookie)
    expect((frozen.json().items as { id: string }[]).map((one) => one.id)).toContain(minted.itemId)
    const byName = await call(built, 'GET', '/api/admin/mint/items?q=歪头', adminCookie)
    expect((byName.json().items as { id: string }[]).map((one) => one.id)).toEqual([minted.itemId])
    expect(errorCode(await call(built, 'GET', '/api/admin/mint/items', alice))).toBe('forbidden')

    const created = await call(built, 'POST', '/api/admin/activities', adminCookie, {
      kind: 'campaign',
      title: '冬季礼',
      period: 'once',
      rewards: [{ type: 'credits', amount: 2, tradable: true }],
    })
    const id = (created.json().activity as { id: string }).id
    await call(built, 'POST', `/api/admin/activities/${id}/end`, adminCookie)
    const activities = await call(built, 'GET', '/api/admin/activities', adminCookie)
    const ended = (activities.json().activities as { id: string; status: string }[]).find((one) => one.id === id)
    expect(ended?.status).toBe('ended')

    const before = await boundBalance(built, aliceId)
    const granted = await call(built, 'POST', '/api/mint/admin/credits', adminCookie, { username: 'alice', amount: 4, tradable: false })
    expect(granted.statusCode, granted.body).toBe(200)
    expect((granted.json() as { userId: string }).userId).toBe(aliceId)
    expect(await boundBalance(built, aliceId)).toBe(before + 4)
  })
})

describe('pet view', () => {
  it('carries the character media and the unlocked transforms', async () => {
    const { built, alice } = await setup()
    const minted = await mintItem(built, alice, 'character')
    const pets = await call(built, 'GET', '/api/mint/pets', alice)
    const pet = (pets.json().pets as Record<string, unknown>[])[0]!
    expect(pet.portrait).toBe(`/api/mint/media/items/${minted.itemId}/portrait.png`)
    expect((pet.clips as { url: string }[])[0]!.url).toContain(`/api/mint/media/items/${minted.itemId}/`)
    expect(pet.unlocked).toEqual([])
    expect(apps.length).toBeGreaterThan(0)
  })
})
