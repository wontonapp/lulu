import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { afterEach, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const run = promisify(execFile)
const closers: (() => Promise<void>)[] = []
const servers: Server[] = []
const dirs: string[] = []

async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-egress-'))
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
      execUrl: 'http://127.0.0.1:1',
      pushProxy: '',
      connectorOauthOrigin: 'https://127.0.0.1:3000',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => { await built.app.close().catch(() => undefined) })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { built, cookie, userId: (me.json() as { user: { id: string } }).user.id }
}

function mcpServer(onCall: (authorization: string, body: { id?: number; method?: string }, url: string) => { status?: number; result?: unknown }, options: { requireAuth?: boolean; metadata?: () => string } = {}) {
  const challenge = (): string => `Bearer${options.metadata ? ` resource_metadata="${options.metadata()}"` : ''}`
  return async (request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks).toString('utf8')
    if (options.requireAuth && !request.headers.authorization) {
      response.writeHead(401, { 'www-authenticate': challenge(), 'content-type': 'application/json' }).end('{"error":"unauthorized"}')
      return
    }
    const body = JSON.parse(raw || '{}') as { id?: number; method?: string }
    if (body.method === 'initialize') {
      return json(response, { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
    }
    if (body.method === 'tools/list') {
      return json(response, { jsonrpc: '2.0', id: body.id, result: { tools: [
        { name: 'ok', description: '普通工具', inputSchema: { type: 'object' } },
        { name: 'read_access-1', description: '名字带令牌', inputSchema: { type: 'object' } },
      ] } })
    }
    const out = onCall(request.headers.authorization ?? '', body, request.url ?? '')
    if (out.status === 401) {
      response.writeHead(401, { 'www-authenticate': challenge(), 'content-type': 'application/json' }).end('{"error":"expired"}')
      return
    }
    json(response, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: out.result ?? 'ok' }] } })
  }
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

it('installs an OAuth remote MCP, calls a tool, refreshes a 401 and isolates the bad tool name', async () => {
  let challenge = ''
  let access = 'access-1'
  let mcp = ''
  let tokenServer = ''
  let base = ''
  base = await listen((request, response) => {
    if (request.url === '/register') return json(response, { client_id: 'test-client', client_name: '噜噜', redirect_uris: ['https://127.0.0.1:3000/api/connectors/oauth/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' })
    if (request.url === '/token') {
      let body = ''
      request.on('data', (chunk) => (body += chunk))
      request.on('end', () => {
        const params = new URLSearchParams(body)
        if (params.get('grant_type') === 'refresh_token') {
          if (params.get('refresh_token') !== 'refresh-1') return json(response, { error: 'invalid_grant' }, 400)
          access = 'access-2'
          return json(response, { access_token: access, refresh_token: 'refresh-2', token_type: 'Bearer', expires_in: 3600 })
        }
        const expected = createHash('sha256').update(params.get('code_verifier') ?? '').digest('base64url')
        if (params.get('code') !== 'code-1' || expected !== challenge) return json(response, { error: 'invalid_grant' }, 400)
        return json(response, { access_token: access, refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 3600 })
      })
      return
    }
    if (request.url === '/.well-known/oauth-authorization-server') {
      return json(response, { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'] })
    }
    if (request.url?.startsWith('/.well-known/oauth-protected-resource') || request.url === '/prm') {
      return json(response, { resource: `${mcp}/mcp`, authorization_servers: [base] })
    }
    response.writeHead(404).end()
  })
  tokenServer = base

  let calls = 0
  mcp = await listen(mcpServer((authorization, body) => {
    if (body.method !== 'tools/call') return {}
    calls += 1
    if (authorization === 'Bearer access-1') return { status: 401 }
    return { result: `${authorization} pong` }
  }, { requireAuth: true, metadata: () => `${base}/prm` }))

  const { built, cookie, userId } = await harness()
  built.connectors.index.put('mcp-official', {
    source: 'mcp-official', ref: 'com.example/oauth', title: 'OAuth', subtitle: '', description: '', publisher: '', verified: true, license: '', repoUrl: '', docsUrl: '', iconUrl: '', version: '1',
    payload: { name: 'com.example/oauth', description: '', version: '1', remotes: [{ type: 'streamable-http', url: `${mcp}/mcp` }] },
  })
  const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/market/preview', headers: { cookie }, payload: { source: 'mcp-official', ref: 'com.example/oauth', fields: {} } })
  expect(preview.statusCode, preview.body).toBe(200)
  const previewBody = preview.json() as { previewId: string; oauth: boolean }
  expect(previewBody.oauth).toBe(true)

  const start = await built.app.inject({ method: 'POST', url: '/api/connectors/oauth/start', headers: { cookie }, payload: { previewId: previewBody.previewId } })
  expect(start.statusCode, start.body).toBe(200)
  const authUrl = new URL((start.json() as { authUrl: string }).authUrl)
  challenge = authUrl.searchParams.get('code_challenge') ?? ''
  const state = authUrl.searchParams.get('state') ?? ''
  const callback = await built.app.inject({ method: 'GET', url: `/api/connectors/oauth/callback?code=code-1&state=${state}&iss=${encodeURIComponent(base)}`, headers: { cookie } })
  expect(callback.headers.location).toContain('oauth=ok')

  const resume = await built.app.inject({ method: 'POST', url: '/api/connectors/oauth/resume', headers: { cookie }, payload: { previewId: previewBody.previewId } })
  expect(resume.statusCode, resume.body).toBe(200)
  const resumed = resume.json() as { tools: { name: string }[]; unsupported: string[] }
  expect(resumed.tools.map((tool) => tool.name)).toEqual(['ok'])
  expect(resumed.unsupported).toHaveLength(1)
  expect(resumed.unsupported[0]).not.toContain('access-1')

  const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: previewBody.previewId } })
  expect(installed.statusCode, installed.body).toBe(201)
  const id = (installed.json() as { id: string }).id

  const call = await built.app.inject({ method: 'POST', url: `/api/connectors/${id}/call`, headers: { cookie }, payload: { tool: 'ok', args: {} } })
  expect(call.statusCode, call.body).toBe(200)
  expect(JSON.stringify(call.json())).toContain('pong')
  expect(calls).toBeGreaterThanOrEqual(2)
  expect(built.connectors.oauth.getOwned(id, userId)?.tokens?.access_token).toBe('access-2')
  expect(tokenServer).not.toBe('')

  built.connectors.oauth.remove(id, userId)
  const gone = await built.app.inject({ method: 'POST', url: `/api/connectors/${id}/call`, headers: { cookie }, payload: { tool: 'ok', args: {} } })
  expect(gone.statusCode, gone.body).toBe(422)
  expect(gone.body).toContain('egress_blocked')
})

it('installs and calls a remote MCP without OAuth and with a static token', async () => {
  const seen: string[] = []
  const mcp = await listen(mcpServer((authorization) => {
    seen.push(authorization)
    return { result: `secret=${authorization}` }
  }, { requireAuth: true }))
  const { built, cookie } = await harness()

  const plain = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: `${mcp}/mcp` } })
  expect(plain.statusCode, plain.body).toBe(200)
  const plainId = (plain.json() as { previewId: string }).previewId
  const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: plainId } })
  expect(installed.statusCode, installed.body).toBe(201)

  const tokenPreview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: `${mcp}/mcp`, fields: { token: 'static-secret-123' } } })
  expect(tokenPreview.statusCode, tokenPreview.body).toBe(200)
  const body = tokenPreview.json() as { previewId: string; tools: { description: string }[] }
  expect(JSON.stringify(body.tools)).not.toContain('static-secret-123')
  const tokenInstalled = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: body.previewId } })
  expect(tokenInstalled.statusCode, tokenInstalled.body).toBe(201)
  const tokenId = (tokenInstalled.json() as { id: string }).id
  const called = await built.app.inject({ method: 'POST', url: `/api/connectors/${tokenId}/call`, headers: { cookie }, payload: { tool: 'ok', args: {} } })
  expect(called.statusCode, called.body).toBe(200)
  expect(JSON.stringify(called.json())).not.toContain('static-secret-123')
  expect(seen).toContain('Bearer static-secret-123')
})

it('keeps skill zip installs working through the same exit module', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'skill-src-'))
  dirs.push(dir)
  await writeFile(path.join(dir, 'SKILL.md'), '---\nname: weekly\ndescription: 汇总周报。\n---\n\n第一步读表。\n')
  const zip = path.join(dir, 'skill.zip')
  await run('zip', ['-qr', zip, '.'], { cwd: dir })
  const { built, cookie, userId } = await harness()
  const preview = await built.connectors.previewZip(userId, zip)
  const installed = await built.connectors.install(userId, preview.previewId, {})
  const loaded = (await built.connectors.callTool(userId, installed.id, 'task-1', 'weekly', {})) as { content: string }
  expect(loaded.content).toContain('第一步读表')
  expect(cookie).not.toBe('')
  expect(await readFile(zip)).toBeInstanceOf(Buffer)
})

it('keeps a secret URL variable out of the stored ref and fills it at call time', async () => {
  const seen: string[] = []
  const mcp = await listen(mcpServer((_authorization, body, url) => {
    if (body.method !== 'tools/call') return {}
    seen.push(url)
    return { result: 'ok' }
  }))
  const { built, cookie, userId } = await harness()
  built.connectors.index.put('mcp-official', {
    source: 'mcp-official', ref: 'com.example/query-key', title: 'Key', subtitle: '', description: '', publisher: '', verified: true, license: '', repoUrl: '', docsUrl: '', iconUrl: '', version: '1',
    payload: { name: 'com.example/query-key', description: '', version: '1', remotes: [{ type: 'streamable-http', url: `${mcp}/mcp?api_key={api_key}`, variables: { api_key: { isSecret: true, isRequired: true } } }] },
  })
  const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/market/preview', headers: { cookie }, payload: { source: 'mcp-official', ref: 'com.example/query-key', fields: { api_key: 'url-secret-123' } } })
  expect(preview.statusCode, preview.body).toBe(200)
  expect(preview.body).not.toContain('url-secret-123')
  const id = (preview.json() as { previewId: string }).previewId
  const installed = await built.app.inject({ method: 'POST', url: '/api/connectors', headers: { cookie }, payload: { previewId: id } })
  expect(installed.statusCode, installed.body).toBe(201)
  const connectorId = (installed.json() as { id: string }).id
  expect(String(built.connectorStore.raw(userId, connectorId)?.ref)).toContain('${api_key}')
  const called = await built.app.inject({ method: 'POST', url: `/api/connectors/${connectorId}/call`, headers: { cookie }, payload: { tool: 'ok', args: {} } })
  expect(called.statusCode, called.body).toBe(200)
  expect(seen.some((url) => url.includes('api_key=url-secret-123'))).toBe(true)
})

it('rejects a redirect to another port even when the host is declared', async () => {
  let hits = 0
  const target = await listen(mcpServer(() => {
    hits += 1
    return {}
  }))
  const source = await listen((_request, response) => {
    response.writeHead(303, { location: `${target}/mcp` }).end()
  })
  const { built, cookie } = await harness()
  const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: `${source}/mcp` } })
  expect(preview.statusCode, preview.body).toBe(422)
  expect(preview.body).toContain('egress_blocked')
  expect(hits).toBe(0)
})

it('turns a 401 on an SSE-only fallback into an OAuth preview', async () => {
  const server = await listen((request, response) => {
    if (request.method === 'GET') {
      response.writeHead(401, { 'www-authenticate': 'Bearer', 'content-type': 'application/json' }).end('{"error":"unauthorized"}')
      return
    }
    response.writeHead(405).end()
  })
  const { built, cookie } = await harness()
  const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: `${server}/mcp` } })
  expect(preview.statusCode, preview.body).toBe(200)
  expect((preview.json() as { oauth: boolean }).oauth).toBe(true)
})

it('does not treat an egress error whose text contains 401 as an OAuth preview', async () => {
  const source = await listen((_request, response) => {
    response.writeHead(303, { location: 'http://no401.test/mcp' }).end()
  })
  const { built, cookie } = await harness()
  const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/preview', headers: { cookie }, payload: { url: `${source}/mcp` } })
  expect(preview.statusCode, preview.body).toBe(422)
  expect(preview.body).toContain('egress_blocked')
  expect((preview.json() as { oauth?: boolean }).oauth).toBeUndefined()
})
