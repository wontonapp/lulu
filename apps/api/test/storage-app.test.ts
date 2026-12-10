import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { AddressInfo } from 'node:net'
import type { FastifyInstance } from 'fastify'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vitest'

import { buildApp } from '../src/app.js'
import type { Db } from '../src/db.js'

const closers: (() => Promise<void>)[] = []

async function stack(before?: (dir: string) => Promise<void>, extra: { uploadDailyBytes?: number; officeUrl?: string } = {}): Promise<{ app: FastifyInstance; db: Db; dir: string }> {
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
      ...extra,
      ...(process.env.TEST_OFFICE_URL ? { officeUrl: process.env.TEST_OFFICE_URL } : {}),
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
    expect(old.headers['cache-control']).toContain('immutable')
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
    if (!process.env.TEST_OFFICE_URL) { console.warn('office render test skipped: TEST_OFFICE_URL not set'); return }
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

  it('converts a staged HEIC before it rests and keeps hashes per caller', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const bob = await makeUser(app, 'bob')
    const heic = readFileSync(path.join(import.meta.dirname, 'fixtures', 'iphone-photo.heic'))
    const upload = formFile('IMG_001.HEIC', heic)
    const staged = await app.inject({ method: 'POST', url: '/api/uploads', headers: { cookie: alice.cookie, 'content-type': upload.contentType }, payload: upload.payload })
    expect(staged.statusCode, staged.body).toBe(201)
    const rel = staged.json().files[0].path as string
    expect(rel.endsWith('.webp')).toBe(true)
    await expect(import('node:fs/promises').then((fs) => fs.readdir(path.join(dir, 'storage', path.dirname(rel))))).resolves.toEqual([path.basename(rel)])
    const metadata = await sharp(path.join(dir, 'storage', rel)).metadata()
    expect(metadata.format).toBe('webp')
    expect(metadata.exif).toBeUndefined()

    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const digest = createHash('sha256').update(heic).digest('hex')
    const meta = Object.entries({ filename: 'x.HEIC', sha256: digest, transform: 'heic-webp-v1' })
      .map(([key, value]) => `${key} ${Buffer.from(value).toString('base64')}`).join(',')
    const tus = await app.inject({
      method: 'POST',
      url: `/api/tasks/${taskId}/files/tus`,
      headers: { cookie: alice.cookie, 'tus-resumable': '1.0.0', 'upload-length': String(heic.length), 'upload-metadata': meta, 'content-type': 'application/offset+octet-stream' },
      payload: heic,
    })
    expect(tus.statusCode, tus.body).toBe(201)
    const hit = await app.inject({ method: 'POST', url: `/api/tasks/${taskId}/files/precheck`, headers: { cookie: alice.cookie }, payload: { sha256: digest, size: heic.length, name: 'x.HEIC', transform: 'heic-webp-v1' } })
    expect(hit.statusCode, hit.body).toBe(200)
    expect(hit.json().path).toContain('.webp')

    const bobTask = crypto.randomUUID()
    db.createTask({ id: bobTask, userId: bob.id, title: 't', prompt: 'p', status: 'done' })
    const miss = await app.inject({ method: 'POST', url: `/api/tasks/${bobTask}/files/precheck`, headers: { cookie: bob.cookie }, payload: { sha256: digest, size: heic.length, name: 'x.HEIC', transform: 'heic-webp-v1' } })
    expect(miss.statusCode, miss.body).toBe(200)
    expect(miss.json().exists).toBe(false)
  })

  it('enforces the daily limit on the legacy multipart route', async () => {
    const { app, db } = await stack(undefined, { uploadDailyBytes: 5 })
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const upload = formFile('big.txt', Buffer.from('0123456789'))
    const response = await app.inject({ method: 'POST', url: `/api/tasks/${taskId}/files/upload?path=uploads`, headers: { cookie: alice.cookie, 'content-type': upload.contentType }, payload: upload.payload })
    expect(response.statusCode, response.body).toBe(429)
    expect(response.body).toContain('daily_upload_limit')
    const listed = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files?path=uploads`, headers: { cookie: alice.cookie } })
    expect(listed.json().entries).toEqual([])
  })

  it('writes a collaborator staging upload into the owner task and keeps the owner index', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const bob = await makeUser(app, 'bob')
    const project = await app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: alice.cookie }, payload: { name: '合作', description: 'd', requirements: 'r' } })
    const projectId = project.json().project.id as string
    const invoked = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/members`, headers: { cookie: alice.cookie }, payload: { username: 'bob', access: 'edit' } })
    expect(invoked.statusCode, invoked.body).toBe(201)
    const created = await app.inject({ method: 'POST', url: `/api/projects/${projectId}/tasks`, headers: { cookie: alice.cookie }, payload: { prompt: '共享' } })
    const taskId = created.json().task.id as string
    const ownersFile = path.join(dir, 'storage', '.meta', 'task-owners.json')
    const staged = await app.inject({ method: 'POST', url: '/api/uploads', headers: { cookie: bob.cookie, 'content-type': formFile('b.txt', Buffer.from('bob')).contentType }, payload: formFile('b.txt', Buffer.from('bob')).payload })
    expect(staged.statusCode, staged.body).toBe(201)
    const sent = await app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: bob.cookie }, payload: { text: '附件', attachments: [staged.json().files[0].path] } })
    expect(sent.statusCode, sent.body).toBe(202)
    expect(readFileSync(path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', 'b.txt'), 'utf8')).toBe('bob')
    expect(JSON.parse(readFileSync(ownersFile, 'utf8'))[taskId]).toBe(alice.id)
    expect(db.task(taskId)?.user_id).toBe(alice.id)
  })

  it('moves a staged attachment into an existing task message', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const staged = await app.inject({ method: 'POST', url: '/api/uploads', headers: { cookie: alice.cookie, 'content-type': formFile('a.txt', Buffer.from('hello')).contentType }, payload: formFile('a.txt', Buffer.from('hello')).payload })
    expect(staged.statusCode, staged.body).toBe(201)
    const stagingPath = staged.json().files[0].path as string
    const sent = await app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice.cookie }, payload: { text: '带附件', attachments: [stagingPath] } })
    expect(sent.statusCode, sent.body).toBe(202)
    const row = db.raw.prepare('SELECT attachments FROM messages WHERE task_id = ?').get(taskId) as { attachments: string }
    expect(JSON.parse(row.attachments)).toEqual(['uploads/a.txt'])
    expect(readFileSync(path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', 'a.txt'), 'utf8')).toBe('hello')
  })

  it('packs public and uploads without .work unless asked', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    for (const [rel, body] of [['.work/context/1.json', '{}'], ['public/index.html', '<p>x</p>'], ['uploads/a.txt', 'a'], ['sub/.work/keep.txt', 'k']] as const) {
      const target = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, rel)
      await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(target), { recursive: true }).then(() => fs.writeFile(target, body)))
    }
    await import('node:fs/promises').then((fs) => fs.symlink('../.work/context/1.json', path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'public', 'link')))
    const listing = async (query: string) => {
      const zip = await app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files/archive${query}`, headers: { cookie: alice.cookie } })
      const file = path.join(dir, `a${query.replace(/\W/g, '')}.zip`)
      await writeFile(file, zip.rawPayload)
      const names = (await import('node:child_process')).execFileSync('unzip', ['-Z1', file]).toString()
      return names
    }
    const normal = await listing('')
    expect(normal).toContain('public/index.html')
    expect(normal).toContain('uploads/a.txt')
    expect(normal).not.toContain('.work/context/1.json')
    expect(normal).not.toContain('public/link')
    expect(normal).toContain('链接未打包.txt')
    expect(await listing('?all=1')).toContain('.work/context/1.json')
    expect(await listing('?path=sub')).toContain('.work/keep.txt')
    expect(await listing('?path=.work')).toContain('context/1.json')
  })

  it('lists uploads and deliverables in one feed', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: '项目沟通', prompt: 'p', status: 'done' })
    const dirPath = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads')
    await import('node:fs/promises').then((fs) => fs.mkdir(dirPath, { recursive: true }).then(() => fs.writeFile(path.join(dirPath, 'a.txt'), 'a')))
    db.createRound('r', taskId)
    db.addMessage({ id: crypto.randomUUID(), taskId, role: 'user', text: 'x', attachments: ['uploads/a.txt'], roundId: 'r', seq: 1 })
    const deliverable = path.join(dir, 'storage', 'deliverables', taskId)
    await import('node:fs/promises').then((fs) => fs.mkdir(deliverable, { recursive: true }).then(() => fs.writeFile(path.join(deliverable, 'b.txt'), 'bb')))
    db.addDeliverable({ id: 'd1', taskId, path: path.join(deliverable, 'b.txt'), name: 'b.txt', size: 2, mime: 'text/plain' })
    const feed = await app.inject({ method: 'GET', url: '/api/files', headers: { cookie: alice.cookie } })
    expect(feed.statusCode, feed.body).toBe(200)
    expect(feed.json().items.map((one: { name: string }) => one.name).sort()).toEqual(['a.txt', 'b.txt'])
  })

  it('converts an office deliverable for the preview route', async () => {
    const office = createServer((request, response) => {
      if (request.method !== 'POST') return response.writeHead(404).end()
      request.resume()
      request.on('end', async () => {
        const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF')
        response.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf)
      })
    })
    await new Promise<void>((resolve) => office.listen(0, '127.0.0.1', resolve))
    closers.push(() => new Promise((resolve) => office.close(() => resolve())))
    const port = (office.address() as AddressInfo).port
    const { app, db, dir } = await stack(undefined, { officeUrl: `http://127.0.0.1:${port}` })
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const target = path.join(dir, 'storage', 'deliverables', taskId, 'x.docx')
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(target), { recursive: true }).then(() => fs.writeFile(target, 'docx')))
    db.addDeliverable({ id: 'd-off', taskId, path: target, name: 'x.docx', size: 4, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
    const preview = await app.inject({ method: 'GET', url: '/api/deliverables/id/d-off/preview', headers: { cookie: alice.cookie } })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.headers['content-type']).toBe('image/png')
    expect(preview.headers['x-page-count']).toBe('1')
  })


  it('shows only my files from tasks I can still reach', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const bob = await makeUser(app, 'bob')
    const carol = await makeUser(app, 'carol')
    const put = async (taskId: string, rel: string, body: string, senderId: string) => {
      const target = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, rel)
      await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(target), { recursive: true }).then(() => fs.writeFile(target, body)))
      const roundId = crypto.randomUUID()
      db.createRound(roundId, taskId)
      db.addMessage({ id: crypto.randomUUID(), taskId, role: 'user', text: '', attachments: [rel], roundId, senderId, seq: 1 })
    }
    const names = async (cookie: string) => {
      const response = await app.inject({ method: 'GET', url: '/api/files', headers: { cookie } })
      expect(response.statusCode, response.body).toBe(200)
      return response.json().items.map((one: { name: string }) => one.name) as string[]
    }

    const groupTask = crypto.randomUUID()
    db.createTask({ id: groupTask, userId: alice.id, kind: 'group', title: '群', prompt: 'p', status: 'done' })
    db.raw.prepare('INSERT INTO groups (id, task_id, name, owner_id, created_at) VALUES (?, ?, ?, ?, ?)').run('g1', groupTask, '群', alice.id, Date.now())
    for (const [id, joined] of [[alice.id, 1] as const, [bob.id, 1] as const]) db.raw.prepare('INSERT INTO group_members (group_id, user_id, role, joined, created_at) VALUES (?, ?, ?, ?, ?)').run('g1', id, id === alice.id ? 'owner' : 'member', joined, Date.now())
    await put(groupTask, 'uploads/a1.txt', 'a1', alice.id)
    await put(groupTask, 'uploads/b1.txt', 'b1', bob.id)
    expect(await names(bob.cookie)).toContain('b1.txt')
    expect(await names(bob.cookie)).not.toContain('a1.txt')
    expect(await names(alice.cookie)).toContain('a1.txt')
    expect(await names(alice.cookie)).not.toContain('b1.txt')
    expect(await names(carol.cookie)).not.toContain('b1.txt')

    db.raw.prepare('UPDATE group_members SET joined = 0 WHERE group_id = ? AND user_id = ?').run('g1', alice.id)
    await put(groupTask, 'uploads/b2.txt', 'b2', bob.id)
    expect(await names(alice.cookie)).not.toContain('b2.txt')
    expect(await names(bob.cookie)).toContain('b2.txt')
    const shared = path.join(dir, 'storage', 'deliverables', groupTask)
    await import('node:fs/promises').then((fs) => fs.mkdir(shared, { recursive: true }).then(() => fs.writeFile(path.join(shared, 'later.txt'), 'later')))
    db.addDeliverable({ id: 'd-later', taskId: groupTask, path: path.join(shared, 'later.txt'), name: 'later.txt', size: 5, mime: 'text/plain' })
    expect(await names(alice.cookie)).not.toContain('later.txt')
    expect(await names(bob.cookie)).toContain('later.txt')
    expect((await app.inject({ method: 'GET', url: '/api/deliverables/id/d-later/preview', headers: { cookie: alice.cookie } })).statusCode).toBe(404)
    expect((await app.inject({ method: 'GET', url: '/api/deliverables/id/d-later/preview', headers: { cookie: bob.cookie } })).statusCode).toBe(200)

    const dmTask = crypto.randomUUID()
    db.createTask({ id: dmTask, userId: alice.id, kind: 'friend', title: '私聊', prompt: 'p', status: 'done' })
    db.raw.prepare('INSERT INTO dms (id, task_id, created_at) VALUES (?, ?, ?)').run('dm1', dmTask, Date.now())
    for (const [id, peer] of [[alice.id, bob.id] as const, [bob.id, alice.id] as const]) db.raw.prepare('INSERT INTO dm_members (dm_id, user_id, peer_id) VALUES (?, ?, ?)').run('dm1', id, peer)
    await put(dmTask, 'uploads/a-dm.txt', 'a', alice.id)
    await put(dmTask, 'uploads/dm.txt', 'dm', bob.id)
    expect(await names(alice.cookie)).toContain('a-dm.txt')
    expect(await names(alice.cookie)).not.toContain('dm.txt')
    expect(await names(bob.cookie)).toContain('dm.txt')
    expect(await names(carol.cookie)).not.toContain('dm.txt')

    const projectTask = crypto.randomUUID()
    db.raw.prepare('INSERT INTO projects (id, owner_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('p1', alice.id, '合作', Date.now(), Date.now())
    db.createTask({ id: projectTask, userId: alice.id, projectId: 'p1', title: '共同', prompt: 'p', status: 'done' })
    db.raw.prepare('INSERT INTO project_members (project_id, user_id, access, created_at) VALUES (?, ?, ?, ?)').run('p1', bob.id, 'edit', Date.now())
    await put(projectTask, 'uploads/team.txt', 'team', bob.id)
    expect(await names(bob.cookie)).toContain('team.txt')
    expect(await names(carol.cookie)).not.toContain('team.txt')
  })

  it('resolves attachment paths inside the task instead of probing the host', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: '', prompt: 'p', status: 'done' })
    const file = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', 'passwd')
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(file), { recursive: true }).then(() => fs.writeFile(file, '12345')))
    db.createRound('r', taskId)
    db.addMessage({ id: crypto.randomUUID(), taskId, role: 'user', text: '', attachments: ['uploads/../../../../etc/passwd'], roundId: 'r', senderId: alice.id, seq: 1 })
    const feed = await app.inject({ method: 'GET', url: '/api/files', headers: { cookie: alice.cookie } })
    expect(feed.json().items).toHaveLength(1)
    expect(feed.json().items[0].size).toBe(5)
    expect(feed.json().items[0].taskTitle).toBe('')
  })

  it('pages by time and id across a batch sharing one timestamp', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    db.createRound('r', taskId)
    const at = Date.now() - 1_000
    for (let n = 0; n < 15; n += 1) {
      const id = crypto.randomUUID()
      const rels = [`uploads/a#${n}.txt`, `uploads/b&${n}.txt`]
      for (const rel of rels) {
        const target = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, rel)
        await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(target), { recursive: true }).then(() => fs.writeFile(target, rel)))
      }
      db.addMessage({ id, taskId, role: 'user', text: '', attachments: rels, roundId: 'r', senderId: alice.id, seq: n + 1 })
      db.raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id)
    }
    await import('node:fs/promises').then((fs) => fs.rm(path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', 'a#0.txt')))
    const first = await app.inject({ method: 'GET', url: '/api/files?limit=20', headers: { cookie: alice.cookie } })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json().items).toHaveLength(20)
    expect(first.json().next).toMatch(/^\d+:upload:/)
    expect(first.json().next).toMatch(/[#&]/)
    const second = await app.inject({ method: 'GET', url: `/api/files?limit=20&before=${encodeURIComponent(first.json().next)}`, headers: { cookie: alice.cookie } })
    expect(second.statusCode, second.body).toBe(200)
    expect(second.json().items).toHaveLength(9)
    expect(second.json().next).toBeNull()
  })

  it('follows symlinked deliverable paths but drops files outside storage', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const real = path.join(dir, 'storage', 'deliverables', taskId)
    await import('node:fs/promises').then((fs) => fs.mkdir(real, { recursive: true }).then(() => fs.writeFile(path.join(real, 'in.txt'), 'in')))
    const link = path.join(dir, 'linked-deliverables')
    await import('node:fs/promises').then((fs) => fs.symlink(real, link))
    db.addDeliverable({ id: 'd-link', taskId, path: path.join(link, 'in.txt'), name: 'in.txt', size: 2, mime: 'text/plain' })
    const outside = path.join(dir, 'outside.txt')
    await writeFile(outside, 'out')
    db.addDeliverable({ id: 'd-out', taskId, path: outside, name: 'outside.txt', size: 3, mime: 'text/plain' })
    const escape = path.join(real, 'escape.txt')
    await import('node:fs/promises').then((fs) => fs.symlink(outside, escape))
    db.addDeliverable({ id: 'd-escape', taskId, path: escape, name: 'escape.txt', size: 3, mime: 'text/plain' })
    const feed = await app.inject({ method: 'GET', url: '/api/files', headers: { cookie: alice.cookie } })
    expect(feed.statusCode, feed.body).toBe(200)
    expect(feed.json().items.map((one: { name: string }) => one.name)).toEqual(['in.txt'])
    expect(feed.json().items[0].path).toBeUndefined()
  })

  it('keeps both feeds advancing when one source spans far past the other', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    db.createRound('r', taskId)
    const add = async (at: number, attachments: string[], seq: number) => {
      const id = crypto.randomUUID()
      db.addMessage({ id, taskId, role: 'user', text: '', attachments, roundId: 'r', senderId: alice.id, seq })
      db.raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id)
    }
    for (let n = 0; n < 45; n += 1) await add(1000 - n, [`uploads/gone${n}.txt`], n + 1)
    const kept = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', 'alive.txt')
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(kept), { recursive: true }).then(() => fs.writeFile(kept, 'alive')))
    await add(950, ['uploads/alive.txt'], 46)
    const shared = path.join(dir, 'storage', 'deliverables', taskId)
    await import('node:fs/promises').then((fs) => fs.mkdir(shared, { recursive: true }).then(() => fs.writeFile(path.join(shared, 'old.txt'), 'old')))
    db.addDeliverable({ id: 'd-old', taskId, path: path.join(shared, 'old.txt'), name: 'old.txt', size: 3, mime: 'text/plain' })
    db.raw.prepare('UPDATE deliverables SET created_at = ? WHERE id = ?').run(900, 'd-old')
    const feed = await app.inject({ method: 'GET', url: '/api/files', headers: { cookie: alice.cookie } })
    expect(feed.statusCode, feed.body).toBe(200)
    expect(feed.json().items.map((one: { name: string }) => one.name)).toEqual(['alive.txt', 'old.txt'])
  })

  it('walks more than a batch of records sharing one millisecond', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const shared = path.join(dir, 'storage', 'deliverables', taskId)
    await import('node:fs/promises').then((fs) => fs.mkdir(shared, { recursive: true }))
    const at = Date.now() - 1_000
    for (let n = 0; n < 50; n += 1) {
      const file = path.join(shared, `f${String(n).padStart(2, '0')}.txt`)
      await writeFile(file, String(n))
      db.addDeliverable({ id: `d${String(n).padStart(2, '0')}`, taskId, path: file, name: `f${n}.txt`, size: 1, mime: 'text/plain' })
      db.raw.prepare('UPDATE deliverables SET created_at = ? WHERE id = ?').run(at, `d${String(n).padStart(2, '0')}`)
    }
    const seen: string[] = []
    let before = ''
    for (let page = 0; page < 3; page += 1) {
      const response = await app.inject({ method: 'GET', url: `/api/files?limit=20${before ? `&before=${encodeURIComponent(before)}` : ''}`, headers: { cookie: alice.cookie } })
      expect(response.statusCode, response.body).toBe(200)
      seen.push(...response.json().items.map((one: { id: string }) => one.id))
      before = response.json().next
      if (!before) break
    }
    expect(seen).toHaveLength(50)
    expect(new Set(seen).size).toBe(50)
  })

  it('keeps a valid upload ahead of a full page of same-millisecond deliverables', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    db.createRound('r', taskId)
    const at = Date.now() - 1_000
    for (let n = 0; n < 40; n += 1) {
      const id = `m${60 + n}`
      db.addMessage({ id, taskId, role: 'user', text: '', attachments: [`uploads/gone${n}.txt`], roundId: 'r', senderId: alice.id, seq: n + 1 })
      db.raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id)
    }
    const alive = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', 'alive.txt')
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(alive), { recursive: true }).then(() => fs.writeFile(alive, 'alive')))
    db.addMessage({ id: 'm50', taskId, role: 'user', text: '', attachments: ['uploads/alive.txt'], roundId: 'r', senderId: alice.id, seq: 99 })
    db.raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, 'm50')
    const shared = path.join(dir, 'storage', 'deliverables', taskId)
    await import('node:fs/promises').then((fs) => fs.mkdir(shared, { recursive: true }))
    for (let n = 0; n < 20; n += 1) {
      const id = `z${String(n).padStart(2, '0')}`
      const file = path.join(shared, `${id}.txt`)
      await writeFile(file, id)
      db.addDeliverable({ id, taskId, path: file, name: `${id}.txt`, size: 3, mime: 'text/plain' })
      db.raw.prepare('UPDATE deliverables SET created_at = ? WHERE id = ?').run(at, id)
    }
    const first = await app.inject({ method: 'GET', url: '/api/files?limit=20', headers: { cookie: alice.cookie } })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json().items.map((one: { name: string }) => one.name)).toEqual(['alive.txt', ...Array.from({ length: 19 }, (_, n) => `z${String(19 - n).padStart(2, '0')}.txt`)])
    const second = await app.inject({ method: 'GET', url: `/api/files?limit=20&before=${encodeURIComponent(first.json().next)}`, headers: { cookie: alice.cookie } })
    expect(second.json().items.map((one: { name: string }) => one.name)).toEqual(['z00.txt'])
  })

  it('does not repeat a boundary upload when a second batch is needed', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    db.createRound('r', taskId)
    for (let n = 0; n < 20; n += 1) {
      const id = `n${String(n).padStart(2, '0')}`
      db.addMessage({ id, taskId, role: 'user', text: '', attachments: [`uploads/gone${n}.txt`], roundId: 'r', senderId: alice.id, seq: n + 1 })
      db.raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(1_100 - n, id)
    }
    for (const [id, at] of [['m21', 900], ['m22', 899]] as const) {
      const file = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', `${id}.txt`)
      await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(file), { recursive: true }).then(() => fs.writeFile(file, id)))
      db.addMessage({ id, taskId, role: 'user', text: '', attachments: [`uploads/${id}.txt`], roundId: 'r', senderId: alice.id, seq: 100 })
      db.raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id)
    }
    const feed = await app.inject({ method: 'GET', url: '/api/files?limit=20', headers: { cookie: alice.cookie } })
    expect(feed.statusCode, feed.body).toBe(200)
    expect(feed.json().items.map((one: { id: string }) => one.id)).toEqual([expect.stringContaining('m21'), expect.stringContaining('m22')])
  })

  it('stores one copy of equivalent attachments on task creation', async () => {
    const { app, db } = await stack()
    const alice = await makeUser(app, 'alice')
    const made = await app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice.cookie }, payload: { prompt: 'x', attachments: ['uploads/a.txt', 'uploads/./a.txt'] } })
    expect([201, 202]).toContain(made.statusCode)
    const taskId = made.json().task.id as string
    expect(JSON.parse(db.messages(taskId)[0]!.attachments)).toEqual(['uploads/a.txt'])
  })

  it('rejects illegal and non-string attachments on the main chat', async () => {
    const { app, db } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const send = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: alice.cookie }, payload })
    expect((await send({ text: 'hi', attachments: ['/etc/hostname'] })).statusCode).toBe(400)
    const blank = await send({ text: '', attachments: ['../secret.txt'] })
    expect(blank.statusCode).toBe(400)
    expect(blank.json().error.code).toBe('path_outside')
    const mixed = await send({ text: 'hi', attachments: ['uploads/a.txt', 123] })
    expect(mixed.statusCode).toBe(400)
    expect(mixed.json().error.code).toBe('invalid_input')
    expect(db.messages(taskId)).toHaveLength(0)
  })

  it('survives non-string attachment entries and non-array JSON', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const file = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', 'ok.txt')
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(file), { recursive: true }).then(() => fs.writeFile(file, 'ok')))
    db.createRound('r', taskId)
    db.addMessage({ id: crypto.randomUUID(), taskId, role: 'user', text: '', attachments: [], roundId: 'r', senderId: alice.id, seq: 1 })
    db.raw.prepare("UPDATE messages SET attachments = '[null,123,{\"a\":1},\"uploads/ok.txt\"]' WHERE task_id = ?").run(taskId)
    const dirty = await app.inject({ method: 'GET', url: '/api/files', headers: { cookie: alice.cookie } })
    expect(dirty.statusCode, dirty.body).toBe(200)
    expect(dirty.json().items.map((one: { name: string }) => one.name)).toEqual(['ok.txt'])
    db.addMessage({ id: crypto.randomUUID(), taskId, role: 'user', text: '', attachments: [], roundId: 'r', senderId: alice.id, seq: 2 })
    db.raw.prepare("UPDATE messages SET attachments = '{\"a\":1}' WHERE seq = 2 AND task_id = ?").run(taskId)
    expect((await app.inject({ method: 'GET', url: '/api/files', headers: { cookie: alice.cookie } })).statusCode).toBe(200)
  })

  it('returns no next cursor when the page is exactly full', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const shared = path.join(dir, 'storage', 'deliverables', taskId)
    await import('node:fs/promises').then((fs) => fs.mkdir(shared, { recursive: true }))
    for (let n = 0; n < 20; n += 1) {
      const file = path.join(shared, `f${n}.txt`)
      await writeFile(file, String(n))
      db.addDeliverable({ id: `d${n}`, taskId, path: file, name: `f${n}.txt`, size: 1, mime: 'text/plain' })
    }
    const feed = await app.inject({ method: 'GET', url: '/api/files?limit=20', headers: { cookie: alice.cookie } })
    expect(feed.json().items).toHaveLength(20)
    expect(feed.json().next).toBeNull()
  })

  it('does not repeat the same attachment twice in one message', async () => {
    const { app, db, dir } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const file = path.join(dir, 'storage', 'users', alice.id, 'tasks', taskId, 'uploads', 'same.txt')
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(file), { recursive: true }).then(() => fs.writeFile(file, 'same')))
    db.createRound('r', taskId)
    db.addMessage({ id: crypto.randomUUID(), taskId, role: 'user', text: '', attachments: ['uploads/same.txt', 'uploads/./same.txt', 'uploads/same.txt'], roundId: 'r', senderId: alice.id, seq: 1 })
    const feed = await app.inject({ method: 'GET', url: '/api/files', headers: { cookie: alice.cookie } })
    expect(feed.json().items).toHaveLength(1)
  })

  it('sandboxes active preview types and keeps passive ones inline', async () => {
    const { app, db } = await stack()
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const dirPath = path.join('/tmp', `r78-${crypto.randomUUID()}`)
    await import('node:fs/promises').then((fs) => fs.mkdir(dirPath, { recursive: true }))
    const html = path.join(dirPath, 'x.html')
    const png = path.join(dirPath, 'x.png')
    await writeFile(html, '<script>alert(1)</script>')
    await writeFile(png, await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).png().toBuffer())
    db.addDeliverable({ id: 'html', taskId, path: html, name: 'x.html', size: 20, mime: 'text/html' })
    db.addDeliverable({ id: 'png', taskId, path: png, name: 'x.png', size: 40, mime: 'image/png' })
    const active = await app.inject({ method: 'GET', url: '/api/deliverables/id/html/preview', headers: { cookie: alice.cookie } })
    expect(active.statusCode).toBe(200)
    expect(active.headers['content-security-policy']).toContain('sandbox')
    expect(active.headers['x-content-type-options']).toBe('nosniff')
    expect(active.headers['content-disposition']).toContain('attachment')
    const passive = await app.inject({ method: 'GET', url: '/api/deliverables/id/png/preview', headers: { cookie: alice.cookie } })
    expect(passive.statusCode).toBe(200)
    expect(passive.headers['content-disposition']).toContain('inline')
  })

  it('rejects bad pages, converts an office file once, and reports a broken converter', async () => {
    let calls = 0
    let broken = false
    const pdf = readFileSync(path.join(import.meta.dirname, 'fixtures', 'one-page.pdf'))
    const office = createServer((request, response) => {
      if (request.method !== 'POST') return response.writeHead(404).end()
      calls += 1
      request.resume()
      request.on('end', () => response.writeHead(200, { 'content-type': 'application/pdf' }).end(broken ? '%PDF-1.4\nbroken' : pdf))
    })
    await new Promise<void>((resolve) => office.listen(0, '127.0.0.1', resolve))
    closers.push(() => new Promise((resolve) => office.close(() => resolve())))
    const port = (office.address() as AddressInfo).port
    const { app, db, dir } = await stack(undefined, { officeUrl: `http://127.0.0.1:${port}` })
    const alice = await makeUser(app, 'alice')
    const taskId = crypto.randomUUID()
    db.createTask({ id: taskId, userId: alice.id, title: 't', prompt: 'p', status: 'done' })
    const target = path.join(dir, 'storage', 'deliverables', taskId, 'x.docx')
    await import('node:fs/promises').then((fs) => fs.mkdir(path.dirname(target), { recursive: true }).then(() => fs.writeFile(target, 'docx')))
    db.addDeliverable({ id: 'd-office', taskId, path: target, name: 'x.docx', size: 4, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
    expect((await app.inject({ method: 'GET', url: '/api/deliverables/id/d-office/preview?page=abc', headers: { cookie: alice.cookie } })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/api/deliverables/id/d-office/preview?page=0', headers: { cookie: alice.cookie } })).statusCode).toBe(400)
    const one = await app.inject({ method: 'GET', url: '/api/deliverables/id/d-office/preview', headers: { cookie: alice.cookie } })
    expect(one.statusCode, one.body).toBe(200)
    expect(one.headers['x-page']).toBe('1')
    const two = await app.inject({ method: 'GET', url: '/api/deliverables/id/d-office/preview?page=2', headers: { cookie: alice.cookie } })
    expect(two.headers['x-page']).toBe('1')
    expect(calls).toBe(1)
    broken = true
    const other = path.join(dir, 'storage', 'deliverables', taskId, 'y.docx')
    await writeFile(other, 'docx')
    db.addDeliverable({ id: 'd-broken', taskId, path: other, name: 'y.docx', size: 4, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
    expect((await app.inject({ method: 'GET', url: '/api/deliverables/id/d-broken/preview', headers: { cookie: alice.cookie } })).statusCode).toBe(502)
    expect((await app.inject({ method: 'GET', url: '/api/deliverables/id/d-broken/preview', headers: { cookie: alice.cookie } })).statusCode).toBe(502)
    const cache = path.join(dir, 'data', 'office-cache')
    expect(await (await import('node:fs/promises')).readdir(cache).then((names) => names.filter((name) => name.endsWith('.tmp')))).toEqual([])
    broken = false
    expect((await app.inject({ method: 'GET', url: '/api/deliverables/id/d-broken/preview', headers: { cookie: alice.cookie } })).statusCode).toBe(200)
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
