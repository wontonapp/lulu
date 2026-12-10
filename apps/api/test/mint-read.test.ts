import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { BuiltApp } from '../src/app.js'
import { cancelBounty, createBounty, deliverBounty, settleBounty, takeBounty } from '../src/bounties/service.js'
import { BUSINESS } from '../src/mint/credits.js'
import { HttpError } from '../src/tasks.js'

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
  const pipeline = pipelineDouble()
  const built = await harness({ pipeline: pipeline.pipeline, clock: clock(), config: { defaultsDir, dataDir: path.join(root, 'data') } })
  const adminCookie = await admin(built)
  const alice = await user(built, adminCookie, 'alice')
  const bob = await user(built, adminCookie, 'bob')
  const aliceId = await userIdOf(built, 'alice')
  const bobId = await userIdOf(built, 'bob')
  await grant(built, adminCookie, aliceId, 200)
  await grant(built, adminCookie, bobId, 200)
  return { built, dir: root, adminCookie, alice, bob, aliceId, bobId, pipeline }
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
    await call(built, 'POST', `/api/mint/items/${listed.itemId}/list`, alice, { authorPrice: 5 })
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
    // Starter art is public but its URL is mutable, so it revalidates; the tag answers a second fetch.
    const art = await built.app.inject({ method: 'GET', url: '/api/mint/media/items/cat/portrait.png' })
    expect(art.statusCode, art.body).toBe(200)
    expect(art.headers['cache-control']).toBe('public, no-cache')
    expect(art.headers['set-cookie']).toBeUndefined()
    const tag = String(art.headers.etag)
    expect(tag.length).toBeGreaterThan(16)
    expect((await built.app.inject({ method: 'GET', url: '/api/mint/media/items/cat/portrait.png', headers: { 'if-none-match': tag } })).statusCode).toBe(304)
    // Minted work still needs a session.
    expect((await built.app.inject({ method: 'GET', url: `/api/mint/media/items/ghost/portrait.png` })).statusCode).toBe(401)
  })
})

interface EntryRow {
  seq: number
  amount: number
  account: string
  boundAmount: number
  tradableAmount: number
  reason: string
  business: string
  status: string
  ref: string
}

it('keeps old terms out of every business label and statement row', async () => {
  for (const label of Object.values(BUSINESS)) expect(label).not.toMatch(/预扣|经营权|抽成/)
  const { built, alice, aliceId } = await setup()
  for (const reason of ['mint_hold', 'refund', 'platform_fee', 'operator_buy', 'operator_sell']) {
    built.mint.credits.entry(randomUUID(), `user:${aliceId}`, 5, reason, `r-${reason}`, Date.now())
  }
  const rows = ((await call(built, 'GET', '/api/mint/credits/entries?limit=50', alice)).json().entries as EntryRow[]).filter((one) => one.ref.startsWith('r-'))
  expect(rows).toHaveLength(5)
  for (const row of rows) expect(row.business).not.toMatch(/预扣|经营权|抽成/)
})

describe('credit entries', () => {
  const entries = async (built: BuiltApp, cookie: string): Promise<EntryRow[]> =>
    (await call(built, 'GET', '/api/mint/credits/entries?limit=50', cookie)).json().entries as EntryRow[]

  it('names a theme machine and labels a mixed deduction across pages', async () => {
    const { built, adminCookie, alice, aliceId } = await setup([{ id: 'fox', name: '狐狸' }])
    expect((await call(built, 'GET', '/api/mint/starter', alice)).statusCode).toBe(200)
    expect((await call(built, 'POST', '/api/admin/blind/machines/theme-forest/entry', adminCookie, { itemId: 'fox' })).statusCode).toBe(200)
    await call(built, 'POST', '/api/mint/admin/credits', adminCookie, { userId: aliceId, amount: 2, tradable: false })
    const opened = await call(built, 'POST', '/api/mint/machines/theme-forest/open', alice, { idempotencyKey: randomUUID() })
    expect(opened.statusCode, opened.body).toBe(200)
    await grant(built, adminCookie, aliceId, 1)
    const machine = built.db.raw.prepare('SELECT title, price FROM blind_machines WHERE id = ?').get('theme-forest') as { title: string; price: number }

    const first = await call(built, 'GET', '/api/mint/credits/entries?limit=1', alice)
    expect(first.statusCode, first.body).toBe(200)
    const cursor = first.json().nextCursor as number
    expect(cursor).toBeGreaterThan(0)
    const second = await call(built, 'GET', `/api/mint/credits/entries?limit=1&cursor=${cursor}`, alice)
    expect((second.json().entries as EntryRow[])[0]).toMatchObject({ account: 'mixed', boundAmount: -2, tradableAmount: -(machine.price - 2), business: `${machine.title}盲盒`, status: 'settled' })
    const thirdCursor = second.json().nextCursor as number
    expect(thirdCursor).toBeGreaterThan(0)
    const third = await call(built, 'GET', `/api/mint/credits/entries?limit=1&cursor=${thirdCursor}`, alice)
    expect(third.statusCode, third.body).toBe(200)
    expect((third.json().entries as EntryRow[]).every((one) => one.seq < (second.json().entries as EntryRow[])[0]!.seq)).toBe(true)
  })

  it('tracks a design order through processing, minted and abandoned', async () => {
    const { built, alice } = await setup()
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: { name: '草稿' }, payWith: 'credits' })
    const orderId = (opened.json().order as { id: string }).id
    let row = (await entries(built, alice)).find((one) => one.ref === orderId)!
    expect(row).toMatchObject({ amount: -20, status: 'processing', reason: 'mint_hold' })
    expect((await call(built, 'POST', `/api/mint/orders/${orderId}/abandon`, alice)).statusCode).toBe(200)
    row = (await entries(built, alice)).find((one) => one.ref === orderId)!
    expect(row.status).toBe('refunded')
    expect((await entries(built, alice)).filter((one) => one.ref === orderId)).toHaveLength(1)

    const made = await mintItem(built, alice, 'character', { name: '成品' })
    expect(made.itemId).toBeTruthy()
    const minted = built.db.raw.prepare("SELECT id FROM mint_orders WHERE user_id = ? AND status = 'minted' ORDER BY created_at DESC LIMIT 1").get(built.db.userByUsername('alice')!.id) as { id: string }
    row = (await entries(built, alice)).find((one) => one.ref === minted.id)!
    expect(row).toMatchObject({ amount: -20, status: 'settled' })
  })

  it('settles an extra draft and refunds only that extra, not the design hold', async () => {
    const { built, alice, pipeline } = await setup()
    const opened = await call(built, 'POST', '/api/mint/orders', alice, { kind: 'character', request: { name: '加购' }, payWith: 'credits' })
    const orderId = (opened.json().order as { id: string }).id
    for (let index = 0; index < 4; index += 1) {
      expect((await call(built, 'POST', `/api/mint/orders/${orderId}/drafts`, alice)).statusCode).toBe(202)
    }
    let rows = (await entries(built, alice)).filter((one) => one.ref === orderId)
    let extras = rows.filter((one) => one.business === '加购草稿')
    expect(extras.map((one) => one.status)).toEqual(['settled'])
    expect(extras[0]).toMatchObject({ amount: -1, account: 'tradable' })
    expect(rows.find((one) => one.reason === 'mint_hold')?.status).toBe('processing')

    pipeline.pipeline.startDraft = async () => { throw new HttpError(500, 'generator_failed', '渲染失败') }
    await call(built, 'POST', `/api/mint/orders/${orderId}/drafts`, alice)
    rows = (await entries(built, alice)).filter((one) => one.ref === orderId)
    extras = rows.filter((one) => one.business === '加购草稿')
    expect(extras.map((one) => one.status)).toEqual(['refunded', 'settled'])
    const paged: EntryRow[] = []
    let pageCursor: number | undefined
    for (;;) {
      const page = await call(built, 'GET', `/api/mint/credits/entries?limit=1${pageCursor === undefined ? '' : `&cursor=${pageCursor}`}`, alice)
      expect(page.statusCode, page.body).toBe(200)
      paged.push(...(page.json().entries as EntryRow[]))
      const next = page.json().nextCursor as number | null
      if (next === null) break
      pageCursor = next
    }
    expect(paged.find((one) => one.ref === orderId && one.business === '加购草稿')?.status).toBe('refunded')
    expect(rows.find((one) => one.reason === 'mint_hold')?.status).toBe('processing')

    await call(built, 'POST', `/api/mint/orders/${orderId}/abandon`, alice)
    rows = (await entries(built, alice)).filter((one) => one.ref === orderId)
    expect(rows.filter((one) => one.business === '加购草稿').map((one) => one.status)).toEqual(['refunded', 'settled'])
    expect(rows.find((one) => one.reason === 'mint_hold')?.status).toBe('refunded')
  })

  it('keeps an orphan escrow refund as its own row', async () => {
    const { built, alice, aliceId } = await setup()
    const tx = randomUUID()
    built.mint.credits.entry(tx, `user:${aliceId}`, 5, 'refund', 'missing-order', Date.now())
    built.mint.credits.entry(tx, 'escrow', -5, 'refund', 'missing-order', Date.now())
    built.mint.credits.assertBalanced(tx)
    const row = (await entries(built, alice)).find((one) => one.ref === 'missing-order')!
    expect(row).toMatchObject({ amount: 5, reason: 'refund', status: 'settled' })
  })

  it('shows a settled bounty as spending for the poster and income for the taker', async () => {
    const { built, alice, bob } = await setup()
    const bounty = createBounty(built.mint, built.db.userByUsername('alice')!.id, { title: '做一张图', description: 'x', reward: 5 }) as { id: string }
    takeBounty(built.mint, built.db.userByUsername('bob')!.id, bounty.id)
    await deliverFor(built, bounty.id, built.db.userByUsername('bob')!.id, 'file-1')
    const delivery = built.db.raw.prepare('SELECT id FROM bounty_deliveries WHERE bounty_id = ?').get(bounty.id) as { id: string }
    settleBounty(built.mint, built.db.userByUsername('alice')!.id, bounty.id, delivery.id)

    const poster = (await entries(built, alice)).find((one) => one.ref === bounty.id)!
    expect(poster).toMatchObject({ amount: -5, business: '悬赏托管', status: 'settled' })
    const taker = (await entries(built, bob)).find((one) => one.ref === bounty.id)!
    expect(taker).toMatchObject({ business: '悬赏入账', status: 'settled', account: 'tradable' })
    expect(taker.amount).toBeGreaterThan(0)
  })

  it('marks an open bounty as processing and a cancelled one as refunded', async () => {
    const { built, alice } = await setup()
    const open = createBounty(built.mint, built.db.userByUsername('alice')!.id, { title: '还没人接', description: 'x', reward: 5 }) as { id: string }
    expect((await entries(built, alice)).find((one) => one.ref === open.id)?.status).toBe('processing')
    const cancelled = createBounty(built.mint, built.db.userByUsername('alice')!.id, { title: '撤掉', description: 'x', reward: 5 }) as { id: string }
    cancelBounty(built.mint, built.db.userByUsername('alice')!.id, cancelled.id)
    const rows = (await entries(built, alice)).filter((one) => one.ref === cancelled.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ amount: -5, status: 'refunded' })
  })

  it('shows shop spending and selling income as settled', async () => {
    const { built, alice, bob } = await setup()
    const made = await mintItem(built, alice, 'character', { name: '出售品' })
    expect((await call(built, 'POST', `/api/mint/items/${made.itemId}/list`, alice, { authorPrice: 5 })).statusCode).toBe(200)
    const before = (await entries(built, bob)).at(0)?.seq ?? 0
    expect((await call(built, 'POST', `/api/mint/items/${made.itemId}/buy`, bob)).statusCode).toBeLessThan(300)
    const bought = (await entries(built, bob)).find((one) => one.seq > before && one.business === '商店购买')!
    expect(bought).toMatchObject({ status: 'settled', account: 'tradable' })
    expect(bought.amount).toBeLessThan(0)
    const sold = (await entries(built, alice)).find((one) => one.seq > before && one.business === '售出收入')
    expect(sold?.status).toBe('settled')
    expect(sold!.amount).toBeGreaterThan(0)
  })
})

async function deliverFor(built: Awaited<ReturnType<typeof setup>>['built'], bountyId: string, userId: string, ref: string) {
  const taskId = `t-${ref}`
  built.db.createTask({ id: taskId, userId, title: ref, prompt: ref, status: 'done' })
  const file = path.join(built.config.storageRoot, `${ref}.txt`)
  await writeFile(file, ref)
  built.db.addDeliverable({ id: `d-${ref}`, taskId, path: file, name: `${ref}.txt`, size: ref.length, mime: 'text/plain' })
  const ctx: import('../src/bounties/service.js').BountyCtx = {
    db: built.db, credits: built.mint.credits, artifactsDir: built.config.artifactsDir,
    bountyDir: path.join(built.config.dataDir, 'bounties'), mintMediaDir: built.config.mintMediaDir,
    now: () => built.mint.now(), tx: (work) => built.mint.tx(work),
  }
  await deliverBounty(ctx, userId, bountyId, { items: [{ kind: 'file', ref: `deliverable:d-${ref}` }] })
}

describe('bounties', () => {
  it('shows poster and taker names and filters by side', async () => {
    const { built, alice, bob, aliceId, bobId } = await setup()
    const created = await call(built, 'POST', '/api/bounties', bob, { title: '做个动作', description: 'x', reward: 5 })
    expect(created.statusCode, created.body).toBe(201)
    const bounty = created.json().bounty as { id: string; poster: { name: string }; takers: number; deliveries: number }
    expect(bounty.poster.name).toBe('bob')
    expect(bounty.takers).toBe(0)
    expect(bounty.deliveries).toBe(0)
    await call(built, 'POST', `/api/bounties/${bounty.id}/take`, alice)

    const minePoster = await call(built, 'GET', '/api/bounties?tab=posted', bob)
    expect((minePoster.json().bounties as { id: string }[]).map((one) => one.id)).toEqual([bounty.id])
    const mineTaker = await call(built, 'GET', '/api/bounties?tab=taken', alice)
    expect((mineTaker.json().bounties as { takers: number; my: { taken: boolean } }[])[0]).toMatchObject({ takers: 1, my: { taken: true } })
    const all = await call(built, 'GET', '/api/bounties?tab=open', alice)
    expect((all.json().bounties as { id: string }[]).length).toBe(1)
    expect((await call(built, 'GET', '/api/bounties?tab=bogus', alice)).statusCode).toBe(400)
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

describe('UI entry assets', () => {
  it('serves a present file with its mime and names the missing one', async () => {
    const { built, dir, alice } = await setup()
    await mkdir(path.join(dir, 'ui'), { recursive: true })
    await writeFile(path.join(dir, 'ui', 'mint-entry-character.mp4'), 'video')
    const found = await call(built, 'GET', '/api/mint/ui/mint-entry-character.mp4', alice)
    expect(found.statusCode).toBe(200)
    const raw = await built.app.inject({ method: 'GET', url: '/api/mint/ui/mint-entry-character.mp4', headers: { cookie: alice } })
    expect(raw.headers['content-type']).toBe('video/mp4')
    const missing = await call(built, 'GET', '/api/mint/ui/mint-entry-transform.mp4', alice)
    expect(missing.statusCode).toBe(404)
    expect(missing.body).toContain('缺少界面素材')
  })
})
