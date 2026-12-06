import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const apps: BuiltApp[] = []
const dirs: string[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string; map: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-preview-map-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const map = path.join(dir, 'data', 'previews.json')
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
      previewMapPath: map,
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const registered = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `owner${dirs.length}`, password: 'password-123' } })
  const cookie = String(registered.headers['set-cookie']).split(';')[0]!
  return { built, cookie, userId: registered.json().user.id, map }
}

const newTask = async (built: BuiltApp, cookie: string, userId: string, body: string): Promise<string> => {
  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '做一个网页' } })
  const taskId = created.json().task.id as string
  await mkdir(path.join(built.tasks.deps.paths.task(userId, taskId), 'public'), { recursive: true })
  await writeFile(path.join(built.tasks.deps.paths.task(userId, taskId), 'public', 'index.html'), body)
  return taskId
}

const publish = async (built: BuiltApp, cookie: string, taskId: string) =>
  built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie }, payload: {} })

afterAll(async () => {
  for (const built of apps) await built.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('previews.json', () => {
  let built: BuiltApp
  let cookie: string
  let userId: string
  let map: string

  beforeAll(async () => {
    ({ built, cookie, userId, map } = await harness())
  })

  it('keeps the old map and reports when the file cannot be parsed', async () => {
    const taskId = await newTask(built, cookie, userId, '<title>改版前</title>')
    const first = await publish(built, cookie, taskId)
    expect(first.statusCode, first.body).toBe(200)
    const before = await readFile(map, 'utf8')
    expect(Object.keys(JSON.parse(before))).toHaveLength(1)

    await writeFile(map, '{ this is not json')
    const task2 = await newTask(built, cookie, userId, '<title>改版后</title>')
    const broken = await publish(built, cookie, task2)
    expect(broken.statusCode, broken.body).toBe(500)
    expect(await readFile(map, 'utf8')).toBe('{ this is not json')

    await writeFile(map, before)
    const repaired = await publish(built, cookie, task2)
    expect(repaired.statusCode, repaired.body).toBe(200)
    expect(Object.keys(JSON.parse(await readFile(map, 'utf8')))).toHaveLength(2)
  })

  it('starts an empty map when the file does not exist yet', async () => {
    await rm(map, { force: true })
    const taskId = await newTask(built, cookie, userId, '<title>第一次</title>')
    const published = await publish(built, cookie, taskId)
    expect(published.statusCode, published.body).toBe(200)
    expect(Object.keys(JSON.parse(await readFile(map, 'utf8')))).toHaveLength(1)
  })

  it('drops a deleted task page and its share from the map', async () => {
    const taskId = await newTask(built, cookie, userId, '<title>要删的</title>')
    const published = await publish(built, cookie, taskId)
    expect(published.statusCode, published.body).toBe(200)
    const pageId = built.db.pageByTask(taskId)!.id
    const share = await built.app.inject({ method: 'POST', url: `/api/pages/${pageId}/share`, headers: { cookie }, payload: {} })
    expect(share.statusCode, share.body).toBe(200)
    expect(Object.keys(JSON.parse(await readFile(map, 'utf8')))).toHaveLength(3)

    const removed = await built.app.inject({ method: 'DELETE', url: `/api/tasks/${taskId}`, headers: { cookie } })
    expect(removed.statusCode, removed.body).toBe(200)
    expect(Object.keys(JSON.parse(await readFile(map, 'utf8')))).toHaveLength(1)
    expect(JSON.parse(await readFile(map, 'utf8'))[pageId]).toBeUndefined()
  })
})
