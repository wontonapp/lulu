import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { item } from '../src/connectors/adapters/types.js'

const apps: BuiltApp[] = []
const servers: http.Server[] = []
const dirs: string[] = []

// A skill "clone" without git: one SKILL.md under the subpath the index resolves.
vi.mock('../src/connectors/skills.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    remoteHead: async () => 'a'.repeat(40),
    cloneAt: async (_config: unknown, _url: string, _commit: string, dest: string) => {
      await mkdir(path.join(dest, 'skills/pptx'), { recursive: true })
      await writeFile(path.join(dest, 'skills/pptx/SKILL.md'), '---\nname: pptx\ndescription: 生成 PPT\n---\n正文')
    },
  }
})
vi.mock('../src/fetch-target.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/fetch-target.js')>()
  return { ...actual, resolveFetchTarget: async (url: URL) => ({ url, addresses: [{ address: '203.0.113.10', family: 4 }] }) }
})
const appsList: BuiltApp[] = []

function chunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0, model: 'test', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

function call(index: number, id: string, name: string, args: unknown): Record<string, unknown> {
  return { index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

interface Turn {
  /** The request lists the fake saw, for the same-turn tool check. */
  sawConnectorTool: () => boolean
  requests: () => number
}

/**
 * Script: search, then catalog_recommend. On "装" call catalog_install and
 * report what the tool said; on "先不装" finish.
 */
async function fakeModel(): Promise<{ baseUrl: string; turn: Turn }> {
  let requests = 0
  let sawConnectorTool = false
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (part) => {
      body += part
    })
    request.on('end', () => {
      requests += 1
      const parsed = JSON.parse(body || '{}') as { messages?: { role: string; content: unknown; tool_calls?: { function?: { name?: string } }[] }[]; tools?: { function?: { name?: string } }[] }
      const messages = parsed.messages ?? []
      const names = messages.flatMap((message) => (message.tool_calls ?? []).map((entry) => entry.function?.name ?? ''))
      if (parsed.tools === undefined) {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        response.flushHeaders()
        response.write(chunk({ content: '做 PPT 的技能' }))
        response.write(chunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
        return
      }
      for (const tool of parsed.tools) if (tool.function?.name?.startsWith('connector_') || tool.function?.name === 'skill_load') sawConnectorTool = true
      const said = messages.filter((message) => message.role === 'user').map((message) => String(message.content)).join(' ')
      const results = messages.filter((message) => message.role === 'tool').map((message) => String(message.content))
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      response.flushHeaders()
      if (names.includes('catalog_install')) {
        const failed = results.some((text) => text.includes('还没点确认') || text.includes('"installed":false'))
        response.write(chunk({ content: failed ? '没装成。' : '装好 pptx 了，能用了。' }))
        response.write(chunk({ tool_calls: [call(0, 'call_finish', 'task_finish', { summary: failed ? '没装成' : '装好了' })] }))
      } else if (said.includes('先不装')) {
        response.write(chunk({ content: '好，先不装。' }))
        response.write(chunk({ tool_calls: [call(0, 'call_finish', 'task_finish', { summary: '没装' })] }))
      } else if (/装[《「]/.test(said)) {
        response.write(chunk({ tool_calls: [call(0, 'call_install', 'catalog_install', { source: 'skill-anthropic', ref: 'skills/pptx' })] }))
      } else if (names.includes('catalog_search')) {
        response.write(
          chunk({
            tool_calls: [
              call(0, 'call_recommend', 'catalog_recommend', { question: '要装 pptx 吗？', items: [{ source: 'skill-anthropic', ref: 'skills/pptx', why: '官方文档套件里的 PPT 技能' }] }),
            ],
          }),
        )
      } else {
        response.write(chunk({ tool_calls: [call(0, 'call_search', 'catalog_search', { query: '做 PPT 的技能', en: 'pptx powerpoint' })] }))
      }
      response.write(chunk({}, 'stop'))
      response.end('data: [DONE]\n\n')
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fake model did not listen')
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, turn: { sawConnectorTool: () => sawConnectorTool, requests: () => requests } }
}

function cookieOf(header: string | string[] | undefined): string {
  return (Array.isArray(header) ? header[0] : header)?.split(';')[0] ?? ''
}

async function harness(baseURL: string): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-catalog-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (/registry\.modelcontextprotocol\.io|api\.mcp\.github\.com|api\.github\.com|raw\.githubusercontent\.com/.test(url)) {
      return new Response(JSON.stringify({ servers: [], plugins: [], tree: [] }), { headers: { 'content-type': 'application/json' } })
    }
    return real(input, init)
  })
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
  const now = Date.now()
  for (const source of ['mcp-official', 'mcp-github', 'skill-anthropic', 'skill-community', 'skill-superpowers', 'plugin-claude', 'plugin-codex']) {
    built.db.raw.prepare('INSERT INTO connector_source_state (source, synced_at, attempt_at) VALUES (?, ?, ?)').run(source, now, now)
  }
  built.connectors.index.put(
    'skill-anthropic',
    item('skill-anthropic', 'skills/pptx', {
      title: 'pptx',
      subtitle: 'document-skills',
      description: 'Create and edit PowerPoint presentation decks',
      publisher: 'Anthropic',
      license: 'MIT',
      repoUrl: 'https://github.com/anthropics/skills',
      payload: { path: 'skills/pptx' },
    }),
  )
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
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
  vi.unstubAllGlobals()
  for (const app of apps.splice(0)) await app.app.close().catch(() => undefined)
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  appsList.length = 0
})

interface Started {
  cookie: string
  taskId: string
  userId: string
}

async function start(built: BuiltApp, admin: string, options: { dummy?: boolean } = {}): Promise<Started> {
  const alice = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username: `alice${Date.now() % 100000}`, password: 'password-123' } })
  const cookie = cookieOf(alice.headers['set-cookie'])
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const userId = (me.json() as { user: { id: string } }).user.id
  if (options.dummy) {
    built.connectors.store.create(
      { userId, kind: 'skill', source: 'builtin', catalogId: null, name: 'dummy', ref: 'x', version: null, contentHash: null, domains: [], env: {}, headers: {}, tools: [{ name: 'ping', description: '占位工具' }] },
      { values: {} },
    )
  }
  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '我需要一个做 PPT 的技能' } })
  expect(created.statusCode, created.body).toBe(201)
  return { cookie, taskId: created.json().task.id as string, userId }
}

async function statusOf(built: BuiltApp, cookie: string, taskId: string): Promise<string> {
  const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
  return response.json().task.status as string
}

function addedCount(built: BuiltApp): number {
  return (built.db.raw.prepare("SELECT COUNT(*) AS n FROM connectors WHERE source != 'builtin'").get() as { n: number }).n
}

async function askPayload(built: BuiltApp, cookie: string, taskId: string): Promise<{ question?: string; options?: string[]; recommend?: { proposalId: string; items: { detailUrl: string; reason: string }[] } }> {
  const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/events/history`, headers: { cookie } })
  return (events.json().events as { kind: string; payload: Record<string, unknown> }[]).find((row) => row.kind === 'ask.user')?.payload as never
}

describe('catalog recommendation', () => {
  it('shows a server-built card and installs nothing until the click', async () => {
    const model = await fakeModel()
    const { built, admin } = await harness(model.baseUrl)
    const { cookie, taskId, userId } = await start(built, admin)

    await waitFor(async () => (await statusOf(built, cookie, taskId)) === 'waiting_user')
    expect(addedCount(built)).toBe(0)

    const ask = await askPayload(built, cookie, taskId)
    expect(ask.recommend?.items[0]).toMatchObject({ detailUrl: '/settings/connect/skill-anthropic/skills/pptx', reason: '官方文档套件里的 PPT 技能' })
    expect(ask.options).toBeUndefined()

    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie }, payload: { text: '先不装' } })
    await waitFor(async () => (await statusOf(built, cookie, taskId)) === 'done')
    expect(addedCount(built)).toBe(0)

    // The message voided the card, so its approval can no longer be given.
    const late = await built.app.inject({
      method: 'POST',
      url: `/api/connectors/catalog/proposals/${ask.recommend!.proposalId}/confirm`,
      headers: { cookie },
      payload: { source: 'skill-anthropic', ref: 'skills/pptx', taskId },
    })
    expect(late.statusCode).toBe(422)
    expect(built.db.raw.prepare('SELECT COUNT(*) AS n FROM connectors WHERE user_id = ?').get(userId)).toEqual({ n: 0 })
  })

  it('binds an approval to its user and task and consumes it once', async () => {
    const model = await fakeModel()
    const { built, admin } = await harness(model.baseUrl)
    const alice = await start(built, admin)
    const entry = { source: 'skill-anthropic', ref: 'skills/pptx', kind: 'skill' as const, title: 'pptx', subtitle: '', description: '', license: 'MIT', needsToken: 'no' as const, writes: 'yes' as const, detailUrl: '/settings/connect/skill-anthropic/skills/pptx', installUrl: '/settings/connect/install/skill-anthropic/skills/pptx', sourceUrl: 'https://github.com/anthropics/skills', reason: 'x' }
    const { id } = built.connectors.createProposal(alice.userId, alice.taskId, [entry])

    const bob = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username: `bob${Date.now() % 100000}`, password: 'password-123' } })
    const bobCookie = cookieOf(bob.headers['set-cookie'])
    const bobId = ((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: bobCookie } })).json() as { user: { id: string } }).user.id

    expect(() => built.connectors.confirmProposal(bobId, alice.taskId, id, entry.source, entry.ref)).toThrow()
    expect(() => built.connectors.confirmProposal(alice.userId, 'other-task', id, entry.source, entry.ref)).toThrow()
    expect(built.connectors.confirmProposal(alice.userId, alice.taskId, id, entry.source, entry.ref)).toBe('装《pptx》')
    expect(built.connectors.consumeProposal(bobId, alice.taskId, entry.source, entry.ref)).toBe(false)
    expect(built.connectors.consumeProposal(alice.userId, alice.taskId, entry.source, entry.ref)).toBe(true)
    expect(built.connectors.consumeProposal(alice.userId, alice.taskId, entry.source, entry.ref)).toBe(false)
  })

  it('lets a newer card replace an earlier approval and consumes one row', async () => {
    const model = await fakeModel()
    const { built, admin } = await harness(model.baseUrl)
    const alice = await start(built, admin)
    const entry = { source: 'skill-anthropic', ref: 'skills/pptx', kind: 'skill' as const, title: 'pptx', subtitle: '', description: '', license: '', needsToken: 'no' as const, writes: 'yes' as const, detailUrl: '/x', installUrl: '/y', sourceUrl: '', reason: '' }
    const first = built.connectors.createProposal(alice.userId, alice.taskId, [entry])
    expect(built.connectors.confirmProposal(alice.userId, alice.taskId, first.id, entry.source, entry.ref)).toBe('装《pptx》')
    const second = built.connectors.createProposal(alice.userId, alice.taskId, [entry])
    expect(built.connectors.consumeProposal(alice.userId, alice.taskId, entry.source, entry.ref)).toBe(false)
    expect(built.connectors.confirmProposal(alice.userId, alice.taskId, second.id, entry.source, entry.ref)).toBe('装《pptx》')
    expect(built.connectors.consumeProposal(alice.userId, alice.taskId, entry.source, entry.ref)).toBe(true)
    expect(built.connectors.consumeProposal(alice.userId, alice.taskId, entry.source, entry.ref)).toBe(false)
  })

  it('expires a card after the approval window', async () => {
    const model = await fakeModel()
    const { built, admin } = await harness(model.baseUrl)
    const alice = await start(built, admin)
    const entry = { source: 'skill-anthropic', ref: 'skills/pptx', kind: 'skill' as const, title: 'pptx', subtitle: '', description: '', license: '', needsToken: 'no' as const, writes: 'yes' as const, detailUrl: '/x', installUrl: '/y', sourceUrl: '', reason: '' }
    const { id } = built.connectors.createProposal(alice.userId, alice.taskId, [entry])
    built.db.raw.prepare('UPDATE connector_proposals SET expires_at = ? WHERE id = ?').run(Date.now() - 1, id)
    expect(() => built.connectors.confirmProposal(alice.userId, alice.taskId, id, entry.source, entry.ref)).toThrow()
  })

  it('installs after the card click and exposes the tool in the same turn', async () => {
    const model = await fakeModel()
    const { built, admin } = await harness(model.baseUrl)
    const { cookie, taskId } = await start(built, admin, { dummy: true })

    await waitFor(async () => (await statusOf(built, cookie, taskId)) === 'waiting_user')
    const ask = await askPayload(built, cookie, taskId)
    const confirmed = await built.app.inject({
      method: 'POST',
      url: `/api/connectors/catalog/proposals/${ask.recommend!.proposalId}/confirm`,
      headers: { cookie },
      payload: { source: 'skill-anthropic', ref: 'skills/pptx', taskId },
    })
    expect(confirmed.statusCode).toBe(200)
    expect(confirmed.json().text).toBe('装《pptx》')

    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/messages`, headers: { cookie }, payload: { text: confirmed.json().text as string } })
    await waitFor(async () => (await statusOf(built, cookie, taskId)) === 'done', 120_000)

    expect(addedCount(built)).toBe(1)
    const row = built.db.raw.prepare("SELECT name, kind FROM connectors WHERE source != 'builtin'").get() as { name: string; kind: string }
    expect(row.kind).toBe('skill')
    expect(model.turn.sawConnectorTool()).toBe(true)
  })
})
