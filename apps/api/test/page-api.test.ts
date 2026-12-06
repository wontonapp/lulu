import { afterAll, describe, expect, it, vi } from 'vitest'

import { admin, guest, harness as build, user } from './mint-helpers.js'

vi.mock('../src/pages/model.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/pages/model.js')>()
  return { ...original, askPageModel: vi.fn(async () => ({ text: 'pong', usage: { inputTokens: 12, outputTokens: 2 }, reported: true })) }
})

const built = await build({ config: { pageModelPerHour: 30 } })
afterAll(async () => {
  await built.app.close()
})

const adminCookie = await admin(built)

let seq = 0

async function page(owner: string, manifest: Record<string, unknown> = {}) {
  const id = `page-${++seq}-${Date.now()}`
  const now = Date.now()
  built.db.raw.prepare('INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)').run(id, owner, '测试页', now, now)
  built.db.raw
    .prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, manifest_json) VALUES (?, 1, ?, 10, ?)')
    .run(id, now, JSON.stringify({ title: '测试页', capabilities: manifest }))
  return id
}

const kv = (pageId: string, scope: string, key: string) => `/api/pages/${pageId}/kv/${scope}/${key}`
const put = (cookie: string, pageId: string, scope: string, key: string, value: unknown) =>
  built.app.inject({ method: 'PUT', url: kv(pageId, scope, key), headers: { cookie }, payload: { value } })
const get = (cookie: string, pageId: string, scope: string, key: string) =>
  built.app.inject({ method: 'GET', url: kv(pageId, scope, key), headers: { cookie } })

function insert(id: string, cookie: string, body: unknown) {
  return built.app.inject({ method: 'PUT', url: `/api/pages/${id}/kv/shared/k`, headers: { cookie }, payload: { value: body } })
}

describe('page storage', () => {
  it('lets the author read and write shared', async () => {
    const author = await user(built, adminCookie, `kv-author-${seq}`)
    const id = await page(built.db.userByUsername(`kv-author-${seq}`)!.id, { storage: { sharedWrite: 'members' } })
    expect((await put(author, id, 'shared', 'k', { n: 1 })).statusCode).toBe(200)
    const read = await get(author, id, 'shared', 'k')
    expect(read.statusCode).toBe(200)
    expect(read.json()).toMatchObject({ key: 'k', value: { n: 1 } })
    expect((await get(author, id, 'shared', 'missing')).statusCode).toBe(404)
  })

  it('keeps mine private per user', async () => {
    const author = await user(built, adminCookie, `kv-private-${seq}`)
    const other = await user(built, adminCookie, `kv-other-${seq}`)
    const id = await page(built.db.userByUsername(`kv-private-${seq}`)!.id)
    expect((await put(author, id, 'mine', 'k', 'a')).statusCode).toBe(200)
    expect((await put(other, id, 'mine', 'k', 'b')).statusCode).toBe(200)
    expect((await get(author, id, 'mine', 'k')).json()).toMatchObject({ value: 'a' })
    expect((await get(other, id, 'mine', 'k')).json()).toMatchObject({ value: 'b' })
  })

  it('lets other members read shared but need a grant to write', async () => {
    const author = await user(built, adminCookie, `kv-guest-${seq}`)
    const id = await page(built.db.userByUsername(`kv-guest-${seq}`)!.id, { storage: { sharedWrite: 'members' } })
    expect((await put(author, id, 'shared', 'k', 'hola')).statusCode).toBe(200)
    const visitor = await guest(built)
    expect((await get(visitor, id, 'shared', 'k')).json()).toMatchObject({ value: 'hola' })
    const denied = await put(visitor, id, 'shared', 'x', 1)
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error.code).toBe('not_granted')
  })

  it('owner-only by default and needs a grant for members', async () => {
    const authorName = `kv-shared-${seq}`
    const author = await user(built, adminCookie, authorName)
    const viewerName = `kv-viewer-${seq}`
    const viewer = await user(built, adminCookie, viewerName)
    const id = await page(built.db.userByUsername(authorName)!.id, { storage: { sharedWrite: 'members' } })

    const first = await put(viewer, id, 'shared', 'k', 'x')
    expect(first.statusCode).toBe(403)
    expect(first.json().error.code).toBe('not_granted')
    const granted = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/storage-shared`, headers: { cookie: viewer } })
    expect(granted.statusCode).toBe(200)
    expect((await put(viewer, id, 'shared', 'k', 'x')).statusCode).toBe(200)

    const ownerOnly = await page(built.db.userByUsername(authorName)!.id)
    const denied = await put(viewer, ownerOnly, 'shared', 'k', 'x')
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error.code).toBe('forbidden')
    expect(author).toBeTruthy()
  })

  it('rejects unknown scopes and keys', async () => {
    const author = await user(built, adminCookie, `kv-bad-${seq}`)
    const id = await page(built.db.userByUsername(`kv-bad-${seq}`)!.id)
    expect((await put(author, id, 'both', 'k', 1)).json().error.code).toBe('invalid_input')
    expect((await put(author, id, 'shared', 'x'.repeat(201), 1)).statusCode).toBe(400)
  })

  it('enforces one megabyte per value with a human message', async () => {
    const author = await user(built, adminCookie, `kv-big-${seq}`)
    const id = await page(built.db.userByUsername(`kv-big-${seq}`)!.id)
    const tooBig = await put(author, id, 'mine', 'k', 'x'.repeat(1024 * 1024))
    expect(tooBig.statusCode).toBe(413)
    expect(tooBig.json().error.message).toContain('1 MB')
    expect((await put(author, id, 'mine', 'ok', 'x'.repeat(500_000))).statusCode).toBe(200)
  })

  it('lists with a prefix', async () => {
    const author = await user(built, adminCookie, `kv-list-${seq}`)
    const id = await page(built.db.userByUsername(`kv-list-${seq}`)!.id)
    await insert(id, author, { a: 1 })
    await built.app.inject({ method: 'PUT', url: kv(id, 'shared', 'other'), headers: { cookie: author }, payload: { value: 2 } })
    const list = await built.app.inject({ method: 'GET', url: `/api/pages/${id}/kv/shared?prefix=k`, headers: { cookie: author } })
    expect(list.statusCode).toBe(200)
    expect(list.json().entries.map((entry: { key: string }) => entry.key)).toEqual(['k'])
  })
})

describe('page model', () => {
  it('requires a grant and counts to the limit', async () => {
    const authorName = `model-author-${seq}`
    const author = await user(built, adminCookie, authorName)
    const id = await page(built.db.userByUsername(authorName)!.id, { model: {} })

    const first = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/model`, headers: { cookie: author }, payload: { input: 'hi' } })
    expect(first.statusCode).toBe(403)
    expect(first.json().error.code).toBe('not_granted')
    await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/model`, headers: { cookie: author } })

    const answer = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/model`, headers: { cookie: author }, payload: { input: 'hi' } })
    expect(answer.statusCode).toBe(200)
    expect(answer.json()).toEqual({ text: 'pong' })

    for (let i = 1; i < 30; i += 1) {
      expect((await built.app.inject({ method: 'POST', url: `/api/pages/${id}/model`, headers: { cookie: author }, payload: { input: 'hi' } })).statusCode).toBe(200)
    }
    const limited = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/model`, headers: { cookie: author }, payload: { input: 'hi' } })
    expect(limited.statusCode).toBe(429)
    expect(limited.json().error.message).toContain('30 次')

    const visitor = await guest(built)
    const denied = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/model`, headers: { cookie: visitor }, payload: { input: 'hi' } })
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error.code).toBe('not_granted')
  })

  it('checks declared capability and input', async () => {
    const authorName = `model-bad-${seq}`
    const author = await user(built, adminCookie, authorName)
    const plain = await page(built.db.userByUsername(authorName)!.id)
    const undeclared = await built.app.inject({ method: 'POST', url: `/api/pages/${plain}/model`, headers: { cookie: author }, payload: { input: 'hi' } })
    expect(undeclared.statusCode).toBe(400)

    const id = await page(built.db.userByUsername(authorName)!.id, { model: {} })
    await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/model`, headers: { cookie: author } })
    const empty = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/model`, headers: { cookie: author }, payload: { input: '  ' } })
    expect(empty.statusCode).toBe(400)
  })

  it('records page answers in the usage ledger', async () => {
    const authorName = `model-ledger-${seq}`
    const author = await user(built, adminCookie, authorName)
    const authorId = built.db.userByUsername(authorName)!.id
    const id = await page(authorId, { model: {} })
    await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/model`, headers: { cookie: author } })
    expect((await built.app.inject({ method: 'POST', url: `/api/pages/${id}/model`, headers: { cookie: author }, payload: { input: '记账吗' } })).statusCode).toBe(200)
    const row = built.db.raw.prepare('SELECT user_id, scope, purpose, source FROM model_usage WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(authorId) as { user_id: string; scope: string; purpose: string; source: string }
    expect(row).toEqual({ user_id: authorId, scope: 'self', purpose: 'chat', source: 'platform' })
  })

  it('pauses page answers at the account limit', async () => {
    const authorName = `model-cap-${seq}`
    const author = await user(built, adminCookie, authorName)
    const authorId = built.db.userByUsername(authorName)!.id
    const id = await page(authorId, { model: {} })
    await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/model`, headers: { cookie: author } })
    built.db.saveUsageRules(authorId, '全部: 1点/天 暂停')
    built.db.addUsage({ id: `cap-${seq}`, userId: authorId, scope: 'self', purpose: 'chat', source: 'platform', inputTokens: 2_000, cachedInputTokens: 0, outputTokens: 0 })
    const blocked = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/model`, headers: { cookie: author }, payload: { input: '还能问吗' } })
    expect(blocked.statusCode).toBe(429)
    expect(blocked.json().error.code).toBe('quota_exceeded')
    expect(blocked.json().error.message).toContain('上限')
  })
})

describe('page grants', () => {
  it('records network origins and can be revoked', async () => {
    const owner = await user(built, adminCookie, `grant-${seq}`)
    const id = await page(built.db.userByUsername(`grant-${seq}`)!.id, { network: { origins: ['https://api.open-meteo.com'] } })
    await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/network`, headers: { cookie: owner } })
    const list = await built.app.inject({ method: 'GET', url: `/api/pages/${id}/grants`, headers: { cookie: owner } })
    expect(list.json().grants).toEqual([{ capability: 'network', detail: { origins: ['https://api.open-meteo.com'] }, grantedAt: expect.any(Number) }])
    await built.app.inject({ method: 'DELETE', url: `/api/pages/${id}/grants/network`, headers: { cookie: owner } })
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/${id}/grants`, headers: { cookie: owner } })).json().grants).toEqual([])
  })


  it('rejects undeclared capabilities', async () => {
    const owner = await user(built, adminCookie, `grant-bad-${seq}`)
    const id = await page(built.db.userByUsername(`grant-bad-${seq}`)!.id)
    expect((await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/model`, headers: { cookie: owner } })).statusCode).toBe(400)
    expect((await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/camera`, headers: { cookie: owner } })).statusCode).toBe(400)
  })
})
