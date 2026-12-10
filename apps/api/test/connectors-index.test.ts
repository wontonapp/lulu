import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { ConnectorIndex } from '../src/connectors/index.js'
import { ensureConnectorsSchema } from '../src/connectors/schema.js'

function setup(): { db: DatabaseSync; index: ConnectorIndex } {
  const db = new DatabaseSync(':memory:')
  ensureConnectorsSchema(db)
  return { db, index: new ConnectorIndex(db, {}) }
}

function page(servers: unknown[], cursor?: string): Response {
  return new Response(JSON.stringify({ servers, metadata: cursor ? { nextCursor: cursor } : {} }), {
    headers: { 'content-type': 'application/json' },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('connector index', () => {
  it('pulls once, stores items and searches locally', async () => {
    const { index } = setup()
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      return page([
        { server: { name: 'com.example/weather', title: 'Weather', description: 'Forecast', version: '1' }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active' } } },
      ])
    })

    await index.sync('mcp-official')
    const found = await index.search('weather', 'mcp-official', undefined)
    expect(found.items.map((entry) => entry.ref)).toEqual(['com.example/weather'])
    expect(found.items[0]?.title).toBe('Weather')
    expect(found.items[0]?.payload).toMatchObject({ name: 'com.example/weather' })

    const again = await index.search('weather', 'mcp-official', undefined)
    expect(again.items).toHaveLength(1)
    expect(calls).toHaveLength(1)
  })

  it('removes deleted records', async () => {
    const { index } = setup()
    vi.stubGlobal('fetch', async () =>
      page([
        { server: { name: 'com.example/gone', description: 'Gone', version: '1' }, _meta: { 'io.modelcontextprotocol.registry/official': { status: 'deleted' } } },
      ]),
    )
    index.put('mcp-official', {
      source: 'mcp-official',
      ref: 'com.example/gone',
      title: 'Gone',
      subtitle: '',
      description: '',
      publisher: '',
      verified: true,
      license: '',
      repoUrl: '',
      docsUrl: '',
      iconUrl: '',
      version: '0',
      payload: {},
    })
    await index.sync('mcp-official')
    const found = await index.search('gone', 'mcp-official', undefined)
    expect(found.items).toHaveLength(0)
  })

  it('uses updated_since after a successful pull', async () => {
    const { db, index } = setup()
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      return page([])
    })
    await index.sync('mcp-official')
    db.prepare("UPDATE connector_source_state SET synced_at = ?, attempt_at = 0 WHERE source = 'mcp-official'").run(Date.now() - 2 * 60 * 60_000)
    await index.sync('mcp-official')
    expect(urls[1]).toContain('updated_since=')
  })

  it('runs one pull at a time and keeps the old cache on failure', async () => {
    const { db, index } = setup()
    let calls = 0
    const gate = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    vi.stubGlobal('fetch', async () => {
      calls += 1
      if (calls === 1) started.resolve()
      await gate.promise
      if (calls > 1) throw new Error('offline')
      return page([{ server: { name: 'com.example/one', description: 'One', version: '1' }, _meta: {} }])
    })

    const first = index.sync('mcp-official')
    const second = index.sync('mcp-official')
    await started.promise
    await second
    gate.resolve()
    await first
    expect(calls).toBe(1)
    const cached = await index.search('one', 'mcp-official', undefined)
    expect(cached.items).toHaveLength(1)

    db.prepare("UPDATE connector_source_state SET synced_at = 0, attempt_at = 0 WHERE source = 'mcp-official'").run()
    await index.sync('mcp-official')
    expect(index.state('mcp-official').error).toContain('offline')
    expect((await index.search('one', 'mcp-official', undefined)).items).toHaveLength(1)
  })

  it('asks the source when the local index has no match', async () => {
    const { index } = setup()
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      return page([{ server: { name: 'microsoftdocs/mcp', description: 'Learn', version: '1' }, _meta: {} }])
    })
    const found = await index.search('microsoft', 'mcp-official', undefined)
    expect(found.items.map((entry) => entry.ref)).toEqual(['microsoftdocs/mcp'])
    expect(urls.some((url) => url.includes('search=microsoft'))).toBe(true)
  })

  it('resumes from a saved cursor', async () => {
    const { db, index } = setup()
    db.prepare("INSERT INTO connector_source_state (source, cursor, attempt_at) VALUES ('mcp-official', 'page-7', 0)").run()
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      return page([])
    })
    for (let attempt = 0; attempt < 3 && !urls.some((url) => url.includes('cursor=page-7')); attempt += 1) {
      db.prepare("UPDATE connector_source_state SET attempt_at = 0 WHERE source = 'mcp-official'").run()
      await index.sync('mcp-official')
    }
    expect(urls.some((url) => url.includes('cursor=page-7'))).toBe(true)
  })

  it('pages locally with a stable cursor', async () => {
    const { index } = setup()
    for (const ref of ['a/one', 'a/two', 'b/three']) {
      index.put('mcp-official', {
        source: 'mcp-official',
        ref,
        title: ref,
        subtitle: '',
        description: '',
        publisher: '',
        verified: true,
        license: '',
        repoUrl: '',
        docsUrl: '',
        iconUrl: '',
        version: '1',
        payload: {},
      })
    }
    const first = await index.search('', undefined, undefined, 2)
    expect(first.items.map((entry) => entry.ref)).toEqual(['a/one', 'a/two'])
    const second = await index.search('', undefined, first.nextCursor ?? undefined, 2)
    expect(second.items.map((entry) => entry.ref)).toEqual(['b/three'])
  })
})

it('shares one upstream call between concurrent cold searches', async () => {
  const { db, index } = setup()
  db.prepare("INSERT INTO connector_source_state (source, synced_at, attempt_at) VALUES ('mcp-official', ?, ?)").run(Date.now(), Date.now())
  let calls = 0
  const gate = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('search=')) calls += 1
    started.resolve()
    return gate.promise
  })
  const first = index.search('uniquecoldwidget', 'mcp-official', undefined)
  const second = index.search('uniquecoldwidget', 'mcp-official', undefined)
  await started.promise
  gate.resolve(page([{ server: { name: 'uniquecoldwidget/mcp', description: 'Learn', version: '1' }, _meta: {} }]))
  const [a, b] = await Promise.all([first, second])
  expect(calls).toBe(1)
})
