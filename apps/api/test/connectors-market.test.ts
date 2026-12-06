import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []
const servers: Server[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-market-'))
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
  return { built, cookie }
}

async function fakeMcp(): Promise<string> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { id?: number; method?: string }
    response.setHeader('content-type', 'application/json')
    if (body.method === 'initialize') {
      response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } }))
      return
    }
    response.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'lookup', description: '查一条', inputSchema: { type: 'object' } }] } }))
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

describe('connector market', () => {
  it('lists a cached item, shows its mapping and previews it with a filled header', async () => {
    const url = await fakeMcp()
    const { built, cookie } = await harness()
    built.connectors.index.put('mcp-official', {
      source: 'mcp-official',
      ref: 'com.example/weather',
      title: 'Weather',
      subtitle: 'com.example',
      description: 'Forecast tools',
      publisher: 'com.example',
      verified: true,
      license: '',
      repoUrl: '',
      docsUrl: '',
      iconUrl: '',
      version: '1.0.0',
      payload: {
        name: 'com.example/weather',
        description: 'Forecast tools',
        version: '1.0.0',
        remotes: [{ type: 'streamable-http', url, headers: [{ name: 'Authorization', isSecret: true, isRequired: true, value: 'Bearer {token}' }] }],
      },
    })

    const list = await built.app.inject({ method: 'GET', url: '/api/connectors/market?q=weather&source=mcp-official', headers: { cookie } })
    expect(list.statusCode, list.body).toBe(200)
    expect((list.json() as { items: { ref: string }[] }).items.map((entry) => entry.ref)).toEqual(['com.example/weather'])

    const detail = await built.app.inject({ method: 'GET', url: '/api/connectors/market/mcp-official/com.example/weather', headers: { cookie } })
    expect(detail.statusCode, detail.body).toBe(200)
    expect((detail.json() as { spec: { kind: string } }).spec.kind).toBe('mcp_remote')

    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/connectors/market/preview',
      headers: { cookie },
      payload: { source: 'mcp-official', ref: 'com.example/weather', fields: { token: 'secret-token-abcd' } },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    const view = preview.json() as { name: string; tools: { name: string }[]; version: string }
    expect(view.name).toBe('Weather')
    expect(view.version).toBe('1.0.0')
    expect(view.tools.map((tool) => tool.name)).toEqual(['lookup'])

    const installed = await built.app.inject({
      method: 'POST',
      url: '/api/connectors',
      headers: { cookie },
      payload: { previewId: (preview.json() as { previewId: string }).previewId },
    })
    expect(installed.statusCode, installed.body).toBe(201)
    const id = (installed.json() as { id: string }).id
    const listed = await built.app.inject({ method: 'GET', url: '/api/connectors', headers: { cookie } })
    expect((listed.json() as { connectors: { id: string; source: string }[] }).connectors.find((row) => row.id === id)?.source).toBe('index')
    const removed = await built.app.inject({ method: 'DELETE', url: `/api/connectors/${id}`, headers: { cookie } })
    expect(removed.json()).toEqual({ removed: true })
  })

  it('marks an OCI-only item unsupported', async () => {
    const { built, cookie } = await harness()
    built.connectors.index.put('mcp-official', {
      source: 'mcp-official',
      ref: 'com.example/image',
      title: 'Image',
      subtitle: '',
      description: '',
      publisher: '',
      verified: true,
      license: '',
      repoUrl: '',
      docsUrl: '',
      iconUrl: '',
      version: '1',
      payload: { name: 'com.example/image', description: 'Image', version: '1', packages: [{ registryType: 'oci', identifier: 'docker.io/x/y:1', version: '1' }] },
    })
    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/connectors/market/preview',
      headers: { cookie },
      payload: { source: 'mcp-official', ref: 'com.example/image' },
    })
    expect(preview.statusCode).toBe(422)
    expect(preview.json()).toMatchObject({ error: { code: 'connector_error', category: 'connect_failed' } })
  })

  it('fills a URL template before connecting', async () => {
    const url = new URL(await fakeMcp())
    const { built, cookie } = await harness()
    built.connectors.index.put('mcp-official', {
      source: 'mcp-official',
      ref: 'com.example/tenant',
      title: 'Tenant',
      subtitle: '',
      description: '',
      publisher: '',
      verified: true,
      license: '',
      repoUrl: '',
      docsUrl: '',
      iconUrl: '',
      version: '1',
      payload: {
        name: 'com.example/tenant',
        description: 'Tenant',
        version: '1',
        remotes: [{ type: 'streamable-http', url: `http://127.0.0.1:{port}/mcp`, variables: { port: { isRequired: true } } }],
      },
    })
    const preview = await built.app.inject({
      method: 'POST',
      url: '/api/connectors/market/preview',
      headers: { cookie },
      payload: { source: 'mcp-official', ref: 'com.example/tenant', fields: { port: url.port } },
    })
    expect(preview.statusCode, preview.body).toBe(200)
    expect((preview.json() as { domains: string[] }).domains).toContain('127.0.0.1')
  })
})
