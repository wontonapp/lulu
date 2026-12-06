import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 30_000 })

import { buildApp, type BuiltApp } from '../src/app.js'
import { classifyModelError } from '../src/models/types.js'

const closers: (() => Promise<void>)[] = []
const servers: Server[] = []

interface Fake {
  base: string
  platformBase: string
  mode: { models: number; chat: number }
  auth: string[]
}

function sse(text: string): string {
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
  return `${chunk({ role: 'assistant', content: text })}${chunk({}, 'stop')}data: {"id":"x","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\ndata: [DONE]\n\n`
}

async function fake(): Promise<Fake> {
  const state: Fake = { base: '', platformBase: '', mode: { models: 200, chat: 200 }, auth: [] }
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url?.endsWith('/models')) {
      if (state.mode.models !== 200) return response.writeHead(state.mode.models).end('{"error":"no"}')
      return response.end(JSON.stringify({ data: [{ id: 'own-model', context_length: 64000 }, { id: 'other-model' }] }))
    }
    if (request.method === 'POST' && request.url?.endsWith('/chat/completions')) {
      state.auth.push(String(request.headers.authorization ?? ''))
      if (state.mode.chat !== 200) return response.writeHead(state.mode.chat).end('{"error":"bad"}')
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.end(sse(request.url.includes('/own/') ? '自带模型说' : '平台回答说'))
      return
    }
    response.writeHead(404).end()
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  state.base = `http://127.0.0.1:${port}/own/v1`
  state.platformBase = `http://127.0.0.1:${port}/platform/v1`
  return state
}

async function harness(platformBase: string): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-models-'))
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
      modelApiKey: 'platform-key',
      modelBaseUrl: platformBase,
      execUrl: 'http://127.0.0.1:1',
      modelTimeoutMs: 15_000,
    },
    logger: false,
  })
  await built.app.ready()
  built.modelStore.setAllowNets('127.0.0.1/32')
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { built, cookie, userId: (me.json() as { user: { id: string } }).user.id }
}

async function addProvider(built: BuiltApp, cookie: string, baseUrl: string, key = 'own-key'): Promise<{ provider: { id: string }; models: { id: string; contextWindow?: number }[] }> {
  const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie }, payload: { name: '自建', baseUrl, key } })
  expect(response.statusCode, response.body).toBe(201)
  return response.json() as { provider: { id: string }; models: { id: string; contextWindow?: number }[] }
}

async function runTask(built: BuiltApp, cookie: string, text: string): Promise<{ status: string; messages: { role: string; text: string }[]; modelSource: string; error?: { category: string } }> {
  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: text } })
  const id = (created.json() as { task: { id: string } }).task.id
  for (let i = 0; i < 100; i += 1) {
    const view = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })
    const body = view.json() as { task: { status: string; modelSource: string; error?: { category: string } } }
    if (!['running', 'queued'].includes(body.task.status)) {
      return { status: body.task.status, modelSource: body.task.modelSource, messages: (view.json() as { messages: { role: string; text: string }[] }).messages, ...(body.task.error ? { error: body.task.error } : {}) }
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('task did not settle')
}

beforeEach(() => {
  closers.length = 0
  servers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

describe('model providers', () => {
  it('lists models on add and hides the key', async () => {
    const source = await fake()
    const { built, cookie, userId } = await harness(source.platformBase)
    const result = await addProvider(built, cookie, source.base)
    expect(result.models.map((model) => model.id)).toEqual(['own-model', 'other-model'])
    expect(result.models[0]?.contextWindow).toBe(64_000)
    const view = built.modelStore.view(userId, result.provider.id)
    const listed = await built.app.inject({ method: 'GET', url: '/api/models', headers: { cookie } })
    const body = listed.json() as { providers: { hint: string; baseUrl: string }[] }
    expect(body.providers[0]?.hint).toBe('••••-key')
    expect(JSON.stringify(body)).not.toContain('own-key')
    expect(view?.baseUrl).toBe(source.base)
  })


  it('stores per-model limits and defaults a missing window', async () => {
    const source = await fake()
    const { built, cookie, userId } = await harness(source.platformBase)
    const added = await addProvider(built, cookie, source.base)
    const saved = await built.app.inject({ method: 'PUT', url: '/api/models/limits', headers: { cookie }, payload: { providerId: added.provider.id, model: 'other-model', contextWindow: 100_000, maxOutput: 8_000 } })
    expect(saved.statusCode).toBe(200)
    expect(saved.json().limits).toEqual({ contextWindow: 100_000, maxOutput: 8_000 })
    await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie }, payload: { providerId: added.provider.id, model: 'other-model' } })
    const resolved = built.models.resolve(userId)!
    expect(resolved.contextWindow).toBe(100_000)
    expect(resolved.maxOutput).toBe(8_000)
    const listed = (await built.app.inject({ method: 'GET', url: '/api/models', headers: { cookie } })).json()
    expect(listed.providers[0].models.find((model: { model: string }) => model.model === 'other-model')).toMatchObject({ contextWindow: 100_000, maxOutput: 8_000 })
  })

  it('rejects http and LAN addresses until the admin allows them', async () => {
    const source = await fake()
    const { built, cookie } = await harness(source.platformBase)
    const http = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie }, payload: { baseUrl: 'http://127.0.0.1:9/v1', key: 'k' } })
    expect(http.statusCode).toBe(422)
    expect((http.json() as { error: { category: string } }).error.category).toBe('connect_failed')
    built.modelStore.setAllowNets('127.0.0.2/32')
    const blocked = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie }, payload: { baseUrl: source.base, key: 'k' } })
    expect(blocked.statusCode).toBe(422)
    built.modelStore.setAllowNets('127.0.0.1/32')
    const ok = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie }, payload: { baseUrl: source.base, key: 'k' } })
    expect(ok.statusCode).toBe(201)
  })

  it('maps upstream statuses to the five categories', async () => {
    expect(classifyModelError(401, '')).toBe('key_invalid')
    expect(classifyModelError(404, '')).toBe('model_not_found')
    expect(classifyModelError(429, '')).toBe('rate_limited')
    expect(classifyModelError(500, '')).toBe('upstream_error')
    expect(classifyModelError(undefined, 'ECONNREFUSED')).toBe('connect_failed')
  })

  it('uses the own model for the turn and records the source', async () => {
    const source = await fake()
    const { built, cookie } = await harness(source.platformBase)
    const added = await addProvider(built, cookie, source.base)
    await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie }, payload: { providerId: added.provider.id, model: 'own-model' } })
    const task = await runTask(built, cookie, '你好')
    expect(task.status).toBe('done')
    expect(task.modelSource).toBe('own')
    expect(task.messages.at(-1)?.text).toContain('自带模型说')
    expect(source.auth).toContain('Bearer own-key')
  })

  it('does not fall back to the platform model when the own one breaks', async () => {
    const source = await fake()
    const { built, cookie } = await harness(source.platformBase)
    const added = await addProvider(built, cookie, source.base)
    await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie }, payload: { providerId: added.provider.id, model: 'own-model' } })
    source.mode.chat = 401
    const task = await runTask(built, cookie, '你好')
    expect(task.status).toBe('failed')
    expect(task.error?.category).toBe('key_invalid')
    expect(task.messages.map((message) => message.text).join('')).not.toContain('平台回答说')
  })

  it('re-checks the allow list before every request (rebinding)', async () => {
    const source = await fake()
    const { built, cookie } = await harness(source.platformBase)
    const added = await addProvider(built, cookie, source.base)
    await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie }, payload: { providerId: added.provider.id, model: 'own-model' } })
    built.modelStore.setAllowNets('')
    const task = await runTask(built, cookie, '你好')
    expect(task.status).toBe('failed')
    expect(task.error?.category).toBe('connect_failed')
  })

  it('lets admins manage the LAN allow list', async () => {
    const source = await fake()
    const { built, cookie } = await harness(source.platformBase)
    const saved = await built.app.inject({ method: 'PUT', url: '/api/admin/model-nets', headers: { cookie }, payload: { nets: '192.168.0.0/16 10.0.0.0/8 nope' } })
    expect(saved.statusCode).toBe(200)
    expect((saved.json() as { nets: string[]; bad: string[] }).bad).toEqual(['nope'])
    const listed = await built.app.inject({ method: 'GET', url: '/api/admin/model-nets', headers: { cookie } })
    expect((listed.json() as { nets: string[] }).nets).toEqual(['192.168.0.0/16', '10.0.0.0/8'])
  })

  it('keeps platform when nothing is chosen', async () => {
    const source = await fake()
    const { built, cookie } = await harness(source.platformBase)
    const task = await runTask(built, cookie, '你好')
    expect(task.status).toBe('done')
    expect(task.modelSource).toBe('platform')
    expect(task.messages.at(-1)?.text).toContain('平台回答说')
  })
})
