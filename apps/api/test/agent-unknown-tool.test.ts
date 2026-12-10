import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.setConfig({ testTimeout: 30_000 })

const apps: BuiltApp[] = []
const servers: http.Server[] = []
const dirs: string[] = []

function text(value: string): string {
  return `data: ${JSON.stringify({ id: 'chunk', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [{ index: 0, delta: { content: value }, finish_reason: null }] })}\n\n`
}

function call(index: number, id: string, name: string, args: Record<string, unknown>): string {
  return `data: ${JSON.stringify({
    id: 'chunk',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'fake',
    choices: [{ index: 0, delta: { tool_calls: [{ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }],
  })}\n\n`
}

const stop = (): string => `data: ${JSON.stringify({ id: 'chunk', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`

/** OpenAI-style stream: `unknown` calls a missing tool per step, `known` calls one that exists. */
async function fakeModel(mode: 'unknown-first' | 'unknown-after-tool' | 'unknown-twice'): Promise<{ url: string; requests: () => number }> {
  let requests = 0
  const server = http.createServer((request, response) => {
    requests += 1
    request.resume()
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    response.flushHeaders()
    if (mode === 'unknown-twice') {
      response.end(call(0, `u${requests}`, 'memory_write', {}) + stop())
      return
    }
    if (mode === 'unknown-first' && requests === 1) {
      response.end(call(0, 'u1', 'memory_write', {}) + stop())
      return
    }
    if (mode === 'unknown-after-tool' && requests === 1) {
      response.end(call(0, 'k1', 'quota_remaining', {}) + stop())
      return
    }
    if (mode === 'unknown-after-tool' && requests === 2) {
      response.end(call(0, 'u2', 'memory_write', {}) + stop())
      return
    }
    response.write(text('好了'))
    response.end(call(0, 'f1', 'task_finish', { summary: '好了' }) + stop())
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fake model did not listen')
  return { url: `http://127.0.0.1:${address.port}/v1`, requests: () => requests }
}

async function harness(baseURL: string, modelMaxSteps = 300): Promise<{ built: BuiltApp; cookie: string; main: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-unknown-tool-'))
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
      modelMaxSteps,
      defaultQuota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const main = built.db.ensureMainTask((me.json() as { user: { id: string } }).user.id)
  return { built, cookie, main: main.id }
}

async function status(built: BuiltApp, cookie: string, id: string): Promise<string> {
  const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })
  return (response.json().task as { status: string }).status
}

async function waitFor(check: () => Promise<boolean>, ms = 15_000): Promise<void> {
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

describe('an unknown tool call', () => {
  it('asks again once when nothing ran yet and finishes', async () => {
    const model = await fakeModel('unknown-first')
    const { built, cookie, main } = await harness(model.url)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie }, payload: { text: '你好' } })
    await waitFor(async () => (await status(built, cookie, main)) === 'done')
    expect(model.requests()).toBe(2)
    const rows = built.db.messages(main).filter((row) => row.role === 'assistant')
    expect(rows.map((row) => row.text).join('')).toContain('好了')
  })

  it('does not retry after a tool already ran', async () => {
    const model = await fakeModel('unknown-after-tool')
    const { built, cookie, main } = await harness(model.url)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie }, payload: { text: '你好' } })
    await waitFor(async () => ['failed', 'done'].includes(await status(built, cookie, main)))
    // The SDK asks again in a new step; the earlier tool must not run twice.
    expect(await status(built, cookie, main)).toBe('done')
    expect(model.requests()).toBe(3)
    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${main}/events/history`, headers: { cookie } })
    const calls = (events.json().events as { kind: string; payload: Record<string, unknown> }[]).filter((row) => row.kind === 'tool.call' && row.payload.name === 'quota_remaining')
    expect(calls).toHaveLength(1)
  })

  it('stops at the step cap when the model keeps asking for a missing tool', async () => {
    const model = await fakeModel('unknown-twice')
    const { built, cookie, main } = await harness(model.url, 4)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main}/messages`, headers: { cookie }, payload: { text: '你好' } })
    await waitFor(async () => ['failed', 'done'].includes(await status(built, cookie, main)))
    expect(await status(built, cookie, main)).toBe('failed')
    expect(model.requests()).toBe(4)
  })
})
