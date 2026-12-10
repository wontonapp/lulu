import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const apps: BuiltApp[] = []
const servers: http.Server[] = []
const dirs: string[] = []

function chunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({
    id: 'chunk',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'fake',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`
}

function call(index: number, id: string, name: string, args: unknown): Record<string, unknown> {
  return { index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

/** First step: plan_update and ask_user together, or a direct finish. */
async function fakeModel(): Promise<{ baseUrl: string; requests: () => number }> {
  let requests = 0
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (part) => {
      body += part
    })
    request.on('end', () => {
      requests += 1
      const all = (JSON.parse(body || '{}').messages ?? []) as { role: string; content: unknown }[]
      const messages = all.filter((message) => !(message.role === 'assistant' && /背景已读|按最新用户消息办/.test(String(message.content))))
      const prompt = String(messages.filter((message) => message.role === 'user').at(-1)?.content ?? '')
      const answered = messages.some((message) => message.role === 'assistant')
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      response.flushHeaders()
      if (answered) {
        response.write(chunk({ content: '问题：页面用什么颜色？\n1. 暖色\n2. 冷色' }))
      } else if (prompt.includes('直接完成')) {
        response.write(chunk({ content: '做好了。' }))
        response.write(chunk({ tool_calls: [call(0, 'call_finish', 'task_finish', { summary: '做好了' })] }))
      } else {
        response.write(chunk({ tool_calls: [
          call(0, 'call_plan', 'plan_update', { steps: ['选颜色', '做网页'] }),
          call(1, 'call_ask', 'ask_user', { question: '页面用什么颜色？', options: ['暖色', '冷色'] }),
        ] }))
      }
      response.write(chunk({}, 'stop'))
      return response.end('data: [DONE]\n\n')
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fake model did not listen')
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, requests: () => requests }
}

function cookieOf(header: string | string[] | undefined): string {
  return (Array.isArray(header) ? header[0] : header)?.split(';')[0] ?? ''
}

async function harness(baseURL: string): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-ask-stop-'))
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
      execUrl: 'http://127.0.0.1:1',
      defaultQuota: { maxConcurrentTasks: 2, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

async function waitFor(check: () => Promise<boolean>, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.app.close().catch(() => undefined)
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function startTask(built: BuiltApp, admin: string, prompt: string): Promise<{ cookie: string; taskId: string }> {
  const alice = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: admin },
    payload: { username: 'alice', password: 'password-123' },
  })
  const cookie = cookieOf(alice.headers['set-cookie'])
  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt } })
  expect(created.statusCode, created.body).toBe(201)
  return { cookie, taskId: created.json().task.id as string }
}

async function statusOf(built: BuiltApp, cookie: string, taskId: string): Promise<string> {
  const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
  return response.json().task.status as string
}

describe('ask_user', () => {
  it('runs the rest of the step, then ends the turn without a second model call', async () => {
    const model = await fakeModel()
    const { built, admin } = await harness(model.baseUrl)
    const { cookie, taskId } = await startTask(built, admin, '帮我做个网页，颜色你先问我')

    await waitFor(async () => (await statusOf(built, cookie, taskId)) === 'waiting_user')

    expect(model.requests()).toBe(1)
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
    expect(detail.json().task.status).toBe('waiting_user')
    // The empty draft stays in the database but is not a rendered line.
    const assistants = (detail.json().messages as { role: string; text: string }[]).filter((row) => row.role === 'assistant')
    expect(assistants).toEqual([])
    expect(built.db.steps(taskId).map((step) => step.title)).toEqual(['选颜色', '做网页'])

    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/events/history`, headers: { cookie } })
    const rows = events.json().events as { kind: string; payload: Record<string, unknown> }[]
    const ask = rows.find((row) => row.kind === 'ask.user')
    expect(ask?.payload).toMatchObject({ question: '页面用什么颜色？', options: ['暖色', '冷色'] })
    const result = rows.find((row) => row.kind === 'tool.result' && row.payload.callId === 'call_ask')
    expect(result?.payload.ok).toBe(true)
    expect(String(result?.payload.result)).toContain('不要再在正文里重复')
    expect(String(result?.payload.result)).not.toContain('暖色')
  })

  it('stops right after task_finish instead of asking for another step', async () => {
    const model = await fakeModel()
    const { built, admin } = await harness(model.baseUrl)
    const { cookie, taskId } = await startTask(built, admin, '这个直接完成')

    await waitFor(async () => (await statusOf(built, cookie, taskId)) === 'done')
    expect(model.requests()).toBe(1)
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
    const assistants = (detail.json().messages as { role: string; text: string }[]).filter((row) => row.role === 'assistant')
    expect(assistants.map((row) => row.text).join('')).toBe('做好了。')
    let history: { rounds: { bubbles: { type: string; text: string }[] }[] } = { rounds: [] }
    await waitFor(async () => {
      history = (await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history`, headers: { cookie } })).json()
      return (history.rounds[0]?.bubbles.length ?? 0) > 0
    })
    expect(history.rounds[0]!.bubbles.map((bubble) => bubble.text.trim())).toEqual(['做好了。'])
  })
})
