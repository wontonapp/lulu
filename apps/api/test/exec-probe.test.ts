import http from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { ExecClient } from '../src/exec.js'
import type { Paths } from '../src/paths.js'

const clients: ExecClient[] = []
const servers: http.Server[] = []

function clientFor(url: string): ExecClient {
  const config = { execUrl: url, execProbeMs: 2_000, execLocalFallback: false } as unknown as ApiConfig
  const client = new ExecClient(config, {} as Paths)
  clients.push(client)
  return client
}

function server(answer: () => number): Promise<{ server: http.Server; url: string }> {
  const outcome = Promise.withResolvers<{ server: http.Server; url: string }>()
  const httpServer = http.createServer((_request, response) => {
    response.writeHead(answer())
    response.end()
  })
  servers.push(httpServer)
  httpServer.listen(0, '127.0.0.1', () => {
    outcome.resolve({ server: httpServer, url: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}` })
  })
  return outcome.promise
}

function stop(server: http.Server): Promise<void> {
  const closed = Promise.withResolvers<void>()
  server.close(() => closed.resolve())
  server.closeAllConnections()
  return closed.promise
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(servers.splice(0).map(stop))
  clients.splice(0)
})

describe('sandboxd health probe', () => {
  it('reports down after two consecutive failures without a fallback', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 20_000))
    let status = 200
    const target = await server(() => status)
    const client = clientFor(target.url)
    expect(await client.probe()).toBe('sandboxd')

    status = 503
    expect(await client.probe()).toBe('sandboxd')
    expect(await client.probe()).toBe('down')
    // A success comes back and resets the counter.
    status = 200
    expect(await client.probe()).toBe('sandboxd')
    status = 503
    expect(await client.probe()).toBe('sandboxd')
    expect(await client.probe()).toBe('down')
  })

  it('treats a non-ok answer as a failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let now = 2_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 20_000))
    let status = 200
    const flaky = await server(() => status)
    const client = clientFor(flaky.url)
    expect(await client.probe()).toBe('sandboxd')
    status = 503
    expect(await client.probe()).toBe('sandboxd')
    expect(await client.probe()).toBe('down')
  })
})
