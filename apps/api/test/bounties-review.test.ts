import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { expireBountiesForMint } from '../src/bounties/service.js'
import { admin, balance, call, cleanup, clock, fakeAgent, grant, harness, login, user, userIdOf } from './mint-helpers.js'

vi.setConfig({ testTimeout: 60_000 })
afterEach(cleanup)
const DAY = 86_400_000

async function world() {
  const moving = clock()
  const built = await harness({ agent: fakeAgent(), clock: moving, config: { dataDir: await mkdtemp(path.join(os.tmpdir(), 'atelier-review-')) } })
  const adminCookie = await admin(built)
  await user(built, adminCookie, 'poster')
  await user(built, adminCookie, 'taker')
  await user(built, adminCookie, 'other')
  const posterId = await userIdOf(built, 'poster')
  const takerId = await userIdOf(built, 'taker')
  await grant(built, adminCookie, posterId, 50)
  const poster = await login(built, 'poster')
  const taker = await login(built, 'taker')
  const other = await login(built, 'other')
  const id = ((await call(built, 'POST', '/api/bounties', poster, { title: '画', description: '一张', reward: 10, days: 7 })).json().bounty as { id: string }).id
  expect((await call(built, 'POST', `/api/bounties/${id}/take`, taker)).statusCode).toBe(200)
  built.db.ensureMainTask(takerId)
  const worked = await call(built, 'POST', `/api/bounties/${id}/work`, taker)
  expect(worked.statusCode, worked.body).toBe(200)
  const taskId = worked.json().taskId as string
  return { built, moving, adminCookie, poster, taker, other, posterId, takerId, id, taskId }
}

async function source(built: Awaited<ReturnType<typeof world>>['built'], taskId: string, name: string, mime: string, body: string) {
  const dir = path.join(built.config.storageRoot, randomUUID())
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, name)
  await writeFile(file, body)
  const did = randomUUID()
  built.db.raw.prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(did, taskId, file, name, Buffer.byteLength(body), mime, Date.now())
  return `deliverable:${did}`
}

async function deliver(w: Awaited<ReturnType<typeof world>>, refs: string[], note?: string) {
  const response = await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries`, w.taker, { items: refs.map((ref) => ({ kind: ref.includes('@') ? 'page_version' : 'file', ref })), ...(note === undefined ? {} : { note }) })
  expect(response.statusCode, response.body).toBe(201)
  return response
}

it('download needs login, the poster, a settled bounty, and works twice', async () => {
  const w = await world()
  const ref = await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')
  const delivery = (await deliver(w, [ref])).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/settle`, w.poster, { deliveryId: delivery.id })
  const issued = await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/download`, w.poster)
  const url = issued.json().url as string
  expect((await w.built.app.inject({ method: 'GET', url })).statusCode).toBe(401)
  expect((await w.built.app.inject({ method: 'GET', url, headers: { cookie: w.other } })).statusCode).toBe(404)
  expect((await w.built.app.inject({ method: 'GET', url, headers: { cookie: w.poster } })).statusCode).toBe(200)
  expect((await w.built.app.inject({ method: 'GET', url, headers: { cookie: w.poster } })).statusCode).toBe(200)
  expect((await w.built.app.inject({ method: 'GET', url: '/api/bounties/downloads/nope', headers: { cookie: w.poster } })).statusCode).toBe(404)
})

it('serves html and svg as sandboxed files, and page versions only through the gateway', async () => {
  const w = await world()
  const html = await source(w.built, w.taskId, 'x.html', 'text/html', '<script>alert(1)</script>')
  const svg = await source(w.built, w.taskId, 'x.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  const delivery = (await deliver(w, [html, svg])).json().delivery as { id: string; items: { id: string }[] }
  for (const item of delivery.items) {
    const response = await w.built.app.inject({ method: 'GET', url: `/api/bounties/${w.id}/deliveries/${delivery.id}/items/${item.id}`, headers: { cookie: w.poster } })
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-security-policy']).toContain('sandbox')
    expect(response.headers['x-content-type-options']).toBe('nosniff')
  }
})

it('omits payouts from lists and includes them on details', async () => {
  const w = await world()
  const delivery = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  expect((await call(w.built, 'POST', `/api/bounties/${w.id}/settle`, w.poster, { deliveryId: delivery.id })).statusCode).toBe(200)
  const cancelled = ((await call(w.built, 'POST', '/api/bounties', w.poster, { title: '取消', description: '一张', reward: 5, days: 7 })).json().bounty as { id: string }).id
  expect((await call(w.built, 'POST', `/api/bounties/${cancelled}/cancel`, w.poster)).statusCode).toBe(200)
  for (const tab of ['posted', 'taken']) {
    const listed = (await call(w.built, 'GET', `/api/bounties?tab=${tab}`, tab === 'posted' ? w.poster : w.taker)).json().bounties as Record<string, unknown>[]
    expect(listed.length).toBeGreaterThan(0)
    for (const one of listed) expect('payouts' in one).toBe(false)
  }
  for (const id of [w.id, cancelled]) {
    for (const cookie of [w.poster, w.taker, w.other]) {
      const detail = (await call(w.built, 'GET', `/api/bounties/${id}`, cookie)).json().bounty as { payouts: unknown[] }
      expect(Array.isArray(detail.payouts)).toBe(true)
    }
  }
})

it('returns the contracted bounty fields and keeps a resolved dispute', async () => {
  const w = await world()
  const delivery = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  const shown = (await call(w.built, 'GET', `/api/bounties/${w.id}`, w.other)).json().bounty as Record<string, unknown>
  expect(shown.deliveries).toBe(1)
  expect(shown.posterName).toBeUndefined()
  expect(shown.mineTaken).toBeUndefined()
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/dispute`, w.poster, { statement: '不对' })
  const resolved = await call(w.built, 'POST', `/api/admin/bounties/${w.id}/resolve`, w.adminCookie, { outcome: 'taker', note: '可以' })
  const after = (await call(w.built, 'GET', `/api/bounties/${w.id}`, w.other)).json().bounty as { dispute: { status: string; resolution: { by: { id: string } } } }
  expect(after.dispute.status).toBe('resolved')
  expect(after.dispute.resolution.by.id).toBeTruthy()
  for (const cookie of [w.poster, w.taker, w.other]) {
    const detail = (await call(w.built, 'GET', `/api/bounties/${w.id}`, cookie)).json().bounty as { payouts: unknown[] }
    expect(detail.payouts).toEqual(resolved.json().payouts)
  }
  for (const cookie of [w.poster, w.taker]) {
    const notes = ((await call(w.built, 'GET', '/api/notifications', cookie)).json() as { notifications: { kind: string; body: string; target: { outcome: string } }[] }).notifications
    const note = notes.find((one) => one.kind === 'bounty_dispute_resolved')!
    expect(() => JSON.parse(note.body)).toThrow()
    expect(note.body).toContain('画')
    expect(note.body).toContain('可以')
    expect(note.target.outcome).toBe('taker')
  }
})

it('rejects everything but reading while disputed', async () => {
  const w = await world()
  const delivery = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/dispute`, w.poster, { statement: '不对' })
  expect((await call(w.built, 'POST', `/api/bounties/${w.id}/take`, w.other)).statusCode).toBe(409)
  expect((await call(w.built, 'POST', `/api/bounties/${w.id}/cancel`, w.poster)).statusCode).toBe(409)
  expect((await call(w.built, 'POST', `/api/bounties/${w.id}/settle`, w.poster, { deliveryId: delivery.id })).statusCode).toBe(409)
  expect((await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/reject`, w.poster, { reason: '不' })).statusCode).toBe(409)
  expect((await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/dispute`, w.poster, { statement: '再来' })).statusCode).toBe(409)
})

it('lets no party deliverer resolve, including another deliverer admin', async () => {
  const w = await world()
  const ref = await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')
  const first = (await deliver(w, [ref])).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${first.id}/dispute`, w.taker, { statement: '我交了' })
  w.built.db.raw.prepare("UPDATE users SET role = 'admin' WHERE id IN (?, ?)").run(w.posterId, w.takerId)
  expect((await call(w.built, 'POST', `/api/admin/bounties/${w.id}/resolve`, w.poster, { outcome: 'taker', note: 'x' })).statusCode).toBe(403)
  expect((await call(w.built, 'POST', `/api/admin/bounties/${w.id}/resolve`, w.taker, { outcome: 'taker', note: 'x' })).statusCode).toBe(403)
})

it('pays a 14-day dispute once when resolved at the same time', async () => {
  const w = await world()
  const delivery = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/dispute`, w.poster, { statement: '不对' })
  w.moving.advance(15 * DAY)
  await call(w.built, 'POST', `/api/admin/bounties/${w.id}/resolve`, w.adminCookie, { outcome: 'taker', note: '可以' })
  expect(expireBountiesForMint(w.built.mint, w.built.mint.now())).toBe(0)
  expect(w.built.mint.credits.balance('escrow')).toBe(0)
  expect(await balance(w.built, w.takerId)).toBe(10)
})

it('notifies each admin once with a stable notification id', async () => {
  const w = await world()
  const delivery = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/dispute`, w.poster, { statement: '不对' })
  let pushes = 0
  w.built.db.onNotification = () => { pushes += 1 }
  w.moving.advance(4 * DAY)
  expireBountiesForMint(w.built.mint, w.built.mint.now())
  const first = w.built.db.raw.prepare("SELECT id FROM notifications WHERE kind = 'bounty_admin_overdue' ORDER BY id").all() as { id: string }[]
  const firstPushes = pushes
  expireBountiesForMint(w.built.mint, w.built.mint.now())
  const second = w.built.db.raw.prepare("SELECT id FROM notifications WHERE kind = 'bounty_admin_overdue' ORDER BY id").all() as { id: string }[]
  expect(second).toEqual(first)
  expect(pushes).toBe(firstPushes)
})

it('lists sources without internal paths and paginates, and previews need a ref', async () => {
  const w = await world()
  await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')
  await source(w.built, w.taskId, 'b.txt', 'text/plain', 'b')
  const one = (await call(w.built, 'GET', `/api/bounties/${w.id}/sources?limit=1`, w.taker)).json() as { sources: Record<string, unknown>[]; nextCursor: string }
  expect(one.sources).toHaveLength(1)
  expect(one.sources[0]!.path).toBeUndefined()
  const two = (await call(w.built, 'GET', `/api/bounties/${w.id}/sources?limit=1&cursor=${one.nextCursor}`, w.taker)).json() as { sources: unknown[] }
  expect(two.sources).toHaveLength(1)
  expect((await call(w.built, 'GET', `/api/bounties/${w.id}/sources/preview`, w.taker)).statusCode).toBe(400)
})

it('lists pet artwork from gen_files and copies it', async () => {
  const w = await world()
  const itemId = 'pet-1'
  const file = path.join(w.built.config.dataDir, 'pet.PNG')
  await writeFile(file, 'png')
  w.built.db.raw.prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, content_hash, manifest, created_at) VALUES (?, 'character', ?, ?, 1, 'x', '{\"name\":\"灰猫\"}', 1)").run(itemId, w.posterId, w.posterId)
  w.built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES ('p1', ?, ?, '灰猫', 'mint', 'active', 1)").run(w.takerId, itemId)
  w.built.db.raw.prepare("INSERT INTO gen_files (id, path, name, mime, bytes, sha256, item_id, created_at) VALUES ('g1', ?, 'cat.PNG', 'image/png', 3, 'x', ?, 1)").run(file, itemId)
  const listed = (await call(w.built, 'GET', `/api/bounties/${w.id}/sources`, w.taker)).json().sources as { group: string; ref: string; mime: string }[]
  const pet = listed.find((one) => one.group === 'pets')
  expect(pet?.ref).toBe('pet:pet-1:cat.PNG')
  expect(pet?.mime).toBe('image/png')
  expect((await deliver(w, [pet!.ref])).statusCode).toBe(201)
})

it('returns the same work task and hangs it under the main conversation', async () => {
  const w = await world()
  const first = (await call(w.built, 'POST', `/api/bounties/${w.id}/work`, w.taker)).json() as { taskId: string; taskUrl: string }
  const second = (await call(w.built, 'POST', `/api/bounties/${w.id}/work`, w.taker)).json() as { taskId: string }
  expect(second.taskId).toBe(first.taskId)
  const task = w.built.db.raw.prepare('SELECT kind, parent_id FROM tasks WHERE id = ?').get(first.taskId) as { kind: string; parent_id: string }
  expect(task.kind).toBe('task')
  expect(task.parent_id).toBe(w.built.db.mainTask(w.takerId)!.id)
  expect((w.built.db.raw.prepare('SELECT task_id FROM bounty_takers WHERE bounty_id = ? AND user_id = ?').get(w.id, w.takerId) as { task_id: string }).task_id).toBe(first.taskId)
})

it('rejects another taker’s sources and preview', async () => {
  const w = await world()
  const ref = await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')
  const delivery = (await deliver(w, [ref])).json().delivery as { id: string }
  expect((await call(w.built, 'GET', `/api/bounties/${w.id}/sources`, w.other)).statusCode).toBe(403)
  expect((await call(w.built, 'GET', `/api/bounties/${w.id}/deliveries/${delivery.id}/preview`, w.other)).statusCode).toBe(403)
})

it('refuses a delivery that exceeds the remaining storage quota', async () => {
  const w = await world()
  const ref = await source(w.built, w.taskId, 'a.txt', 'text/plain', 'abc')
  w.built.db.raw.prepare("UPDATE users SET quota = ? WHERE id = ?").run(JSON.stringify({ maxStorageBytes: 1, maxConcurrentTasks: 4, maxCpu: 1, maxMemoryMb: 1 }), w.takerId)
  const response = await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries`, w.taker, { items: [{ kind: 'file', ref }] })
  expect(response.statusCode, response.body).toBe(413)
})

it('cleans the snapshot directory when the copy provider fails', async () => {
  const w = await world()
  const ref = await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')
  const { deliverBounty } = await import('../src/bounties/service.js')
  const ctx: import('../src/bounties/service.js').BountyCtx = {
    db: w.built.db, credits: w.built.mint.credits, tasks: w.built.tasks,
    artifactsDir: w.built.config.artifactsDir, bountyDir: path.join(w.built.config.dataDir, 'bounties'), mintMediaDir: w.built.config.mintMediaDir, dataDir: w.built.config.dataDir,
    sourceProviders: [{ kind: 'file' as const, owns: () => true, list: async () => [], resolve: async () => ({ kind: 'file' as const, ref: 'fake:1', name: 'f', mime: 'text/plain', bytes: 1, group: 'task' as const, path: ref, createdAt: new Date().toISOString() }), copy: async () => { throw new Error('disk') } }],
    now: () => w.built.mint.now(), tx: (work) => w.built.mint.tx(work),
  }
  await expect(deliverBounty(ctx, w.takerId, w.id, { items: [{ kind: 'file', ref: 'fake:1' }] })).rejects.toMatchObject({ statusCode: 503 })
  const root = path.join(w.built.config.dataDir, 'bounties', w.id)
  expect(w.built.db.raw.prepare('SELECT COUNT(*) AS n FROM bounty_deliveries WHERE bounty_id = ?').get(w.id)).toEqual({ n: 0 })
  expect(await (await import('node:fs/promises')).readdir(root).catch(() => [])).toEqual([])
})

it('previews a page snapshot after the original page is gone', async () => {
  const w = await world()
  const page = 'ab'.repeat(8)
  const dir = path.join(w.built.config.artifactsDir, 'pages', page, 'v1')
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, 'index.html'), '<h1>x</h1>')
  w.built.db.raw.prepare('INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)').run(page, w.takerId, '页')
  w.built.db.raw.prepare("INSERT INTO page_versions (page_id, version, created_at, bytes, status) VALUES (?, 1, 1, 10, 'final')").run(page)
  const delivery = (await deliver(w, [`${page}@1`])).json().delivery as { id: string; items: { id: string }[] }
  await w.built.db.raw.prepare('DELETE FROM page_versions WHERE page_id = ?').run(page)
  await w.built.db.raw.prepare('DELETE FROM pages WHERE id = ?').run(page)
  await (await import('node:fs/promises')).rm(dir, { recursive: true, force: true })
  const preview = await call(w.built, 'GET', `/api/bounties/${w.id}/deliveries/${delivery.id}/preview`, w.poster)
  expect(preview.statusCode).toBe(200)
  expect((preview.json().items as { previewUrl: string | null }[])[0]!.previewUrl).toMatch(/^http/)
})

it('splits a half ruling across the best and suitable deliveries and zeroes escrow', async () => {
  const w = await world()
  await call(w.built, 'POST', `/api/bounties/${w.id}/take`, w.other)
  w.built.db.ensureMainTask(await userIdOf(w.built, 'other'))
  const otherTask = (await call(w.built, 'POST', `/api/bounties/${w.id}/work`, w.other)).json().taskId as string
  const first = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  const otherRef = await source(w.built, otherTask, 'b.txt', 'text/plain', 'b')
  const second = (await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries`, w.other, { items: [{ kind: 'file', ref: otherRef }] })).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${first.id}/dispute`, w.poster, { statement: '不对' })
  const resolved = await call(w.built, 'POST', `/api/admin/bounties/${w.id}/resolve`, w.adminCookie, { outcome: 'half', note: '各一半' })
  expect(resolved.statusCode, resolved.body).toBe(200)
  const payouts = resolved.json().payouts as { to: unknown; amount: number }[]
  expect(payouts.reduce((sum, one) => sum + one.amount, 0)).toBe(10)
  expect(w.built.mint.credits.balance('escrow')).toBe(0)
  expect(w.built.db.raw.prepare("SELECT 1 FROM credit_entries WHERE account_id = ? AND reason = 'bounty_refund'").get(`user:${w.posterId}`)).toBeTruthy()
  const posterEntries = (await call(w.built, 'GET', '/api/mint/credits/entries', w.poster)).json().entries as { amount: number; business: string; status: string; ref: string }[]
  const refund = posterEntries.find((one) => one.ref === w.id && one.amount > 0)
  expect(refund).toMatchObject({ amount: 5, business: '悬赏退回', status: 'settled' })
  const takerEntries = (await call(w.built, 'GET', '/api/mint/credits/entries', w.taker)).json().entries as { amount: number; business: string; status: string; ref: string }[]
  const otherEntries = (await call(w.built, 'GET', '/api/mint/credits/entries', w.other)).json().entries as { amount: number; status: string; ref: string }[]
  const earned = [...takerEntries, ...otherEntries].filter((one) => one.ref === w.id && one.amount > 0)
  expect(earned.reduce((sum, one) => sum + one.amount, 0)).toBe(5)
  expect(earned.every((one) => one.status === 'settled')).toBe(true)
  expect(takerEntries.find((one) => one.ref === w.id && one.amount > 0)).toMatchObject({ amount: 4, business: '悬赏入账' })
  expect(await balance(w.built, w.posterId)).toBe(45)
  expect(await balance(w.built, w.takerId)).toBe(4)
  expect(await balance(w.built, await userIdOf(w.built, 'other'))).toBe(1)
  for (const cookie of [w.poster, w.taker]) {
    const notes = ((await call(w.built, 'GET', '/api/notifications', cookie)).json() as { notifications: { kind: string; body: string; target: { outcome: string } }[] }).notifications
    const note = notes.find((one) => one.kind === 'bounty_dispute_resolved')!
    expect(() => JSON.parse(note.body)).toThrow()
    expect(note.body).toContain('画')
    expect(note.body).toContain('各一半')
    expect(note.target.outcome).toBe('half')
  }
  const rows = w.built.db.raw.prepare('SELECT id, status FROM bounties WHERE id = ?').get(w.id) as { id: string; status: string }
  expect(rows.status).toBe('part_settled')
  for (const cookie of [w.poster, w.taker, w.other]) {
    const shown = (await call(w.built, 'GET', `/api/bounties/${w.id}`, cookie)).json().bounty as { payouts: unknown[] }
    expect(shown.payouts).toEqual(resolved.json().payouts)
  }
  expect(second.id).toBeTruthy()
})

it('requires a description and accepts null optional fields', async () => {
  const w = await world()
  expect((await call(w.built, 'POST', '/api/bounties', w.poster, { title: 'x', reward: 1 })).statusCode).toBe(400)
  const made = await call(w.built, 'POST', '/api/bounties', w.poster, { title: 'x', description: 'd', reward: 1, desiredForm: null })
  expect(made.statusCode).toBe(201)
  expect((made.json().bounty as { desiredForm: unknown }).desiredForm).toBeNull()
})

it('refuses a late admin ruling after auto half', async () => {
  const w = await world()
  const delivery = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/dispute`, w.poster, { statement: '不对' })
  w.moving.advance(15 * DAY)
  expect(expireBountiesForMint(w.built.mint, w.built.mint.now())).toBe(1)
  expect((await call(w.built, 'POST', `/api/admin/bounties/${w.id}/resolve`, w.adminCookie, { outcome: 'taker', note: '晚' })).statusCode).toBe(409)
  expect(w.built.mint.credits.balance('escrow')).toBe(0)
})

it('blocks another deliverer who is an admin from ruling', async () => {
  const w = await world()
  await user(w.built, w.adminCookie, 'third')
  const thirdId = await userIdOf(w.built, 'third')
  const third = await login(w.built, 'third')
  await call(w.built, 'POST', `/api/bounties/${w.id}/take`, third)
  w.built.db.ensureMainTask(thirdId)
  const thirdTask = (await call(w.built, 'POST', `/api/bounties/${w.id}/work`, third)).json().taskId as string
  const first = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  const ref = await source(w.built, thirdTask, 'b.txt', 'text/plain', 'b')
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries`, third, { items: [{ kind: 'file', ref }] })
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${first.id}/dispute`, w.poster, { statement: '不对' })
  w.built.db.raw.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(thirdId)
  expect((await call(w.built, 'POST', `/api/admin/bounties/${w.id}/resolve`, third, { outcome: 'taker', note: 'x' })).statusCode).toBe(403)
})

it('rejects a delivery cancelled while its snapshot is copying', async () => {
  const w = await world()
  const ref = await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')
  const { deliverBounty } = await import('../src/bounties/service.js')
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const ctx: import('../src/bounties/service.js').BountyCtx = {
    db: w.built.db, credits: w.built.mint.credits, tasks: w.built.tasks, artifactsDir: w.built.config.artifactsDir,
    bountyDir: path.join(w.built.config.dataDir, 'bounties'), mintMediaDir: w.built.config.mintMediaDir, dataDir: w.built.config.dataDir,
    sourceProviders: [{ kind: 'file', owns: () => true, list: async () => [], resolve: async () => ({ kind: 'file', ref: 'fake:1', name: 'a.txt', mime: 'text/plain', bytes: 1, group: 'task', path: ref, createdAt: new Date().toISOString() }), copy: async (_one: unknown, destination: string) => { await gate; await (await import('node:fs/promises')).writeFile(destination, 'a'); return 1 } }],
    now: () => w.built.mint.now(), tx: (work) => w.built.mint.tx(work),
  }
  const running = deliverBounty(ctx, w.takerId, w.id, { items: [{ kind: 'file', ref: 'fake:1' }] })
  await new Promise((resolve) => setTimeout(resolve, 20))
  w.built.db.raw.prepare("UPDATE bounties SET status = 'cancelled' WHERE id = ?").run(w.id)
  release()
  await expect(running).rejects.toMatchObject({ statusCode: 409 })
  expect(await (await import('node:fs/promises')).readdir(path.join(w.built.config.dataDir, 'bounties', w.id)).catch(() => [])).toEqual([])
})

it('accepts one of two concurrent deliveries from the same person', async () => {
  const w = await world()
  const one = await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')
  const two = await source(w.built, w.taskId, 'b.txt', 'text/plain', 'b')
  const results = await Promise.allSettled([
    call(w.built, 'POST', `/api/bounties/${w.id}/deliveries`, w.taker, { items: [{ kind: 'file', ref: one }] }),
    call(w.built, 'POST', `/api/bounties/${w.id}/deliveries`, w.taker, { items: [{ kind: 'file', ref: two }] }),
  ])
  const settled = results.map((one) => one.status === 'fulfilled' ? one.value : null)
  expect(settled.filter((one) => one?.statusCode === 201)).toHaveLength(1)
  expect(settled.filter((one) => one?.statusCode === 409)).toHaveLength(1)
})

it('folds a whole cancellation refund into one activity row', async () => {
  const w = await world()
  const id = ((await call(w.built, 'POST', '/api/bounties', w.poster, { title: '撤', description: 'd', reward: 5 })).json().bounty as { id: string }).id
  await call(w.built, 'POST', `/api/bounties/${id}/cancel`, w.poster)
  const entries = (await call(w.built, 'GET', '/api/mint/credits/entries', w.poster)).json().entries as { amount: number; business: string; status: string; ref: string }[]
  const rows = entries.filter((one) => one.ref === id)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ amount: -5, business: '悬赏退回', status: 'refunded' })
  const shown = (await call(w.built, 'GET', `/api/bounties/${id}`, w.taker)).json().bounty as { payouts: { amount: number; reason: string }[] }
  expect(shown.payouts).toEqual([{ to: 'poster', amount: 5, reason: 'refund' }])
})

it('resolves the oldest deliverable when the user has more than 200', async () => {
  const w = await world()
  const file = path.join(w.built.config.storageRoot, 'ancient.txt')
  await writeFile(file, 'x')
  for (let i = 0; i < 201; i += 1) w.built.db.raw.prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)').run(`many-${i}`, w.taskId, file, `f${i}.txt`, 'text/plain', 1 + i)
  expect((await deliver(w, ['deliverable:many-0'])).statusCode).toBe(201)
  const second = ((await call(w.built, 'POST', '/api/bounties', w.poster, { title: '二', description: 'd', reward: 1 })).json().bounty as { id: string }).id
  await call(w.built, 'POST', `/api/bounties/${second}/take`, w.taker)
  await call(w.built, 'POST', `/api/bounties/${second}/work`, w.taker)
  expect((await call(w.built, 'POST', `/api/bounties/${second}/deliveries`, w.taker, { items: [{ kind: 'file', ref: 'deliverable:nope' }] })).statusCode).toBe(404)
})

it('marks the notice sent even when no admin exists', async () => {
  const w = await world()
  const delivery = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/dispute`, w.poster, { statement: '不对' })
  w.built.db.raw.prepare("UPDATE users SET role = 'member'").run()
  w.moving.advance(4 * DAY)
  expireBountiesForMint(w.built.mint, w.built.mint.now())
  const row = w.built.db.raw.prepare('SELECT overdue_notified_at FROM bounty_disputes WHERE bounty_id = ?').get(w.id) as { overdue_notified_at: number | null }
  expect(row.overdue_notified_at).not.toBeNull()
})

it('reports odd half payouts from the ledger with the exact total', async () => {
  const w = await world()
  const id = ((await call(w.built, 'POST', '/api/bounties', w.poster, { title: '奇数', description: 'd', reward: 3 })).json().bounty as { id: string }).id
  await call(w.built, 'POST', `/api/bounties/${id}/take`, w.taker)
  await call(w.built, 'POST', `/api/bounties/${id}/work`, w.taker)
  const ref = await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')
  const delivery = (await call(w.built, 'POST', `/api/bounties/${id}/deliveries`, w.taker, { items: [{ kind: 'file', ref }] })).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${id}/deliveries/${delivery.id}/dispute`, w.poster, { statement: '不对' })
  const resolved = await call(w.built, 'POST', `/api/admin/bounties/${id}/resolve`, w.adminCookie, { outcome: 'half', note: '一半' })
  const expected = resolved.json().payouts as { amount: number }[]
  expect(expected.reduce((sum, one) => sum + one.amount, 0)).toBe(3)
  const shown = (await call(w.built, 'GET', `/api/bounties/${id}`, w.other)).json().bounty as { payouts: { amount: number }[] }
  expect(shown.payouts).toEqual(expected)
})

it('rejects another user’s real deliverable and page version, and resolves early page versions past 200', async () => {
  const w = await world()
  const otherTask = 'other-task'
  const otherId = (await userIdOf(w.built, 'other'))
  w.built.db.createTask({ id: otherTask, userId: otherId, title: 'o', prompt: 'o', status: 'done' })
  const file = path.join(w.built.config.storageRoot, 'foreign.txt')
  await writeFile(file, 'x')
  w.built.db.raw.prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, 1, ?, 1)').run('foreign', otherTask, file, 'f.txt', 'text/plain')
  const page = 'cd'.repeat(8)
  const dir = path.join(w.built.config.artifactsDir, 'pages', page)
  w.built.db.raw.prepare('INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, 201, 1, 1)').run(page, otherId, '外')
  for (let i = 1; i <= 201; i += 1) w.built.db.raw.prepare("INSERT INTO page_versions (page_id, version, created_at, bytes, status) VALUES (?, ?, 1, 1, 'final')").run(page, i)
  await mkdir(path.join(dir, 'v1'), { recursive: true }); await writeFile(path.join(dir, 'v1', 'index.html'), 'x')
  const make = async () => ((await call(w.built, 'POST', '/api/bounties', w.poster, { title: 'x', description: 'd', reward: 1 })).json().bounty as { id: string }).id
  const a = await make(); await call(w.built, 'POST', `/api/bounties/${a}/take`, w.taker); await call(w.built, 'POST', `/api/bounties/${a}/work`, w.taker)
  expect((await call(w.built, 'POST', `/api/bounties/${a}/deliveries`, w.taker, { items: [{ kind: 'file', ref: 'deliverable:foreign' }] })).statusCode).toBe(404)
  expect((await call(w.built, 'POST', `/api/bounties/${a}/deliveries`, w.taker, { items: [{ kind: 'page_version', ref: `${page}@1` }] })).statusCode).toBe(404)
  const own = 'ee'.repeat(8)
  w.built.db.raw.prepare('INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, 201, 1, 1)').run(own, w.takerId, '我')
  for (let i = 1; i <= 201; i += 1) w.built.db.raw.prepare("INSERT INTO page_versions (page_id, version, created_at, bytes, status) VALUES (?, ?, 1, 1, 'final')").run(own, i)
  await mkdir(path.join(w.built.config.artifactsDir, 'pages', own, 'v1'), { recursive: true })
  await writeFile(path.join(w.built.config.artifactsDir, 'pages', own, 'v1', 'index.html'), 'x')
  expect((await call(w.built, 'POST', `/api/bounties/${a}/deliveries`, w.taker, { items: [{ kind: 'page_version', ref: `${own}@1` }] })).statusCode).toBe(201)
})

it('writes a readable notice for a poster ruling', async () => {
  const w = await world()
  const delivery = (await deliver(w, [await source(w.built, w.taskId, 'a.txt', 'text/plain', 'a')])).json().delivery as { id: string }
  await call(w.built, 'POST', `/api/bounties/${w.id}/deliveries/${delivery.id}/dispute`, w.taker, { statement: '交' })
  const resolved = await call(w.built, 'POST', `/api/admin/bounties/${w.id}/resolve`, w.adminCookie, { outcome: 'poster', note: '退回' })
  for (const cookie of [w.poster, w.taker, w.other]) {
    const detail = (await call(w.built, 'GET', `/api/bounties/${w.id}`, cookie)).json().bounty as { payouts: unknown[] }
    expect(detail.payouts).toEqual(resolved.json().payouts)
  }
  for (const cookie of [w.poster, w.taker]) {
    const notes = ((await call(w.built, 'GET', '/api/notifications', cookie)).json() as { notifications: { kind: string; body: string; target: { outcome: string } }[] }).notifications
    const note = notes.find((one) => one.kind === 'bounty_dispute_resolved')!
    expect(() => JSON.parse(note.body)).toThrow()
    expect(note.body).toContain('画')
    expect(note.body).toContain('退回')
    expect(note.target.outcome).toBe('poster')
  }
})
