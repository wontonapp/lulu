import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { CATALOG } from '../src/connectors/catalog.js'
import type { TaskRow } from '../src/db.js'
import { parseCidr } from '../src/webhook.js'
import { parseWebhooks, serializeWebhooks, webhookTargets } from '../src/connect/webhooks.js'
import { localize } from '../src/connect/describe.js'

const closers: (() => Promise<void>)[] = []
const servers: Server[] = []

/** Answers with a fixed translation per input row, and counts calls. */
async function fakeModel(): Promise<{ url: string; calls: () => number }> {
  let calls = 0
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      calls += 1
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages?: { content?: string }[] }
      const prompt = body.messages?.at(-1)?.content ?? '[]'
      const rows = JSON.parse(prompt) as { text: string; tools: string[] }[]
      const answer = rows.map((row) => ({
        text: row.text ? `中文说明 ${row.text.slice(0, 20)}` : '',
        tools: row.tools.map((tool) => (tool ? `中文工具 ${tool.slice(0, 20)}` : '')),
      }))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'fake', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } }))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('model did not listen')
  return { url: `http://127.0.0.1:${address.port}/v1`, calls: () => calls }
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string; model: { calls: () => number } }> {
  const model = await fakeModel()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-connect-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      modelBaseUrl: model.url,
      execUrl: 'http://127.0.0.1:1',
      webhookAllowedNets: [parseCidr('127.0.0.0/8')!],
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const raw = login.headers['set-cookie']
  const cookie = ((Array.isArray(raw) ? raw[0] : raw) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { built, cookie, userId: (me.json() as { user: { id: string } }).user.id, model }
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
})

describe('catalog descriptions', () => {
  it('gives every entry a Chinese one-liner and tool lines', () => {
    for (const entry of CATALOG) {
      expect(entry.summary, entry.id).toMatch(/[\u4e00-\u9fff]/)
      expect(entry.summary.length, entry.id).toBeLessThanOrEqual(24)
      expect(entry.description, entry.id).toMatch(/[\u4e00-\u9fff]/)
      expect(entry.sampleTools?.length, entry.id).toBeGreaterThan(0)
      for (const tool of entry.sampleTools ?? []) expect(tool.description).toMatch(/[\u4e00-\u9fff]/)
    }
  })
})

describe('connect detail', () => {
  it('translates tool lines once and marks writes', async () => {
    const { built, cookie, userId, model } = await harness()
    const row = built.connectorStore.create(
      {
        userId,
        kind: 'mcp_remote',
        source: 'url',
        catalogId: null,
        name: 'PPT 助手',
        ref: 'https://mcp.example/x',
        version: '1.2.3',
        contentHash: null,
        domains: ['mcp.example'],
        env: {},
        headers: {},
        tools: [
          { name: 'list_decks', description: 'List slide decks', readOnlyHint: true },
          { name: 'make_deck', description: 'Create a deck', readOnlyHint: false },
        ],
      },
      { values: {} },
      '',
    )
    const first = await built.app.inject({ method: 'GET', url: `/api/connect/installed/${row.id}`, headers: { cookie } })
    expect(first.statusCode).toBe(200)
    const body = first.json() as { tools: { name: string; descriptionZh: string; write: boolean }[]; writes: number }
    expect(body.tools.find((tool) => tool.name === 'list_decks')?.write).toBe(false)
    expect(body.tools.find((tool) => tool.name === 'make_deck')?.write).toBe(true)
    expect(body.tools.every((tool) => tool.descriptionZh.includes('中文工具'))).toBe(true)
    expect(body.writes).toBe(1)
    const calls = model.calls()
    const again = await built.app.inject({ method: 'GET', url: `/api/connect/installed/${row.id}`, headers: { cookie } })
    expect((again.json() as { tools: { descriptionZh: string }[] }).tools[0]?.descriptionZh).toContain('中文工具')
    expect(model.calls()).toBe(calls)
  })

  it('reads a skill body from SKILL.md for the detail page', async () => {
    const { built, cookie, userId } = await harness()
    const dir = path.join(built.config.storageRoot, 'users', userId, 'home', '.skills', 'pptx')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'SKILL.md'), '---\nname: pptx\ndescription: Build a slide deck\n---\n\nStart from an outline and keep the deck short.\n')
    const row = built.connectorStore.create(
      {
        userId,
        kind: 'skill',
        source: 'skill_git',
        catalogId: null,
        name: '做 PPT',
        ref: 'https://github.com/acme/pptx',
        version: null,
        contentHash: null,
        domains: [],
        env: {},
        headers: {},
        tools: [{ name: 'pptx', description: 'Build a slide deck', dir: '/home/.skills/pptx', base: '/home/.skills' }],
      },
      { values: {} },
      '',
    )
    const response = await built.app.inject({ method: 'GET', url: `/api/connect/installed/${row.id}`, headers: { cookie } })
    const body = response.json() as { description: { original: string }; body: string }
    expect(body.description.original).toBe('Build a slide deck')
    expect(body.body).toContain('Start from an outline')
  })

  it('reads the license stored on a connector that has no catalog entry', async () => {
    const { built, cookie, userId } = await harness()
    const row = built.connectorStore.create(
      {
        userId,
        kind: 'skill',
        source: 'skill_git',
        catalogId: null,
        name: '自造技能',
        ref: 'https://github.com/acme/made-up-skill',
        version: null,
        contentHash: null,
        license: '非商业许可',
        domains: [],
        env: {},
        headers: {},
        tools: [{ name: 'made-up', description: 'A made-up skill', dir: '/home/.skills/made-up', base: '/home/.skills' }],
      },
      { values: {} },
      '',
    )
    const response = await built.app.inject({ method: 'GET', url: `/api/connect/installed/${row.id}`, headers: { cookie } })
    expect((response.json() as { license: string }).license).toBe('非商业许可')
  })

  it('shows the official wording and the translation on a market entry', async () => {
    const { built, cookie } = await harness()
    built.connectors.index.put('mcp-official', {
      source: 'mcp-official',
      ref: 'acme/ppt',
      title: 'pptx-helper',
      subtitle: 'acme',
      description: 'Make slide decks from a prompt.',
      publisher: 'acme',
      verified: true,
      license: 'MIT',
      repoUrl: 'https://github.com/acme/ppt',
      docsUrl: '',
      iconUrl: '',
      version: '1.0.0',
      payload: {},
    })
    const response = await built.app.inject({ method: 'GET', url: '/api/connect/market/mcp-official/acme/ppt', headers: { cookie } })
    expect(response.statusCode).toBe(200)
    const body = response.json() as { status: string; description: { original: string; zh: string; translated: boolean }; sourceUrl: string }
    expect(body.status).toBe('available')
    expect(body.description.original).toBe('Make slide decks from a prompt.')
    expect(body.description.zh).toContain('中文说明')
    expect(body.description.translated).toBe(true)
    expect(body.sourceUrl).toBe('https://github.com/acme/ppt')
  })
})

describe('webhooks', () => {
  async function server(): Promise<{ url: string; hits: unknown[]; first: Promise<void> }> {
    const first = Promise.withResolvers<void>()
    const state: { url: string; hits: unknown[]; first: Promise<void> } = { url: '', hits: [], first: first.promise }
    const http = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        state.hits.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        first.resolve()
        response.writeHead(200).end()
      })
    })
    servers.push(http)
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    const address = http.address()
    if (address === null || typeof address === 'string') throw new Error('webhook did not listen')
    state.url = `http://127.0.0.1:${address.port}/hook`
    return state
  }

  it('reads a legacy single URL and JSON maps', () => {
    expect(parseWebhooks('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1')).toEqual({ wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=1' })
    expect(parseWebhooks(JSON.stringify({ feishu: 'https://open.feishu.cn/x', wecom: 'https://qyapi.weixin.qq.com/y' }))).toEqual({ feishu: 'https://open.feishu.cn/x', wecom: 'https://qyapi.weixin.qq.com/y' })
    expect(webhookTargets(JSON.stringify({ feishu: 'https://a', wecom: 'https://a' }))).toHaveLength(1)
    expect(serializeWebhooks({})).toBeNull()
  })

  it('keeps one channel per platform', async () => {
    const { built, cookie } = await harness()
    const feishu = await server()
    const wecom = await server()
    const save = (platform: string, url: string) =>
      built.app.inject({ method: 'PUT', url: '/api/connect/webhook', headers: { cookie }, payload: { platform, url } })
    expect((await save('feishu', feishu.url)).statusCode).toBe(200)
    expect((await save('wecom', wecom.url)).statusCode).toBe(200)
    const home = await built.app.inject({ method: 'GET', url: '/api/connect/', headers: { cookie } })
    expect((home.json() as { webhooks: Record<string, string> }).webhooks).toEqual({ feishu: feishu.url, wecom: wecom.url })
  })

  it('sends both payload shapes through the notifier', async () => {
    const feishu = await server()
    const wecom = await server()
    const { built, userId } = await harness()
    built.db.setNotifyWebhook(userId, JSON.stringify({ feishu: feishu.url, wecom: wecom.url }))
    built.notifier.notifyTask({ id: 't1', user_id: userId, title: '好了', prompt: 'x', status: 'done', kind: 'main', agent_check: 0 } as TaskRow, 'done')
    await Promise.all([feishu.first, wecom.first])
    expect(wecom.hits.at(0)).toMatchObject({ msgtype: 'text' })
    expect(feishu.hits.at(0)).toMatchObject({ msg_type: 'text' })
  })
})

describe('describe cache', () => {
  it('stores the translation once per subject', async () => {
    const { built, userId, model } = await harness()
    const result = await localize({ config: built.config, models: built.models }, userId, 'market:x:y', { original: 'Write a file.', tools: [] })
    expect(result.description.zh).toContain('中文说明')
    await localize({ config: built.config, models: built.models }, userId, 'market:x:y', { original: 'Write a file.', tools: [] })
    expect(model.calls()).toBe(1)
  })
})
