import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { afterAll, describe, expect, it, vi } from 'vitest'

import { mergeDeep } from '../src/pages/db.js'
import { admin, guest, harness as build, user } from './mint-helpers.js'

vi.mock('../src/pages/model.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/pages/model.js')>()
  return {
    ...original,
    samplePageModel: vi.fn(async (request: { input: string; signal?: AbortSignal }, onText: (text: string, delta: string) => void) => {
      onText('po', 'po')
      onText('pong', 'ng')
      return { text: 'pong', truncated: false, usage: { inputTokens: 12, outputTokens: 2, inputTokenDetails: { cacheReadTokens: 0 } } }
    }),
  }
})

const built = await build({ config: { pageModelPerHour: 30 } })
afterAll(async () => {
  await built.app.close()
})

const adminCookie = await admin(built)

let seq = 0

async function page(owner: string, capabilities: Record<string, unknown> = {}) {
  const id = `page-${++seq}-${Date.now()}`
  const now = Date.now()
  built.db.raw.prepare('INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)').run(id, owner, '测试页', now, now)
  built.db.raw
    .prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, manifest_json) VALUES (?, 1, ?, 10, ?)')
    .run(id, now, JSON.stringify({ capabilities }))
  return id
}

const doc = (pageId: string) => `/api/pages/${pageId}/db/doc`
const getDoc = (cookie: string, pageId: string, path: string) => built.app.inject({ method: 'GET', url: `${doc(pageId)}?path=${encodeURIComponent(path)}`, headers: { cookie } })
const setDoc = (cookie: string, pageId: string, path: string, data: unknown, merge = false) =>
  built.app.inject({ method: 'PUT', url: doc(pageId), headers: { cookie }, payload: { path, data, merge } })
const addDoc = (cookie: string, pageId: string, path: string, data: unknown) =>
  built.app.inject({ method: 'POST', url: doc(pageId), headers: { cookie }, payload: { path, data } })
const share = (cookie: string, pageId: string) => built.app.inject({ method: 'POST', url: `/api/pages/${pageId}/share`, headers: { cookie }, payload: {} })

const VOTES = { rules: [{ path: 'votes', read: 'view', write: 'self' }, { path: 'votes/{self}', read: 'view', write: 'interact' }] }

describe('page db', () => {
  it('lets everyone read and each viewer write only their own document', async () => {
    const authorName = `db-author-${seq}`
    const author = await user(built, adminCookie, authorName)
    const authorId = built.db.userByUsername(authorName)!.id
    const viewer = await guest(built)
    const viewerId = built.db.userByUsername(`guest${1}`)!.id
    const id = await page(authorId, { db: VOTES })
    await share(author, id)

    expect((await setDoc(viewer, id, `votes/${viewerId}`, { choice: 'a' })).statusCode).toBe(200)
    expect((await setDoc(author, id, `votes/${authorId}`, { choice: 'b' })).statusCode).toBe(200)
    const read = await getDoc(viewer, id, `votes/${authorId}`)
    expect(read.statusCode).toBe(200)
    expect(read.json()).toEqual({ exists: true, data: { choice: 'b' } })

    const foreign = await setDoc(viewer, id, `votes/${authorId}`, { choice: 'x' })
    expect(foreign.statusCode).toBe(400)
    expect(foreign.json().error.code).toBe('invalid_argument')
  })

  it('keeps data/users/<id>/ private to that user', async () => {
    const author = await guest(built)
    const authorName = `db-private-${seq}`
    const other = await user(built, adminCookie, authorName)
    const otherId = built.db.userByUsername(authorName)!.id
    const id = await page(otherId, { db: {} })
    await share(other, id)
    expect((await getDoc(author, id, `data/users/${otherId}/profile`)).json()).toEqual({ exists: false })
    expect((await setDoc(author, id, `data/users/${otherId}/profile`, { n: 1 })).statusCode).toBe(400)
    const mine = `data/users/${built.db.userByUsername(`guest${2}`)!.id}/profile`
    expect((await setDoc(author, id, mine, { n: 1 })).statusCode).toBe(200)
  })

  it('merges updates recursively and refuses missing documents', async () => {
    const name = `db-update-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { db: {} })
    await setDoc(cookie, id, 'notes/a', { a: 1, nested: { x: 1, y: 2 } })
    await setDoc(cookie, id, 'notes/a', { b: 3, nested: { y: 9 } }, true)
    expect((await getDoc(cookie, id, 'notes/a')).json().data).toEqual({ a: 1, b: 3, nested: { x: 1, y: 9 } })
    const missing = await setDoc(cookie, id, 'notes/missing', { a: 1 }, true)
    expect(missing.statusCode).toBe(400)
    expect(missing.json().error.code).toBe('invalid_argument')
    expect((await getDoc(cookie, id, 'notes/missing')).json()).toEqual({ exists: false })
  })

  it('skips prototype keys when merging', () => {
    const data = mergeDeep({ a: 1 }, JSON.parse('{"b":2,"__proto__":{"y":2},"constructor":{"z":3}}'))
    expect(data).toEqual({ a: 1, b: 2 })
    expect(Object.prototype).not.toHaveProperty('x')
  })

  it('deletes idempotently', async () => {
    const name = `db-delete-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { db: {} })
    for (let i = 0; i < 2; i += 1) {
      const answer = await built.app.inject({ method: 'DELETE', url: `/api/pages/${id}/db/doc?path=notes/a`, headers: { cookie } })
      expect(answer.statusCode).toBe(204)
    }
  })

  it('queries a private {self} collection to the viewer\'s own rows', async () => {
    const name = `db-self-query-${seq}`
    const cookie = await user(built, adminCookie, name)
    const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
    const mine = me.json().user.id as string
    const id = await page(mine, { db: { rules: [{ path: 'notes', read: 'self', write: 'self' }, { path: 'notes/{self}', read: 'interact', write: 'interact' }] } })
    await setDoc(cookie, id, `notes/${mine}/items/a`, { n: 1 })
    await setDoc(cookie, id, `notes/${mine}/items/b`, { n: 2 })
    const answer = await built.app.inject({ method: 'GET', url: `/api/pages/${id}/db/query?path=notes/${mine}/items`, headers: { cookie } })
    expect(answer.statusCode, answer.body).toBe(200)
    expect(answer.json().docs.map((row: { id: string }) => row.id).sort()).toEqual(['a', 'b'])
  })

  it('orders missing fields last in both directions', async () => {
    const name = `db-order-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { db: {} })
    await setDoc(cookie, id, 'scores/a', { n: 1 })
    await setDoc(cookie, id, 'scores/b', {})
    await setDoc(cookie, id, 'scores/c', { n: 2 })
    for (const dir of ['asc', 'desc']) {
      const spec = { orderBy: { field: 'n', dir } }
      const answer = await built.app.inject({ method: 'GET', url: `/api/pages/${id}/db/query?path=scores&spec=${encodeURIComponent(JSON.stringify(spec))}`, headers: { cookie } })
      expect(answer.json().docs.map((row: { id: string }) => row.id)).toEqual(dir === 'asc' ? ['a', 'c', 'b'] : ['c', 'a', 'b'])
    }
  })

  it('acquires a free lease and refuses a busy one', async () => {
    const name = `db-lease-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { db: {} })
    const body = { path: 'notes/a', holder: 'tab-1', ttlMs: 60_000, data: { n: 1 } }
    const first = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/db/acquire`, headers: { cookie }, payload: body })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json()).toMatchObject({ acquired: true, holder: 'tab-1' })
    const second = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/db/acquire`, headers: { cookie }, payload: { ...body, holder: 'tab-2' } })
    expect(second.json()).toMatchObject({ acquired: false })
  })

  it('queries with order, limit and readable rows only', async () => {
    const name = `db-query-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { db: { rules: [{ path: 'scores', read: 'view', write: 'owner' }, { path: 'hidden', read: 'owner' }] } })
    for (const [docId, value] of [['a', 3], ['b', 1], ['c', 2]] as const) await setDoc(cookie, id, `scores/${docId}`, { n: value })
    await setDoc(cookie, id, 'scores_x/a', { n: 9 })
    const spec = { orderBy: { field: 'n', dir: 'desc' }, limit: 2 }
    const answer = await built.app.inject({ method: 'GET', url: `/api/pages/${id}/db/query?path=scores&spec=${encodeURIComponent(JSON.stringify(spec))}`, headers: { cookie } })
    expect(answer.statusCode, answer.body).toBe(200)
    expect(answer.json().docs.map((row: { id: string }) => row.id)).toEqual(['a', 'c'])
  })

  it('adds a document with a generated id', async () => {
    const name = `db-add-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { db: {} })
    const created = await addDoc(cookie, id, 'notes', { text: 'x' })
    expect(created.statusCode).toBe(200)
    expect(created.json().path).toMatch(/^notes\/[a-z0-9]{20}$/)
  })
})

describe('declared capabilities', () => {
  it('refuses db traffic on a page that declared none', async () => {
    const name = `undeclared-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id)
    expect((await setDoc(cookie, id, 'notes/a', { n: 1 })).json().error.code).toBe('not_declared')
    expect((await getDoc(cookie, id, 'notes/a')).json().error.code).toBe('not_declared')
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/${id}/db/query?path=notes`, headers: { cookie } })).json().error.code).toBe('not_declared')
  })

  it('refuses publish without a declaration or under publish: false', async () => {
    const name = `publish-mode-${seq}`
    const cookie = await user(built, adminCookie, name)
    const plain = await page(built.db.userByUsername(name)!.id)
    expect((await built.app.inject({ method: 'POST', url: `/api/pages/${plain}/publish`, headers: { cookie }, payload: { html: '<!doctype html><html></html>', version: 1 } })).json().error.code).toBe('not_declared')
    const blocked = await page(built.db.userByUsername(name)!.id, { artifact: { publish: false } })
    const answer = await built.app.inject({ method: 'POST', url: `/api/pages/${blocked}/publish`, headers: { cookie }, payload: { html: '<!doctype html><html></html>', version: 1 } })
    expect(answer.statusCode).toBe(403)
    expect(answer.json().error.code).toBe('not_granted')
  })

  it('checks the real id when adding under a {self} rule', async () => {
    const name = `add-self-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { db: VOTES })
    const random = await addDoc(cookie, id, 'votes', { choice: 'a' })
    expect(random.statusCode).toBe(400)
    expect(random.json().error.code).toBe('invalid_argument')
    const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
    expect((await setDoc(cookie, id, `votes/${me.json().user.id}`, { choice: 'a' })).statusCode).toBe(200)
  })
})

describe('page user', () => {
  it('resolves profiles under the profile scope and keeps ids otherwise', async () => {
    const ownerName = `user-owner-${seq}`
    const owner = await user(built, adminCookie, ownerName)
    const viewerName = `user-viewer-${seq}`
    const viewer = await user(built, adminCookie, viewerName)
    const id = await page(built.db.userByUsername(ownerName)!.id, { user: { scopes: ['profile'] } })
    await share(owner, id)
    const ownerId = built.db.userByUsername(ownerName)!.id
    const profiles = await built.app.inject({ method: 'GET', url: `/api/pages/${id}/profiles?ids=${ownerId}`, headers: { cookie: viewer } })
    expect(profiles.statusCode, profiles.body).toBe(200)
    expect(profiles.json().profiles[ownerId]).toMatchObject({ id: ownerId, name: ownerName, isMe: false })
    expect(profiles.json().profiles[ownerId].avatarUrl).toContain('data:image/svg+xml')
    const search = await built.app.inject({ method: 'GET', url: `/api/pages/${id}/user-search?q=user-own`, headers: { cookie: viewer } })
    expect(search.json().profiles.some((one: { id: string }) => one.id === ownerId)).toBe(true)
  })
})

describe('page publish', () => {
  it('adds a version and rejects a stale view', async () => {
    const name = `publish-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { artifact: {} })
    const first = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/publish`, headers: { cookie }, payload: { html: '<!doctype html><html><head><title>新名</title></head><body>一</body></html>', version: 1 } })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json().version).toBe('2')
    expect(built.db.page(id)!.current_version).toBe(2)
    expect(built.db.page(id)!.title).toBe('新名')
    const noDoctype = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/publish`, headers: { cookie }, payload: { html: '<html></html>', version: 2 } })
    expect(noDoctype.statusCode).toBe(400)
    expect(noDoctype.json().error.code).toBe('invalid_content')
    const stale = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/publish`, headers: { cookie }, payload: { html: '<!doctype html><html></html>', version: 1 } })
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error.code).toBe('conflict')
  })

  it('lets only editors publish', async () => {
    const name = `publish-owner-${seq}`
    const owner = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id)
    await share(owner, id)
    const viewer = await guest(built)
    const denied = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/publish`, headers: { cookie: viewer }, payload: { html: '<!doctype html><html></html>', version: 1 } })
    expect(denied.statusCode).toBe(403)
    expect(denied.json().error.code).toBe('not_writer')
    expect(owner).toBeTruthy()
  })
})

describe('page sample', () => {
  it('asks for a grant once and charges the viewer', async () => {
    const name = `sample-${seq}`
    const viewer = await user(built, adminCookie, name)
    const viewerId = built.db.userByUsername(name)!.id
    const authorName = `sample-owner-${seq}`
    const author = await user(built, adminCookie, authorName)
    const id = await page(built.db.userByUsername(authorName)!.id, { sample: {} })
    await share(author, id)
    const denied = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/sample`, headers: { cookie: viewer }, payload: { input: 'hi' } })
    expect(denied.statusCode, denied.body).toBe(403)
    expect(denied.json().error.code).toBe('not_granted')
    await built.app.inject({ method: 'POST', url: `/api/pages/${id}/grants/sample`, headers: { cookie: viewer }, payload: {} })
    const answer = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/sample`, headers: { cookie: viewer }, payload: { input: 'hi' } })
    expect(answer.statusCode, answer.body).toBe(200)
    const lines = answer.body.trim().split('\n').map((line) => JSON.parse(line) as { type: string; text?: string; delta?: string })
    expect(lines.filter((line) => line.type === 'text').map((line) => line.delta)).toEqual(['po', 'ng'])
    expect(lines.at(-1)).toMatchObject({ type: 'done', text: 'pong' })
    const usage = built.db.raw.prepare('SELECT user_id, purpose FROM model_usage WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(viewerId) as { user_id: string; purpose: string }
    expect(usage).toEqual({ user_id: viewerId, purpose: 'chat' })
  })

  it('passes a turn array through instead of stringifying it', async () => {
    const name = `sample-turns-${seq}`
    const viewer = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { sample: {} })
    const answer = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/sample`, headers: { cookie: viewer }, payload: { input: [{ role: 'user', content: '规则' }, { role: 'user', content: '问题' }, { role: 'assistant', content: '答' }, { role: 'user', content: '再答' }] } })
    expect(answer.statusCode, answer.body).toBe(200)
    const { samplePageModel } = await import('../src/pages/model.js')
    const request = vi.mocked(samplePageModel).mock.calls.at(-1)![0]
    expect(request.input).toEqual([{ role: 'user', content: '规则\n问题' }, { role: 'assistant', content: '答' }, { role: 'user', content: '再答' }])
  })

  it('rejects turns that do not start and end on user', async () => {
    const name = `sample-bad-turns-${seq}`
    const viewer = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { sample: {} })
    const answer = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/sample`, headers: { cookie: viewer }, payload: { input: [{ role: 'assistant', content: 'a' }, { role: 'user', content: 'b' }, { role: 'assistant', content: 'c' }] } })
    expect(answer.statusCode).toBe(400)
    expect(answer.json().error.code).toBe('invalid_request')
  })

  it('rejects an input over 256 KiB', async () => {
    const name = `sample-large-${seq}`
    const viewer = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { sample: {} })
    const answer = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/sample`, headers: { cookie: viewer }, payload: { input: 'x'.repeat(262_145) } })
    expect(answer.statusCode).toBe(400)
    expect(answer.json().error.code).toBe('prompt_too_large')
  })

  it('counts to the hourly limit', async () => {
    const name = `sample-limit-${seq}`
    const viewer = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { sample: {} })
    for (let i = 0; i < 30; i += 1) {
      const one = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/sample`, headers: { cookie: viewer }, payload: { input: 'hi' } })
      expect(one.statusCode, one.body).toBe(200)
    }
    const limited = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/sample`, headers: { cookie: viewer }, payload: { input: 'hi' } })
    expect(limited.statusCode).toBe(429)
    expect(limited.json().error.code).toBe('rate_limited')
  })
})

describe('page assets', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')

  it('uploads, lists and deletes', async () => {
    const name = `asset-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { assets: {} })
    const uploaded = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/assets`, headers: { cookie }, payload: { name: 'a.png', type: 'image/png', data: png } })
    expect(uploaded.statusCode, uploaded.body).toBe(200)
    const asset = uploaded.json().asset as { id: string; url: string }
    expect(asset.url).toBe(`/_blob/${asset.id}`)
    expect(asset.id).toMatch(/^[a-f0-9]{32}$/)
    const list = await built.app.inject({ method: 'GET', url: `/api/pages/${id}/assets`, headers: { cookie } })
    expect(list.json().assets.map((one: { id: string }) => one.id)).toEqual([asset.id])
    const blob = await readFile(path.join(built.config.artifactsDir, 'blobs', asset.id.slice(0, 2), asset.id))
    expect(blob.equals(Buffer.from(png, 'base64'))).toBe(true)
    const removed = await built.app.inject({ method: 'DELETE', url: `/api/pages/${id}/assets/${asset.id}`, headers: { cookie } })
    expect(removed.json()).toEqual({ deleted: true })
    expect((await built.app.inject({ method: 'DELETE', url: `/api/pages/${id}/assets/${asset.id}`, headers: { cookie } })).json()).toEqual({ deleted: false })
  })

  it('cleans scripts and event handlers from SVG', async () => {
    const name = `asset-svg-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id, { assets: {} })
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect onclick="x()" fill="red" width="2"/><a href="javascript:1"><text>hi</text></a></svg>'
    const uploaded = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/assets`, headers: { cookie }, payload: { name: 'a.svg', type: 'image/svg+xml', data: Buffer.from(svg).toString('base64') } })
    expect(uploaded.statusCode, uploaded.body).toBe(200)
    const assetId = uploaded.json().asset.id as string
    const body = (await readFile(path.join(built.config.artifactsDir, 'blobs', assetId.slice(0, 2), assetId))).toString('utf8')
    expect(body).not.toContain('<script')
    expect(body).not.toContain('onclick')
    expect(body).not.toContain('javascript:1')
    expect(body).toContain('fill="red"')
  })

  it('keeps uploads to editors and declared pages', async () => {
    const name = `asset-owner-${seq}`
    const cookie = await user(built, adminCookie, name)
    const id = await page(built.db.userByUsername(name)!.id)
    const viewer = await guest(built)
    await share(cookie, id)
    const undeclared = await built.app.inject({ method: 'POST', url: `/api/pages/${id}/assets`, headers: { cookie }, payload: { name: 'a.png', type: 'image/png', data: png } })
    expect(undeclared.statusCode).toBe(400)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/pages/${id}/assets/none`, headers: { cookie } })).json().error.code).toBe('not_declared')
    const declared = await page(built.db.userByUsername(name)!.id, { assets: {} })
    await share(cookie, declared)
    const denied = await built.app.inject({ method: 'POST', url: `/api/pages/${declared}/assets`, headers: { cookie: viewer }, payload: { name: 'a.png', type: 'image/png', data: png } })
    expect(denied.statusCode).toBe(403)
  })
})
