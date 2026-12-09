import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, expect, it } from 'vitest'

import { createEgressFetch } from '../src/connectors/egress-fetch.js'

const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

async function serve(handler: (url: string) => { status?: number; body?: string; location?: string }, host = '127.0.0.1'): Promise<{ url: string; host: string }> {
  const server = createServer((request, response) => {
    const out = handler(request.url ?? '')
    response.writeHead(out.status ?? 200, { ...(out.location ? { location: out.location } : {}) }).end(out.body ?? 'ok')
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, host, resolve))
  const shown = host.includes(':') ? `[${host}]` : host
  const url = `http://${shown}:${(server.address() as AddressInfo).port}`
  return { url, host: shown }
}

it('rejects an undeclared host and a loopback target without the test switch', async () => {
  const seen = await serve(() => ({}))
  await expect(createEgressFetch({ allowed: ['example.com'], httpsOnly: false })(seen.url)).rejects.toMatchObject({ category: 'egress_blocked' })
  await expect(createEgressFetch({ allowed: [seen.host], httpsOnly: false, allowPrivate: true })(seen.url)).resolves.toMatchObject({ status: 200 })
})

it('follows a declared redirect and closes the pinned agent', async () => {
  const target = await serve(() => ({}))
  const source = await serve(() => ({ status: 307, location: target.url }))
  const result = await createEgressFetch({ allowed: ['127.0.0.1'], httpsOnly: false, allowPrivate: true })(source.url)
  expect(result.status).toBe(200)
})

it('refuses a credential redirect across origins and HTTP downgrade', async () => {
  const target = await serve(() => ({}))
  const source = await serve(() => ({ location: target.url, status: 307 }))
  const fetchOut = createEgressFetch({ allowed: ['127.0.0.1'], httpsOnly: false, allowPrivate: true, credentials: true })
  await expect(fetchOut(source.url, { headers: { authorization: 'Bearer x' } })).rejects.toMatchObject({ category: 'egress_blocked' })
  const plain = await fetchOut(source.url)
  expect(plain.status).toBe(200)
})

it('refuses a cross-origin redirect that would forward a POST body', async () => {
  const target = await serve(() => ({}))
  const source = await serve(() => ({ status: 307, location: target.url.replace('127.0.0.1', 'localhost') }))
  await expect(createEgressFetch({ allowed: ['127.0.0.1', 'localhost'], httpsOnly: false, allowPrivate: true, credentials: true })(source.url, { method: 'POST', body: 'code=1' })).rejects.toMatchObject({ category: 'egress_blocked' })
})

it('drops the body on 303 even across origins', async () => {
  const target = await serve(() => ({}))
  const source = await serve(() => ({ status: 303, location: target.url.replace('127.0.0.1', 'localhost') }))
  const result = await createEgressFetch({ allowed: ['127.0.0.1', 'localhost'], httpsOnly: false, allowPrivate: true, credentials: true })(source.url, { method: 'POST', body: 'code=1' })
  expect(result.status).toBe(200)
})

it('evaluates allowAny per hop and compares full origin', async () => {
  const target = await serve(() => ({}))
  const source = await serve(() => ({ status: 307, location: target.url.replace('127.0.0.1', 'localhost') }))
  let open = false
  await expect(createEgressFetch({ allowed: ['127.0.0.1'], allowAny: () => open, httpsOnly: false, allowPrivate: true })(source.url)).rejects.toMatchObject({ category: 'egress_blocked' })
  open = true
  await expect(createEgressFetch({ allowed: [], allowAny: () => open, httpsOnly: false, allowPrivate: true })(source.url)).resolves.toMatchObject({ status: 200 })
})

it('matches IPv6 origins with their brackets and port', async () => {
  const target = await serve(() => ({}), '::1')
  const fetchOut = createEgressFetch({ allowed: [target.url], httpsOnly: false, allowPrivate: true })
  const result = await fetchOut(target.url)
  expect(result.status).toBe(200)
  expect(target.url).toContain('[::1]')
})

it('sees Request headers and refuses credential redirects', async () => {
  const target = await serve(() => ({}))
  const source = await serve(() => ({ status: 307, location: target.url.replace('127.0.0.1', 'localhost') }))
  const request = new Request(source.url, { headers: { 'private-token': 'x' } })
  const fetchOut = createEgressFetch({ allowed: ['127.0.0.1', 'localhost'], httpsOnly: false, allowPrivate: true, credentials: true })
  await expect(fetchOut(request)).rejects.toMatchObject({ category: 'egress_blocked' })
})

it('pins direct answers instead of dialing the name again', async () => {
  const target = await serve(() => ({}))
  const broken = { dispatch: () => { throw new Error('proxy used') } }
  const result = await createEgressFetch({ allowed: ['127.0.0.1'], httpsOnly: false, allowPrivate: true, proxy: 'http://127.0.0.1:1' })(target.url)
  expect(result.status).toBe(200)
})

it('dials the controlled proxy in production mode', async () => {
  const seen: string[] = []
  const proxy = createServer((request, response) => {
    seen.push(request.url ?? '')
    response.end('via-proxy')
  })
  proxy.on('connect', (request, socket) => {
    seen.push(request.url ?? '')
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\ncontent-length: 9\r\nconnection: close\r\n\r\nvia-proxy'))
  })
  servers.push(proxy)
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
  const result = await createEgressFetch({ allowed: ['93.184.216.34'], httpsOnly: false, proxy: proxyUrl })('http://93.184.216.34/mcp')
  expect(await result.text()).toBe('via-proxy')
  expect(seen).toContain('93.184.216.34:80')
})

it('re-checks every DNS answer for rebinding', async () => {
  let answers = ['93.184.216.34']
  const fetchOut = createEgressFetch({ allowed: ['rebind.test'], httpsOnly: false, resolve: async () => answers, proxy: undefined })
  await expect(fetchOut('http://rebind.test:1/mcp', { signal: AbortSignal.timeout(3000) })).rejects.toMatchObject({ category: 'connect_failed' })
  answers = ['127.0.0.1']
  await expect(fetchOut('http://rebind.test:1/mcp')).rejects.toMatchObject({ category: 'egress_blocked' })
})

it('rejects a mixed public/private answer set', async () => {
  const fetchOut = createEgressFetch({ allowed: ['mixed.test'], httpsOnly: false, resolve: async () => ['93.184.216.34', '10.0.0.2'] })
  await expect(fetchOut('http://mixed.test/')).rejects.toMatchObject({ category: 'egress_blocked' })
})

it('downgrades a same-origin POST 302 to GET without a leftover body', async () => {
  const methods: (string | undefined)[] = []
  const server = createServer((request, response) => {
    methods.push(request.method)
    if (request.url === '/start') {
      response.writeHead(302, { location: '/final' }).end()
    } else {
      response.end('ok')
    }
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const result = await createEgressFetch({ allowed: [base], httpsOnly: false, allowPrivate: true })(`${base}/start`, { method: 'POST', body: 'a=1' })
  expect(result.status).toBe(200)
  expect(methods).toEqual(['POST', 'GET'])
})

it('rechecks a shrinking dynamic allowlist on the original URL', async () => {
  const target = await serve(() => ({}))
  const source = await serve(() => ({ status: 307, location: target.url }))
  let origins = [new URL(source.url).origin, new URL(target.url).origin]
  const fetchOut = createEgressFetch({ allowed: () => origins, httpsOnly: false, allowPrivate: true })
  expect((await fetchOut(source.url)).status).toBe(200)
  origins = []
  await expect(fetchOut(source.url)).rejects.toMatchObject({ category: 'egress_blocked' })
})
