import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'

import { buildServer } from '../src/server.ts'

const config = {
  key: 'k',
  host: '127.0.0.1',
  port: 0,
  image: 'unused',
  runtimes: { L1: 'runsc', L2: 'kata-runtime' },
  limits: { hostReserveMemoryMb: 0, hostMaxLoadRatio: 8 },
} as never

const pool = { counts: () => ({ sandboxes: 0, queue: 0 }), stats: () => ({}) } as never

let app: FastifyInstance | undefined

afterEach(async () => {
  await app?.close()
  app = undefined
})

async function health(): Promise<Record<string, unknown>> {
  const response = await app!.inject({ method: 'GET', url: '/healthz' })
  return response.json() as Record<string, unknown>
}

describe('sandboxd health', () => {
  it('answers pending until the first runtime check finishes, then ok', async () => {
    const runtimes = Promise.withResolvers<Record<string, boolean>>()
    const docker = { ping: async () => true, runtimes: () => runtimes.promise }
    app = buildServer({ config, docker: docker as never, pool, mirage: true })
    expect((await health()).status).toBe('pending')
    runtimes.resolve({ runsc: true, 'kata-runtime': true })
    await vi.waitFor(async () => expect((await health()).status).toBe('ok'))
  })

  it('reports degraded when a runtime is missing', async () => {
    const runtimes = Promise.withResolvers<Record<string, boolean>>()
    const docker = { ping: async () => true, runtimes: () => runtimes.promise }
    app = buildServer({ config, docker: docker as never, pool, mirage: true })
    expect((await health()).status).toBe('pending')
    runtimes.resolve({ runsc: true, 'kata-runtime': false })
    await vi.waitFor(async () => expect((await health()).status).toBe('degraded'))
    expect((await health()).runtimes).toEqual({ runsc: true, 'kata-runtime': false })
  })
})

describe('sandboxd auth', () => {
  it('keeps only exact /healthz open', async () => {
    const docker = { ping: async () => true, runtimes: async () => ({ runsc: true, 'kata-runtime': true }) }
    app = buildServer({ config, docker: docker as never, pool, mirage: true })
    expect((await app.inject({ method: 'GET', url: '/healthz?probe=1' })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/healthzzz' })).statusCode).toBe(401)
  })

  it('rejects empty credentials and accepts the real key either way', async () => {
    const docker = { ping: async () => true, runtimes: async () => ({ runsc: true, 'kata-runtime': true }) }
    app = buildServer({ config, docker: docker as never, pool, mirage: true })
    expect((await app.inject({ method: 'GET', url: '/stats', headers: { 'x-sandbox-key': '' } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/stats', headers: { authorization: 'Bearer ' } })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/stats', headers: { 'x-sandbox-key': 'k' } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: '/stats', headers: { authorization: 'Bearer k' } })).statusCode).toBe(200)
  })
})
