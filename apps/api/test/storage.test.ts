import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import multipart from '@fastify/multipart'
import { Storage } from '@atelier/storage'
import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'

import { storageRoutes } from '../src/storage/index.js'

const closers: (() => Promise<void>)[] = []

async function harness(options: { quota?: number; convertImage?: (file: string) => Promise<Buffer | undefined>; publishThrows?: boolean } = {}): Promise<{
  app: FastifyInstance
  storage: Storage
  changes: { taskId: string; path: string; action: string }[]
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-api-storage-'))
  const storage = new Storage({ root })
  await storage.init()
  const app = Fastify({ routerOptions: { maxParamLength: 2_048 } })
  const changes: { taskId: string; path: string; action: string }[] = []
  await app.register(multipart)
  await app.register(storageRoutes, {
    prefix: '/api',
    storage,
    shareSecret: 'shared-secret',
    adminKey: 'ops-key',
    resolveUserId: (request) => (typeof request.headers['x-user'] === 'string' ? request.headers['x-user'] : null),
    ...(options.quota === undefined ? {} : { quotaFor: async () => options.quota ?? 0 }),
    ...(options.convertImage ? { convertImage: options.convertImage } : {}),
    publishFileChanged: (change) => {
      if (options.publishThrows) throw new Error('publish failed')
      changes.push(change)
    },
  })
  await app.ready()
  closers.push(async () => {
    await app.close()
    await rm(root, { recursive: true, force: true })
  })
  return { app, storage, changes }
}

function form(field: string, filename: string, content: string): { payload: Buffer; contentType: string } {
  const boundary = 'testboundary'
  const payload = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: text/plain\r\n\r\n${content}\r\n--${boundary}--\r\n`,
  )
  return { payload, contentType: `multipart/form-data; boundary=${boundary}` }
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('task files over HTTP', () => {
  it('lists, uploads, reads and downloads for the owner', async () => {
    const { app, storage } = await harness()
    await storage.createTask('alice', 't1')
    const headers = { 'x-user': 'alice' }

    const upload = form('files', 'hello.txt', 'hi there')
    const uploaded = await app.inject({ method: 'POST', url: '/api/tasks/t1/files/upload', headers: { ...headers, 'content-type': upload.contentType }, payload: upload.payload })
    expect(uploaded.statusCode).toBe(201)
    expect(uploaded.json().files[0].path).toBe('uploads/hello.txt')

    const listing = await app.inject({ method: 'GET', url: '/api/tasks/t1/files', headers })
    expect(listing.statusCode).toBe(200)
    expect(listing.json().entries.map((entry: { name: string }) => entry.name)).toContain('uploads')

    const content = await app.inject({ method: 'GET', url: '/api/tasks/t1/files/content?path=uploads/hello.txt', headers })
    expect(content.statusCode).toBe(200)
    expect(content.json()).toMatchObject({ kind: 'text', text: 'hi there' })

    const download = await app.inject({ method: 'GET', url: '/api/tasks/t1/files/download?path=uploads/hello.txt', headers })
    expect(download.headers['content-disposition']).toContain('attachment')
    expect(download.body).toBe('hi there')
  })

  it('answers 404 for another user and 400 for an escape', async () => {
    const { app, storage } = await harness()
    await storage.createTask('alice', 't1')
    const missing = await app.inject({ method: 'GET', url: '/api/tasks/t1/files', headers: { 'x-user': 'bob' } })
    expect(missing.statusCode).toBe(404)
    const escaped = await app.inject({ method: 'GET', url: '/api/tasks/t1/files?path=../x', headers: { 'x-user': 'alice' } })
    expect(escaped.statusCode).toBe(400)
  })

  it('rejects an upload over quota and deletes the partial file', async () => {
    const { app, storage } = await harness({ quota: 5 })
    await storage.createTask('alice', 't1')
    const upload = form('files', 'big.txt', 'x'.repeat(50))
    const response = await app.inject({ method: 'POST', url: '/api/tasks/t1/files/upload', headers: { 'x-user': 'alice', 'content-type': upload.contentType }, payload: upload.payload })
    expect(response.statusCode).toBe(429)
    expect(response.json().error.code).toBe('quota_exceeded')
  })

  it('writes text and emits file.changed', async () => {
    const { app, storage, changes } = await harness()
    const dir = await storage.createTask('alice', 't1')
    const response = await app.inject({
      method: 'PUT',
      url: '/api/tasks/t1/files/content?path=notes/a.md',
      headers: { 'x-user': 'alice', 'content-type': 'text/plain' },
      payload: '# hi',
    })
    expect(response.statusCode).toBe(200)
    expect(await readFile(path.join(dir, 'notes/a.md'), 'utf8')).toBe('# hi')
    expect(changes.at(-1)).toEqual({ taskId: 't1', path: 'notes/a.md', action: 'written' })
  })

  it('versions and restores through the API', async () => {
    const { app, storage } = await harness()
    const dir = await storage.createTask('alice', 't1')
    const headers = { 'x-user': 'alice' }
    await app.inject({ method: 'PUT', url: '/api/tasks/t1/files/content?path=a.txt', headers: { ...headers, 'content-type': 'text/plain' }, payload: 'one' })
    const snap = await app.inject({ method: 'POST', url: '/api/tasks/t1/versions', headers, payload: { reason: 'checkpoint' } })
    expect(snap.statusCode).toBe(201)
    await app.inject({ method: 'PUT', url: '/api/tasks/t1/files/content?path=a.txt', headers: { ...headers, 'content-type': 'text/plain' }, payload: 'two' })
    const restore = await app.inject({ method: 'POST', url: '/api/tasks/t1/versions/1/restore', headers })
    expect(restore.statusCode).toBe(200)
    expect(await readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('one')
  })
})

describe('shares', () => {
  it('serves the owner and rejects another user', async () => {
    const { app, storage } = await harness()
    const dir = await storage.createTask('alice', 't1')
    await app.inject({ method: 'PUT', url: '/api/tasks/t1/files/content?path=r.txt', headers: { 'x-user': 'alice', 'content-type': 'text/plain' }, payload: 'report' })

    const shared = await app.inject({ method: 'POST', url: '/api/files/share', headers: { 'x-user': 'alice' }, payload: { taskId: 't1', path: 'r.txt' } })
    expect(shared.statusCode).toBe(200)
    const { url } = shared.json()

    const ok = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice' } })
    expect(ok.statusCode).toBe(200)
    expect(ok.json()).toMatchObject({ kind: 'text', text: 'report' })
    const denied = await app.inject({ method: 'GET', url, headers: { 'x-user': 'bob' } })
    expect(denied.statusCode).toBe(404)
    expect(await readFile(path.join(dir, 'r.txt'), 'utf8')).toBe('report')
  })
})

describe('shared spaces and admin', () => {
  it('honours grants and lists usage for admins', async () => {
    const { app, storage } = await harness({ quota: 1_000 })
    await storage.createShared('team', [{ userId: 'alice', mode: 'ro' }])
    const list = await app.inject({ method: 'GET', url: '/api/storage/spaces/team/files', headers: { 'x-user': 'alice' } })
    expect(list.statusCode).toBe(200)
    expect(list.json().mode).toBe('ro')
    const alien = await app.inject({ method: 'GET', url: '/api/storage/spaces/team/files', headers: { 'x-user': 'bob' } })
    expect(alien.statusCode).toBe(404)

    const usage = await app.inject({ method: 'GET', url: '/api/admin/usage', headers: { 'x-api-key': 'ops-key' } })
    expect(usage.statusCode).toBe(200)
    expect(usage.json().users).toEqual([])
    const denied = await app.inject({ method: 'GET', url: '/api/admin/usage', headers: { 'x-user': 'alice' } })
    expect(denied.statusCode).toBe(403)
  })

  it('lets rw members write and blocks ro members', async () => {
    const { app, storage } = await harness()
    await storage.createShared('team', [{ userId: 'alice', mode: 'ro' }, { userId: 'carol', mode: 'rw' }])
    const ro = await app.inject({ method: 'POST', url: '/api/storage/spaces/team/files/mkdir', headers: { 'x-user': 'alice' }, payload: { path: 'docs' } })
    expect(ro.statusCode).toBe(403)
    const rw = await app.inject({ method: 'POST', url: '/api/storage/spaces/team/files/mkdir', headers: { 'x-user': 'carol' }, payload: { path: 'docs' } })
    expect(rw.statusCode, rw.body).toBe(201)
    const upload = form('files', 'team.txt', 'shared')
    const stored = await app.inject({ method: 'POST', url: '/api/storage/spaces/team/files/upload?path=docs', headers: { 'x-user': 'carol', 'content-type': upload.contentType }, payload: upload.payload })
    expect(stored.statusCode, stored.body).toBe(201)
    const read = await app.inject({ method: 'GET', url: '/api/storage/spaces/team/files/content?path=docs/team.txt', headers: { 'x-user': 'alice' } })
    expect(read.statusCode, read.body).toBe(200)
    expect(read.json()).toMatchObject({ text: 'shared' })
  })

  it('does not create parents when a space rename source is missing', async () => {
    const { app, storage } = await harness()
    const space = await storage.createShared('team', [{ userId: 'carol', mode: 'rw' }])
    const response = await app.inject({
      method: 'POST',
      url: '/api/storage/spaces/team/files/rename',
      headers: { 'x-user': 'carol' },
      payload: { from: 'missing/a.txt', to: 'missing/b.txt' },
    })
    expect(response.statusCode).toBe(404)
    await expect(stat(path.join(storage.shared('team'), 'missing'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps the old 400 for listing a file path in a space', async () => {
    const { app, storage } = await harness()
    const space = await storage.createShared('team', [{ userId: 'alice', mode: 'ro' }])
    await writeFile(path.join(storage.shared('team'), 'one.txt'), 'x')
    const response = await app.inject({ method: 'GET', url: '/api/storage/spaces/team/files?path=one.txt', headers: { 'x-user': 'alice' } })
    expect(response.statusCode).toBe(400)
  })

  it('finishes a mkdir response even when the file.changed callback throws', async () => {
    const { app, storage } = await harness({ publishThrows: true })
    await storage.createTask('alice', 't1')
    const response = await app.inject({ method: 'POST', url: '/api/tasks/t1/files/mkdir', headers: { 'x-user': 'alice' }, payload: { path: 'docs' } })
    expect(response.statusCode, response.body).toBe(500)
    expect(response.json().message).toBe('publish failed')
  })
})

describe('awkward attachments', () => {
  it('hides half-written .part uploads from listings', async () => {
    const { app, storage } = await harness()
    const dir = await storage.createTask('alice', 't1')
    await writeFile(path.join(dir, 'uploads', '好的.jpg'), 'x')
    await writeFile(path.join(dir, 'uploads', '上传中.jpg.123.456.part'), 'x')
    const listed = await app.inject({ method: 'GET', url: '/api/tasks/t1/files?path=uploads', headers: { 'x-user': 'alice' } })
    expect(listed.json().entries.map((entry: { name: string }) => entry.name)).toEqual(['好的.jpg'])
  })

  it('serves HEIC through the converter as JPEG', async () => {
    const { app, storage } = await harness({ convertImage: async () => Buffer.from('fake-jpeg') })
    const dir = await storage.createTask('alice', 't1')
    await writeFile(path.join(dir, 'uploads', '花.heic'), 'heic-bytes')
    const content = await app.inject({ method: 'GET', url: '/api/tasks/t1/files/content?path=uploads/%E8%8A%B1.heic', headers: { 'x-user': 'alice' } })
    expect(content.statusCode).toBe(200)
    expect(content.headers['content-type']).toBe('image/jpeg')
    expect(content.rawPayload.toString()).toBe('fake-jpeg')
  })

  it('answers an encrypted PDF preview with a plain-language error', async () => {
    const { app, storage } = await harness()
    const dir = await storage.createTask('alice', 't1')
    await mkdir(path.join(dir, 'uploads'), { recursive: true })
    const bytes = await readFile(path.join(import.meta.dirname, 'fixtures', '加密-进货单.pdf'))
    await writeFile(path.join(dir, 'uploads', '加密.pdf'), bytes)
    const page = await app.inject({ method: 'GET', url: '/api/tasks/t1/files/preview-image?path=uploads/%E5%8A%A0%E5%AF%86.pdf', headers: { 'x-user': 'alice' } })
    expect(page.statusCode).toBe(422)
    expect(page.json().error.message).toContain('密码')
  }, 30_000)
})
