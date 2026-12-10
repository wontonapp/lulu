import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const IDLE_MS = 400
const apps: BuiltApp[] = []
const servers: http.Server[] = []
const dirs: string[] = []

function chunk(text?: string): string {
  return `data: ${JSON.stringify({
    id: 'chunk',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'fake',
    choices: [{ index: 0, delta: text === undefined ? {} : { content: text }, finish_reason: text === undefined ? 'stop' : null }],
  })}\n\n`
}

async function fakeModel(mode: 'hang' | 'slow' | 'step-hang' | 'url' | 'empty'): Promise<string> {
  let requests = 0
  const server = http.createServer((request, response) => {
    requests += 1
    if (mode === 'step-hang' && requests > 1) return
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    response.flushHeaders()
    if (mode === 'hang') return
    if (mode === 'empty') {
      response.write(chunk())
      return response.end('data: [DONE]\n\n')
    }
    if (mode === 'url') {
      response.write(chunk('网页做好了：http://192.0.2.10:3020/p/abc/index.html?exp=1765000000&sig=abc_DEF'))
      response.write(chunk())
      return response.end('data: [DONE]\n\n')
    }
    if (mode === 'step-hang') {
      // First step: one tool call, then a clean step finish so a second step starts.
      response.write(`data: ${JSON.stringify({
        id: 'chunk',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'fake',
        choices: [{
          index: 0,
          delta: {
            tool_calls: [{
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'plan_update', arguments: '{"steps":["一","二"]}' },
            }],
          },
          finish_reason: null,
        }],
      })}\n\n`)
      response.write(chunk())
      return response.end('data: [DONE]\n\n')
    }
    let sent = 0
    const timer = setInterval(() => {
      sent += 1
      response.write(chunk(`第 ${sent} 段。`))
      if (sent === 8) {
        clearInterval(timer)
        response.write(chunk())
        response.end('data: [DONE]\n\n')
      }
    }, 150)
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fake model did not listen')
  return `http://127.0.0.1:${address.port}/v1`
}

function cookieOf(header: string | string[] | undefined): string {
  return (Array.isArray(header) ? header[0] : header)?.split(';')[0] ?? ''
}

async function harness(baseURL: string): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-idle-'))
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
      modelBaseUrl: baseURL,
      modelTimeoutMs: IDLE_MS,
      toolTimeoutMs: 60_000,
      defaultQuota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

async function start(built: BuiltApp, admin: string, extra: Record<string, unknown> = {}): Promise<{ cookie: string; id: string }> {
  const created = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: admin },
    payload: { username: `waiting-${randomUUID().slice(0, 8)}`, password: 'password-123' },
  })
  expect(created.statusCode, created.body).toBe(201)
  const username = created.json().user.username as string
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  expect(login.statusCode, login.body).toBe(200)
  const cookie = cookieOf(login.headers['set-cookie'])
  const task = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '写一段话', ...extra } })
  expect(task.statusCode, task.body).toBe(201)
  return { cookie, id: task.json().task.id as string }
}

async function detail(built: BuiltApp, cookie: string, id: string): Promise<{ status: string; category?: string; message?: string }> {
  const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })
  const task = response.json().task as { status: string; error?: { category?: string; message?: string } }
  return { status: task.status, ...(task.error?.category ? { category: task.error.category } : {}), ...(task.error?.message ? { message: task.error.message } : {}) }
}

async function waitFor(check: () => Promise<boolean>, ms = 8_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('condition not reached')
}

afterEach(async () => {
  for (const built of apps.splice(0)) await built.app.close().catch(() => undefined)
  for (const server of servers.splice(0)) server.close()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

// Real HTTP + real SDK timers: fake timers cannot drive undici's socket events.
describe('model idle timeout', () => {
  it('stops a silent model and leaves a resumable upstream_timeout', async () => {
    const { built, admin } = await harness(await fakeModel('hang'))
    const { cookie, id } = await start(built, admin)
    const started = Date.now()
    await waitFor(async () => (await detail(built, cookie, id)).status === 'interrupted')
    expect(Date.now() - started).toBeLessThan(5_000)
    const task = await detail(built, cookie, id)
    expect(task.category).toBe('upstream_timeout')
    expect(task.message).toContain('模型太久没回话')
  })

  it('re-arms the header deadline for a model that wedges on the second step', async () => {
    const { built, admin } = await harness(await fakeModel('step-hang'))
    const { cookie, id } = await start(built, admin)
    const started = Date.now()
    await waitFor(async () => (await detail(built, cookie, id)).status === 'interrupted')
    expect(Date.now() - started).toBeLessThan(5_000)
    const task = await detail(built, cookie, id)
    expect(task.category).toBe('upstream_timeout')
    expect(task.message).toContain('模型太久没回话')
  })

  it('keeps a slow model that emits past the same total duration', async () => {
    const { built, admin } = await harness(await fakeModel('slow'))
    const { cookie, id } = await start(built, admin)
    await waitFor(async () => ['done', 'failed', 'interrupted'].includes((await detail(built, cookie, id)).status))
    const task = await detail(built, cookie, id)
    expect(task.status).toBe('done')
  })

  it('stores the reply without the raw preview address', async () => {
    const { built, admin } = await harness(await fakeModel('url'))
    const { cookie, id } = await start(built, admin)
    await waitFor(async () => (await detail(built, cookie, id)).status === 'done')
    const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })
    const text = response.json().messages.filter((message: { role: string }) => message.role === 'assistant').at(-1).text as string
    expect(text).toContain('网页做好了：结果在上面的卡片里')
    expect(text).not.toContain('/p/abc/index.html')
  })

  it('writes a plain can-not-open sentence when the model finishes silently', async () => {
    const { built, admin } = await harness(await fakeModel('empty'))
    const { cookie, id } = await start(built, admin, { attachments: ['uploads/密.pdf'] })
    await waitFor(async () => (await detail(built, cookie, id)).status === 'done')
    const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })
    const text = response.json().messages.filter((message: { role: string }) => message.role === 'assistant').at(-1).text as string
    expect(text).toContain('这个文件打不开')
    expect(text).toContain('直接发 PDF 或照片也行')
  })
})
