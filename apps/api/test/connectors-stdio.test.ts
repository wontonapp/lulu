import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { SandboxStdioTransport } from '../src/connectors/stdio-transport.js'

const servers: Server[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

/** Emits the JSON-RPC reply split across chunks and records what we send. */
async function fakeSandboxd(): Promise<{ base: string; writes: string[]; opened: Record<string, unknown>[] }> {
  const writes: string[] = []
  const opened: Record<string, unknown>[] = []
  const server = createServer(async (request, response) => {
    if (request.url === '/mcp/ensure') {
      response.setHeader('content-type', 'application/json').end(JSON.stringify({ host: '172.30.0.9' }))
      return
    }
    if (request.url === '/mcp/open') {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      opened.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
      response.setHeader('content-type', 'application/json').end(JSON.stringify({ id: 'call-1', host: '172.30.0.9' }))
      return
    }
    if (request.url === '/mcp/call-1/out') {
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      const frame = `${JSON.stringify({ stream: 'stdout', chunk: '{"jsonrpc":"2.0","id":1,' })}\n`
      const frame2 = `${JSON.stringify({ stream: 'stdout', chunk: '"result":{}}\n' })}\n`
      response.write(frame)
      setTimeout(() => {
        response.write(frame2)
        response.write(`${JSON.stringify({ end: { exitCode: 0 } })}\n`)
        response.end()
      }, 10)
      return
    }
    if (request.url === '/mcp/call-1/in') {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      writes.push(Buffer.concat(chunks).toString('utf8'))
      response.end('{}')
      return
    }
    if (request.url === '/mcp/call-1') {
      response.end('{}')
      return
    }
    response.writeHead(404).end()
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return { base: `http://127.0.0.1:${port}`, writes, opened }
}

describe('sandbox stdio transport', () => {
  it('reassembles a JSON message split across chunks and forwards writes', async () => {
    const sandboxd = await fakeSandboxd()
    const transport = new SandboxStdioTransport(sandboxd.base, 'k', {
      taskId: 't1',
      userId: 'u1',
      command: 'node server.js',
      env: { TOKEN: 'secret-value' },
      user: 10_002,
    })
    const messages: unknown[] = []
    const first = Promise.withResolvers<void>()
    transport.onmessage = (message) => {
      messages.push(message)
      first.resolve()
    }
    await transport.start()
    expect(sandboxd.opened[0]).toMatchObject({ taskId: 't1', user: 10_002, env: { TOKEN: 'secret-value' } })
    expect(transport.host).toBe('172.30.0.9')

    await first.promise
    expect(messages).toEqual([{ jsonrpc: '2.0', id: 1, result: {} }])

    await transport.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect(sandboxd.writes).toHaveLength(1)
    expect(JSON.parse(sandboxd.writes[0] as string)).toMatchObject({ method: 'tools/list' })
    await transport.close()
  })
})

it('masks secrets in the start and exit log lines', async () => {
  const server = createServer(async (request, response) => {
    if (request.url === '/mcp/ensure') return response.setHeader('content-type', 'application/json').end('{"host":"172.30.0.9"}')
    if (request.url === '/mcp/open') return response.setHeader('content-type', 'application/json').end('{"id":"call-1","host":"172.30.0.9"}')
    if (request.url === '/mcp/call-1/out') {
      response.writeHead(200, { 'content-type': 'application/x-ndjson' })
      response.write(`${JSON.stringify({ stream: 'stderr', chunk: 'token is secret-value\n' })}\n`)
      response.write(`${JSON.stringify({ end: { exitCode: 1 } })}\n`)
      return response.end()
    }
    response.end('{}')
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const transport = new SandboxStdioTransport(base, 'k', { taskId: 't1', userId: 'u1', command: 'node server.js --token=secret-value', env: { TOKEN: 'secret-value' }, user: 10_002 })
  const logged: string[] = []
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => { logged.push(String(chunk)); return true })
  const failed = Promise.withResolvers<void>()
  transport.onerror = () => failed.resolve()
  await transport.start()
  await failed.promise
  spy.mockRestore()
  const text = logged.join('')
  expect(text).toContain('[connector-mcp] start')
  expect(text).not.toContain('secret-value')
})
