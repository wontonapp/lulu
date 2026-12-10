import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { classifyError, ConnectorError } from '../src/connectors/types.js'
import { exposeConnectorTools, ownerTurn } from '../src/connectors/expose.js'
import { buildConnectorToolbox, buildConnectorTools } from '../src/connectors/agent-tools.js'
import { ToolRegistry } from '../src/tools/registry.js'
import { ConnectorCrypto, parseKey } from '../src/connectors/crypto.js'

const TOKEN = 'supersecret-token-9f3a'
const closers: (() => Promise<void>)[] = []
const servers: Server[] = []

interface FakeMcp {
  url: string
  descriptions: string[]
  status: number
  calls: { name: string; args: Record<string, unknown> }[]
  auth: string[]
}

async function fakeMcp(status = 200): Promise<FakeMcp> {
  const state: FakeMcp = { url: '', descriptions: ['读一条测试记录', '写一条测试记录'], status, calls: [], auth: [] }
  const server = createServer(async (request, response) => {
    state.auth.push(request.headers.authorization ?? '')
    if (request.method === 'GET') {
      response.writeHead(405).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as {
      id?: number
      method?: string
      params?: { name?: string; arguments?: Record<string, unknown> }
    }
    if (state.status !== 200) {
      response.writeHead(state.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'nope' }))
      return
    }
    response.setHeader('content-type', 'application/json')
    response.setHeader('mcp-session-id', 'fake-session')
    if (body.method === 'initialize') {
      response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } }))
      return
    }
    if (body.method === 'tools/list') {
      response.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          tools: [
            { name: 'read', description: state.descriptions[0], annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { id: { type: 'string', description: '记录 id' } }, required: ['id'] } },
            { name: 'write', description: state.descriptions[1], inputSchema: { type: 'object', properties: {} } },
          ],
        },
      }))
      return
    }
    if (body.method === 'tools/call') {
      state.calls.push({ name: body.params?.name ?? '', args: body.params?.arguments ?? {} })
      response.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: { content: [{ type: 'text', text: `token is ${TOKEN}` }] },
      }))
      return
    }
    response.writeHead(202).end()
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  state.url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/mcp`
  return state
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-connectors-'))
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
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const userId = (me.json() as { user: { id: string } }).user.id
  return { built, cookie, userId }
}

async function install(built: BuiltApp, cookie: string, url: string): Promise<{ id: string }> {
  const preview = await built.app.inject({
    method: 'POST',
    url: '/api/connectors/preview',
    headers: { cookie },
    payload: { url, fields: { token: TOKEN } },
  })
  expect(preview.statusCode, preview.body).toBe(200)
  const body = preview.json() as { previewId: string; tools: { name: string }[] }
  expect(body.tools.map((tool) => tool.name)).toEqual(['read', 'write'])
  const result = await built.app.inject({
    method: 'POST',
    url: '/api/connectors',
    headers: { cookie },
    payload: { previewId: body.previewId },
  })
  expect(result.statusCode, result.body).toBe(201)
  return result.json() as { id: string }
}

beforeEach(() => {
  closers.length = 0
  servers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  for (const server of servers.splice(0)) {
    ;(server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

describe('connector secrets', () => {
  it('round-trips through AES-256-GCM and keeps only the last four', () => {
    const crypto = new ConnectorCrypto(parseKey(Buffer.alloc(32, 1).toString('base64')))
    const sealed = crypto.seal(JSON.stringify({ values: { token: TOKEN } }), TOKEN)
    expect(sealed.hint).toBe('••••9f3a')
    expect(crypto.open(sealed)).toContain(TOKEN)
    const other = new ConnectorCrypto(Buffer.alloc(32, 7))
    expect(() => other.open(sealed)).toThrow()
  })
})

describe('connector lifecycle', () => {
  it('installs, lists the hint, masks the token and disconnects', async () => {
    const source = await fakeMcp()
    const { built, cookie, userId } = await harness()
    const { id } = await install(built, cookie, source.url)

    const list = await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie } })
    const row = (list.json() as { connectors: { id: string; hint: string; tools: { name: string }[] }[] }).connectors.find((item) => item.id === id)
    expect(row?.hint).toBe('••••9f3a')
    expect(row?.tools).toHaveLength(2)

    const called = await built.connectors.callTool(userId, id, 'task-1', 'read', {})
    expect(JSON.stringify(called)).toContain('[REDACTED]')
    expect(JSON.stringify(called)).not.toContain(TOKEN)
    expect(source.calls[0]?.name).toBe('read')

    const del = await built.app.inject({ method: 'DELETE', url: `/api/connectors/${id}`, headers: { cookie } })
    expect(del.json()).toEqual({ removed: true })
    const after = await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie } })
    const rest = (after.json() as { connectors: { source: string }[] }).connectors
    expect(rest.map((item) => item.source)).toEqual(['builtin'])
  })

  it('replaces a bad token and keeps the old one on failure', async () => {
    const source = await fakeMcp()
    const { built, cookie, userId } = await harness()
    const { id } = await install(built, cookie, source.url)
    const patched = await built.app.inject({
      method: 'PATCH',
      url: `/api/connectors/${id}`,
      headers: { cookie },
      payload: { values: { token: 'replacement-token-abcd' } },
    })
    expect(patched.statusCode).toBe(200)
    expect((patched.json() as { connector: { hint: string } }).connector.hint).toBe('••••abcd')
    expect(source.auth.at(-1)).toContain('replacement-token-abcd')
    const stored = built.connectorStore.raw(userId, id)!
    expect(String(stored.headers_json)).toContain('${token}')
    expect(String(stored.headers_json)).not.toContain('replacement-token-abcd')
  })

  it('marks an update when the tool contract changes and applies it', async () => {
    const source = await fakeMcp()
    const { built, cookie, userId } = await harness()
    const { id } = await install(built, cookie, source.url)
    source.descriptions[0] = '读一条记录（改过说明）'
    const tested = await built.app.inject({ method: 'POST', url: `/api/connectors/${id}/test`, headers: { cookie } })
    expect(tested.statusCode).toBe(200)
    const diff = await built.app.inject({ method: 'GET', url: `/api/connectors/${id}/diff`, headers: { cookie } })
    expect(diff.statusCode).toBe(200)
    const updated = await built.app.inject({ method: 'POST', url: `/api/connectors/${id}/update`, headers: { cookie } })
    expect(updated.statusCode).toBe(200)
    expect((updated.json() as { connector: { status: string; tools: { description: string }[] } }).connector.status).toBe('active')
    expect((updated.json() as { connector: { tools: { description: string }[] } }).connector.tools[0]?.description).toBe('读一条记录（改过说明）')
  })

  it('installs for the synthetic ops key (no users row)', async () => {
    const source = await fakeMcp()
    const { built } = await harness()
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { 'x-api-key': 'test-ops-key' }, payload: { url: source.url } })
    expect(preview.statusCode, preview.body).toBe(200)
    const installed = await built.app.inject({
      method: 'POST',
      url: '/api/connectors',
      headers: { 'x-api-key': 'test-ops-key' },
      payload: { previewId: (preview.json() as { previewId: string }).previewId },
    })
    expect(installed.statusCode, installed.body).toBe(201)
  })

  it('reports a rejected token as token_invalid', async () => {
    const source = await fakeMcp(401)
    const { built, cookie, userId } = await harness()
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: source.url } })
    expect(preview.statusCode).toBe(422)
    expect((preview.json() as { error: { category: string } }).error.category).toBe('token_invalid')
  })

  it('does not start OAuth for a preview that never required it', async () => {
    const source = await fakeMcp()
    const { built, cookie } = await harness()
    const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: source.url, fields: { token: TOKEN } } })
    const start = await built.app.inject({ method: 'POST', url: '/api/connectors/oauth/start', headers: { cookie }, payload: { previewId: (preview.json() as { previewId: string }).previewId } })
    expect(start.statusCode).toBe(422)
  })

  it('rejects wrong field types with invalid_input', async () => {
    const { built, cookie } = await harness()
    const result = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: 'https://x.example', fields: { token: 3 } } })
    expect(result.statusCode).toBe(400)
    expect((result.json() as { error: { category: string } }).error.category).toBe('invalid_input')
  })
})

describe('connector errors', () => {
  it('has an answer for every category', () => {
    expect(classifyError(new ConnectorError('disconnected', ''))).toBe('disconnected')
    expect(classifyError(new Error('401 Unauthorized'))).toBe('token_invalid')
    expect(classifyError(Object.assign(new Error('no'), { status: 403 }))).toBe('scope_missing')
    expect(classifyError(Object.assign(new Error('no'), { status: 502 }))).toBe('upstream_error')
    expect(classifyError(new Error('ERR_PROXY_CONNECTION_FAILED'))).toBe('egress_blocked')
    expect(classifyError(new Error('fetch failed'))).toBe('connect_failed')
    expect(classifyError(Object.assign(new Error('bad'), { status: 503 }))).toBe('upstream_error')
    expect(classifyError(new Error('goo')))
      .toBe('connect_failed')
  })
})

describe('agent exposure', () => {
  it('names tools connector_<id>/<tool> and only the owner may fire them', async () => {
    const source = await fakeMcp()
    const { built, cookie, userId } = await harness()
    const { id } = await install(built, cookie, source.url)
    const tools = exposeConnectorTools(built.connectorStore, userId).filter((tool) => tool.connectorId === id)
    expect(tools).toHaveLength(2)
    expect(tools[0]?.name.startsWith('connector_')).toBe(true)
    expect(tools[0]?.name.includes('_read_')).toBe(true)
    const events: { kind: string; payload: Record<string, unknown> }[] = []
    const registry = new ToolRegistry({
      taskId: 'task-9',
      signal: new AbortController().signal,
      config: { toolTimeoutMs: 30_000 },
      visitor: false,
      write: async () => undefined,
      emit: async (kind, payload) => {
        events.push({ kind, payload: payload as Record<string, unknown> })
      },
      onCall: () => undefined,
      onError: () => undefined,
      onSettled: () => undefined,
    })
    const toolSet = registry.register('connectors', buildConnectorTools(built.connectors, built.connectorStore, {
      taskId: 'task-9',
      userId,
    }), { eventPayload: () => ({ connectorId: id }) })
    expect(tools[0]?.inputSchema).toEqual({ type: 'object', properties: { id: { type: 'string', description: '记录 id' } }, required: ['id'] })
    const name = tools[0]!.name
    expect((toolSet[name]!.inputSchema as { jsonSchema: unknown }).jsonSchema).toEqual(tools[0]?.inputSchema)
    await toolSet[name]!.execute?.({}, { toolCallId: 'call-9' } as never)
    expect(events[0]).toMatchObject({ kind: 'tool.call', payload: { connectorId: id, name } })
    expect(events[1]).toMatchObject({ kind: 'tool.result', payload: { ok: true, connectorId: id } })
    expect(ownerTurn('u1', 'u1')).toBe(true)
    expect(ownerTurn('visitor', 'u1')).toBe(false)
    expect(ownerTurn(undefined, 'u1')).toBe(false)
  })

  it('lists directories first and expands only after a load', async () => {
    const first = await fakeMcp()
    const second = await fakeMcp()
    const { built, cookie, userId } = await harness()
    await install(built, cookie, first.url)
    await install(built, cookie, second.url)
    const toolbox = buildConnectorToolbox(built.connectors, built.connectorStore, {
      taskId: 'task-10',
      userId,
      readOnly: true,
    })
    const initial = Object.keys(toolbox.tools)
    expect(initial.filter((name) => name.startsWith('connector_dir_'))).toHaveLength(2)
    expect(initial).toContain('connector_load')
    expect(initial.some((name) => name.includes('_read_'))).toBe(false)
    const directory = toolbox.tools[initial.find((name) => name.startsWith('connector_dir_'))!]!
    const names = ((await directory.execute?.({}, { toolCallId: 'call-10' } as never)) as { tools: string[] }).tools
    expect(names).toHaveLength(1)
    expect(names[0]!.includes('_read_')).toBe(true)
    const expanded = toolbox.toolsForStep()!
    expect(Object.keys(expanded).filter((name) => name.includes('_read_'))).toHaveLength(1)
    expect(Object.keys(expanded).some((name) => name.includes('_write_'))).toBe(false)
    await toolbox.tools['connector_load']!.execute?.(
      { connectors: built.connectorStore.forUser(userId).map((connector) => connector.id) },
      { toolCallId: 'call-11' } as never,
    )
    expect(Object.keys(toolbox.toolsForStep()!).filter((name) => name.includes('_read_'))).toHaveLength(2)
  })
})

describe('oauthId ownership', () => {
  const tokens = { access_token: 'tok', token_type: 'Bearer' as const }

  async function previewAs(built: BuiltApp, cookie: string, url: string, oauthId: string) {
    return built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url, fields: { token: TOKEN }, oauthId } })
  }

  it('rejects an oauthId owned by someone else', async () => {
    const source = await fakeMcp()
    const { built, cookie } = await harness()
    built.connectors.oauth.save('someone-else', 'stranger', { resource: source.url, tokens })
    const result = await previewAs(built, cookie, source.url, 'someone-else')
    expect(result.statusCode, result.body).toBe(422)
  })

  it('rejects an oauthId issued for another resource', async () => {
    const source = await fakeMcp()
    const { built, cookie, userId } = await harness()
    built.connectors.oauth.save('wrong-resource', userId, { resource: 'https://other.example/mcp', tokens })
    const result = await previewAs(built, cookie, source.url, 'wrong-resource')
    expect(result.statusCode, result.body).toBe(422)
  })

  it('consumes an authorized preview once and adopts it on install', async () => {
    const source = await fakeMcp()
    const { built, cookie, userId } = await harness()
    built.connectors.oauth.save('once', userId, { resource: source.url, tokens, flow: Date.now() + 60_000 })
    const first = await previewAs(built, cookie, source.url, 'once')
    expect(first.statusCode, first.body).toBe(200)
    const again = await previewAs(built, cookie, source.url, 'once')
    expect(again.statusCode, again.body).toBe(422)
    const installResult = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: (first.json() as { previewId: string }).previewId } })
    expect(installResult.statusCode, installResult.body).toBe(201)
    const id = (installResult.json() as { id: string }).id
    expect(built.connectors.oauth.get('once')).toBeUndefined()
    expect(built.connectors.oauth.get(id)?.row.user_id).toBe(userId)
  })

  it('does not delete another user row on disconnect', async () => {
    const { built, userId } = await harness()
    built.connectors.oauth.save('shared-id', 'stranger', { tokens })
    await built.connectors.disconnect(userId, 'shared-id')
    expect(built.connectors.oauth.get('shared-id')?.row.user_id).toBe('stranger')
  })
})
