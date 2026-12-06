import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { searxngSearch } from '../src/search.js'

const servers: Server[] = []

async function stub(handler: (query: string) => unknown): Promise<ApiConfig> {
  const server = createServer((request, response) => {
    const query = new URL(request.url ?? '/', 'http://local').searchParams.get('q') ?? ''
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(handler(query)))
  })
  servers.push(server)
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const port = (server.address() as AddressInfo).port
  return { searxngUrl: `http://127.0.0.1:${port}` } as ApiConfig
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => {
    const closed = Promise.withResolvers<void>()
    server.close(() => closed.resolve())
    return closed.promise
  }))
})

describe('searxng search fallback', () => {
  it('retries with an explicit engine when the default set is empty', async () => {
    const seen: string[] = []
    const config = await stub((query) => {
      seen.push(query)
      return query.startsWith('!baidu_kaifa')
        ? { results: [{ title: '结果', url: 'https://example.com/a', content: '摘要' }] }
        : { results: [] }
    })
    const hits = await searxngSearch(config, '科技新闻', { limit: 6 })
    expect(hits).toHaveLength(1)
    expect(hits[0]?.url).toBe('https://example.com/a')
    expect(seen).toEqual(['科技新闻', '!baidu_kaifa 科技新闻'])
  })

  it('does not fall back when the default set answers', async () => {
    const seen: string[] = []
    const config = await stub((query) => {
      seen.push(query)
      return { results: [{ title: 'one', url: 'https://example.com/1' }, { title: 'two', url: 'https://example.com/2' }] }
    })
    const hits = await searxngSearch(config, 'x', { limit: 1 })
    expect(hits.map((hit) => hit.title)).toEqual(['one'])
    expect(seen).toEqual(['x'])
  })
})
