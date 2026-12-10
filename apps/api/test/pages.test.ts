import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import yauzl from 'yauzl'

import { buildApp, type BuiltApp } from '../src/app.js'

const apps: BuiltApp[] = []
const dirs: string[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-pages-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const registered = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `owner${dirs.length}`, password: 'password-123' } })
  const cookie = String(registered.headers['set-cookie']).split(';')[0]!
  return { built, cookie, userId: registered.json().user.id }
}

const writePublic = async (built: BuiltApp, userId: string, taskId: string, file: string, body: string): Promise<void> => {
  const root = built.tasks.deps.paths.task(userId, taskId)
  await mkdir(path.join(root, 'public'), { recursive: true })
  await writeFile(path.join(root, 'public', file), body)
}

const newTask = async (built: BuiltApp, cookie: string): Promise<string> => {
  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '做一个网页' } })
  return created.json().task.id as string
}

afterAll(async () => {
  for (const built of apps) await built.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('pages', () => {
  let built: BuiltApp
  let cookie: string
  let userId: string
  let taskId: string
  let pageId: string

  beforeAll(async () => {
    ({ built, cookie, userId } = await harness())
    taskId = await newTask(built, cookie)
  })

  it('publishes versions and keeps the page name from the title', async () => {
    await writePublic(built, userId, taskId, 'index.html', '<html><head><title>天气页</title></head><body>一</body></html>')
    await writePublic(built, userId, taskId, '.artifact.json', JSON.stringify({ title: '天气', capabilities: { db: {}, network: { origins: ['https://api.open-meteo.com'] } } }))
    const first = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json().url).toContain('/p/')
    built.db.finishRound(built.db.rounds(taskId)[0]!.id, 'done')
    await writePublic(built, userId, taskId, 'index.html', '<html><head><title>天气页</title></head><body>二</body></html>')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} })

    const listed = await built.app.inject({ method: 'GET', url: '/api/pages', headers: { cookie } })
    const page = listed.json().pages[0]
    pageId = page.id
    expect(page.title).toBe('天气页')
    expect(page.versionCount).toBe(2)
    expect(page.version).toBe(2)
    const stored = built.db.pageVersion(page.id, 2)!.manifest_json!
    expect(JSON.parse(stored).capabilities.network.origins).toEqual(['https://api.open-meteo.com'])
  })

  it('rejects a bad manifest without adding a version', async () => {
    const before = built.db.pageVersions(pageId).length
    await writePublic(built, userId, taskId, '.artifact.json', JSON.stringify({ capabilities: { network: { origins: ['http://x.example.com'] } } }))
    const failed = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} })
    expect(failed.statusCode).toBe(400)
    expect(failed.json().error.message).toContain('只收 https')
    expect(built.db.pageVersions(pageId)).toHaveLength(before)
  })

  it('adds granted network origins to preview and share links', async () => {
    const page = built.db.page(pageId)!
    const signed = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/preview`, headers: { cookie }, payload: {} })
    const grant = signed.json().url.split('/')[5]
    const encoded = grant.split('.')[3]
    expect(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))).toEqual(['https://api.open-meteo.com'])
    expect(signed.json().url).toMatch(/\/index\.html$/)

    const share = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/share`, headers: { cookie }, payload: {} })
    const visitorSignup = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `visitor-${Date.now()}`, password: 'password-123' } })
    const visitor = String(visitorSignup.headers['set-cookie']).split(';')[0]
    const anonymous = await built.app.inject({ method: 'GET', url: `/api/pages/share/${share.json().token}`, headers: { cookie: visitor } })
    expect(anonymous.json().url.split('/')[5].split('.')).toHaveLength(3)

    await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/grants/network`, headers: { cookie: visitor } })
    const meta = await built.app.inject({ method: 'GET', url: `/api/pages/share/${share.json().token}`, headers: { cookie: visitor } })
    expect(meta.json().page.capabilities.network).toBe(true)
    expect(meta.json().url.split('/')[5].split('.')[3]).toBe(encoded)
  })

  it('restores an old version as a new one', async () => {
    const page = built.db.page(pageId)!
    const notified = vi.spyOn(built.pageStreams, 'artifact')
    const restored = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/restore`, headers: { cookie }, payload: { version: 1 } })
    expect(restored.statusCode, restored.body).toBe(200)
    expect(notified).toHaveBeenCalledWith(page.id, 3)
    expect(restored.json().version).toBe(3)
    const file = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/preview`, headers: { cookie }, payload: {} })
    expect(file.json().url).toContain(`/p/${page.id}/`)
    expect(await readFile(path.join(built.config.artifactsDir, 'pages', page.id, 'v3', 'index.html'), 'utf8')).toContain('一')
  })

  it('previews an old version without publishing a new one', async () => {
    const page = built.db.page(pageId)!
    const before = page.current_version
    const preview = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/preview`, headers: { cookie }, payload: { version: 1 } })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().url).toContain(`/p/${page.id}v1/`)
    expect(built.db.page(pageId)!.current_version).toBe(before)
  })

  it('downloads the current version as a zip with every file', async () => {
    const page = built.db.page(pageId)!
    await writePublic(built, userId, taskId, '.artifact.json', JSON.stringify({ capabilities: { db: {}, network: { origins: ['https://api.open-meteo.com'] } } }))
    await writePublic(built, userId, taskId, 'style.css', 'body{color:red}')
    const published = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} })
    expect(published.statusCode, published.body).toBe(200)
    const response = await built.app.inject({ method: 'GET', url: `/api/pages/${page.id}/download`, headers: { cookie } })
    expect(response.statusCode, response.body).toBe(200)
    const entries = await new Promise<string[]>((resolve, reject) => {
      yauzl.fromBuffer(response.rawPayload, { lazyEntries: true }, (error, zip) => {
        if (error || !zip) return reject(error)
        const names: string[] = []
        zip.on('entry', (entry: { fileName: string }) => {
          names.push(entry.fileName)
          zip.readEntry()
        })
        zip.on('end', () => resolve(names))
        zip.readEntry()
      })
    })
    expect(entries.sort()).toEqual(['.artifact.json', 'index.html', 'style.css'])
  })

  it('keeps other files when the page publishes itself', async () => {
    const page = built.db.page(pageId)!
    await writePublic(built, userId, taskId, '.artifact.json', JSON.stringify({ capabilities: { artifact: {}, db: {} } }))
    await writePublic(built, userId, taskId, 'style.css', 'body{color:red}')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} })
    const before = built.db.page(pageId)!.current_version
    const published = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/publish`, headers: { cookie }, payload: { html: '<!doctype html><html><head><title>新</title></head><body>二</body></html>', version: before } })
    expect(published.statusCode, published.body).toBe(200)
    expect(await readFile(path.join(built.config.artifactsDir, 'pages', page.id, `v${before + 1}`, 'style.css'), 'utf8')).toBe('body{color:red}')
    expect(JSON.parse(await readFile(path.join(built.config.artifactsDir, 'pages', page.id, `v${before + 1}`, '.artifact.json'), 'utf8'))).toMatchObject({ capabilities: { artifact: {}, db: {} } })
  })

  it('lets only one of two racing publishes win without losing the version folder', async () => {
    const page = built.db.page(pageId)!
    const version = page.current_version
    const body = (n: number) => ({ html: `<!doctype html><html><head><title>并发</title></head><body>${n}</body></html>`, version })
    const [first, second] = await Promise.all([
      built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/publish`, headers: { cookie }, payload: body(1) }),
      built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/publish`, headers: { cookie }, payload: body(2) }),
    ])
    const codes = [first.statusCode, second.statusCode].sort()
    expect(codes).toEqual([200, 409])
    const next = built.db.page(pageId)!.current_version
    expect(next).toBe(version + 1)
    expect(await stat(path.join(built.config.artifactsDir, 'pages', page.id, `v${next}`, 'index.html')).then(() => true, () => false)).toBe(true)
  })

  it('survives a restore racing a publish', async () => {
    const page = built.db.page(pageId)!
    const version = page.current_version
    const [restored, published] = await Promise.all([
      built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/restore`, headers: { cookie }, payload: { version: 1 } }),
      built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/publish`, headers: { cookie }, payload: { html: '<!doctype html><html><body>并发</body></html>', version } }),
    ])
    const results = [restored, published]
    expect(results.some((answer) => answer.statusCode === 200)).toBe(true)
    for (const answer of results.filter((one) => one.statusCode !== 200)) {
      expect(answer.statusCode).toBe(409)
      expect(answer.json().error).toMatchObject({ code: 'conflict', live: expect.any(String) })
    }
    const next = built.db.page(pageId)!.current_version
    expect(next).toBe(version + results.filter((answer) => answer.statusCode === 200).length)
    for (let one = version + 1; one <= next; one += 1) {
      expect(await stat(path.join(built.config.artifactsDir, 'pages', page.id, `v${one}`, 'index.html')).then(() => true, () => false)).toBe(true)
    }
  })

  it('keeps the version folder when a task publish races a restore', async () => {
    const page = built.db.page(pageId)!
    const version = page.current_version
    await writePublic(built, userId, taskId, '.artifact.json', JSON.stringify({ capabilities: { artifact: {}, db: {} } }))
    await writePublic(built, userId, taskId, 'index.html', `<!doctype html><html><body>${version + 1}</body></html>`)
    const [task, restored] = await Promise.all([
      built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} }),
      built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/restore`, headers: { cookie }, payload: { version: 1 } }),
    ])
    expect(task.statusCode, task.body).toBe(200)
    expect(restored.statusCode, restored.body).toBe(200)
    const next = built.db.page(page.id)!.current_version
    for (let one = version + 1; one <= next; one += 1) {
      expect(await stat(path.join(built.config.artifactsDir, 'pages', page.id, `v${one}`, 'index.html')).then(() => true, () => false)).toBe(true)
    }
  })

  it('shares and revokes a link', async () => {
    const page = built.db.page(pageId)!
    const created = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/share`, headers: { cookie }, payload: {} })
    const token = created.json().token as string
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/share/${token}` })).statusCode).toBe(401)
    const visitorSignup = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `share-viewer-${Date.now()}`, password: 'password-123' } })
    const visitor = String(visitorSignup.headers['set-cookie']).split(';')[0]
    const meta = await built.app.inject({ method: 'GET', url: `/api/pages/share/${token}`, headers: { cookie: visitor } })
    expect(meta.statusCode).toBe(200)
    expect(meta.json().url).toContain(`/s/${token}/`)
    expect(meta.json().page.author).toBeTruthy()
    const res = () => ({ ended: false, write: () => true, on: () => undefined, end(this: { ended: boolean }) { this.ended = true } })
    const ownerRes = res()
    const visitorRes = res()
    const adminId = built.db.userByUsername('admin')!.id
    const adminRes = res()
    const pageStreams = built.pageStreams
    for (const [viewer, res] of [[userId, ownerRes], [JSON.parse((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: visitor } })).body).user.id, visitorRes], [adminId, adminRes]] as const) {
      pageStreams.open(page.id, viewer, res as never, () => true, () => ({ exists: false }), () => [])
    }
    await built.app.inject({ method: 'DELETE', url: `/api/pages/${page.id}/share/${token}`, headers: { cookie } })
    expect(visitorRes.ended).toBe(true)
    expect(ownerRes.ended).toBe(false)
    expect(adminRes.ended).toBe(false)
    const closed = await built.app.inject({ method: 'GET', url: `/api/pages/share/${token}`, headers: { cookie: visitor } })
    expect(closed.statusCode).toBe(410)
    expect(closed.json().closed).toBe(true)
  })

  it('revokes idempotently and mints a new link only on request', async () => {
    const page = built.db.page(pageId)!
    const token = (await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/share`, headers: { cookie }, payload: {} })).json().token as string
    for (const _ of [1, 2]) {
      const gone = await built.app.inject({ method: 'DELETE', url: `/api/pages/${page.id}/share/${token}`, headers: { cookie } })
      expect(gone.statusCode, gone.body).toBe(200)
    }
    const visitorSignup = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `share-again-${Date.now()}`, password: 'password-123' } })
    const visitor = String(visitorSignup.headers['set-cookie']).split(';')[0]
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/share/${token}`, headers: { cookie: visitor } })).statusCode).toBe(410)

    const detail = await built.app.inject({ method: 'GET', url: `/api/pages/${page.id}`, headers: { cookie } })
    expect(detail.json().page).toMatchObject({ shareToken: null, hadShare: true })

    const next = (await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/share`, headers: { cookie }, payload: {} })).json().token as string
    expect(next).not.toBe(token)
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/share/${token}`, headers: { cookie: visitor } })).statusCode).toBe(410)
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/share/${next}`, headers: { cookie: visitor } })).statusCode).toBe(200)
  })

  it('marks a fresh page unshared and drops the old token from the preview map', async () => {
    const fresh = randomUUID()
    built.db.raw.prepare('INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, 1, 1, 1)').run(fresh, userId, '新页')
    const detail = await built.app.inject({ method: 'GET', url: `/api/pages/${fresh}`, headers: { cookie } })
    expect(detail.json().page).toMatchObject({ shareToken: null, hadShare: false })

    const token = (await built.app.inject({ method: 'POST', url: `/api/pages/${fresh}/share`, headers: { cookie }, payload: {} })).json().token as string
    await built.app.inject({ method: 'DELETE', url: `/api/pages/${fresh}/share/${token}`, headers: { cookie } })
    const map = async (): Promise<Record<string, unknown>> => JSON.parse(await readFile(built.config.previewMapPath, 'utf8')) as Record<string, unknown>
    expect(Object.keys(await map())).not.toContain(token)

    const next = (await built.app.inject({ method: 'POST', url: `/api/pages/${fresh}/share`, headers: { cookie }, payload: {} })).json().token as string
    const after = await map()
    expect(Object.keys(after)).toContain(next)
    expect(Object.keys(after)).not.toContain(token)
    built.db.raw.prepare('DELETE FROM pages WHERE id = ?').run(fresh)
  })

  it('hands the owning task head to the reader', async () => {
    const detail = await built.app.inject({ method: 'GET', url: `/api/pages/${pageId}`, headers: { cookie } })
    expect(detail.statusCode, detail.body).toBe(200)
    expect(detail.json().page.taskSeq).toBe(await built.log.seq(taskId))
  })

  it('renames and soft-deletes', async () => {
    const page = built.db.page(pageId)!
    const renamed = await built.app.inject({ method: 'PATCH', url: `/api/pages/${page.id}`, headers: { cookie }, payload: { title: '新名字' } })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json().page.title).toBe('新名字')
    expect((await built.app.inject({ method: 'DELETE', url: `/api/pages/${page.id}`, headers: { cookie } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/pages', headers: { cookie } })).json().pages).toHaveLength(0)
  })

  it('admits other members only while a share is live', async () => {
    built.db.raw.prepare('UPDATE pages SET deleted_at = NULL WHERE id = ?').run(pageId)
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/${pageId}` })).statusCode).toBe(401)
    const signup = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `foreign-${Date.now()}`, password: 'password-123' } })
    const other = String(signup.headers['set-cookie']).split(';')[0]
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/${pageId}`, headers: { cookie: other } })).statusCode).toBe(404)

    const shared = await built.app.inject({ method: 'POST', url: `/api/pages/${pageId}/share`, headers: { cookie }, payload: {} })
    const detail = await built.app.inject({ method: 'GET', url: `/api/pages/${pageId}`, headers: { cookie: other } })
    expect(detail.statusCode, detail.body).toBe(200)
    expect(detail.json().page.viewer.canEdit).toBe(false)
    expect(detail.json().page.versions).toHaveLength(1)
    expect((await built.app.inject({ method: 'PUT', url: `/api/pages/${pageId}/db/doc`, headers: { cookie: other }, payload: { path: 'notes/a', data: {} } })).statusCode).toBe(200)

    const old = await built.app.inject({ method: 'POST', url: `/api/pages/${pageId}/preview`, headers: { cookie: other }, payload: { version: 1 } })
    expect(old.statusCode).toBe(400)

    await built.app.inject({ method: 'DELETE', url: `/api/pages/${pageId}/share/${shared.json().token}`, headers: { cookie } })
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/${pageId}`, headers: { cookie: other } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/${pageId}/db/doc?path=notes/a`, headers: { cookie: other } })).statusCode).toBe(404)
  }, 30_000)

  it('rolls back the version row and folder when the page update fails', async () => {
    const fresh = await harness()
    const task = await newTask(fresh.built, fresh.cookie)
    await writePublic(fresh.built, fresh.userId, task, 'index.html', '<html><head><title>一</title></head><body>一</body></html>')
    const first = await fresh.built.app.inject({ method: 'POST', url: `/api/tasks/${task}/preview`, headers: { cookie: fresh.cookie }, payload: {} })
    expect(first.statusCode, first.body).toBe(200)
    const page = fresh.built.db.pageByTask(task)!
    fresh.built.db.finishRound(fresh.built.db.rounds(task)[0]!.id, 'done')
    fresh.built.db.createRound(randomUUID(), task)
    fresh.built.db.raw.exec("CREATE TRIGGER fail_page_update BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'boom'); END")
    await writePublic(fresh.built, fresh.userId, task, 'index.html', '<html><head><title>一</title></head><body>二</body></html>')

    const failed = await fresh.built.app.inject({ method: 'POST', url: `/api/tasks/${task}/preview`, headers: { cookie: fresh.cookie }, payload: {} })
    expect(failed.statusCode).toBe(500)
    expect(fresh.built.db.page(page.id)!.current_version).toBe(1)
    expect(fresh.built.db.pageVersions(page.id).map((row) => row.version)).toEqual([1])
    expect(await stat(path.join(fresh.built.config.artifactsDir, 'pages', page.id, 'v2')).then(() => true, () => false)).toBe(false)

    fresh.built.db.raw.exec('DROP TRIGGER fail_page_update')
    const retried = await fresh.built.app.inject({ method: 'POST', url: `/api/tasks/${task}/preview`, headers: { cookie: fresh.cookie }, payload: {} })
    expect(retried.statusCode, retried.body).toBe(200)
    expect(fresh.built.db.page(page.id)!.current_version).toBe(2)
  })

  it('rolls back a failed restore to an old version', async () => {
    const fresh = await harness()
    const task = await newTask(fresh.built, fresh.cookie)
    await writePublic(fresh.built, fresh.userId, task, 'index.html', '<html><head><title>一</title></head><body>一</body></html>')
    await fresh.built.app.inject({ method: 'POST', url: `/api/tasks/${task}/preview`, headers: { cookie: fresh.cookie }, payload: {} })
    fresh.built.db.finishRound(fresh.built.db.rounds(task)[0]!.id, 'done')
    await writePublic(fresh.built, fresh.userId, task, 'index.html', '<html><head><title>一</title></head><body>二</body></html>')
    await fresh.built.app.inject({ method: 'POST', url: `/api/tasks/${task}/preview`, headers: { cookie: fresh.cookie }, payload: {} })
    const page = fresh.built.db.pageByTask(task)!
    expect(page.current_version).toBe(2)
    fresh.built.db.raw.exec("CREATE TRIGGER fail_page_update BEFORE UPDATE ON pages BEGIN SELECT RAISE(ABORT, 'boom'); END")

    const failed = await fresh.built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/restore`, headers: { cookie: fresh.cookie }, payload: { version: 1 } })
    expect(failed.statusCode).toBe(500)
    expect(fresh.built.db.page(page.id)!.current_version).toBe(2)
    expect(fresh.built.db.pageVersions(page.id).map((row) => row.version).sort()).toEqual([1, 2])
    expect(await stat(path.join(fresh.built.config.artifactsDir, 'pages', page.id, 'v3')).then(() => true, () => false)).toBe(false)

    fresh.built.db.raw.exec('DROP TRIGGER fail_page_update')
    const retried = await fresh.built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/restore`, headers: { cookie: fresh.cookie }, payload: { version: 1 } })
    expect(retried.statusCode, retried.body).toBe(200)
    expect(fresh.built.db.page(page.id)!.current_version).toBe(3)
  })
})
