import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { cleanupBounties, expireBountiesForMint } from '../src/bounties/service.js'
import { admin, balance, call, cleanup, clock, fakeAgent, grant, harness, user, userIdOf } from './mint-helpers.js'

import { nextBountyWake } from '../src/bounties/schedule.js'
vi.setConfig({ testTimeout: 60_000 })
afterEach(cleanup)
const DAY = 86_400_000

it('runs a general bounty from publish to payment, including snapshots and a dispute', async () => {
  const moving = clock()
  const built = await harness({ agent: fakeAgent(), clock: moving, config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
  const adminCookie = await admin(built)
  await user(built, adminCookie, 'poster')
  await user(built, adminCookie, 'taker')
  await user(built, adminCookie, 'other')
  const posterId = await userIdOf(built, 'poster')
  const takerId = await userIdOf(built, 'taker')
  const otherId = await userIdOf(built, 'other')
  const poster = await (await import('./mint-helpers.js')).login(built, 'poster')
  const taker = await (await import('./mint-helpers.js')).login(built, 'taker')
  const other = await (await import('./mint-helpers.js')).login(built, 'other')
  await grant(built, adminCookie, posterId, 50)

  const created = await call(built, 'POST', '/api/bounties', poster, { title: '做个网页', description: '两张截图', reward: 10, days: 7 })
  expect(created.statusCode).toBe(201)
  const id = (created.json().bounty as { id: string }).id
  expect((await call(built, 'GET', `/api/bounties/${id}`, other)).json().bounty).toMatchObject({ payouts: [] })

  expect((await call(built, 'POST', `/api/bounties/${id}/take`, taker)).statusCode).toBe(200)
  built.db.ensureMainTask(takerId)
  const worked = await call(built, 'POST', `/api/bounties/${id}/work`, taker)
  expect(worked.statusCode).toBe(200)
  const taskId = worked.json().taskId as string
  expect(worked.json().taskUrl).toBe(`/t/${taskId}`)

  const file = path.join(built.config.storageRoot, 'cat.txt')
  await writeFile(file, '一只猫')
  const deliverable = 'd1'
  built.db.raw.prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(deliverable, taskId, file, 'cat.txt', 9, 'text/plain', Date.now())
  const page = 'ab'.repeat(8)
  const versionDir = path.join(built.config.artifactsDir, 'pages', page, 'v1')
  await mkdir(versionDir, { recursive: true })
  await writeFile(path.join(versionDir, 'index.html'), '<h1>猫</h1>')
  built.db.raw.prepare('INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)').run(page, takerId, '猫页', 1, 1)
  built.db.raw.prepare("INSERT INTO page_versions (page_id, version, created_at, bytes, status) VALUES (?, 1, ?, 15, 'final')").run(page, Date.now())

  const sourceList = await call(built, 'GET', `/api/bounties/${id}/sources`, taker)
  expect((sourceList.json().sources as unknown[]).length).toBe(2)
  const beforeFile = await call(built, 'GET', `/api/bounties/${id}/sources/preview?kind=file&ref=deliverable:${deliverable}`, taker)
  expect(beforeFile.json().previewUrl).toBe(`/api/deliverables/id/${deliverable}/preview`)
  const beforePage = await call(built, 'GET', `/api/bounties/${id}/sources/preview?kind=page_version&ref=${page}@1`, taker)
  expect(beforePage.json().previewUrl).toMatch(/^http/)

  const delivered = await call(built, 'POST', `/api/bounties/${id}/deliveries`, taker, { items: [{ kind: 'file', ref: `deliverable:${deliverable}` }, { kind: 'page_version', ref: `${page}@1` }], note: '两件' })
  expect(delivered.statusCode).toBe(201)
  const delivery = delivered.json().delivery as { id: string; items: { id: string; kind: string }[] }
  expect(delivery.items.map((one) => one.kind)).toEqual(['file', 'page'])

  expect((await call(built, 'GET', `/api/bounties/${id}/deliveries/${delivery.id}/preview`, other)).statusCode).toBe(403)
  const preview = await call(built, 'GET', `/api/bounties/${id}/deliveries/${delivery.id}/preview`, poster)
  expect(preview.statusCode).toBe(200)
  const items = preview.json().items as { id: string; previewUrl: string | null }[]
  expect(items[0]!.previewUrl).toContain('/api/bounties/')
  expect(items[1]!.previewUrl).toMatch(/^http/)
  const fileItem = items[0]!
  await rm(file)
  const body = await built.app.inject({ method: 'GET', url: `/api/bounties/${id}/deliveries/${delivery.id}/items/${fileItem.id}`, headers: { cookie: poster } })
  expect(body.statusCode).toBe(200)
  expect(body.body).toBe('一只猫')

  expect((await call(built, 'POST', `/api/bounties/${id}/deliveries/${delivery.id}/download`, poster)).statusCode).toBe(409)
  moving.advance(8 * DAY)
  const dispute = await call(built, 'POST', `/api/bounties/${id}/deliveries/${delivery.id}/dispute`, poster, { statement: '颜色不对' })
  expect(dispute.statusCode, dispute.body).toBe(201)
  expect((built.db.raw.prepare('SELECT status FROM bounties WHERE id = ?').get(id) as { status: string }).status).toBe('disputed')
  expect((await call(built, 'GET', `/api/bounties/${id}`, other)).json().bounty).toMatchObject({ payouts: [] })
  const listed = await call(built, 'GET', `/api/bounties/${id}/deliveries`, other)
  expect(listed.statusCode).toBe(200)
  const brief = (listed.json().deliveries as Record<string, unknown>[])[0]!
  expect(brief.items).toBeUndefined()
  expect(brief.note).toBeUndefined()
  const detail = await call(built, 'GET', `/api/admin/bounties/${id}`, adminCookie)
  expect(detail.statusCode).toBe(200)
  expect((detail.json().delivery as { items: unknown[] }).items).toHaveLength(2)
  expect((detail.json().dispute as { statements: unknown[] }).statements).toHaveLength(1)
  moving.advance(4 * DAY)
  expireBountiesForMint(built.mint, built.mint.now())
  const overdue = (built.db.raw.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'bounty_admin_overdue'").get() as { n: number }).n
  expect(overdue).toBeGreaterThan(0)
  expireBountiesForMint(built.mint, built.mint.now())
  expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'bounty_admin_overdue'").get() as { n: number }).n).toBe(overdue)
  const reply = await call(built, 'POST', `/api/bounties/${id}/dispute/statement`, taker, { statement: '按描述做的' })
  expect(reply.statusCode).toBe(200)
  moving.advance(6 * DAY)
  expect(expireBountiesForMint(built.mint, built.mint.now())).toBe(0)

  built.db.raw.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(posterId)
  expect((await call(built, 'POST', `/api/admin/bounties/${id}/resolve`, poster, { outcome: 'poster', note: '自己' })).statusCode).toBe(403)
  const resolved = await call(built, 'POST', `/api/admin/bounties/${id}/resolve`, adminCookie, { outcome: 'taker', note: '成品符合要求' })
  expect(resolved.statusCode, resolved.body).toBe(200)
  expect(await balance(built, takerId)).toBe(10)
  const resolvedDetail = await call(built, 'GET', `/api/admin/bounties/${id}`, adminCookie)
  expect((resolvedDetail.json().delivery as { items: unknown[] }).items).toHaveLength(2)
  expect(await balance(built, posterId)).toBe(40)
  expect((built.db.raw.prepare("SELECT 1 FROM notifications WHERE kind = 'bounty_dispute_resolved'").get())).toBeTruthy()

  const download = await call(built, 'POST', `/api/bounties/${id}/deliveries/${delivery.id}/download`, poster)
  expect(download.statusCode).toBe(200)
  const zip = await built.app.inject({ method: 'GET', url: download.json().url as string, headers: { cookie: poster } })
  expect(zip.statusCode).toBe(200)
  expect(zip.headers['content-type']).toBe('application/zip')
})

it('returns an all-rejected bounty and removes snapshots after 30 days', async () => {
  const moving = clock()
  const built = await harness({ agent: fakeAgent(), clock: moving, config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
  const adminCookie = await admin(built)
  await user(built, adminCookie, 'poster')
  await user(built, adminCookie, 'taker')
  await user(built, adminCookie, 'other')
  const posterId = await userIdOf(built, 'poster')
  const takerId = await userIdOf(built, 'taker')
  const poster = await (await import('./mint-helpers.js')).login(built, 'poster')
  const taker = await (await import('./mint-helpers.js')).login(built, 'taker')
  const other = await (await import('./mint-helpers.js')).login(built, 'other')
  await grant(built, adminCookie, posterId, 20)
  const id = ((await call(built, 'POST', '/api/bounties', poster, { title: '画图', description: '一张', reward: 10, days: 7 })).json().bounty as { id: string }).id
  await call(built, 'POST', `/api/bounties/${id}/take`, taker)
  built.db.ensureMainTask(takerId)
  const taskId = (await call(built, 'POST', `/api/bounties/${id}/work`, taker)).json().taskId as string
  const file = path.join(built.config.storageRoot, 'x.txt')
  await writeFile(file, 'x')
  built.db.raw.prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('d', taskId, file, 'x.txt', 1, 'text/plain', Date.now())
  const delivery = (await call(built, 'POST', `/api/bounties/${id}/deliveries`, taker, { items: [{ kind: 'file', ref: 'deliverable:d' }] })).json().delivery as { id: string }
  await call(built, 'POST', `/api/bounties/${id}/deliveries/${delivery.id}/reject`, poster, { reason: '太小' })
  moving.advance(14 * DAY)
  expect(expireBountiesForMint(built.mint, built.mint.now())).toBe(1)
  expect(await balance(built, posterId)).toBe(20)
  for (const cookie of [poster, taker, other]) {
    expect((await call(built, 'GET', `/api/bounties/${id}`, cookie)).json().bounty).toMatchObject({ payouts: [{ to: 'poster', amount: 10, reason: 'refund' }] })
  }
  await new Promise((done) => setTimeout(done, 20))
  const root = path.join(built.config.dataDir, 'bounties', id)
  expect(existsSync(root)).toBe(true)
  await rm(root, { recursive: true, force: true })
  const cache = path.join(built.config.dataDir, 'bounties', 'cache')
  await mkdir(cache, { recursive: true })
  await writeFile(path.join(cache, 'old.png'), 'x')
  await writeFile(path.join(cache, 'new.png'), 'x')
  await utimes(path.join(cache, 'old.png'), new Date(Date.now() - 2 * DAY), new Date(Date.now() - 2 * DAY))
  moving.advance(31 * DAY)
  expect(await cleanupBounties(built.db, path.join(built.config.dataDir, 'bounties'), built.mint.now())).toBe(1)
  expect(existsSync(root)).toBe(false)
  expect(built.db.raw.prepare('SELECT COUNT(*) AS n FROM bounty_delivery_items').get()).toEqual({ n: 0 })
  expect(nextBountyWake(built.db).cleanupAt).toBeNull()
  expect(existsSync(path.join(cache, 'old.png'))).toBe(false)
  expect(existsSync(path.join(cache, 'new.png'))).toBe(true)
})

it('gives each side half when a dispute waits 14 days', async () => {
  const moving = clock()
  const built = await harness({ agent: fakeAgent(), clock: moving, config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
  const adminCookie = await admin(built)
  await user(built, adminCookie, 'poster')
  await user(built, adminCookie, 'taker')
  const posterId = await userIdOf(built, 'poster')
  const takerId = await userIdOf(built, 'taker')
  const poster = await (await import('./mint-helpers.js')).login(built, 'poster')
  const taker = await (await import('./mint-helpers.js')).login(built, 'taker')
  await grant(built, adminCookie, posterId, 50)
  const id = ((await call(built, 'POST', '/api/bounties', poster, { title: '画图', description: '一张', reward: 10, days: 7 })).json().bounty as { id: string }).id
  await call(built, 'POST', `/api/bounties/${id}/take`, taker)
  built.db.ensureMainTask(takerId)
  const taskId = (await call(built, 'POST', `/api/bounties/${id}/work`, taker)).json().taskId as string
  const file = path.join(built.config.storageRoot, 'y.txt')
  await writeFile(file, 'y')
  built.db.raw.prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('dy', taskId, file, 'y.txt', 1, 'text/plain', Date.now())
  const delivery = (await call(built, 'POST', `/api/bounties/${id}/deliveries`, taker, { items: [{ kind: 'file', ref: 'deliverable:dy' }] })).json().delivery as { id: string }
  await call(built, 'POST', `/api/bounties/${id}/deliveries/${delivery.id}/dispute`, taker, { statement: '做好了' })
  moving.advance(14 * DAY + 1)
  expect(expireBountiesForMint(built.mint, built.mint.now())).toBe(1)
  expect(await balance(built, posterId)).toBe(45)
  expect(await balance(built, takerId)).toBe(5)
  expect((built.db.raw.prepare('SELECT status FROM bounties WHERE id = ?').get(id) as { status: string }).status).toBe('part_settled')
})

it('auto-settles to the only suitable delivery after 7 days', async () => {
  const moving = clock()
  const built = await harness({ agent: fakeAgent(), clock: moving, config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
  const adminCookie = await admin(built)
  await user(built, adminCookie, 'poster')
  await user(built, adminCookie, 'taker')
  await user(built, adminCookie, 'other')
  const posterId = await userIdOf(built, 'poster')
  const takerId = await userIdOf(built, 'taker')
  const poster = await (await import('./mint-helpers.js')).login(built, 'poster')
  const taker = await (await import('./mint-helpers.js')).login(built, 'taker')
  const other = await (await import('./mint-helpers.js')).login(built, 'other')
  await grant(built, adminCookie, posterId, 50)
  const id = ((await call(built, 'POST', '/api/bounties', poster, { title: '画图', description: '一张', reward: 10, days: 7 })).json().bounty as { id: string }).id
  await call(built, 'POST', `/api/bounties/${id}/take`, taker)
  built.db.ensureMainTask(takerId)
  const taskId = (await call(built, 'POST', `/api/bounties/${id}/work`, taker)).json().taskId as string
  const file = path.join(built.config.storageRoot, 'z.txt')
  await writeFile(file, 'z')
  built.db.raw.prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('dz', taskId, file, 'z.txt', 1, 'text/plain', Date.now())
  await call(built, 'POST', `/api/bounties/${id}/deliveries`, taker, { items: [{ kind: 'file', ref: 'deliverable:dz' }] })
  moving.advance(14 * DAY + 1)
  expect(expireBountiesForMint(built.mint, built.mint.now())).toBe(1)
  expect((built.db.raw.prepare('SELECT status FROM bounties WHERE id = ?').get(id) as { status: string }).status).toBe('settled')
  expect(await balance(built, posterId)).toBe(40)
  expect(await balance(built, takerId)).toBe(10)
  for (const cookie of [poster, taker, other]) {
    const detail = (await call(built, 'GET', `/api/bounties/${id}`, cookie)).json().bounty as { payouts: { amount: number; reason: string }[] }
    expect(detail.payouts.reduce((sum, one) => sum + one.amount, 0)).toBe(10)
    expect(detail.payouts).toHaveLength(1)
    expect(detail.payouts[0]!.reason).toBe('best')
  }
})

it('copies from an injected source without touching the page store', async () => {
  const built = await harness({ agent: fakeAgent(), config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
  const adminCookie = await admin(built)
  await user(built, adminCookie, 'pos')
  await user(built, adminCookie, 'tak')
  const posterId = await userIdOf(built, 'pos')
  const takerId = await userIdOf(built, 'tak')
  await grant(built, adminCookie, posterId, 10)
  const { createBounty, takeBounty, deliverBounty } = await import('../src/bounties/service.js')
  const id = createBounty(built.mint, posterId, { title: '假来源', description: '一件', reward: 5 }).id
  takeBounty(built.mint, takerId, id)
  const source = path.join(built.config.storageRoot, 'fake.bin')
  await writeFile(source, 'fake')
  const ctx: import('../src/bounties/service.js').BountyCtx = {
    db: built.db, credits: built.mint.credits, tasks: built.tasks,
    artifactsDir: built.config.artifactsDir, bountyDir: path.join(built.config.dataDir, 'bounties'), mintMediaDir: built.config.mintMediaDir,
    sourceProviders: [{
      kind: 'file' as const, owns: (ref: string) => ref.startsWith('fake:'),
      list: async () => [{ kind: 'file' as const, ref: 'fake:1', name: 'fake.bin', mime: 'application/octet-stream', bytes: 4, group: 'task' as const, path: source, createdAt: new Date().toISOString() }],
      resolve: async () => ({ kind: 'file' as const, ref: 'fake:1', name: 'fake.bin', mime: 'application/octet-stream', bytes: 4, group: 'task' as const, path: source, createdAt: new Date().toISOString() }),
      copy: async (_one: unknown, destination: string) => { await (await import('node:fs/promises')).copyFile(source, destination); return 4 },
    }],
    now: () => built.mint.now(), tx: (work) => built.mint.tx(work),
  }
  const delivery = await deliverBounty(ctx, takerId, id, { items: [{ kind: 'file', ref: 'fake:1' }] }) as { items: { name: string }[] }
  expect(delivery.items.map((one) => one.name)).toEqual(['fake.bin'])
  expect(existsSync(source)).toBe(true)
})

it('removes an existing snapshot directory on cleanup', async () => {
  const built = await harness({ agent: fakeAgent(), config: { dataDir: path.join(os.tmpdir(), `atelier-bounty-${randomUUID()}`) } })
  const adminCookie = await admin(built)
  await user(built, adminCookie, 'pos')
  await user(built, adminCookie, 'tak')
  const posterId = await userIdOf(built, 'pos')
  const takerId = await userIdOf(built, 'tak')
  const poster = await (await import('./mint-helpers.js')).login(built, 'pos')
  const taker = await (await import('./mint-helpers.js')).login(built, 'tak')
  await grant(built, adminCookie, posterId, 10)
  const id = ((await call(built, 'POST', '/api/bounties', poster, { title: 'x', description: 'd', reward: 5 })).json().bounty as { id: string }).id
  await call(built, 'POST', `/api/bounties/${id}/take`, taker)
  built.db.ensureMainTask(takerId)
  const taskId = (await call(built, 'POST', `/api/bounties/${id}/work`, taker)).json().taskId as string
  const file = path.join(built.config.storageRoot, 'z.txt')
  await writeFile(file, 'z')
  built.db.raw.prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, 1, ?, 1)').run('dz', taskId, file, 'z.txt', 'text/plain')
  const delivery = (await call(built, 'POST', `/api/bounties/${id}/deliveries`, taker, { items: [{ kind: 'file', ref: 'deliverable:dz' }] })).json().delivery as { id: string }
  await call(built, 'POST', `/api/bounties/${id}/deliveries/${delivery.id}/reject`, poster, { reason: '不' })
  const root = path.join(built.config.dataDir, 'bounties', id)
  expect(existsSync(root)).toBe(true)
  // Force the terminal timestamp past the 30-day window.
  built.db.raw.prepare('UPDATE bounties SET status = ?, updated_at = ? WHERE id = ?').run('expired', Date.now() - 31 * DAY, id)
  expect(await cleanupBounties(built.db, path.join(built.config.dataDir, 'bounties'), Date.now())).toBe(1)
  expect(existsSync(root)).toBe(false)
})
