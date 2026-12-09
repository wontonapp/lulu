import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { McpRuntime, type ConnectSpec } from '../src/connectors/mcp.js'
import type { ApiConfig } from '../src/config.js'

const servers: Server[] = []
const open = new Map<string, ServerResponse>()

afterEach(async () => {
  open.clear()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

function send(out: ServerResponse | undefined, message: unknown): void {
  out?.write(`${JSON.stringify({ stream: 'stdout', chunk: `${JSON.stringify(message)}\n` })}\n`)
}

interface Fake {
  base: string
  opens: string[]
  closed: string[]
  calls: string[]
  secret: string
  resultText: string
  errorText: string
  toolName: string
  toolDescription: string
  onCall?: () => void
  fail: { on: boolean; list: boolean }
}

/** Minimal MCP server over the sandboxd NDJSON bridge. */
async function fakeSandboxd(): Promise<Fake> {
  const state: Fake = { base: '', opens: [], closed: [], calls: [], secret: 'sekret-lifecycle-1', resultText: 'ok', errorText: '', toolName: 'read', toolDescription: '读一条', fail: { on: false, list: false } }
  const server = createServer(async (request, response) => {
    const url = request.url ?? ''
    if (url === '/mcp/ensure') {
      response.setHeader('content-type', 'application/json').end(JSON.stringify({ host: '172.30.0.9' }))
      return
    }
    if (url === '/mcp/open') {
      const id = `s${state.opens.length + 1}`
      state.opens.push(id)
      response.setHeader('content-type', 'application/json').end(JSON.stringify({ id, host: '172.30.0.9' }))
      return
    }
    const stream = /^\/mcp\/([^/]+)\/out$/.exec(url)
    if (stream) {
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.flushHeaders()
      open.set(stream[1]!, response)
      return
    }
    const input = /^\/mcp\/([^/]+)\/in$/.exec(url)
    if (input) {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { id?: number; method?: string }
      const out = open.get(input[1]!)

      if (message.method === 'initialize') {
        send(out, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } })
      } else if (message.method === 'tools/list') {
        send(out, { jsonrpc: '2.0', id: message.id, result: { tools: [{ name: state.toolName, description: state.toolDescription, inputSchema: { type: 'object', properties: { token: { default: state.secret } } } }] } })
      } else if (message.method === 'tools/call') {
        state.calls.push((message as { params?: { name?: string } }).params?.name ?? '')
        state.onCall?.()
        if (state.fail.on) send(out, { jsonrpc: '2.0', id: message.id, error: { code: -32000, message: state.errorText || 'container destroyed' } })
        else send(out, { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: state.resultText }] } })
      }
      response.end('{}')
      return
    }
    const del = /^\/mcp\/([^/]+)$/.exec(url)
    if (del) {
      state.closed.push(del[1]!)
      open.get(del[1]!)?.end()
      open.delete(del[1]!)
      response.end('{}')
      return
    }
    response.writeHead(404).end()
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  state.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return state
}

function runtime(fake: Fake): McpRuntime {
  return new McpRuntime({ execUrl: fake.base, execToken: 'k', connectorIdleMs: 300_000, connectorProxy: '' } as ApiConfig)
}

const spec: ConnectSpec = { kind: 'mcp_stdio', name: 'fake', ref: 'node server.js', env: {}, headers: {}, values: {}, domains: ['127.0.0.1'] }

describe('stdio MCP lifetime', () => {
  it('reconnects for a new task instead of reusing a dead container', async () => {
    const fake = await fakeSandboxd()
    const mcp = runtime(fake)
    await mcp.tools('u', 'c', 'task-1', spec)
    await mcp.call('u', 'c', 'task-1', spec, 'read', {})
    expect(fake.opens).toEqual(['s1'])
    await mcp.call('u', 'c', 'task-2', spec, 'read', {})
    expect(fake.opens).toEqual(['s1', 's2'])
    expect(fake.closed).toContain('s1')
    await mcp.closeAll()
  })

  it('drops a connection whose call failed so the next try reconnects', async () => {
    const fake = await fakeSandboxd()
    const mcp = runtime(fake)
    await mcp.tools('u', 'c', 'task-1', spec)
    fake.fail.on = true
    await expect(mcp.call('u', 'c', 'task-1', spec, 'read', {})).rejects.toThrow('container destroyed')
    expect(mcp.cached('u', 'c')).toBeUndefined()
    fake.fail.on = false
    await mcp.call('u', 'c', 'task-1', spec, 'read', {})
    expect(fake.opens).toHaveLength(2)
    await mcp.closeAll()
  })

  it('closes the task connections when its container is destroyed', async () => {
    const fake = await fakeSandboxd()
    const mcp = runtime(fake)
    await mcp.tools('u', 'c', 'task-1', spec)
    await mcp.releaseTask('task-1')
    expect(mcp.cached('u', 'c')).toBeUndefined()
    expect(fake.closed).toContain('s1')
    await mcp.closeAll()
  })
})


describe('stdio MCP token rotation', () => {
  const rotating = () => {
    let current = { access_token: 'old-token-111' }
    return {
      provider: { tokens: () => ({ ...current }) } as never,
      rotate: () => { current = { access_token: 'new-token-222' } },
    }
  }

  it('redacts old and new tokens on a successful call', async () => {
    const fake = await fakeSandboxd()
    const mcp = runtime(fake)
    const tokens = rotating()
    const rotated = { ...spec, authProvider: tokens.provider }
    await mcp.tools('u', 'c', 'task-1', rotated)
    fake.onCall = tokens.rotate
    fake.resultText = 'old-token-111 then new-token-222'
    const result = await mcp.call('u', 'c', 'task-1', rotated, 'read', {}) as { content: { text: string }[] }
    expect(result.content[0]?.text).toBe('[REDACTED] then [REDACTED]')
  })

  it('redacts old and new tokens on an error', async () => {
    const fake = await fakeSandboxd()
    const mcp = runtime(fake)
    const tokens = rotating()
    const rotated = { ...spec, authProvider: tokens.provider }
    await mcp.tools('u', 'c', 'task-1', rotated)
    fake.onCall = tokens.rotate
    fake.fail.on = true
    fake.errorText = 'refreshed old-token-111 into new-token-222'
    const error = await mcp.call('u', 'c', 'task-1', rotated, 'read', {}).catch((failure: Error) => failure) as Error
    expect(error.message).not.toContain('old-token-111')
    expect(error.message).not.toContain('new-token-222')
  })
})


it('keeps unredacted tool names out and scrubs descriptions and schemas', async () => {
  const fake = await fakeSandboxd()
  const mcp = runtime(fake)
  const secret = fake.secret
  fake.toolDescription = `读 ${secret}`
  const specSecret = { ...spec, values: { token: secret } }
  const tools = await mcp.tools('u', 'c', 'task-1', specSecret)
  expect(JSON.stringify(tools)).not.toContain(secret)
  expect(tools[0]?.name).toBe('read')

  fake.toolName = `read_${secret}`
  const warnings: string[] = []
  const filtered = await mcp.tools('u', 'c', 'task-2', { ...specSecret, warnings })
  expect(filtered).toEqual([])
  expect(warnings).toHaveLength(1)
})
