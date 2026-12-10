import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import multipart from '@fastify/multipart'
import { Storage } from '@atelier/storage'
import Fastify, { type FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'
import { storageRoutes } from '../src/storage/index.js'

const closers: (() => Promise<void>)[] = []

async function harness(daily = 10 * 1024 * 1024, quotaBytes?: number, canWrite?: (taskId: string, userId: string) => boolean, canRead?: (taskId: string, userId: string) => boolean): Promise<{ app: FastifyInstance; storage: Storage; db: Db; root: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-tus-'))
  const storage = new Storage({ root })
  await storage.init()
  await storage.createTask('alice', 't1')
  const db = new Db(path.join(root, 'db.sqlite'))
  const app = Fastify({ routerOptions: { maxParamLength: 2_048 } })
  await app.register(multipart)
  app.addContentTypeParser('application/offset+octet-stream', (_request, payload, done) => done(null, payload))
  await app.register(storageRoutes, {
    prefix: '/api',
    storage,
    db,
    uploadDailyBytes: daily,
    shareSecret: 'shared-secret',
    adminKey: 'ops-key',
    ...(quotaBytes === undefined ? {} : { quotaFor: async () => quotaBytes }),
    ...(canWrite === undefined ? {} : { canWriteTask: canWrite }),
    ...(canRead === undefined ? {} : { canReadTask: canRead }),
    resolveUserId: (request) => (typeof request.headers['x-user'] === 'string' ? request.headers['x-user'] : null),
  })
  await app.ready()
  closers.push(async () => {
    await app.close()
    db.close()
    await rm(root, { recursive: true, force: true })
  })
  return { app, storage, db, root }
}

const meta = (values: Record<string, string>): string =>
  Object.entries(values).map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',')

const TUS = { 'tus-resumable': '1.0.0', 'x-user': 'alice' }
const heic = await readFile(path.join(import.meta.dirname, 'fixtures', 'iphone-photo.heic'))

function uploadHeaders(values: Record<string, string>, length: number, extra: Record<string, string> = {}): Record<string, string> {
  return { ...TUS, ...extra, 'upload-length': String(length), 'upload-metadata': meta(values) }
}

describe('tus uploads', () => {
  it('creates with body, indexes the hash and clones without bytes', async () => {
    const { app, root } = await harness()
    // The task row does not exist here; storage.createTask still makes the tree.
    const body = Buffer.from('hello tus')
    const digest = createHash('sha256').update(body).digest('hex')
    const upload = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'photo.jpg', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(upload.statusCode).toBe(201)
    const stored = decodeURIComponent(upload.headers['x-atelier-stored-path'] as string)
    expect(stored).toBe('uploads/photo.jpg')
    const final = path.join(root, 'users/alice/tasks/t1', stored)
    expect(await readFile(final)).toEqual(body)
    const temps = await readdir(path.join(root, 'tmp', 'tus'))
    const placeholder = temps.find((name) => !name.endsWith('.json'))!
    expect((await stat(path.join(root, 'tmp', 'tus', placeholder))).size).toBe(0)
    expect((await stat(path.join(root, 'tmp', 'tus', placeholder))).ino).not.toBe((await stat(final)).ino)

    const hit = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/precheck',
      headers: { 'x-user': 'alice' },
      payload: { sha256: digest, size: body.length, name: 'again.jpg', transform: 'none' },
    })
    expect(hit.statusCode).toBe(200)
    expect(hit.json().path).toBe('uploads/again.jpg')
    expect(await readFile(path.join(root, 'users/alice/tasks/t1/uploads/again.jpg'))).toEqual(body)
  })

  it('resumes at the reported offset', async () => {
    const { app, root } = await harness()
    const body = Buffer.from('0123456789')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'a.txt', sha256: digest, transform: 'none' }, body.length),
    })
    expect(created.statusCode).toBe(201)
    const location = new URL(created.headers.location as string, 'http://localhost').toString()
    const patch = await app.inject({
      method: 'PATCH',
      url: location,
      headers: { ...TUS, 'content-type': 'application/offset+octet-stream', 'upload-offset': '0' },
      payload: body.subarray(0, 4),
    })
    expect(patch.statusCode).toBe(204)
    const head = await app.inject({ method: 'HEAD', url: location, headers: TUS })
    expect(head.headers['upload-offset']).toBe('4')
    const rest = await app.inject({
      method: 'PATCH',
      url: location,
      headers: { ...TUS, 'content-type': 'application/offset+octet-stream', 'upload-offset': '4' },
      payload: body.subarray(4),
    })
    expect(rest.statusCode).toBe(204)
    expect(decodeURIComponent(rest.headers['x-atelier-stored-path'] as string)).toBe('uploads/a.txt')
    expect(await readFile(path.join(root, 'users/alice/tasks/t1/uploads/a.txt'))).toEqual(body)
  })

  it('converts HEIC and clones it as .webp', async () => {
    const { app, root } = await harness()
    const digest = createHash('sha256').update(heic).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'IMG_001.HEIC', sha256: digest, transform: 'heic-webp-v1' }, heic.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: heic,
    })
    expect(created.statusCode).toBe(201)
    const stored = decodeURIComponent(created.headers['x-atelier-stored-path'] as string)
    expect(stored).toBe('uploads/IMG_001.webp')
    const output = path.join(root, 'users/alice/tasks/t1', stored)
    expect((await sharp(output).metadata()).format).toBe('webp')
    expect((await sharp(output).metadata()).exif).toBeUndefined()
    const hit = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/precheck',
      headers: { 'x-user': 'alice' },
      payload: { sha256: digest, size: heic.length, name: 'IMG_001.HEIC', transform: 'heic-webp-v1' },
    })
    expect(hit.statusCode).toBe(200)
    expect(hit.json().path).toMatch(/^uploads\/IMG_001 (\(2\))?\.webp$/)
    expect(hit.json().path.endsWith('.webp')).toBe(true)
  })

  it('drops hash rows with a hard-deleted task', async () => {
    const { app, db, storage } = await harness()
    const body = Buffer.from('gone')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'g.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(created.statusCode).toBe(201)
    expect(db.uploadHashByPath('t1', 'uploads/g.txt')).toBeTruthy()
    db.createUser({ id: 'alice', username: 'alice', displayName: 'Alice', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't1', userId: 'alice', title: 't', prompt: 'p', status: 'done' })
    db.hardDeleteTask('t1')
    expect(db.uploadHashByPath('t1', 'uploads/g.txt')).toBeUndefined()
    void storage
  })

  it('keeps the hash row when only the thumbnail is served', async () => {
    const { app, db, root } = await harness()
    const body = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#336699' } }).png().toBuffer()
    const digest = createHash('sha256').update(body).digest('hex')
    await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'pic.png', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    const url = `/api/tasks/t1/files/content?path=uploads/pic.png&thumb=1&v=${digest}`
    const thumb = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice' } })
    expect(thumb.statusCode).toBe(200)
    expect(thumb.headers['content-type']).toBe('image/webp')
    expect(thumb.headers['cache-control']).toContain('immutable')
    expect(db.uploadHashByPath('t1', 'uploads/pic.png')).toBeTruthy()
    const again = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice' } })
    expect(again.headers['content-type']).toBe('image/webp')

    const changed = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#aa0000' } }).png().toBuffer()
    await writeFile(path.join(root, 'users/alice/tasks/t1/uploads/pic.png'), changed)
    const stale = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice' } })
    expect(stale.headers['content-type']).toBe('image/png')
    expect(db.uploadHashByPath('t1', 'uploads/pic.png')).toBeUndefined()
  })

  it('serves a generated thumbnail', async () => {
    const { app } = await harness()
    const body = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#336699' } }).png().toBuffer()
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'pic.png', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(created.statusCode).toBe(201)
    const thumb = await app.inject({ method: 'GET', url: `/api/tasks/t1/files/content?path=uploads/pic.png&thumb=1&v=${digest}`, headers: { 'x-user': 'alice' } })
    expect(thumb.statusCode).toBe(200)
    expect(thumb.headers['content-type']).toBe('image/webp')
    expect(thumb.rawPayload.byteLength).toBeGreaterThan(0)
  })

  it('stops at the daily byte limit', async () => {
    const { app } = await harness(8 * 1024 * 1024)
    const first = Buffer.alloc(5 * 1024 * 1024, 1)
    const second = Buffer.alloc(4 * 1024 * 1024, 2)
    for (const [name, body] of [['one.txt', first], ['two.txt', second]] as const) {
      const digest = createHash('sha256').update(body).digest('hex')
      const response = await app.inject({
        method: 'POST',
        url: '/api/tasks/t1/files/tus',
        headers: uploadHeaders({ filename: name, sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
        payload: body,
      })
      expect(response.statusCode).toBe(name === 'one.txt' ? 201 : 429)
      if (name === 'two.txt') expect(response.body).toContain('daily_upload_limit')
    }
  })

  it('counts clones against the daily limit', async () => {
    const { app } = await harness(15)
    const body = Buffer.from('abcdefghij')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'a.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(created.statusCode).toBe(201)
    const hit = await app.inject({ method: 'POST', url: '/api/tasks/t1/files/precheck', headers: { 'x-user': 'alice' }, payload: { sha256: digest, size: body.length, name: 'b.txt', transform: 'none' } })
    expect(hit.statusCode).toBe(429)
    expect(hit.body).toContain('daily_upload_limit')
  })

  it('does not clone past the storage quota', async () => {
    const { app, root } = await harness(10 * 1024 * 1024, 12)
    const body = Buffer.from('abcdefghij')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'a.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(created.statusCode).toBe(201)
    const hit = await app.inject({ method: 'POST', url: '/api/tasks/t1/files/precheck', headers: { 'x-user': 'alice' }, payload: { sha256: digest, size: body.length, name: 'b.txt', transform: 'none' } })
    expect(hit.statusCode).toBe(429)
    expect(hit.body).toContain('quota_exceeded')
    expect(await readFile(path.join(root, 'users/alice/tasks/t1/uploads/b.txt')).catch(() => null)).toBeNull()
  })

  it('rejects another user and a wrong hash', async () => {
    const { app } = await harness()
    const body = Buffer.from('abc')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'a.txt', sha256: digest, transform: 'none' }, body.length),
    })
    const location = new URL(created.headers.location as string, 'http://localhost').toString()
    // Bob's taskFor creates his own tree; the upload metadata names alice.
    expect((await app.inject({ method: 'HEAD', url: location, headers: { ...TUS, 'x-user': 'bob' } })).statusCode).toBe(404)

    const wrong = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'b.txt', sha256: 'a'.repeat(64), transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(wrong.statusCode).toBe(422)
  })
})

describe('content headers', () => {
  it('serves one range, 304 and immutable only for a verified hash', async () => {
    const { app } = await harness()
    const body = Buffer.from('0123456789')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'a.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(created.statusCode).toBe(201)
    const url = '/api/tasks/t1/files/download?path=uploads/a.txt'
    const partial = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice', range: 'bytes=2-5' } })
    expect(partial.statusCode).toBe(206)
    expect(partial.headers['content-range']).toBe('bytes 2-5/10')
    expect(partial.body).toBe('2345')
    const bad = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice', range: 'bytes=99-' } })
    expect(bad.statusCode).toBe(416)
    const etag = partial.headers.etag as string
    const cached = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice', 'if-none-match': etag } })
    expect(cached.statusCode).toBe(304)
    const plain = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice' } })
    expect(plain.headers['cache-control']).toBe('private, no-cache')
    const immutable = await app.inject({ method: 'GET', url: `${url}&v=${digest}`, headers: { 'x-user': 'alice' } })
    expect(immutable.headers['cache-control']).toContain('immutable')
    const forged = await app.inject({ method: 'GET', url: `${url}&v=${'b'.repeat(64)}`, headers: { 'x-user': 'alice' } })
    expect(forged.headers['cache-control']).not.toContain('immutable')
  })
})


describe('upload hardening', () => {
  it('strips a path-traversal filename', async () => {
    const { app, root } = await harness()
    const body = Buffer.from('evil')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: '../../users/bob/tasks/t2/uploads/evil.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(created.statusCode, created.body).toBe(201)
    expect(decodeURIComponent(created.headers['x-atelier-stored-path'] as string)).toBe('uploads/evil.txt')
    expect(await readFile(path.join(root, 'users/alice/tasks/t1/uploads/evil.txt'))).toEqual(body)
  })

  it('rejects a read-only collaborator before creating the upload', async () => {
    const { app, root } = await harness(10 * 1024 * 1024, undefined, (_task, userId) => userId === 'alice', () => true)
    const body = Buffer.from('x')
    const listed = await app.inject({ method: 'GET', url: '/api/tasks/t1/files', headers: { 'x-user': 'bob' } })
    expect(listed.statusCode).toBe(200)
    const digest = createHash('sha256').update(body).digest('hex')
    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: { ...uploadHeaders({ filename: 'x.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }), 'x-user': 'bob' },
      payload: body,
    })
    expect(response.statusCode).toBe(404)
    await expect(readdir(path.join(root, 'tmp', 'tus'))).resolves.toEqual([])
  })

  it('returns 429 when the storage quota fails at finish', async () => {
    const { app, root } = await harness(10 * 1024 * 1024, 4)
    const body = Buffer.from('12345')
    const digest = createHash('sha256').update(body).digest('hex')
    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'q.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(response.statusCode).toBe(429)
    expect(response.body).toContain('quota_exceeded')
    expect(await readFile(path.join(root, 'users/alice/tasks/t1/uploads/q.txt')).catch(() => null)).toBeNull()
  })

  it('maps a corrupt HEIC to 422 and leaves no temp file', async () => {
    const { app, root } = await harness()
    const body = Buffer.concat([Buffer.from('00 00 00 18 66 74 79 70 68 65 69 63 00 00 00 00'.replace(/ /g, ''), 'hex'), Buffer.from('broken')])
    const digest = createHash('sha256').update(body).digest('hex')
    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'bad.HEIC', sha256: digest, transform: 'heic-webp-v1' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(response.statusCode).toBe(422)
    expect(response.body).toContain('heic_convert_failed')
    expect(await readdir(path.join(root, 'tmp', 'tus'))).toEqual([])
  })

  it('serves a zero-byte file and a binary descriptor', async () => {
    const { app } = await harness()
    const digest = createHash('sha256').update('').digest('hex')
    const zero = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'empty.txt', sha256: digest, transform: 'none' }, 0, { 'content-type': 'application/offset+octet-stream' }),
    })
    expect(zero.statusCode, zero.body).toBe(201)
    const download = await app.inject({ method: 'GET', url: '/api/tasks/t1/files/download?path=uploads/empty.txt', headers: { 'x-user': 'alice' } })
    expect(download.statusCode).toBe(200)
    const bin = Buffer.from('bin')
    const binHash = createHash('sha256').update(bin).digest('hex')
    await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'a.bin', sha256: binHash, transform: 'none' }, bin.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: bin,
    })
    const descriptor = await app.inject({ method: 'GET', url: '/api/tasks/t1/files/content?path=uploads/a.bin', headers: { 'x-user': 'alice' } })
    expect(descriptor.statusCode).toBe(200)
    expect(descriptor.json().kind).toBe('binary')
  })

  it('invalidates a hash ETag after the file changes on disk', async () => {
    const { app, root } = await harness()
    const body = Buffer.from('old')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'c.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    const url = '/api/tasks/t1/files/download?path=uploads/c.txt'
    const first = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice' } })
    const etag = first.headers.etag as string
    await writeFile(path.join(root, 'users/alice/tasks/t1/uploads/c.txt'), 'changed!')
    const second = await app.inject({ method: 'GET', url, headers: { 'x-user': 'alice', 'if-none-match': etag } })
    expect(second.statusCode).toBe(200)
    expect(second.headers['cache-control']).toBe('private, no-cache')
  })

  it('encodes a Chinese stored path header', async () => {
    const { app } = await harness()
    const body = Buffer.from('cn')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: '照片.txt', sha256: digest, transform: 'none' }, body.length, { 'content-type': 'application/offset+octet-stream' }),
      payload: body,
    })
    expect(created.statusCode, created.body).toBe(201)
    expect(decodeURIComponent(created.headers['x-atelier-stored-path'] as string)).toBe('uploads/照片.txt')
  })

  it('rejects a deferred length and a cross-task upload id', async () => {
    const { app, storage } = await harness()
    await storage.createTask('bob', 't2')
    const body = Buffer.from('x')
    const digest = createHash('sha256').update(body).digest('hex')
    const created = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: uploadHeaders({ filename: 'x.txt', sha256: digest, transform: 'none' }, body.length),
    })
    expect(created.statusCode).toBe(201)
    const id = String(created.headers.location).split('/').pop()
    const head = await app.inject({ method: 'HEAD', url: `/api/tasks/t2/files/tus/${id}`, headers: { ...TUS, 'x-user': 'bob' } })
    expect(head.statusCode).toBe(403)

    const deferred = await app.inject({
      method: 'POST',
      url: '/api/tasks/t1/files/tus',
      headers: { ...TUS, 'upload-defer-length': '1', 'upload-metadata': meta({ filename: 'd.txt', sha256: digest, transform: 'none' }) },
    })
    expect(deferred.statusCode).toBe(400)
  })
})
