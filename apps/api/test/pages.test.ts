import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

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
    await writePublic(built, userId, taskId, 'zing.page.json', JSON.stringify({ title: '天气', capabilities: { storage: { sharedWrite: 'members' }, network: { origins: ['https://api.open-meteo.com'] } } }))
    const first = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} })
    expect(first.statusCode, first.body).toBe(200)
    expect(first.json().url).toContain('/p/')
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
    await writePublic(built, userId, taskId, 'zing.page.json', JSON.stringify({ capabilities: { network: { origins: ['http://x.example.com'] } } }))
    const failed = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} })
    expect(failed.statusCode).toBe(400)
    expect(failed.json().error.message).toContain('只收 https')
    expect(built.db.pageVersions(pageId)).toHaveLength(before)
  })

  it('adds granted network origins to preview and share links', async () => {
    const page = built.db.page(pageId)!
    const plain = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/preview`, headers: { cookie }, payload: {} })
    expect(plain.json().url.split('/')[5].split('.')).toHaveLength(3)

    await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/grants/network`, headers: { cookie } })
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
    const restored = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/restore`, headers: { cookie }, payload: { version: 1 } })
    expect(restored.statusCode, restored.body).toBe(200)
    expect(restored.json().version).toBe(3)
    const file = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/preview`, headers: { cookie }, payload: {} })
    expect(file.json().url).toContain(`/p/${page.id}/`)
    expect(await readFile(path.join(built.config.artifactsDir, 'pages', page.id, 'v3', 'index.html'), 'utf8')).toContain('一')
  })

  it('shares and revokes a link', async () => {
    const page = built.db.page(pageId)!
    const created = await built.app.inject({ method: 'POST', url: `/api/pages/${page.id}/share`, headers: { cookie }, payload: {} })
    const token = created.json().token as string
    const meta = await built.app.inject({ method: 'GET', url: `/api/pages/share/${token}` })
    expect(meta.statusCode).toBe(200)
    expect(meta.json().url).toContain(`/s/${token}/`)
    expect(meta.json().page.author).toBeTruthy()
    await built.app.inject({ method: 'DELETE', url: `/api/pages/${page.id}/share/${token}`, headers: { cookie } })
    const closed = await built.app.inject({ method: 'GET', url: `/api/pages/share/${token}` })
    expect(closed.statusCode).toBe(410)
    expect(closed.json().closed).toBe(true)
  })

  it('renames and soft-deletes', async () => {
    const page = built.db.page(pageId)!
    const renamed = await built.app.inject({ method: 'PATCH', url: `/api/pages/${page.id}`, headers: { cookie }, payload: { title: '新名字' } })
    expect(renamed.statusCode).toBe(200)
    expect(renamed.json().page.title).toBe('新名字')
    expect((await built.app.inject({ method: 'DELETE', url: `/api/pages/${page.id}`, headers: { cookie } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/pages', headers: { cookie } })).json().pages).toHaveLength(0)
  })

  it('keeps foreigners out', async () => {
    expect((await built.app.inject({ method: 'GET', url: `/api/pages/${pageId}` })).statusCode).toBe(401)
    const other = await harness()
    expect((await other.built.app.inject({ method: 'GET', url: `/api/pages/${pageId}`, headers: { cookie: other.cookie } })).statusCode).toBe(404)
  })

  it('rolls back the version row and folder when the page update fails', async () => {
    const fresh = await harness()
    const task = await newTask(fresh.built, fresh.cookie)
    await writePublic(fresh.built, fresh.userId, task, 'index.html', '<html><head><title>一</title></head><body>一</body></html>')
    const first = await fresh.built.app.inject({ method: 'POST', url: `/api/tasks/${task}/preview`, headers: { cookie: fresh.cookie }, payload: {} })
    expect(first.statusCode, first.body).toBe(200)
    const page = fresh.built.db.pageByTask(task)!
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
