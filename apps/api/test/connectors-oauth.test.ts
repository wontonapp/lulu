import { createHash } from 'node:crypto'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []
const servers: Server[] = []

async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

async function harness(logs?: string[]): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-oauth-'))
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
    logger: logs ? { level: 'info', stream: { write: (line: string) => { logs.push(line) } } } : false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  return { built, cookie }
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

describe('remote OAuth', () => {
  it('goes from 401 to authorization to a working token', async () => {
    let challenge = ''
    let base = ''
    let mcp = ''
    base = await listen((request, response) => {
      if (request.url === '/register') return json(response, { client_id: 'test-client', client_name: '噜噜', redirect_uris: ['https://127.0.0.1:3000/api/connectors/oauth/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' })
      if (request.url === '/token') {
        let body = ''
        request.on('data', (chunk) => (body += chunk))
        request.on('end', () => {
          const params = new URLSearchParams(body)
          const expected = createHash('sha256').update(params.get('code_verifier') ?? '').digest('base64url')
          if (params.get('code') !== 'code-1' || expected !== challenge) return json(response, { error: 'invalid_grant' }, 400)
          return json(response, { access_token: 'access-1', refresh_token: 'refresh-1', token_type: 'Bearer', expires_in: 3600 })
        })
        return
      }
      if (request.url === '/.well-known/oauth-authorization-server') {
        return json(response, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256'],
        })
      }
      console.log('AS', request.method, request.url, response.statusCode)
      if (request.url === '/prm' || request.url?.startsWith('/.well-known/oauth-protected-resource')) return json(response, { resource: `${mcp}/mcp`, authorization_servers: [base] })
      response.writeHead(404).end()
    })

    mcp = await listen(async (request, response) => {
      if (!request.headers.authorization) {
        response.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/prm"`, 'content-type': 'application/json' }).end('{"error":"unauthorized"}')
        return
      }
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { id?: number; method?: string }
      if (body.method === 'initialize') return json(response, { jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
      return json(response, { jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'read', description: '读', inputSchema: { type: 'object' } }] } })
    })

    const { built, cookie } = await harness()
    built.connectors.index.put('mcp-official', {
      source: 'mcp-official',
      ref: 'com.example/oauth',
      title: 'OAuth',
      subtitle: '',
      description: '',
      publisher: '',
      verified: true,
      license: '',
      repoUrl: '',
      docsUrl: '',
      iconUrl: '',
      version: '1',
      payload: { name: 'com.example/oauth', description: '', version: '1', remotes: [{ type: 'streamable-http', url: `${mcp}/mcp` }] },
    })

    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/connectors/market/preview',
      headers: { cookie },
      payload: { source: 'mcp-official', ref: 'com.example/oauth', fields: {} },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    const previewBody = preview.json() as { previewId: string; oauth: boolean; tools: unknown[] }
    expect(previewBody.oauth).toBe(true)
    expect(previewBody.tools).toEqual([])

    const start = await built.app.inject({ method: 'POST', url: '/api/connectors/oauth/start', headers: { cookie }, payload: { previewId: previewBody.previewId } })
    expect(start.statusCode, start.body).toBe(200)
    const authUrl = new URL((start.json() as { authUrl: string }).authUrl)
    challenge = authUrl.searchParams.get('code_challenge') ?? ''
    const state = authUrl.searchParams.get('state') ?? ''
    expect(authUrl.searchParams.get('client_id')).toBe('test-client')
    expect(challenge).not.toBe('')

    const callbackUrl = `/api/connectors/oauth/callback?code=code-1&state=${state}&iss=${encodeURIComponent(base)}`
    const missing = await built.app.inject({ method: 'GET', url: callbackUrl })
    expect(missing.statusCode).toBe(303)
    expect(missing.headers.location).toContain('oauth_error=')
    const wrongIss = await built.app.inject({ method: 'GET', url: callbackUrl.replace(`iss=${encodeURIComponent(base)}`, 'iss=https%3A%2F%2Fevil.example'), headers: { cookie } })
    expect(wrongIss.statusCode).toBe(303)
    expect(wrongIss.headers.location).toContain('oauth_error=')
    const secondLogin = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
    const otherCookie = ((Array.isArray(secondLogin.headers['set-cookie']) ? secondLogin.headers['set-cookie'][0] : secondLogin.headers['set-cookie']) ?? '').split(';')[0] ?? ''
    const otherSession = await built.app.inject({ method: 'GET', url: callbackUrl, headers: { cookie: otherCookie } })
    expect(otherSession.headers.location).toContain('oauth_error=')
    const callback = await built.app.inject({ method: 'GET', url: callbackUrl, headers: { cookie } })
    expect(callback.statusCode).toBe(303)
    expect(callback.headers.location).toContain('oauth=ok')
    const saved = built.connectors.oauth.get(previewBody.previewId)
    expect(saved?.codeVerifier).toBeUndefined()
    expect(saved?.row.auth_url).toBeNull()
    expect(saved?.tokens?.access_token).toBe('access-1')
    const replay = await built.app.inject({ method: 'GET', url: callbackUrl, headers: { cookie } })
    expect(replay.headers.location).toContain('oauth_error=')
    
    const again = await built.app.inject({ method: 'POST', url: '/api/connectors/oauth/resume', headers: { cookie }, payload: { previewId: previewBody.previewId } })
    expect(again.statusCode, again.body).toBe(200)
    expect((again.json() as { tools: { name: string }[] }).tools.map((tool) => tool.name)).toEqual(['read'])
    const stranger = await built.app.inject({ method: 'POST', url: '/api/connectors/oauth/resume', headers: { cookie: otherCookie }, payload: { previewId: previewBody.previewId } })
    expect(stranger.statusCode, stranger.body).toBe(422)
  })
})

it('refuses discovery whose issuer differs from its address', async () => {
  let base = ''
  let mcp = ''
  base = await listen((request, response) => {
    if (request.url === '/.well-known/oauth-authorization-server') {
      return json(response, { issuer: 'https://evil.example', authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code'], token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'] })
    }
    if (request.url === '/prm' || request.url?.startsWith('/.well-known/oauth-protected-resource')) return json(response, { resource: `${mcp}/mcp`, authorization_servers: [base] })
    if (request.url === '/register') return json(response, { client_id: 'test-client', redirect_uris: ['https://127.0.0.1:3000/api/connectors/oauth/callback'], token_endpoint_auth_method: 'none' })
    response.writeHead(404).end()
  })
  mcp = await listen((_request, response) => {
    response.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/prm"`, 'content-type': 'application/json' }).end('{"error":"unauthorized"}')
  })
  const { built, cookie } = await harness()
  built.connectors.index.put('mcp-official', {
    source: 'mcp-official', ref: 'com.example/bad-issuer', title: 'Bad', subtitle: '', description: '', publisher: '', verified: true, license: '', repoUrl: '', docsUrl: '', iconUrl: '', version: '1',
    payload: { name: 'com.example/bad-issuer', description: '', version: '1', remotes: [{ type: 'streamable-http', url: `${mcp}/mcp` }] },
  })
  const preview = await built.app.inject({ method: 'POST', url: '/api/connectors/market/preview', headers: { cookie }, payload: { source: 'mcp-official', ref: 'com.example/bad-issuer', fields: {} } })
  expect(preview.statusCode, preview.body).toBe(200)
  const body = preview.json() as { previewId: string; oauth: boolean }
  expect(body.oauth).toBe(true)
  const start = await built.app.inject({ method: 'POST', url: '/api/connectors/oauth/start', headers: { cookie }, payload: { previewId: body.previewId } })
  expect(start.statusCode, start.body).toBe(422)
  expect(start.body).toContain('issuer')
})

it('keeps callback code and state out of the API and edge logs', async () => {
  const logs: string[] = []
  const { built } = await harness(logs)
  await built.app.inject({ method: 'GET', url: '/api/connectors/oauth/callback?code=SECRET-CODE&state=SECRET-STATE&iss=SECRET-ISS' })
  const text = logs.join('\n')
  expect(text).toContain('/api/connectors/oauth/callback')
  expect(text).not.toContain('SECRET-CODE')
  expect(text).not.toContain('SECRET-STATE')
  expect(text).not.toContain('SECRET-ISS')
  for (const file of ['../../deploy/edge/nginx.conf', '../../deploy/template/edge/nginx.conf']) {
    const nginx = await readFile(file, 'utf8')
    expect(nginx, file).toContain('access_log /dev/stdout path;')
    expect(nginx, file).toMatch(/log_format path [^;]*\$uri/)
    expect(nginx, file).not.toMatch(/log_format path [^;]*\$request_uri/)
  }
})
