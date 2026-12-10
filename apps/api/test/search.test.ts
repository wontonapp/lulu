import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import type { Db } from '../src/db.js'
import { searxngSearch, searchWeb } from '../src/search.js'

const servers: Server[] = []
const noSignal = new AbortController().signal

interface Fake {
  config: ApiConfig
  searx: string[]
  deepseek: { path: string; body: Record<string, unknown> }[]
  db: { usageCount: ReturnType<typeof vi.fn>; addUsage: ReturnType<typeof vi.fn> }
}

async function fake(options: {
  deepseek?: (body: Record<string, unknown>, path: string) => { status?: number; body: unknown }
  searx?: (query: string) => unknown
  key?: string
  used?: number
} = {}): Promise<Fake> {
  const searx: string[] = []
  const deepseek: { path: string; body: Record<string, unknown> }[] = []
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://local')
    if (url.pathname === '/search') {
      const query = url.searchParams.get('q') ?? ''
      searx.push(query)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(options.searx?.(query) ?? { results: [] }))
      return
    }
    let body = ''
    request.on('data', (chunk) => { body += String(chunk) })
    request.on('end', () => {
      const parsed = JSON.parse(body || '{}') as Record<string, unknown>
      deepseek.push({ path: url.pathname, body: parsed })
      const answer = options.deepseek?.(parsed, url.pathname) ?? { body: { results: [] } }
      response.writeHead(answer.status ?? 200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(answer.body))
    })
  })
  servers.push(server)
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const port = (server.address() as AddressInfo).port
  const db = { usageCount: vi.fn(() => options.used ?? 0), addUsage: vi.fn() }
  const config = {
    searxngUrl: `http://127.0.0.1:${port}`,
    deepseekBaseUrl: `http://127.0.0.1:${port}`,
    deepseekApiKey: options.key ?? 'test-key',
    deepseekProxy: '',
    deepseekTimeoutMs: 50,
  } as ApiConfig
  return { config, searx, deepseek, db: db as unknown as Fake['db'] }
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
    const config = await fake({
      searx: (query) => {
        seen.push(query)
        return query.startsWith('!baidu_kaifa') ? { results: [{ title: '结果', url: 'https://example.com/a', content: '摘要' }] } : { results: [] }
      },
    })
    const hits = await searxngSearch(config.config, '科技新闻', { limit: 6 })
    expect(hits).toHaveLength(1)
    expect(hits[0]?.url).toBe('https://example.com/a')
    expect(seen).toEqual(['科技新闻', '!baidu_kaifa 科技新闻'])
  })

  it('sends a multi-word query with operators to SearXNG unchanged', async () => {
    const call = await fake()
    const query = '飞书 多维表格 公式 site:feishu.cn "函数" -广告'
    await searxngSearch(call.config, query, { limit: 6 })
    expect(call.searx[0]).toBe(query)
  })

  it('drops results outside site: when an engine ignores it', async () => {
    const call = await fake({
      searx: () => ({
        results: [
          { title: '站点内', url: 'https://developer.mozilla.org/a' },
          { title: '子域', url: 'https://blog.developer.mozilla.org/b' },
          { title: '站点外', url: 'https://example.com/c' },
        ],
      }),
    })
    const hits = await searxngSearch(call.config, 'site:developer.mozilla.org promise', { limit: 6 })
    expect(hits.map((hit) => hit.title)).toEqual(['站点内', '子域'])
  })
})

describe('deepseek search', () => {
  it('uses DeepSeek first and passes the language filter', async () => {
    const call = await fake({
      deepseek: () => ({ body: { results: [{ title: '飞书帮助', url: 'https://feishu.cn/a#x', summary: '公式说明' }] } }),
    })
    const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, '飞书 多维表格 公式', 6)
    expect(result.source).toBe('deepseek')
    expect(result.results[0]?.url).toBe('https://feishu.cn/a')
    expect(call.searx).toHaveLength(0)
    expect(call.deepseek[0]?.body.query).toBe('飞书 多维表格 公式 lang:zh,en')
    expect(call.deepseek[0]?.body.count).toBe(6)
    expect(call.db.addUsage).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'deepseek_search' }))
  })

  it('falls back to SearXNG and says why on timeout', async () => {
    const call = await fake({
      deepseek: () => {
        const start = Date.now()
        while (Date.now() - start < 200) { /* block the reply */ }
        return { body: { results: [] } }
      },
      searx: () => ({ results: [{ title: '备用', url: 'https://example.com/a' }] }),
    })
    const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, 'x', 6)
    expect(result.source).toBe('searxng')
    expect(result.note).toContain('超时')
  })

  for (const status of [401, 402, 429, 500]) {
    it(`falls back to SearXNG and says why on ${status}`, async () => {
      const call = await fake({
        deepseek: () => ({ status, body: { error: { message: 'no' } } }),
        searx: () => ({ results: [{ title: '备用', url: 'https://example.com/a', content: '摘要' }] }),
      })
      const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, '科技新闻', 6)
      expect(result.source).toBe('searxng')
      expect(result.note).toMatch(/备用搜索，原因：/)
      expect(result.results[0]?.source).toBe('searxng')
    })
  }

  it('goes straight to SearXNG without a key', async () => {
    const call = await fake({ key: '', searx: () => ({ results: [{ title: '备用', url: 'https://example.com/a' }] }) })
    const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, 'x', 6)
    expect(result.source).toBe('searxng')
    expect(result.note).toContain('没配 DeepSeek key')
    expect(call.deepseek).toHaveLength(0)
  })

  it('stops using DeepSeek after the daily quota', async () => {
    const call = await fake({ used: 200, searx: () => ({ results: [{ title: '备用', url: 'https://example.com/a' }] }) })
    const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, 'x', 6)
    expect(result.source).toBe('searxng')
    expect(result.note).toContain('额度用完')
    expect(call.deepseek).toHaveLength(0)
  })

  it('drops other scripts and dedupes hash and title', async () => {
    const call = await fake({
      deepseek: () => ({
        body: {
          results: [
            { title: '中文', url: 'https://example.com/a#one', summary: '中文摘要' },
            { title: '另一个', url: 'https://example.com/b', summary: '不重复标题' },
            { title: 'English', url: 'https://example.com/a#two', summary: '重复地址' },
            { title: 'Русский', url: 'https://example.com/ru', summary: 'Русский текст полностью' },
            { title: '日本語', url: 'https://example.com/ja', summary: 'これは日本語の説明です' },
          ],
        },
      }),
    })
    const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, '中文 查询', 8)
    expect(result.results.map((hit) => hit.url)).toEqual(['https://example.com/a', 'https://example.com/b'])
  })

  it('keeps Chinese for an English query', async () => {
    const call = await fake({
      deepseek: () => ({ body: { results: [
        { title: 'English', url: 'https://example.com/en', summary: 'English text' },
        { title: '中文', url: 'https://example.com/zh', summary: '中文摘要' },
        { title: 'Русский', url: 'https://example.com/ru', summary: 'Русский текст полностью' },
      ] } }),
    })
    const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, 'search api', 8)
    expect(result.results.map((hit) => hit.title)).toEqual(['English', '中文'])
    expect(call.deepseek[0]?.body.query).toBe('search api lang:en,zh')
  })

  it('moves big5 gov and volcengine articles behind other results', async () => {
    const call = await fake({
      deepseek: () => ({ body: { results: [
        { title: '大五', url: 'https://big5.www.gov.cn/a', summary: '政策文件内容' },
        { title: '火山', url: 'https://www.volcengine.com/article/1', summary: '文章内容' },
        { title: '正常', url: 'https://example.com/a', summary: '正常内容' },
      ] } }),
    })
    const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, '政策', 8)
    expect(result.results.map((hit) => hit.title)).toEqual(['正常', '大五', '火山'])
  })
})

it('falls back when DeepSeek returns no results', async () => {
  const call = await fake({
    deepseek: () => ({ body: { results: [] } }),
    searx: () => ({ results: [{ title: '备用', url: 'https://example.com/a' }] }),
  })
  const result = await searchWeb({ config: call.config, userId: 'u1', db: call.db as unknown as Db, signal: noSignal }, 'x', 6)
  expect(result.source).toBe('searxng')
  expect(result.note).toContain('没搜到')
})
