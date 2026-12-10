import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ApiConfig } from '../src/config.js'

vi.setConfig({ testTimeout: 60_000 })
import { buildApp, type BuiltApp } from '../src/app.js'
import { Db, type TaskRow } from '../src/db.js'
import { Paths } from '../src/paths.js'
import { buildHistoryTools } from '../src/history/tools.js'
import { claimReport, settleProgress } from '../src/history/service.js'
import { HistoryService } from '../src/history/service.js'

const dirs: string[] = []
let db: Db
let paths: Paths
let service: HistoryService
let alice: string
let bob: string
let side: TaskRow
let card: TaskRow
let main: TaskRow

function hook(taskId: string, kind: 'main' | 'side' | 'task' | 'cobuild' | 'friend' | 'group' = 'main') {
  return { userId: 'alice', taskId, kind }
}

function config(root: string): ApiConfig {
  return { storageRoot: path.join(root, 'storage'), sessionSecret: 'history-secret' } as ApiConfig
}

function user(id: string): string {
  db.createUser({
    id,
    username: id,
    displayName: id,
    passwordHash: 'x',
    role: 'member',
    quota: { maxConcurrentTasks: 2, maxStorageBytes: 1_000_000, maxCpu: 1, maxMemoryMb: 512 },
  })
  return id
}

function task(userId: string, kind: 'side' | 'task', title: string, text: string, parentId?: string): TaskRow {
  const id = crypto.randomUUID()
  db.createTask({ id, userId, kind, parentId: parentId ?? null, title, prompt: text, status: 'running' })
  const messageId = crypto.randomUUID()
  db.addMessage({ id: messageId, taskId: id, role: 'user', text, seq: 1 })
  return db.task(id)!
}

async function deliver(row: TaskRow, name: string, body: string): Promise<string> {
  const dir = paths.deliverable(row.id)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, `${name.split('.')[0]}.bin`), body)
  const id = crypto.randomUUID()
  db.addDeliverable({ id, taskId: row.id, path: path.join(dir, `${name.split('.')[0]}.bin`), name, size: body.length, mime: 'text/plain' })
  return id
}

beforeEach(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-history-'))
  dirs.push(root)
  db = new Db(path.join(root, 'test.db'))
  paths = new Paths(config(root))
  await paths.ensure('alice', 'x').catch(() => undefined)
  service = new HistoryService(db, paths, 'history-secret')
  alice = user('alice')
  bob = user('bob')
  main = db.ensureMainTask(alice)
  side = task(alice, 'side', '做一版活动页', '邀请页要小清新')

  await mkdir(paths.deliverable(side.id), { recursive: true })
  card = task(alice, 'task', '整理报名表', '把报名表整理成 Excel', side.id)
})

afterEach(async () => {
  db.close()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('history search', () => {
  it('finds Chinese two- and three-character words', () => {
    const short = service.search(alice, 'main', main.id, { query: '邀请' })
    expect(short.hits.length).toBeGreaterThan(0)
    const long = service.search(alice, 'main', main.id, { query: '邀请页' })
    expect(long.hits.length).toBeGreaterThan(0)
  })

  it('returns sources only, and hides other users', () => {
    expect(service.search(alice, 'main', main.id, { query: '邀请页' }).hits.length).toBe(1)
    expect(service.search(bob, 'side', db.ensureMainTask(bob).id, { query: '邀请页' }).hits).toEqual([])
    expect(() => service.read(bob, 'main', main.id, { anchor: db.messages(side.id)[0]!.id })).toThrow()
  })

  it('rejects a forged cursor', () => {
    for (let i = 0; i < 8; i += 1) db.addMessage({ id: crypto.randomUUID(), taskId: side.id, role: 'assistant', text: `邀请页第 ${i} 版`, seq: 10 + i })
    const first = service.search(alice, 'main', main.id, { query: '邀请' })
    expect(first.next).not.toBeNull()
    const forged = `${first.next!.slice(0, -2)}xx`
    expect(() => service.search(alice, 'main', main.id, { query: '邀请', cursor: forged })).toThrow(/游标/)
    expect(() => service.search(alice, 'main', main.id, { query: '别的', cursor: first.next! })).toThrow(/游标/)
  })
})

describe('history reads', () => {
  it('reads around an anchor and continues long messages', () => {
    const long = '很长的内容。'.repeat(120)
    const id = crypto.randomUUID()
    db.addMessage({ id, taskId: side.id, role: 'user', text: long, seq: 2 })
    const page = service.read(alice, 'main', main.id, { workId: side.id, anchor: id, direction: 'after' })
    expect(page.messages).toHaveLength(1)
    const one = page.messages[0] as { text: string; truncated: boolean; cursor?: string }
    expect(one.text.length).toBe(350)
    expect(one.truncated).toBe(true)
    const more = service.read(alice, 'main', main.id, { workId: side.id, anchor: id, direction: 'after', cursor: one.cursor })
    expect((more.messages[0] as { text: string }).text.length).toBe(350)
  })

  it('refuses a message from another work', () => {
    expect(() => service.read(alice, 'main', main.id, { workId: card.id, anchor: db.messages(side.id)[0]!.id })).toThrow()
    expect(() => service.listFiles(alice, 'main', main.id, 'nope')).toThrow()
  })
})

describe('files', () => {
  it('lists deliverables with versions and refuses a stale one', async () => {
    const id = await deliver(side, '名单.txt', '张三')
    const listed = service.listFiles(alice, 'main', main.id, side.id)
    expect(listed.files[0]).toMatchObject({ id, version: 1 })
    const read = await service.readFile(alice, 'main', main.id, { workId: side.id, fileId: id, version: 1 })
    expect(read.text).toContain('张三')
    await expect(service.readFile(alice, 'main', main.id, { workId: side.id, fileId: id, version: 2 })).rejects.toThrow(/版/)
  })

  it('marks a page preview and whether it is shared', () => {
    const pageId = crypto.randomUUID()
    db.insertPage({ id: pageId, owner_id: alice, task_id: side.id, title: '活动页', current_version: 1, created_at: 1, updated_at: 1, deleted_at: null })
    db.insertPageVersion({ page_id: pageId, version: 1, created_at: 1, bytes: 10, manifest_json: null })
    const before = service.listFiles(alice, 'main', main.id, side.id).files[0]!
    expect(before).toMatchObject({ previewable: true, published: false, page: true })
    db.insertPageShare({ token: 'tok', page_id: pageId, created_by: alice, created_at: Date.now(), revoked_at: null })
    expect(service.listFiles(alice, 'main', main.id, side.id).files[0]!.published).toBe(true)
  })
})

describe('what the main chat sees', () => {
  it('shows a page made in the main chat with a link', () => {
    const pageId = crypto.randomUUID()
    db.insertPage({ id: pageId, owner_id: alice, task_id: main.id, title: '海边日落', current_version: 1, created_at: 1, updated_at: 1, deleted_at: null })
    db.insertPageVersion({ page_id: pageId, version: 1, created_at: 1, bytes: 10, manifest_json: null })
    const listed = service.listWork(alice, { limit: 10 }).works.find((work) => (work as { id: string }).id === main.id) as {
      current: boolean
      files: { name: string; mime: string; link: string }[]
    }
    expect(listed.current).toBe(true)
    expect(listed.files[0]).toMatchObject({ name: '海边日落', mime: 'text/html', link: `/pages/${pageId}` })
    const own = service.listFiles(alice, 'main', main.id, main.id).files
    expect(own[0]!.link).toBe(`/pages/${pageId}`)
  })

  it('answers the web-page question in one or two steps', () => {
    const pageId = crypto.randomUUID()
    db.insertPage({ id: pageId, owner_id: alice, task_id: side.id, title: '活动页', current_version: 1, created_at: 1, updated_at: 1, deleted_at: null })
    db.insertPageVersion({ page_id: pageId, version: 1, created_at: 1, bytes: 10, manifest_json: null })
    const one = service.listWork(alice, { limit: 10 })
    const row = one.works.find((work) => (work as { id: string }).id === side.id) as { files: { previewable: boolean; published: boolean }[] }
    expect(row.files[0]).toMatchObject({ previewable: true, published: false })

    task(alice, 'side', '第二个网页', '再做一个报名页')
    const many = service.listWork(alice, { limit: 10 })
    expect(many.works.map((work) => (work as { id: string }).id)).toContain(side.id)
    expect(many.works.length).toBeGreaterThan(1)
  })

  it('filters by status and query; main is listed too', () => {
    expect(service.listWork(alice, { query: '报名' }).works.map((row) => (row as { id: string }).id)).toEqual([card.id])
    expect(service.listWork(alice, { status: 'running' }).works.length).toBe(2)
    expect(service.listWork(alice, {}).works.some((row) => (row as { id: string }).id === main.id)).toBe(true)
  })
})

describe('deletion and reporting', () => {
  it('removes hits when a task is hard-deleted', () => {
    expect(service.search(alice, 'main', main.id, { query: '邀请页' }).hits.length).toBe(1)
    db.hardDeleteTask(side.id)
    expect(service.search(alice, 'main', main.id, { query: '邀请页' }).hits).toEqual([])
  })

  it('drops a message hit when the message is deleted', () => {
    const id = db.messages(side.id)[0]!.id
    expect(service.search(alice, 'main', main.id, { query: '邀请页' }).hits.length).toBe(1)
    db.raw.prepare('DELETE FROM messages WHERE id = ?').run(id)
    expect(service.search(alice, 'main', main.id, { query: '邀请页' }).hits).toEqual([])
  })

  it('drops a page bubble when the page is deleted', () => {
    const pageId = crypto.randomUUID()
    db.raw.prepare("INSERT INTO rounds (id, task_id, status, started_at) VALUES (?, ?, 'running', ?)").run(crypto.randomUUID(), side.id, Date.now())
    const bubble = crypto.randomUUID()
    db.addBubble({ id: bubble, roundId: db.rounds(side.id)[0]!.id, taskId: side.id, type: 'page', pageId, text: '独特的活动网页' })
    expect(service.search(alice, 'main', main.id, { query: '独特的活动' }).hits.length).toBe(1)
    db.insertPage({ id: pageId, owner_id: alice, task_id: side.id, title: '页', current_version: 1, created_at: 1, updated_at: 1, deleted_at: null })
    db.setPageDeleted(pageId, Date.now())
    expect(service.search(alice, 'main', main.id, { query: '独特的活动' }).hits).toEqual([])
  })

  it('writes progress once per status and reports once', async () => {
    await deliver(card, '报名表.xlsx', 'a,b')
    settleProgress(db, { ...card, status: 'done' })
    const done = db.task(card.id)!
    expect(done.progress_text).toContain('报名表')
    settleProgress(db, { ...done, progress_text: '改过的' })
    expect(db.task(card.id)!.progress_text).toContain('报名表')
    expect(claimReport(db, card.id)).toBe(true)
    expect(claimReport(db, card.id)).toBe(false)
  })
})

describe('tool registration', () => {

  it('gives all five tools to the main chat and to a card, two to a side chat', () => {
    expect(Object.keys(buildHistoryTools(service, hook(main.id)))).toHaveLength(5)
    expect(Object.keys(buildHistoryTools(service, hook(side.id, 'side'))).sort()).toEqual(['read_history', 'search_history'])
    expect(Object.keys(buildHistoryTools(service, hook(card.id, 'task'))).sort()).toEqual(['list_work', 'list_work_files', 'read_history', 'read_work_file', 'search_history'])
  })

  it('gives guest and cobuild sessions no history at all', () => {
    for (const kind of ['cobuild', 'friend', 'group'] as const) {
      expect(buildHistoryTools(service, hook(card.id, kind))).toEqual({})
      expect(service.search(alice, kind, card.id, { query: '邀请页' })).toEqual({ hits: [], next: null })
    }
  })

  it('lets a card find and read a deliverable from older work', async () => {
    const fileId = await deliver(side, '邀请页.html', '<h1>邀请页</h1>')
    expect(service.search(alice, 'task', card.id, { query: '邀请页' }).hits.length).toBeGreaterThan(0)
    expect(service.listFiles(alice, 'task', card.id, side.id).files.map((file) => file.name)).toContain('邀请页.html')
    const read = await service.readFile(alice, 'task', card.id, { workId: side.id, fileId, version: 1 })
    expect(read.text).toContain('邀请页')
  })
})


describe('task card reports', () => {
  it('posts the result into the parent exactly once', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-report-'))
    dirs.push(root)
    const passwordFile = path.join(root, 'admin-password')
    await writeFile(passwordFile, 'admin-password-1')
    let built: BuiltApp | undefined
    try {
      built = await buildApp({
        config: {
          dataDir: path.join(root, 'data'),
          storageRoot: path.join(root, 'storage'),
          artifactsDir: path.join(root, 'artifacts'),
          dbPath: path.join(root, 'test.db'),
          sessionSecret: 'x',
          previewSecret: 'y',
          apiKey: 'z',
          adminPasswordFile: passwordFile,
          modelApiKey: 'test',
          execUrl: 'http://127.0.0.1:1',
        },
        logger: false,
      })
      await built.app.ready()
      const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
      const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
      const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
      const userId = (me.json() as { user: { id: string } }).user.id
      const parent = built.db.ensureMainTask(userId)
      const childId = crypto.randomUUID()
      built.db.createTask({ id: childId, userId, kind: 'task', parentId: parent.id, title: '做网页', prompt: '做个网页', status: 'done' })
      built.db.addMessage({ id: crypto.randomUUID(), taskId: childId, role: 'assistant', text: '做好了', seq: 1 })
      const child = built.db.task(childId)!
      await built.tasks.reportChild(child)
      await built.tasks.reportChild(child)
      const reports = built.db.messages(parent.id).filter((row) => row.role === 'assistant')
      expect(reports).toHaveLength(1)
      expect(reports[0]!.text).toContain('做网页')
    } finally {
      await built?.app.close().catch(() => undefined)
    }
  })
})
