import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { Paths } from '../src/paths.js'

vi.mock('../src/agent.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/agent.js')>()),
  runTurn: async (input: { hooks: { setFinished(summary: string): void } }) => {
    input.hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-feedback-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'), sessionSecret: 's', previewSecret: 'p', apiKey: 'k', adminPasswordFile: passwordFile, modelApiKey: 'x',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

async function user(built: BuiltApp, admin: string, username: string): Promise<{ cookie: string; id: string }> {
  const made = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username, password: 'password-123' } })
  expect(made.statusCode).toBe(201)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { cookie, id: (me.json() as { user: { id: string } }).user.id }
}

async function image(built: BuiltApp, userId: string, name = 'shot.png'): Promise<string> {
  const main = built.db.ensureMainTask(userId)
  const dir = new Paths(built.config).task(userId, main.id)
  await mkdir(path.join(dir, 'uploads'), { recursive: true })
  await writeFile(path.join(dir, 'uploads', name), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]))
  return `uploads/${name}`
}

it('validates text, images and auth on submit', async () => {
  const { built, admin } = await harness()
  const alice = await user(built, admin, 'alice')
  const unauth = await built.app.inject({ method: 'POST', url: '/api/feedback', payload: { text: 'x' } })
  expect(unauth.statusCode).toBe(401)
  const empty = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: '  ' } })
  expect(empty.statusCode).toBe(400)
  const long = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: 'x'.repeat(4_001) } })
  expect(long.statusCode).toBe(400)

  const main = built.db.ensureMainTask(alice.id)
  const dir = new Paths(built.config).task(alice.id, main.id)
  await mkdir(path.join(dir, 'uploads'), { recursive: true })
  await writeFile(path.join(dir, 'uploads', 'notes.txt'), 'hello')
  const notImage = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: '看看', images: ['uploads/notes.txt'] } })
  expect(notImage.statusCode).toBe(400)

  for (const page of ['', '/']) {
    const plain = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: '不开图也能提', page } })
    expect(plain.statusCode, page || 'empty').toBe(200)
  }
  const withImage = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: '带一张', images: [await image(built, alice.id)] } })
  expect(withImage.statusCode).toBe(200)
  const made = (withImage.json() as { feedback: { id: string; images: string[] } }).feedback
  expect(made.images).toHaveLength(1)
  const shown = await built.app.inject({ method: 'GET', url: `/api/admin/feedback/${made.id}/image/0`, headers: { cookie: admin } })
  expect(shown.statusCode).toBe(200)
  expect(shown.headers['content-type']).toContain('image/png')
  expect(shown.headers['x-content-type-options']).toBe('nosniff')
  expect(shown.headers['cache-control']).toBe('private, no-cache')
  const denied = await built.app.inject({ method: 'GET', url: `/api/admin/feedback/${made.id}/image/0`, headers: { cookie: alice.cookie } })
  expect(denied.statusCode).toBe(403)
})

it('rejects off-site pages, extra images and bad image targets', async () => {
  const { built, admin } = await harness()
  const alice = await user(built, admin, 'alice')
  for (const page of ['//evil.example', '/\\evil', 'https://evil.example/x', 'relative']) {
    const bad = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: 'x', page } })
    expect(bad.statusCode, page).toBe(400)
  }
  const four = await Promise.all([1, 2, 3, 4].map((n) => image(built, alice.id, `shot-${n}.png`)))
  const tooMany = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: 'x', images: four } })
  expect(tooMany.statusCode).toBe(400)

  const main = built.db.ensureMainTask(alice.id)
  const dir = new Paths(built.config).task(alice.id, main.id)
  await writeFile(path.join(dir, 'outside.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  await symlink(path.join(dir, 'outside.png'), path.join(dir, 'uploads', 'link.png'))
  for (const target of ['../outside.png', 'uploads/link.png', 'uploads/missing.png']) {
    const bad = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: 'x', images: [target] } })
    expect(bad.statusCode, target).toBe(400)
  }
  const dotted = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: 'x', images: ['uploads/../outside.png'] } })
  expect(dotted.statusCode).toBe(400)

  const big = await image(built, alice.id, 'big.png')
  await truncate(path.join(dir, big), 20 * 1024 * 1024 + 1)
  const oversized = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: 'x', images: [big] } })
  expect(oversized.statusCode).toBe(400)
})

it('lists and updates feedback for admins only', async () => {
  const { built, admin } = await harness()
  const alice = await user(built, admin, 'alice')
  await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: '第一条', page: '/t/abc' } })
  const second = await built.app.inject({ method: 'POST', url: '/api/feedback', headers: { cookie: alice.cookie }, payload: { text: '第二条' } })

  const forbidden = await built.app.inject({ method: 'GET', url: '/api/admin/feedback', headers: { cookie: alice.cookie } })
  expect(forbidden.statusCode).toBe(403)

  const list = await built.app.inject({ method: 'GET', url: '/api/admin/feedback', headers: { cookie: admin } })
  expect(list.statusCode).toBe(200)
  const rows = (list.json() as { feedback: { id: string; text: string; page: string | null }[] }).feedback
  expect(rows.map((row) => row.text)).toEqual(['第二条', '第一条'])
  expect(rows[1]!.page).toBe('/t/abc')
  const id = (second.json() as { feedback: { id: string } }).feedback.id

  const patch = await built.app.inject({ method: 'PATCH', url: `/api/admin/feedback/${id}`, headers: { cookie: admin }, payload: { status: 'fixed', note: 'L001' } })
  expect(patch.statusCode).toBe(200)
  expect((patch.json() as { feedback: { status: string; note: string } }).feedback).toMatchObject({ status: 'fixed', note: 'L001' })
  const detail = await built.app.inject({ method: 'GET', url: `/api/admin/feedback/${id}`, headers: { cookie: admin } })
  expect(detail.statusCode).toBe(200)
  const filtered = await built.app.inject({ method: 'GET', url: '/api/admin/feedback?status=new', headers: { cookie: admin } })
  expect((filtered.json() as { feedback: { id: string }[] }).feedback.map((row) => row.id)).not.toContain(id)

  const badStatus = await built.app.inject({ method: 'PATCH', url: `/api/admin/feedback/${id}`, headers: { cookie: admin }, payload: { status: 'nope', note: 'still saved?' } })
  expect(badStatus.statusCode).toBe(400)
  const plain = await user(built, admin, 'bob')
  for (const [method, url] of [['GET', `/api/admin/feedback/${id}`], ['PATCH', `/api/admin/feedback/${id}`]] as const) {
    const denied = await built.app.inject({ method, url, headers: { cookie: plain.cookie }, payload: method === 'PATCH' ? { note: 'x' } : undefined })
    expect(denied.statusCode).toBe(403)
  }

  const first = await built.app.inject({ method: 'GET', url: '/api/admin/feedback?limit=1', headers: { cookie: admin } })
  const cursor = (first.json() as { next: { at: number; id: string } | null }).next
  expect(cursor).not.toBeNull()
  const rest = await built.app.inject({ method: 'GET', url: `/api/admin/feedback?limit=1&before=${cursor!.at}:${cursor!.id}`, headers: { cookie: admin } })
  expect(rest.statusCode).toBe(200)
  expect((rest.json() as { feedback: { id: string }[] }).feedback.map((row) => row.id)).not.toContain((first.json() as { feedback: { id: string }[] }).feedback[0]!.id)
})
