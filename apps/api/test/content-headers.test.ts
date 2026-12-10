import Fastify, { type FastifyInstance } from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'

import { prepareContent } from '../src/content-headers.js'

const closers: (() => Promise<void>)[] = []
async function app(): Promise<FastifyInstance> {
  const server = Fastify()
  server.get('/strong', async (request, reply) => {
    const prepared = prepareContent(request, reply, { size: 10, mtimeMs: 1_000, sha256: 'a'.repeat(64), cache: 'private, no-cache', type: 'text/plain', name: 'x.txt', inline: false })
    return prepared.status === 304 || prepared.status === 416 ? reply.send() : reply.send('0123456789'.slice(prepared.start, prepared.end + 1))
  })
  server.get('/x', async (request, reply) => {
    const prepared = prepareContent(request, reply, { size: 10, mtimeMs: 1_000, cache: 'private, no-cache', type: 'text/plain', name: 'x.txt', inline: false })
    return prepared.status === 304 || prepared.status === 416 ? reply.send() : reply.send('0123456789'.slice(prepared.start, prepared.end + 1))
  })
  await server.ready()
  closers.push(() => server.close())
  return server
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('content headers', () => {
  it('ignores If-Range with a weak validator but honours a strong one', async () => {
    const server = await app()
    const weak = (await server.inject({ method: 'GET', url: '/x' })).headers.etag as string
    expect(weak.startsWith('W/')).toBe(true)
    const ranged = await server.inject({ method: 'GET', url: '/x', headers: { range: 'bytes=0-3', 'if-range': weak } })
    expect(ranged.statusCode).toBe(200)
    expect(ranged.body).toBe('0123456789')
  })

  it('honours If-Range with a strong validator', async () => {
    const server = await app()
    const first = await server.inject({ method: 'GET', url: '/strong', headers: { range: 'bytes=0-1' } })
    const ranged = await server.inject({ method: 'GET', url: '/strong', headers: { range: 'bytes=2-5', 'if-range': first.headers.etag } })
    expect(ranged.statusCode).toBe(206)
    expect(ranged.body).toBe('2345')
  })

  it('answers 304 without Content-Length', async () => {
    const server = await app()
    const etag = (await server.inject({ method: 'GET', url: '/x' })).headers.etag as string
    const cached = await server.inject({ method: 'GET', url: '/x', headers: { 'if-none-match': etag } })
    expect(cached.statusCode).toBe(304)
    expect(cached.headers['content-length']).toBeUndefined()
  })
})
