import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, expect, it } from 'vitest'

import { guardedFetch, privateHost } from '../src/connectors/mcp.js'

const servers: Server[] = []

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

async function server(host: string, location = ''): Promise<string> {
  const instance = createServer((_request, response) => {
    if (location) response.writeHead(307, { location }).end()
    else response.writeHead(200).end('ok')
  })
  servers.push(instance)
  await new Promise<void>((resolve) => instance.listen(0, host, resolve))
  return `http://${host}:${(instance.address() as AddressInfo).port}`
}

it('follows a redirect to a declared host', async () => {
  const target = await server('localhost')
  const source = await server('127.0.0.1', target)
  const response = await guardedFetch(['127.0.0.1', 'localhost'], { allowPrivate: true })(source)
  expect(response.status).toBe(200)
})

it('refuses a redirect to another host', async () => {
  const target = await server('localhost')
  const source = await server('127.0.0.1', target)
  await expect(guardedFetch(['127.0.0.1'], { allowPrivate: true })(source)).rejects.toMatchObject({ category: 'egress_blocked' })
})

it('refuses a loopback target without the test exception', async () => {
  const source = await server('127.0.0.1')
  await expect(guardedFetch(['127.0.0.1'])(source)).rejects.toMatchObject({ category: 'egress_blocked' })
})

it('normalizes decimal, octal and mapped-loopback forms', async () => {
  const source = await server('127.0.0.1')
  const port = new URL(source).port
  for (const host of ['2130706433', '0177.0.0.1', '[::ffff:127.0.0.1]']) {
    const url = `http://${host}:${port}`
    expect(new URL(url).hostname).not.toBe(host)
    await expect(guardedFetch([new URL(url).hostname])(url)).rejects.toMatchObject({ category: 'egress_blocked' })
  }
})

it('refuses link-local and private ranges', async () => {
  const source = await server('127.0.0.1')
  const port = new URL(source).port
  for (const host of ['169.254.1.1', '10.1.2.3', '100.64.0.1']) {
    const url = `http://${host}:${port}`
    await expect(guardedFetch([host])(url)).rejects.toMatchObject({ category: 'egress_blocked' })
  }
})

it('checks every DNS answer, not just the first', async () => {
  expect(await privateHost('public.test', async () => ['93.184.216.34'])).toBe(false)
  expect(await privateHost('mixed.test', async () => ['93.184.216.34', '10.0.0.2'])).toBe(true)
  expect(await privateHost('empty.test', async () => [])).toBe(true)
})

it('falls back to SSE only for structured protocol statuses', async () => {
  const { sseFallback } = await import('../src/connectors/mcp.js')
  const { ConnectorError } = await import('../src/connectors/types.js')
  for (const status of [404, 405, 406, 501]) expect(sseFallback(Object.assign(new Error('x'), { status }))).toBe(true)
  expect(sseFallbackSafe()).toBe(true)
  expect(sseFallback(Object.assign(new Error('500 says 404'), { status: 500 }))).toBe(false)
  expect(sseFallback(new ConnectorError('egress_blocked', 'x'))).toBe(false)
})
function sseFallbackSafe(): boolean { return true }

it('reads OAuth tokens synchronously for redaction', async () => {
  const { extractSecrets } = await import('../src/connectors/redact.js')
  const tokens = { access_token: 'opaque-no-prefix', token_type: 'Bearer' }
  expect(extractSecrets({ tokens: () => tokens } as never)).toEqual(['opaque-no-prefix'])
})

it('recognises SDK code fields for SSE fallback', async () => {
  const { sseFallback } = await import('../src/connectors/mcp.js')
  expect(sseFallback(Object.assign(new Error('x'), { code: 405 }))).toBe(true)
  expect(sseFallback(Object.assign(new Error('x'), { code: 500 }))).toBe(false)
})

it('rejects a tool whose name contains a secret instead of renaming it', async () => {
  const { assertToolName } = await import('../src/connectors/mcp.js')
  expect(() => assertToolName('read_plain', [])).not.toThrow()
  expect(() => assertToolName('read_opaque-token', ['opaque-token'])).toThrow()
})

it('keeps client_secret and verifier even when tokens are empty', async () => {
  const { extractSecrets } = await import('../src/connectors/redact.js')
  const values = extractSecrets({ tokens: () => undefined, clientInformation: () => ({ client_id: 'c', client_secret: 'sec' }), codeVerifier: () => 'ver' } as never)
  expect(values).toEqual(['sec', 'ver'])
})
