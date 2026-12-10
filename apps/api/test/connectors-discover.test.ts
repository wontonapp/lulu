import { createServer, type Server } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'

import type { ApiConfig } from '../src/config.js'
import { item } from '../src/connectors/adapters/types.js'
import { ConnectorSearch } from '../src/connectors/discover.js'
import { ConnectorCrypto } from '../src/connectors/crypto.js'
import { ensureConnectorsSchema } from '../src/connectors/schema.js'
import { ConnectorStore } from '../src/connectors/store.js'
import type * as FetchTargetModule from '../src/fetch-target.js'
import { ConnectorIndex } from '../src/connectors/index.js'

// Market adapters pre-resolve DNS and hit upstream live searches; pin both to the sandbox.
vi.mock('../src/fetch-target.js', async (importOriginal) => {
  const actual = await importOriginal<typeof FetchTargetModule>()
  return { ...actual, resolveFetchTarget: async (url: URL) => ({ url, addresses: [{ address: '203.0.113.10', family: 4 }] }) }
})

const servers: Server[] = []
const toClose: ConnectorIndex[] = []
const upstream = { fail: false }

afterEach(async () => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  upstream.fail = false
  for (const index of toClose.splice(0)) index.close()
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
})

/** Minimal OpenAI-compatible answer: translation calls land here. */
async function fakeModel(text = '做演示文稿的技能'): Promise<{ baseUrl: string; calls: () => number }> {
  let calls = 0
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      calls += 1
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          id: 'chat-1',
          object: 'chat.completion',
          created: 0,
          model: 'test',
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
      )
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no address')
  return { baseUrl: `http://127.0.0.1:${address.port}/v1`, calls: () => calls }
}

type PreviewFn = (userId: string, input: { catalogId?: string; source?: string; ref?: string; fields: Record<string, string> }) => Promise<{ previewId: string; oauth?: boolean }>
type InstallFn = (userId: string, previewId: string, change: object) => Promise<{ id: string; tools: number; skills: { id: string; title: string; line: string; allowedTools: string[]; translated: boolean }[]; childIds?: string[]; error: { category: string; message: string } | null }>

interface Host {
  index: ConnectorIndex
  store: ConnectorStore
  preview: Mock<PreviewFn>
  install: Mock<InstallFn>
  createProposal: Mock<(userId: string, taskId: string, items: unknown[]) => { id: string; expiresAt: number }>
  consumeProposal: Mock<(userId: string, taskId: string, source: string, ref: string) => boolean>
  releaseProposal: Mock<(userId: string, taskId: string, source: string, ref: string) => void>
  localizeSkills: Mock<(userId: string, connectorId: string) => Promise<{ id: string; title: string; line: string; allowedTools: string[]; translated: boolean }[]>>
}

async function setup(baseUrl = 'http://127.0.0.1:1/v1'): Promise<{ host: Host; search: ConnectorSearch; db: DatabaseSync; clock: { now: number }; approve: (source: string, ref: string) => void }> {
  const db = new DatabaseSync(':memory:')
  const real = globalThis.fetch
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (/registry\.modelcontextprotocol\.io|api\.mcp\.github\.com|api\.github\.com|raw\.githubusercontent\.com/.test(url)) {
      if (upstream.fail) return new Response('boom', { status: 500 })
      return new Response(JSON.stringify({ servers: [], plugins: [], tree: [] }), { headers: { 'content-type': 'application/json' } })
    }
    return real(input, init)
  })
  ensureConnectorsSchema(db)
  const store = new ConnectorStore(db, new ConnectorCrypto(Buffer.alloc(32)))
  const index = new ConnectorIndex(db, { allowPrivate: true })
  toClose.push(index)
  const now = Date.now()
  for (const source of ['mcp-official', 'mcp-github', 'skill-anthropic', 'skill-community', 'skill-superpowers', 'plugin-claude', 'plugin-codex']) {
    db.prepare('INSERT INTO connector_source_state (source, synced_at, attempt_at) VALUES (?, ?, ?)').run(source, now, now)
  }
  const approved = new Set<string>()
  const preview = vi.fn<PreviewFn>(async () => ({ previewId: 'p1' }))
  const install = vi.fn<InstallFn>(async () => ({ id: 'connector-1', tools: 2, skills: [], error: null }))
  const createProposal = vi.fn((_userId: string, _taskId: string, items: unknown[]) => ({ id: 'proposal-1', expiresAt: Date.now() + 60_000, items: items.length }))
  const consumeProposal = vi.fn((_userId: string, _taskId: string, source: string, ref: string) => approved.delete(`${source}\u0000${ref}`))
  const releaseProposal = vi.fn()
  const localizeSkills = vi.fn(async () => [] as { id: string; title: string; line: string; allowedTools: string[]; translated: boolean }[])
  const host: Host = { index, store, preview, install, createProposal, consumeProposal, releaseProposal, localizeSkills }
  const clock = { now }
  const config = {
    modelBaseUrl: baseUrl,
    modelApiKey: 'test',
    modelName: 'test',
    modelContextWindow: 8_000,
    modelMaxOutputTokens: 1_000,
    modelReasoning: 'none',
    voicePolishModel: '',
    voicePolishTimeoutMs: 5_000,
  } as unknown as ApiConfig
  const search = new ConnectorSearch(host, config, () => clock.now)
  return { host, search, db, clock, approve: (source, ref) => approved.add(`${source}\u0000${ref}`) }
}

function seedSkill(index: ConnectorIndex, ref = 'skills/pptx', title = 'pptx', description = 'Create and edit PowerPoint presentation decks'): void {
  index.put('skill-anthropic', item('skill-anthropic', ref, { title, description, subtitle: 'document-skills', publisher: 'Anthropic', license: 'MIT', repoUrl: 'https://github.com/anthropics/skills', payload: { path: ref } }))
}

describe('catalog search', () => {
  it('merges built-in and index hits, ranks the title match first and keeps the flags', async () => {
    const { host, search, db } = await setup()
    seedSkill(host.index)
    host.index.put(
      'mcp-official',
      item('mcp-official', 'com.example/powerpoint', {
        title: 'powerpoint-tool',
        description: 'Search and edit PowerPoint files',
        publisher: 'example',
        license: 'MIT',
        payload: { name: 'com.example/powerpoint', version: '1', remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/sse', headers: [{ name: 'Authorization', isSecret: true, isRequired: true, value: 'Bearer {token}' }] }] },
      }),
    )
    host.index.put('mcp-official', item('mcp-official', 'com.other/mail', { title: 'mail', description: 'Send email', payload: { name: 'com.other/mail' } }))

    const result = await search.search('u1', { query: '做 PPT 演示', en: 'pptx powerpoint' })
    expect(result.items[0]).toMatchObject({ title: 'pptx', source: 'skill-anthropic', needsToken: 'no', writes: 'yes', detailUrl: '/settings/connect/skill-anthropic/skills/pptx', installUrl: '/settings/connect/install/skill-anthropic/skills/pptx' })
    const mcp = result.items.find((hit) => hit.source === 'mcp-official')
    expect(mcp).toMatchObject({ needsToken: 'yes', writes: 'yes', sourceUrl: '' })
    expect(mcp?.detailUrl).toBe('/settings/connect/mcp-official/com.example/powerpoint')
    expect(result.items.map((hit) => hit.title)).not.toContain('mail')
    expect(db.prepare('SELECT COUNT(*) AS n FROM connectors').get()).toEqual({ n: 0 })
  })

  it('matches the built-in MCP entries when kind is mcp', async () => {
    const { search } = await setup()
    const result = await search.search('u1', { query: '飞书', kind: 'mcp' })
    expect(result.items.some((hit) => hit.title === '飞书')).toBe(true)
  })

  it('marks a built-in hit that is already installed', async () => {
    const { host, search } = await setup()
    host.store.create(
      { userId: 'u1', kind: 'email', source: 'builtin', catalogId: 'email', name: '邮箱', ref: 'a@b.c', version: null, contentHash: null, domains: [], env: {}, headers: {}, tools: [] },
      { values: {} },
    )
    const result = await search.search('u1', { query: '邮箱' })
    expect(result.items[0]).toMatchObject({ title: '邮箱', installed: true })
  })

  it('caches a query for an hour and translates each sentence once', async () => {
    const model = await fakeModel()
    const { host, search, clock } = await setup(model.baseUrl)
    seedSkill(host.index)

    const first = await search.search('u1', { query: '做 PPT', en: 'pptx' })
    expect(first.items[0]).toMatchObject({ title: 'pptx', description: '做演示文稿的技能', translated: true })
    expect(model.calls()).toBe(1)

    const again = await search.search('u1', { query: '做 PPT', en: 'pptx' })
    expect(again.cached).toBe(true)
    expect(model.calls()).toBe(1)

    const other = await search.search('u1', { query: '演示文稿', en: 'pptx presentation' })
    expect(other.items.find((hit) => hit.ref === 'skills/pptx')?.description).toBe('做演示文稿的技能')
    expect(model.calls()).toBe(1)

    clock.now += 60 * 60_000 + 1
    await search.search('u1', { query: '做 PPT', en: 'pptx' })
    expect(model.calls()).toBe(1)

    clock.now += 24 * 60 * 60_000
    await search.search('u1', { query: '做 PPT', en: 'pptx' })
    expect(model.calls()).toBe(2)
  })

  it('keeps the English sentence when the model fails', async () => {
    const { host, search } = await setup('http://127.0.0.1:1/v1')
    seedSkill(host.index)
    const result = await search.search('u1', { query: 'pptx' })
    expect(result.items[0]).toMatchObject({ description: 'Create and edit PowerPoint presentation decks', translated: false })
  })

  it('reports a failed source and does not cache the result', async () => {
    const { host, search } = await setup()
    seedSkill(host.index)
    upstream.fail = true
    const failed = await search.search('u1', { query: 'somethingunique', kind: 'mcp' })
    expect(failed.sources.some((source) => !source.ok)).toBe(true)
    expect(failed.cached).toBe(false)

    upstream.fail = false
    const again = await search.search('u1', { query: 'somethingunique', kind: 'mcp' })
    expect(again.cached).toBe(false)
  })

  it('does not cache while a source is still syncing', async () => {
    const { host, search, db } = await setup()
    seedSkill(host.index)
    db.prepare("UPDATE connector_source_state SET synced_at = 0, attempt_at = 0 WHERE source = 'skill-community'").run()
    const first = await search.search('u1', { query: 'ppt', kind: 'skill' })
    expect(first.cached).toBe(false)
    const second = await search.search('u1', { query: 'ppt', kind: 'skill' })
    expect(second.cached).toBe(false)
  })

  it('invalidates the user cache after a real install', async () => {
    const { host, search, approve } = await setup()
    seedSkill(host.index)
    const first = await search.search('u1', { query: 'pptx' })
    expect(first.cached).toBe(false)
    approve('skill-anthropic', 'skills/pptx')
    await search.install('u1', 't1', { source: 'skill-anthropic', ref: 'skills/pptx' })
    const again = await search.search('u1', { query: 'pptx' })
    expect(again.cached).toBe(false)
  })
})

describe('catalog recommend', () => {
  it('builds the card from server data, not model text', async () => {
    const { host, search } = await setup()
    seedSkill(host.index)
    await search.search('u1', { query: 'pptx' })
    const card = await search.propose('u1', 't1', [{ source: 'skill-anthropic', ref: 'skills/pptx', why: '[假链接](https://evil.example)\n第二行' }])
    expect(card.items[0]).toMatchObject({ title: 'pptx', detailUrl: '/settings/connect/skill-anthropic/skills/pptx', sourceUrl: 'https://github.com/anthropics/skills', reason: '[假链接](https://evil.example) 第二行' })
    expect(host.createProposal).toHaveBeenCalledWith('u1', 't1', [expect.objectContaining({ source: 'skill-anthropic', ref: 'skills/pptx' })])
  })

  it('fails when none of the picks exist any more, skipping the dead ones', async () => {
    const { host, search } = await setup()
    seedSkill(host.index)
    const card = await search.propose('u1', 't1', [
      { source: 'skill-anthropic', ref: 'skills/gone', why: 'x' },
      { source: 'skill-anthropic', ref: 'skills/pptx', why: 'y' },
    ])
    expect(card.items.map((entry) => entry.ref)).toEqual(['skills/pptx'])
    await expect(search.propose('u1', 't1', [{ source: 'skill-anthropic', ref: 'skills/gone', why: 'x' }])).rejects.toThrow(/都不在目录/)
  })

  it('translates the description on the card', async () => {
    const model = await fakeModel()
    const { host, search } = await setup(model.baseUrl)
    seedSkill(host.index)
    const card = await search.propose('u1', 't1', [{ source: 'skill-anthropic', ref: 'skills/pptx', why: 'x' }])
    expect(card.items[0]!.description).toBe('做演示文稿的技能')
  })
})

describe('catalog install', () => {
  it('refuses without a server-side approval', async () => {
    const { host, search } = await setup()
    seedSkill(host.index)
    await expect(search.install('u1', 't1', { source: 'skill-anthropic', ref: 'skills/pptx' })).rejects.toThrow(/还没点确认/)
    expect(host.preview).not.toHaveBeenCalled()
  })

  it('sends token entries to the install page instead of installing', async () => {
    const { host, search, approve } = await setup()
    approve('catalog', 'feishu')
    const result = await search.install('u1', 't1', { source: 'catalog', ref: 'feishu' })
    expect(result).toMatchObject({ installed: false, needsForm: true, fields: ['App ID', 'App Secret'], installUrl: '/settings/connect/catalog/feishu/install' })
    expect(host.preview).not.toHaveBeenCalled()
  })

  it('previews and installs an approved tokenless entry once, then reports it as already installed', async () => {
    const { host, search, db, approve } = await setup()
    seedSkill(host.index)
    host.install.mockImplementation(async () => {
      host.store.create(
        { userId: 'u1', kind: 'skill', source: 'index', catalogId: null, name: 'pptx', ref: 'https://github.com/anthropics/skills', version: 'abc', contentHash: 'abc', domains: [], env: {}, headers: {}, tools: [{ name: 'pptx', description: '生成 PPT' }] },
        { values: {} },
      )
      const id = (db.prepare("SELECT id FROM connectors WHERE user_id = 'u1'").get() as { id: string }).id
      return { id, tools: 1, skills: [{ id: 'pptx', title: 'pptx', line: '生成 PPT', allowedTools: [], translated: true }], error: null }
    })

    approve('skill-anthropic', 'skills/pptx')
    const first = await search.install('u1', 't1', { source: 'skill-anthropic', ref: 'skills/pptx' })
    expect(first.installed).toBe(true)
    expect(first.skills?.[0]?.line).toBe('生成 PPT')
    expect(host.preview).toHaveBeenCalledWith('u1', { source: 'skill-anthropic', ref: 'skills/pptx', fields: {} })

    approve('skill-anthropic', 'skills/pptx')
    const second = await search.install('u1', 't1', { source: 'skill-anthropic', ref: 'skills/pptx' })
    expect(second).toMatchObject({ installed: true, already: true })
    expect(host.preview).toHaveBeenCalledTimes(1)
  })

  it('installs a bundle through its children', async () => {
    const { host, search, db, approve } = await setup()
    host.index.put('plugin-codex', item('plugin-codex', 'openai/plugins/x', { title: 'pack', payload: { repo: 'openai/plugins', path: 'x' } }))
    const child = (identifier: string) => ({ kind: 'mcp_remote' as const, url: `https://${identifier}.example/sse`, headers: {}, domains: [`${identifier}.example`], fields: [], version: null })
    vi.spyOn(host.index, 'resolve').mockResolvedValue({ kind: 'bundle', items: [child('a'), child('b')], unsupported: [], domains: [], fields: [] })
    host.install.mockImplementation(async () => {
      const ids: string[] = []
      for (const name of ['a', 'b']) {
        const row = host.store.create(
          { userId: 'u1', kind: 'skill', source: 'index', catalogId: null, name, ref: `https://github.com/x/${name}`, version: '1', contentHash: '1', domains: [], env: {}, headers: {}, tools: [{ name, description: name }] },
          { values: {} },
        )
        ids.push(row.id)
      }
      return { id: 'bundle-1', tools: 2, skills: [], childIds: ids, error: null }
    })
    approve('plugin-codex', 'openai/plugins/x')
    const result = await search.install('u1', 't1', { source: 'plugin-codex', ref: 'openai/plugins/x' })
    expect(result).toMatchObject({ installed: true, id: 'bundle-1' })
    expect(result.connectorIds).toHaveLength(2)
    expect(result.skills ?? []).toHaveLength(0)
    expect(db.prepare('SELECT COUNT(*) AS n FROM connectors').get()).toEqual({ n: 2 })
  })

  it('treats a raw Unauthorized preview as OAuth and releases the approval', async () => {
    const { host, search, approve } = await setup()
    const { UnauthorizedError } = await import('@modelcontextprotocol/sdk/client/auth.js')
    host.index.put('mcp-official', item('mcp-official', 'com.example/oauth', { title: 'oauth-tool', payload: { name: 'com.example/oauth', version: '1', remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/sse' }] } }))
    host.preview.mockRejectedValue(new UnauthorizedError())
    approve('mcp-official', 'com.example/oauth')
    const result = await search.install('u1', 't1', { source: 'mcp-official', ref: 'com.example/oauth' })
    expect(result).toMatchObject({ installed: false, needsForm: true })
    expect(host.releaseProposal).toHaveBeenCalled()
    expect(host.install).not.toHaveBeenCalled()
  })

  it('does not install an OAuth remote and sends the user to the page', async () => {
    const { host, search, approve } = await setup()
    host.index.put('mcp-official', item('mcp-official', 'com.example/oauth', { title: 'oauth-tool', payload: { name: 'com.example/oauth', version: '1', remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/sse' }] } }))
    host.preview.mockResolvedValue({ previewId: 'p1', oauth: true })
    approve('mcp-official', 'com.example/oauth')
    const result = await search.install('u1', 't1', { source: 'mcp-official', ref: 'com.example/oauth' })
    expect(result).toMatchObject({ installed: false, needsForm: true, installUrl: '/settings/connect/install/mcp-official/com.example/oauth' })
    expect(host.install).not.toHaveBeenCalled()
  })

  it('reports a failed post-install test as not installed', async () => {
    const { host, search, approve } = await setup()
    seedSkill(host.index)
    host.install.mockResolvedValue({ id: 'c1', tools: 0, skills: [], error: { category: 'connect_failed', message: '连不上' } })
    approve('skill-anthropic', 'skills/pptx')
    const result = await search.install('u1', 't1', { source: 'skill-anthropic', ref: 'skills/pptx' })
    expect(result).toMatchObject({ installed: false, id: 'c1', error: { category: 'connect_failed' } })
  })

  it('explains an unsupported entry and an empty bundle', async () => {
    const { host, search, approve } = await setup()
    host.index.put('mcp-official', item('mcp-official', 'com.example/box', { title: 'box', payload: { name: 'com.example/box', packages: [{ registryType: 'oci' }] } }))
    approve('mcp-official', 'com.example/box')
    expect(await search.install('u1', 't1', { source: 'mcp-official', ref: 'com.example/box' })).toMatchObject({ installed: false, reason: 'OCI 镜像暂不支持' })

    host.index.put('plugin-claude', item('plugin-claude', 'anthropics/plugins/empty', { title: 'empty', payload: { repo: 'anthropics/plugins', path: 'empty' } }))
    vi.spyOn(host.index, 'resolve').mockResolvedValueOnce({ kind: 'bundle', items: [], unsupported: [], domains: [], fields: [] })
    approve('plugin-claude', 'anthropics/plugins/empty')
    expect(await search.install('u1', 't1', { source: 'plugin-claude', ref: 'anthropics/plugins/empty' })).toMatchObject({ installed: false, reason: '这个插件没有能装的东西' })
  })
})
