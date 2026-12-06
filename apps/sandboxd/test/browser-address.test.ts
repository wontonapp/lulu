import http from 'node:http'
import { afterEach, expect, it } from 'vitest'

import { buildServer } from '../src/server.ts'

const servers: http.Server[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.close()
})

it('reads the page list from the sandbox address, not host loopback', async () => {
  const cdp = http.createServer((request, reply) => {
    reply.setHeader('content-type', 'application/json')
    reply.end(JSON.stringify([{ type: 'page', url: 'https://example.test/', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/p1' }]))
  })
  servers.push(cdp)
  await new Promise<void>((resolve) => cdp.listen(0, '127.0.0.2', resolve))
  const address = cdp.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  const found = { taskId: 't1', tier: 'L2', host: '127.0.0.2', cdpPort: address.port }
  const pool = {
    find: () => found,
    holdCdp: async () => found,
    releaseCdp: () => undefined,
  }
  const app = buildServer({
    config: { key: 'k', idlePauseMs: 60_000 } as never,
    docker: { ping: async () => true, runtimes: async () => ({}) } as never,
    pool: pool as never,
  })
  const denied = await app.inject('/browser/t1/cdp/devtools/page/p1')
  expect(denied.statusCode).toBe(401)
  const allowed = await app.inject({ url: '/browser/t1/cdp/devtools/page/p1', headers: { 'x-sandbox-key': 'k' } })
  expect(allowed.statusCode).not.toBe(401)
  const answer = await app.inject({ url: '/browser/t1/state', headers: { 'x-sandbox-key': 'k' } })
  await app.close()
  expect(answer.json()).toEqual({ url: 'https://example.test/' })
})
