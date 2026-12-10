import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { deepseekFirst, ownFirst } from '../src/deepseek.js'
import type { ToolContext } from '../src/tools.js'
import { DAILY_DEEPSEEK_FETCHES, deepseekFetchAllowed, webFetch } from '../src/tools.js'

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => {
    const closed = Promise.withResolvers<void>()
    server.close(() => closed.resolve())
    return closed.promise
  }))
})

async function context(reply: { status: number; body: unknown }, usage = 0) {
  const seen: { path: string; body: unknown }[] = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += String(chunk) })
    request.on('end', () => {
      seen.push({ path: request.url ?? '', body: JSON.parse(body || '{}') })
      response.writeHead(reply.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(reply.body))
    })
  })
  servers.push(server)
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const port = (server.address() as AddressInfo).port
  const db = { usageCount: vi.fn(() => usage), addUsage: vi.fn() }
  const ctx = {
    userId: 'u1',
    signal: new AbortController().signal,
    db,
    config: {
      deepseekApiKey: 'key',
      deepseekBaseUrl: `http://127.0.0.1:${port}`,
      deepseekProxy: '',
      fetchTimeoutMs: 5_000,
      fetchMaxBytes: 1024,
    } as ApiConfig,
  } as unknown as ToolContext
  return { ctx, seen, db }
}

describe('fetch route', () => {
  it('sends WeChat and Feishu straight to DeepSeek', () => {
    expect(deepseekFirst(new URL('https://mp.weixin.qq.com/s/a'))).toBe(true)
    expect(deepseekFirst(new URL('https://x.feishu.cn/docx/a'))).toBe(true)
    expect(deepseekFirst(new URL('https://x.larkoffice.com/docx/a'))).toBe(true)
    expect(deepseekFirst(new URL('https://example.com/a'))).toBe(false)
  })

  it('keeps raw GitHub, PDF and CSDN on our fetcher', () => {
    expect(ownFirst(new URL('https://raw.githubusercontent.com/a/b/README.md'))).toBe(true)
    expect(ownFirst(new URL('https://example.com/a.pdf'))).toBe(true)
    expect(ownFirst(new URL('https://blog.csdn.net/a/article/details/1'))).toBe(true)
    expect(ownFirst(new URL('https://example.com/a'))).toBe(false)
  })
})

describe('deepseek fetch', () => {
  it('returns Markdown and records usage', async () => {
    const call = await context({ status: 200, body: { title: '标题', content: '# 正文' } })
    const result = (await webFetch(call.ctx, { url: 'https://mp.weixin.qq.com/s/a' })) as { title: string; text: string }
    expect(result.title).toBe('标题')
    expect(result.text).toBe('# 正文')
    expect(call.seen[0]?.path).toBe('/v1/tools/fetch')
    expect(call.seen[0]?.body).toEqual({ url: 'https://mp.weixin.qq.com/s/a' })
    expect(call.db.addUsage).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'deepseek_fetch' }))
  })

  it('turns 404 into "it cannot read this", not "missing"', async () => {
    const call = await context({ status: 404, body: { error: { message: 'nope' } } })
    await expect(webFetch(call.ctx, { url: 'https://mp.weixin.qq.com/s/a' })).rejects.toThrow(/读不了这页（404）/)
  })
})


it('allows DeepSeek fetch only with a key and under the daily quota', () => {
  expect(deepseekFetchAllowed(false, 0)).toBe(false)
  expect(deepseekFetchAllowed(true, DAILY_DEEPSEEK_FETCHES - 1)).toBe(true)
  expect(deepseekFetchAllowed(true, DAILY_DEEPSEEK_FETCHES)).toBe(false)
})
