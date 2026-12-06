import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'

import { buildApp } from '../src/app.js'
import type { Db } from '../src/db.js'

const closers: (() => Promise<void>)[] = []

async function stack(before?: (dir: string) => Promise<void>): Promise<{ app: FastifyInstance; db: Db; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-app-'))
  await before?.(dir)

  const built = await buildApp({
    logger: false,
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      dbPath: path.join(dir, 'data', 'test.db'),
      artifactsDir: path.join(dir, 'data', 'artifacts'),
      apiKey: 'ops-key-0123456789',
      sessionSecret: 'test-secret',
      previewMapPath: path.join(dir, 'data', 'previews.json'),
      ...(process.env.TEST_EXEC_URL
        ? { execUrl: process.env.TEST_EXEC_URL, execToken: process.env.TEST_EXEC_KEY ?? '' }
        // The local stack answers on the default URL but with its own key; the
        // repo's `.data` copy can be stale after a deploy.
        : existsSync(path.resolve(import.meta.dirname, '../../../secrets/exec.key'))
          ? { execToken: readFileSync(path.resolve(import.meta.dirname, '../../../secrets/exec.key'), 'utf8').trim() }
          : {}),
    },
  })
  closers.push(async () => {
    await built.app.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { app: built.app, db: built.db, dir }
}

async function makeUser(app: FastifyInstance, username: string): Promise<{ id: string; cookie: string }> {
  const created = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { 'x-api-key': 'ops-key-0123456789' },
    payload: { username, password: 'correct horse battery' },
  })
  expect(created.statusCode, created.body).toBe(201)
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'correct horse battery' } })
  expect(login.statusCode, login.body).toBe(200)
  const cookie = String(login.headers['set-cookie']).split(';')[0] ?? ''
  return { id: created.json().user.id, cookie }
}

function form(field: string, filename: string, content: string): { payload: Buffer; contentType: string } {
  const boundary = 'testboundary'
  const payload = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n${content}\r\n--${boundary}--\r\n`,
  )
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` }
}

function formFile(filename: string, content: Buffer): { payload: Buffer; contentType: string } {
  const boundary = 'testboundary'
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`)
  return { payload: Buffer.concat([head, content, Buffer.from(`\r\n--${boundary}--\r\n`)]), contentType: `multipart/form-data; boundary=${boundary}` }
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('storage inside the real app', () => {
  it('isolates two accounts and reports file.changed on the task stream', async () => {
    const { app, db } = await stack()
    const alice = await makeUser(app, 'alice')
    const bob = await makeUser(app, 'bob')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 'a task', prompt: 'do it', status: 'running' })

    const written = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${taskId}/files/content?path=report.md`,
      headers: { cookie: alice.cookie, 'content-type': 'text/plain' },
      payload: '# done',
    })
    expect(written.statusCode, written.body).toBe(200)

    const read = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files/content?path=report.md`, headers: { cookie: alice.cookie } })
    expect(read.statusCode, read.body).toBe(200)
    expect(read.json()).toMatchObject({ kind: 'text', text: '# done' })

    const foreign = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files`, headers: { cookie: bob.cookie } })
    expect(foreign.statusCode, foreign.body).toBe(404)

    const ops = await app.inject({ method: 'GET', url: '/api/admin/usage', headers: { 'x-api-key': 'ops-key-0123456789' } })
    expect(ops.statusCode, ops.body).toBe(200)
    const users = ops.json().users as { userId: string; bytes: number }[]
    expect(users.find((row) => row.userId === alice.id)?.bytes).toBeGreaterThan(0)

    const events = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/events/history`, headers: { cookie: alice.cookie } })
    expect(events.statusCode, events.body).toBe(200)
    const kinds = (events.json().events as { kind: string }[]).map((event) => event.kind)
    expect(kinds).toContain('file.changed')
  })

  it('snapshots a text file before a manual overwrite so it can be restored', async () => {
    const { app, db } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 'notes', prompt: 'edit', status: 'done' })
    const put = (text: string) =>
      app.inject({
        method: 'PUT',
        url: `/api/tasks/${taskId}/files/content?path=note.txt`,
        headers: { cookie: alice.cookie, 'content-type': 'text/plain' },
        payload: text,
      })
    expect((await put('first')).statusCode).toBe(200)
    expect((await put('second')).statusCode).toBe(200)

    const versions = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/versions`, headers: { cookie: alice.cookie } })
    expect(versions.statusCode, versions.body).toBe(200)
    const snapshot = (versions.json().versions as { n: number; reason: string }[]).find((entry) => entry.reason === 'before-write-note.txt')
    expect(snapshot).toBeTruthy()

    const old = await app.inject({
      method: 'GET',
      url: `/api/tasks/${taskId}/versions/${snapshot!.n}/files/content?path=note.txt`,
      headers: { cookie: alice.cookie },
    })
    expect(old.statusCode, old.body).toBe(200)
    expect(old.json().text).toBe('first')

    const restored = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/versions/${snapshot!.n}/restore`,
      headers: { cookie: alice.cookie },
      payload: {},
    })
    expect(restored.statusCode, restored.body).toBe(200)
    const live = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files/content?path=note.txt`, headers: { cookie: alice.cookie } })
    expect(live.json().text).toBe('first')
  })

  it('keeps a Chinese upload filename readable', async () => {
    const { app } = await stack()
    const alice = await makeUser(app, 'alice')
    const upload = form('file', '示例-销售数据.xlsx', 'xlsx-bytes')
    const staged = await app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: alice.cookie, 'content-type': upload.contentType },
      payload: upload.payload,
    })
    expect(staged.statusCode, staged.body).toBe(201)
    expect(staged.json().files[0].name).toBe('示例-销售数据.xlsx')

    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: alice.cookie },
      payload: { prompt: 'analyze it', attachments: [staged.json().files[0].path] },
    })
    expect(created.statusCode, created.body).toBe(201)
    const listed = await app.inject({ method: 'GET', url: `/api/tasks/${created.json().task.id}/files?path=uploads`, headers: { cookie: alice.cookie } })
    expect(listed.statusCode, listed.body).toBe(200)
    expect(listed.json().entries.map((entry: { name: string }) => entry.name)).toContain('示例-销售数据.xlsx')
  })

  it('hides dot-directories unless the listing asks for them', async () => {
    const { app, db } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 'scratch', prompt: 'work', status: 'done' })
    const written = await app.inject({
      method: 'PUT',
      url: `/api/tasks/${taskId}/files/content?path=${encodeURIComponent('.work/build.py')}`,
      headers: { cookie: alice.cookie, 'content-type': 'text/plain' },
      payload: 'print(1)',
    })
    expect(written.statusCode, written.body).toBe(200)

    const plain = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files`, headers: { cookie: alice.cookie } })
    expect(plain.statusCode, plain.body).toBe(200)
    expect(plain.json().entries.map((entry: { name: string }) => entry.name)).not.toContain('.work')

    const detailed = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files?hidden=1`, headers: { cookie: alice.cookie } })
    expect(detailed.statusCode, detailed.body).toBe(200)
    expect(detailed.json().entries.map((entry: { name: string }) => entry.name)).toContain('.work')
  })

  it('keeps an emoji upload filename readable', async () => {
    const { app } = await stack()
    const alice = await makeUser(app, 'alice')
    const upload = form('file', '竞品截图📸-1203.md', 'shot-notes')
    const staged = await app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { cookie: alice.cookie, 'content-type': upload.contentType },
      payload: upload.payload,
    })
    expect(staged.statusCode, staged.body).toBe(201)
    expect(staged.json().files[0].name).toBe('竞品截图📸-1203.md')
  })

  it('renders office files to page images for the in-browser reader', async () => {
    if (!process.env.TEST_EXEC_URL) { console.warn('office render test skipped: TEST_EXEC_URL not set'); return }
    const { app, db } = await stack()
    const alice = await makeUser(app, 'alice')
    const bob = await makeUser(app, 'bob')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 'xlsx', prompt: 'preview', status: 'done' })

    const upload = formFile('office.xlsx', readFileSync(path.join(import.meta.dirname, 'fixtures', 'office.xlsx')))
    const staged = await app.inject({ method: 'POST', url: `/api/tasks/${taskId}/files/upload?path=uploads`, headers: { cookie: alice.cookie, 'content-type': upload.contentType }, payload: upload.payload })
    expect(staged.statusCode, staged.body).toBe(201)
    const rel = staged.json().files[0].path as string

    const listed = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files?path=uploads`, headers: { cookie: alice.cookie } })
    expect(listed.statusCode, listed.body).toBe(200)
    const image = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files/preview-image?path=${encodeURIComponent(rel)}&page=1`, headers: { cookie: alice.cookie } })
    expect(image.statusCode, `${rel} :: ${image.body.slice(0, 200)}`).toBe(200)
    expect(image.headers['content-type']).toBe('image/png')
    expect(Number(image.headers['x-page-count'])).toBeGreaterThan(0)

    const clamped = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files/preview-image?path=${encodeURIComponent(rel)}&page=99`, headers: { cookie: alice.cookie } })
    expect(clamped.headers['x-page']).toBe(clamped.headers['x-page-count'])

    const foreign = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files/preview-image?path=${encodeURIComponent(rel)}`, headers: { cookie: bob.cookie } })
    expect(foreign.statusCode).toBe(404)
  })

  it('sweeps expired scan and HEIC preview caches on startup', async () => {
    const stale = new Date(Date.now() - 8 * 24 * 3_600_000)
    const { dir } = await stack(async (root) => {
      for (const kind of ['pdf-vision', 'heic']) {
        const cache = path.join(root, 'storage', '.cache', kind)
        await mkdir(cache, { recursive: true })
        await writeFile(path.join(cache, 'old.jpg'), 'jpeg')
        await utimes(path.join(cache, 'old.jpg'), stale, stale)
      }
    })
    const files = ['pdf-vision', 'heic'].map((kind) => path.join(dir, 'storage', '.cache', kind, 'old.jpg'))
    for (let i = 0; i < 40 && files.some((file) => existsSync(file)); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    expect(files.filter((file) => existsSync(file))).toEqual([])
  })
})
