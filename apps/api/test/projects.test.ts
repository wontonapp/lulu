import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Storage } from '@atelier/storage'

import { buildApp, type BuiltApp } from '../src/app.js'

const state: { delay: number; seen: { prelude?: string }[] } = { delay: 30, seen: [] }

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async (input: { hooks: { signal: AbortSignal; setFinished(summary: string): void }; prelude?: { content: string | { type: string; text?: string }[] }[] }) => {
    state.seen.push({ ...(input.prelude ? { prelude: input.prelude.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((part) => part.text ?? '').join(''))).join('\n') } : {}) })
    await new Promise((resolve) => setTimeout(resolve, state.delay))
    if (input.hooks.signal.aborted) throw new Error('aborted')
    input.hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const apps: BuiltApp[] = []
let dir = ''

async function harness(): Promise<BuiltApp> {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-projects-'))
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
      defaultQuota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  return built
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function login(built: BuiltApp, username: string, password = 'password-123'): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
  expect(response.statusCode, response.body).toBe(200)
  return cookieOf(response.headers['set-cookie'])
}

async function admin(built: BuiltApp): Promise<string> {
  return login(built, 'admin', 'admin-password-1')
}

async function user(built: BuiltApp, adminCookie: string, username: string, role: 'member' | 'admin' = 'member'): Promise<string> {
  const created = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: adminCookie },
    payload: { username, password: 'password-123', displayName: username },
  })
  expect(created.statusCode, created.body).toBe(201)
  if (role === 'admin') built.db.updateUser(created.json().user.id, { role })
  return login(built, username)
}

async function project(built: BuiltApp, cookie: string, name = '项目甲'): Promise<string> {
  const response = await built.app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: { cookie },
    payload: { name, description: '测试项目', requirements: '输出用中文；表格用 Excel。' },
  })
  expect(response.statusCode, response.body).toBe(201)
  return response.json().project.id as string
}

function upload(filename: string): { headers: Record<string, string>; payload: Buffer } {
  const boundary = 'projectboundary'
  const payload = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/plain\r\n\r\nproject content\r\n--${boundary}--\r\n`,
  )
  return { headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }, payload }
}

async function waitForSeen(count: number): Promise<void> {
  for (let i = 0; i < 100 && state.seen.length < count; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(state.seen.length).toBeGreaterThanOrEqual(count)
}

beforeEach(() => {
  state.seen = []
  state.delay = 30
})

afterEach(async () => {
  for (const built of apps.splice(0)) await built.app.close().catch(() => undefined)
  await rm(dir, { recursive: true, force: true })
})

describe('project spaces', () => {
  it('injects the requirements and mounts project files read-only for the agent', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const id = await project(built, owner)

    const up = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/files/upload`,
      headers: { cookie: owner, ...upload('plan.md').headers },
      payload: upload('plan.md').payload,
    })
    expect(up.statusCode, up.body).toBe(201)

    const boundary = 'rangeboundary'
    const upBinary = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/files/upload`,
      headers: { cookie: owner, 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="data.bin"\r\nContent-Type: application/octet-stream\r\n\r\n0123456789\r\n--${boundary}--\r\n`),
    })
    expect(upBinary.statusCode, upBinary.body).toBe(201)
    const ranged = await built.app.inject({ method: 'GET', url: `/api/projects/${id}/files/download?path=data.bin`, headers: { cookie: owner, range: 'bytes=2-5' } })
    expect(ranged.statusCode, ranged.body).toBe(206)
    expect(ranged.headers['content-range']).toBe('bytes 2-5/10')
    expect(ranged.body).toBe('2345')
    const descriptor = await built.app.inject({ method: 'GET', url: `/api/projects/${id}/files/content?path=data.bin`, headers: { cookie: owner } })
    expect(descriptor.statusCode).toBe(200)
    expect(descriptor.json().kind).toBe('binary')

    const created = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/tasks`,
      headers: { cookie: owner },
      payload: { prompt: '按资料写周报' },
    })
    expect([201, 202]).toContain(created.statusCode)
    const bad = await built.app.inject({ method: 'POST', url: `/api/projects/${id}/tasks`, headers: { cookie: owner }, payload: { prompt: '坏附件', attachments: ['uploads/a.txt', 123] } })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().error.code).toBe('invalid_input')
    const outside = await built.app.inject({ method: 'POST', url: `/api/projects/${id}/tasks`, headers: { cookie: owner }, payload: { prompt: '坏路径', attachments: ['../x'] } })
    expect(outside.statusCode).toBe(400)
    expect(outside.json().error.code).toBe('path_outside')
    const taskId = created.json().task.id as string
    await waitForSeen(1)
    expect(state.seen[0]?.prelude).toContain('表格用 Excel')
    expect(state.seen[0]?.prelude).toContain('/project')

    const storage = new Storage({ root: path.join(dir, 'storage') })
    await storage.init()
    const mounts = await storage.mounts(ownerId(built, 'owner'), taskId, id)
    const mount = mounts.find((entry) => entry.mountPath === '/project')
    expect(mount?.mode).toBe('ro')
    expect(mount?.hostPath.endsWith(`/projects/${id}`)).toBe(true)

    const task = built.db.task(taskId)!
    expect(task.project_id).toBe(id)
  })

  it('gates reads and writes by membership', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const editor = await user(built, adminCookie, 'editor')
    const viewer = await user(built, adminCookie, 'viewer')
    const outsider = await user(built, adminCookie, 'outsider')
    const id = await project(built, owner)

    for (const [cookie, access] of [[editor, 'edit'], [viewer, 'read']] as const) {
      const response = await built.app.inject({
        method: 'POST',
        url: `/api/projects/${id}/members`,
        headers: { cookie: owner },
        payload: { username: (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user.username, access },
      })
      expect(response.statusCode, response.body).toBe(201)
    }

    const created = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/tasks`,
      headers: { cookie: owner },
      payload: { prompt: '共享任务' },
    })
    const taskId = created.json().task.id as string
    await waitForSeen(1)

    // Members see project + task; an outsider gets 404 for both.
    expect((await built.app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: { cookie: editor } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: { cookie: viewer } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: viewer } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: { cookie: outsider } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: outsider } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files`, headers: { cookie: viewer } })).statusCode).toBe(200)

    // Read-only cannot change; it can still open its own task in the project.
    expect((await built.app.inject({ method: 'PATCH', url: `/api/projects/${id}`, headers: { cookie: viewer }, payload: { name: '改名' } })).statusCode).toBe(403)
    expect((await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/files/upload`,
      headers: { cookie: viewer, ...upload('x.txt').headers },
      payload: upload('x.txt').payload,
    })).statusCode).toBe(403)
    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: viewer }, payload: { text: '加一句' } })).statusCode).toBe(403)
    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie: editor }, payload: { text: '加一句' } })).statusCode).toBe(202)
    const viaViewer = await built.app.inject({ method: 'POST', url: `/api/projects/${id}/tasks`, headers: { cookie: viewer }, payload: { prompt: '只读成员也能建' } })
    expect([201, 202]).toContain(viaViewer.statusCode)
    expect((await built.app.inject({ method: 'POST', url: `/api/projects/${id}/tasks`, headers: { cookie: outsider }, payload: { prompt: '混进来' } })).statusCode).toBe(404)
  })

  it('shares search, deliverables and previews with members but not outsiders', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const editor = await user(built, adminCookie, 'editor')
    const outsider = await user(built, adminCookie, 'outsider')
    const id = await project(built, owner)
    const editorId = built.db.userByUsername('editor')!.id
    await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/members`,
      headers: { cookie: owner },
      payload: { username: 'editor' },
    })
    const created = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/tasks`,
      headers: { cookie: owner },
      payload: { prompt: '共享资料任务' },
    })
    const taskId = created.json().task.id as string
    await waitForSeen(1)

    const publicDir = path.join(dir, 'storage', 'deliverables', taskId)
    await mkdir(publicDir, { recursive: true })
    await writeFile(path.join(publicDir, 'report.md'), '# 报告\n')
    const deliverableId = crypto.randomUUID()
    built.db.addDeliverable({
      id: deliverableId,
      taskId,
      path: path.join(publicDir, 'report.md'),
      name: 'report.md',
      size: 9,
      mime: 'text/markdown',
    })
    await mkdir(path.join(dir, 'storage', 'users', built.db.task(taskId)!.user_id, 'tasks', taskId, 'public'), { recursive: true })
    await writeFile(path.join(dir, 'storage', 'users', built.db.task(taskId)!.user_id, 'tasks', taskId, 'public', 'index.html'), '<h1>ok</h1>')

    // Members may download and mint a preview; outsiders may not.
    expect((await built.app.inject({ method: 'GET', url: `/api/deliverables/id/${deliverableId}/download`, headers: { cookie: editor } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/deliverables/id/${deliverableId}/download`, headers: { cookie: outsider } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie: editor }, payload: { file: 'index.html' } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/preview`, headers: { cookie: outsider }, payload: { file: 'index.html' } })).statusCode).toBe(404)

    // Project tasks appear in member search; private tasks stay private.
    const editorTask = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: editor }, payload: { prompt: '私人暗号 LYCHEE-88' } })
    await waitForSeen(2)
    const search = async (cookie: string, q: string) =>
      (await built.app.inject({ method: 'GET', url: `/api/tasks?q=${encodeURIComponent(q)}`, headers: { cookie } })).json().tasks as { id: string }[]
    expect((await search(owner, '共享资料')).map((task) => task.id)).toEqual([taskId])
    expect(await search(outsider, '共享资料')).toEqual([])
    expect(await search(owner, 'LYCHEE-88')).toEqual([])

    // A member's own task survives removal, but the project stops being mounted.
    const own = await built.app.inject({ method: 'POST', url: `/api/projects/${id}/tasks`, headers: { cookie: editor }, payload: { prompt: '编辑自己的任务' } })
    const ownId = own.json().task.id as string
    await waitForSeen(3)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/projects/${id}/members/${editorId}`, headers: { cookie: owner } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: { cookie: editor } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${ownId}/files`, headers: { cookie: editor } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${ownId}/messages`, headers: { cookie: editor }, payload: { text: '接着做' } })).statusCode).toBe(202)
    await waitForSeen(4)
    expect(state.seen.at(-1)?.prelude ?? '').not.toContain('表格用 Excel')
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${ownId}`, headers: { cookie: owner } })).statusCode).toBe(200)
  })

  it('rejects an outsider on every task, file, preview and deliverable route', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const outsider = await user(built, adminCookie, 'outsider')
    const id = await project(built, owner)
    const created = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/tasks`,
      headers: { cookie: owner },
      payload: { prompt: '机密任务 SECRET-91' },
    })
    const taskId = created.json().task.id as string
    await waitForSeen(1)

    const ownerId = built.db.userByUsername('owner')!.id
    const taskDir = path.join(dir, 'storage', 'users', ownerId, 'tasks', taskId)
    await mkdir(path.join(taskDir, '.work'), { recursive: true })
    await writeFile(path.join(taskDir, '.work', 'note.md'), '工作草稿\n')
    await mkdir(path.join(taskDir, 'public'), { recursive: true })
    await writeFile(path.join(taskDir, 'public', 'index.html'), '<h1>secret</h1>')
    const deliverableId = crypto.randomUUID()
    built.db.addDeliverable({ id: deliverableId, taskId, path: path.join(taskDir, 'public', 'index.html'), name: 'index.html', size: 15, mime: 'text/html' })

    const attempts: [string, string, Record<string, unknown>?][] = [
      ['GET', `/api/projects/${id}`],
      ['GET', `/api/projects/${id}/files`],
      ['GET', `/api/projects/${id}/files/content?path=x`],
      ['GET', `/api/projects/${id}/tasks`],
      ['GET', `/api/tasks/${taskId}`],
      ['GET', `/api/tasks/${taskId}/events/history`],
      ['GET', `/api/tasks/${taskId}/files`],
      ['GET', `/api/tasks/${taskId}/files?path=.work`],
      ['GET', `/api/tasks/${taskId}/files/content?path=.work/note.md`],
      ['GET', `/api/tasks/${taskId}/files/download?path=index.html`],
      ['GET', `/api/tasks/${taskId}/files/preview-image?path=index.html&page=1`],
      ['GET', `/api/tasks/${taskId}/files/search?path=note`],
      ['GET', `/api/tasks/${taskId}/files/archive`],
      ['GET', `/api/deliverables/id/${deliverableId}/download`],
      ['GET', `/api/deliverables/${taskId}/download?path=index.html`],
      ['POST', `/api/tasks/${taskId}/messages`, { text: '插一句' }],
      ['POST', `/api/tasks/${taskId}/stop`],
      ['POST', `/api/tasks/${taskId}/continue`],
      ['POST', `/api/tasks/${taskId}/preview`, { file: 'index.html' }],
      ['POST', `/api/tasks/${taskId}/deliverables/${deliverableId}/save-to-project`],
      ['DELETE', `/api/tasks/${taskId}`],
    ]
    for (const [method, url, payload] of attempts) {
      const response = await built.app.inject({ method: method as 'GET', url, headers: { cookie: outsider }, ...(payload ? { payload } : {}) })
      expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(404)
    }
    // The owner still reaches the same routes.
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie: owner } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/files/content?path=.work/note.md`, headers: { cookie: owner } })).statusCode).toBe(200)
  })

  it('lets ops, but not plain admins, into private tasks', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const plainAdmin = await user(built, adminCookie, 'plainuser', 'admin')
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie: owner },
      payload: { prompt: '私人任务 ADMIN-GAP' },
    })
    const taskId = created.json().task.id as string
    await waitForSeen(1)

    const ownerId = built.db.userByUsername('owner')!.id
    const taskDir = path.join(dir, 'storage', 'users', ownerId, 'tasks', taskId)
    await mkdir(path.join(taskDir, 'public'), { recursive: true })
    await writeFile(path.join(taskDir, 'public', 'index.html'), '<h1>secret</h1>')
    await writeFile(path.join(taskDir, 'public', 'shot.png'), 'not really a png')
    const deliverableDir = path.join(dir, 'storage', 'deliverables', taskId)
    await mkdir(deliverableDir, { recursive: true })
    await writeFile(path.join(deliverableDir, 'report.md'), '# 报告\n')
    const deliverableId = crypto.randomUUID()
    built.db.addDeliverable({ id: deliverableId, taskId, path: path.join(deliverableDir, 'report.md'), name: 'report.md', size: 9, mime: 'text/markdown' })

    const attempts: [string, string, Record<string, unknown>?][] = [
      ['GET', `/api/tasks/${taskId}`],
      ['GET', `/api/tasks/${taskId}/events/history`],
      ['GET', `/api/tasks/${taskId}/files`],
      ['GET', `/api/tasks/${taskId}/files/content?path=public/index.html`],
      ['GET', `/api/tasks/${taskId}/files/download?path=public/index.html`],
      ['GET', `/api/tasks/${taskId}/files/preview-image?path=public/shot.png`],
      ['GET', `/api/tasks/${taskId}/files/archive`],
      ['GET', `/api/deliverables/id/${deliverableId}/download`],
      ['GET', `/api/deliverables/${taskId}/download?path=report.md`],
      ['POST', `/api/tasks/${taskId}/messages`, { text: '插一句' }],
      ['POST', `/api/tasks/${taskId}/stop`],
      ['POST', `/api/tasks/${taskId}/preview`, { file: 'index.html' }],
    ]
    for (const [method, url, payload] of attempts) {
      const denied = await built.app.inject({ method: method as 'GET', url, headers: { cookie: plainAdmin }, ...(payload ? { payload } : {}) })
      expect(denied.statusCode, `admin ${method} ${url}: ${denied.body}`).toBe(404)
      const viaOps = await built.app.inject({ method: method as 'GET', url, headers: { 'x-api-key': 'test-ops-key' }, ...(payload ? { payload } : {}) })
      expect([200, 202], `ops ${method} ${url}: ${viaOps.body}`).toContain(viaOps.statusCode)
    }

    const listed = async (headers: Record<string, string>) =>
      (await built.app.inject({ method: 'GET', url: '/api/tasks?q=ADMIN-GAP', headers })).json().tasks as { id: string }[]
    expect(await listed({ cookie: plainAdmin })).toEqual([])
    // The main chat also matches once its notice names the side chat.
    expect((await listed({ 'x-api-key': 'test-ops-key' })).map((task) => task.id)).toContain(taskId)

    // The plain admin still owns its own tasks and keeps the admin console.
    const own = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: plainAdmin }, payload: { prompt: '管理员自己的任务' } })
    const ownId = own.json().task.id as string
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${ownId}`, headers: { cookie: plainAdmin } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie: plainAdmin } })).statusCode).toBe(200)

    // Joining the project still grants the plain admin read access.
    const projectId = await project(built, owner)

    // The project itself is closed to a non-member admin, including the UI's
    // create-task call, until the owner adds it as a member.
    expect((await built.app.inject({ method: 'GET', url: `/api/projects/${projectId}`, headers: { cookie: plainAdmin } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: plainAdmin }, payload: { prompt: '混进项目', projectId } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: '/api/projects', headers: { cookie: plainAdmin } })).json().projects.map((row: { id: string }) => row.id)).not.toContain(projectId)
    const shared = await built.app.inject({ method: 'POST', url: `/api/projects/${projectId}/tasks`, headers: { cookie: owner }, payload: { prompt: '项目任务 MEMBER-GAP' } })
    const sharedId = shared.json().task.id as string
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${sharedId}`, headers: { cookie: plainAdmin } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'POST', url: `/api/projects/${projectId}/members`, headers: { cookie: owner }, payload: { username: 'plainuser', access: 'read' } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${sharedId}`, headers: { cookie: plainAdmin } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: `/api/projects/${projectId}`, headers: { cookie: plainAdmin } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: plainAdmin }, payload: { prompt: '现在能进项目', projectId } })).statusCode).toBe(201)
  })

  it('keeps emoji in uploaded filenames', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const id = await project(built, owner)
    const form = upload('竞品截图 📸-1203.md')
    const response = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/files/upload`,
      headers: { cookie: owner, ...form.headers },
      payload: form.payload,
    })
    expect(response.statusCode, response.body).toBe(201)
    expect(response.json().files[0].name).toBe('竞品截图 📸-1203.md')
    expect(response.json().files[0].path).toBe('竞品截图 📸-1203.md')
  })

  it('saves a deliverable into project files and keeps old tasks project-free', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const viewer = await user(built, adminCookie, 'viewer')
    const id = await project(built, owner)
    await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/members`,
      headers: { cookie: owner },
      payload: { username: 'viewer', access: 'read' },
    })

    const created = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/tasks`,
      headers: { cookie: owner },
      payload: { prompt: '出报告' },
    })
    const taskId = created.json().task.id as string
    await waitForSeen(1)

    const source = path.join(dir, 'storage', 'deliverables', taskId, 'report.md')
    await mkdir(path.dirname(source), { recursive: true })
    await writeFile(source, '# 报告\n')
    const size = (await stat(source)).size
    const deliverableId = crypto.randomUUID()
    built.db.addDeliverable({ id: deliverableId, taskId, path: source, name: 'report.md', size, mime: 'text/markdown' })

    expect((await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/deliverables/${deliverableId}/save-to-project`, headers: { cookie: viewer } })).statusCode).toBe(403)
    const saved = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/deliverables/${deliverableId}/save-to-project`, headers: { cookie: owner } })
    expect(saved.statusCode, saved.body).toBe(201)
    expect((await stat(path.join(dir, 'storage', 'projects', id, 'report.md'))).size).toBe(size)

    // Old-style task without a project keeps working and cannot be saved there.
    const plain = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: owner }, payload: { prompt: '无项目任务' } })
    expect([201, 202]).toContain(plain.statusCode)
    expect(built.db.task(plain.json().task.id)!.project_id).toBeNull()
    await waitForSeen(2)

    // Deleting the project detaches its tasks instead of deleting them.
    expect((await built.app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers: { cookie: owner } })).statusCode).toBe(200)
    expect(built.db.task(taskId)!.project_id).toBeNull()
  })

  it('enforces member management rules', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    await user(built, adminCookie, 'colleague')
    const id = await project(built, owner)

    const added = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/members`,
      headers: { cookie: owner },
      payload: { username: 'colleague', access: 'read' },
    })
    expect(added.statusCode).toBe(201)
    const memberId = added.json().member.id as string
    expect((await built.app.inject({ method: 'POST', url: `/api/projects/${id}/members`, headers: { cookie: owner }, payload: { username: 'colleague' } })).statusCode).toBe(409)
    expect((await built.app.inject({ method: 'PATCH', url: `/api/projects/${id}/members/${memberId}`, headers: { cookie: owner }, payload: { access: 'edit' } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'DELETE', url: `/api/projects/${id}/members/${memberId}`, headers: { cookie: owner } })).statusCode).toBe(200)
    // Owner cannot be removed or demoted.
    const ownerId = built.db.userByUsername('owner')!.id
    expect((await built.app.inject({ method: 'DELETE', url: `/api/projects/${id}/members/${ownerId}`, headers: { cookie: owner } })).statusCode).toBe(409)
  })

  it('does not overwrite an existing file on rename', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    const id = await project(built, owner)
    for (const name of ['a.md', 'b.md']) {
      const form = upload(name)
      const response = await built.app.inject({
        method: 'POST',
        url: `/api/projects/${id}/files/upload`,
        headers: { cookie: owner, ...form.headers },
        payload: form.payload,
      })
      expect(response.statusCode, response.body).toBe(201)
    }

    const conflict = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/files/rename`,
      headers: { cookie: owner },
      payload: { from: 'a.md', to: 'b.md' },
    })
    expect(conflict.statusCode).toBe(409)
    expect(conflict.json().error.code).toBe('conflict')
    expect(await stat(path.join(dir, 'storage', 'projects', id, 'a.md')).then(() => true, () => false)).toBe(true)
    expect(await stat(path.join(dir, 'storage', 'projects', id, 'b.md')).then(() => true, () => false)).toBe(true)

    const moved = await built.app.inject({
      method: 'POST',
      url: `/api/projects/${id}/files/rename`,
      headers: { cookie: owner },
      payload: { from: 'a.md', to: 'c.md' },
    })
    expect(moved.statusCode, moved.body).toBe(200)
    expect(await stat(path.join(dir, 'storage', 'projects', id, 'c.md')).then(() => true, () => false)).toBe(true)
  })

  it('leaves no project row or folder when the membership insert fails', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const owner = await user(built, adminCookie, 'owner')
    built.db.raw.exec("CREATE TRIGGER fail_membership BEFORE INSERT ON project_members BEGIN SELECT RAISE(ABORT, 'boom'); END")
    const projectsRoot = path.join(built.config.storageRoot, 'projects')
    const rowsBefore = (built.db.raw.prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number }).n
    const dirsBefore = await readdir(projectsRoot)

    const failed = await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: owner }, payload: { name: '半截项目' } })
    expect(failed.statusCode).toBe(500)
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number }).n).toBe(rowsBefore)
    expect(await readdir(projectsRoot)).toEqual(dirsBefore)

    built.db.raw.exec('DROP TRIGGER fail_membership')
    const created = await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: owner }, payload: { name: '整个项目' } })
    expect(created.statusCode, created.body).toBe(201)
    expect(await readdir(projectsRoot)).toHaveLength(dirsBefore.length + 1)
  })
})

function ownerId(built: BuiltApp, username: string): string {
  return built.db.userByUsername(username)!.id
}
