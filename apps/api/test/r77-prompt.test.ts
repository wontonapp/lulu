import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'
import type { ModelMessage, UserContent } from 'ai'

import { runTurn, SYSTEM, type TurnHooks } from '../src/agent.js'
import { ContextBudget } from '../src/context.js'
import { Db } from '../src/db.js'
import { EventLog } from '../src/eventlog.js'
import {
  CACHE_MARK,
  lastWithField,
  disableMarks,
  explicitMarks,
  markCaches,
  parseDynamic,
  renderDynamic,
  stripMarks,
  withDynamic,
} from '../src/prompt.js'
import { pagePromptRows } from '../src/tasks.js'
import { degradeCut } from '../src/images.js'
import { readsMemory } from '../src/memory-read.js'
import { preferencePrompt, snapshotMemories } from '../src/profile.js'
import { UsageLedger } from '../src/usage.js'
import { chatProvider, explicitCacheModel, type ChatTarget } from '../src/magpie.js'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function build() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-r77-'))
  dirs.push(dir)
  const db = new Db(path.join(dir, 'test.db'))
  const log = new EventLog(path.join(dir, 'events'))
  const usage = new UsageLedger(db)
  const config = { modelBaseUrl: 'http://127.0.0.1:9/v1', modelApiKey: 'x', modelName: 'm', modelContextWindow: 32_768, modelMaxOutputTokens: 4_096 } as never
  const context = new ContextBudget({ db, log, usage, config })
  db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
  return { db, context, usage }
}

function msg(db: Db, id: string, role: 'user' | 'assistant', text: string, seq: number, dynamic = '{}'): void {
  db.addMessage({ id, taskId: 't', role, text, seq, dynamic })
}

describe('dynamic block', () => {
  it('renders memory before time and skills last', () => {
    const text = renderDynamic({
      now: '现在是 2026-12-07 07:00',
      pages: [{ id: 'p1', title: '数独', version: 2, draft: false }],
      sideDir: [{ id: 's1', title: '周报', progress: '在做' }],
      heartbeat: ['- 定时任务到点'],
      memory: { resident: [{ id: 'm1', text: '每周四交周报' }], related: [{ id: 'm2', text: '常买浅烘' }] },
      skills: [{ id: 'pptx', line: '做 PPT 用' }],
    })
    expect(text.indexOf('## 记得的事')).toBeLessThan(text.indexOf('现在是'))
    expect(text).toContain('- p1：数独（第 2 版）')
    expect(text.indexOf('现在是')).toBeLessThan(text.indexOf('## 本任务已有网页'))
    expect(text.indexOf('## 本任务已有网页')).toBeLessThan(text.indexOf('## 临时会话目录'))
    expect(text.indexOf('现在是')).toBeLessThan(text.indexOf('## 临时会话目录'))
    expect(text.indexOf('## 临时会话目录')).toBeLessThan(text.indexOf('## 本轮技能'))
  })

  it('lists the newest ten live pages for a main task', async () => {
    const { db } = await build()
    db.createTask({ id: 'main', userId: 'u', kind: 'main', title: '主对话', prompt: '', status: 'running' })
    for (let i = 0; i < 11; i++) {
      const id = `p${String(i).padStart(2, '0')}`
      db.insertPage({ id, owner_id: 'u', task_id: 'main', title: id, current_version: 1, created_at: i, updated_at: 100 + i, deleted_at: null })
      db.insertPageVersion({ page_id: id, version: 1, created_at: i, bytes: 1, manifest_json: null, round_id: null, kind: 'manual', status: 'final', content_hash: 'h', attempts: 0, restored_from: null })
    }
    const pages = pagePromptRows(db, 'main')
    expect(pages).toHaveLength(10)
    expect(pages[0]?.id).toBe('p10')
    expect(pages.at(-1)?.id).toBe('p01')
    expect(renderDynamic({ pages })).toContain('- p10：p10（第 1 版）')
  })

  it('prepends the block to the same message, never a second one', () => {
    const body = withDynamic('正文', { now: '现在' })
    expect(typeof body).toBe('string')
    expect(body).toMatch(/^现在\n\n正文$/)
    const parts = withDynamic([{ type: 'text', text: '看附件' }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: new Uint8Array([1]) } }] as UserContent, { now: '现在' })
    expect(Array.isArray(parts)).toBe(true)
    expect((parts as { text?: string }[])[0]?.text).toContain('现在')
  })

  it('keeps skill candidates in the stored block, history included', () => {
    const block = { now: '现在', skills: [{ id: 'pptx', line: '做 PPT' }] }
    expect(withDynamic('历史', block)).toContain('本轮技能')
    expect(withDynamic('当前', block)).toContain('本轮技能')
  })

  it('finds the last block that actually carries a field', () => {
    const rows = [
      { id: 'a', seq: 1, dynamic: JSON.stringify({ now: '一', sideDir: [{ id: 's', title: 't', progress: 'p' }] }) },
      { id: 'b', seq: 2, dynamic: JSON.stringify({ now: '二' }) },
      { id: 'c', seq: 3, dynamic: JSON.stringify({ now: '三' }) },
    ]
    expect(lastWithField(rows, 'c', 0, (block) => block.sideDir !== undefined)?.sideDir?.[0]?.id).toBe('s')
    expect(lastWithField(rows, 'c', 2, (block) => block.sideDir !== undefined)).toBeNull()
  })

  it('keeps historical copies when memory changes', async () => {
    const { db, context } = await build()
    db.addMemory({ id: 'm1', userId: 'u', text: '旧事实' })
    msg(db, 'm1', 'user', '第一句', 1, JSON.stringify({ now: '一点', memory: { resident: [{ id: 'm1', text: '旧事实' }] } }))
    msg(db, 'a1', 'assistant', '好', 2)
    db.addMemory({ id: 'm2', userId: 'u', text: '新事实' })
    msg(db, 'm2', 'user', '第二句', 3, JSON.stringify({ now: '两点', memory: { resident: [{ id: 'm1', text: '旧事实' }, { id: 'm2', text: '新事实' }] } }))
    const history = await context.history({ task: { id: 't', user_id: 'u' }, rows: db.messages('t'), model: null, imagesDegradedTo: 0, render: async (row) => row.text })
    const first = history[0] as { content: string }
    expect(first.content).toContain('旧事实')
    expect(first.content).not.toContain('新事实')
    expect((history[2] as { content: string }).content).toContain('新事实')
  })
})

describe('stable layers', () => {
  it('keeps memories out of the stable preference block', () => {
    const text = preferencePrompt({ pref_name: '老板', pref_occupation: '设计', pref_reply: '短' })
    expect(text).toContain('称呼用户')
    expect(text).not.toContain('记忆')
  })

  it('snapshots the newest memories oldest-first', () => {
    const rows = [
      { id: 'c', text: 'c', created_at: 3 },
      { id: 'b', text: 'b', created_at: 2 },
      { id: 'a', text: 'a', created_at: 1 },
    ] as never
    expect(snapshotMemories(rows).map((row) => row.id)).toEqual(['a', 'b', 'c'])
  })

  it('shows old images as descriptions and keeps uncovered ones inline', async () => {
    const { db, context } = await build()
    msg(db, 'm1', 'user', '图一', 1)
    db.raw.prepare("UPDATE messages SET attachments = '[\"a.png\"]' WHERE id = 'm1'").run()
    db.setImageDescription('m1', 'a.png', '一只猫')
    msg(db, 'm2', 'user', '图二', 2)
    db.raw.prepare("UPDATE messages SET attachments = '[\"b.png\"]' WHERE id = 'm2'").run()
    db.setTaskImagesDegradedTo('t', 1)
    const history = await context.history({
      task: { id: 't', user_id: 'u' }, rows: db.messages('t'), model: null, imagesDegradedTo: 1,
      render: async (row) => (row.attachments === '[]' ? row.text : [{ type: 'text', text: row.text }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: new Uint8Array([1]) } }] as UserContent),
    })
    expect((history[0] as { content: string }).content).toContain('[旧图片 a.png：一只猫]')
    expect(Array.isArray((history[1] as { content: unknown }).content)).toBe(true)
  })

  it('renders a placeholder when the description is missing', async () => {
    const { db, context } = await build()
    msg(db, 'm1', 'user', '图', 1)
    db.raw.prepare("UPDATE messages SET attachments = '[\"a.png\"]' WHERE id = 'm1'").run()
    const history = await context.history({ task: { id: 't', user_id: 'u' }, rows: db.messages('t'), model: null, imagesDegradedTo: 1, render: async (row) => row.text })
    expect((history[0] as { content: string }).content).toContain('[旧图片 a.png]')
  })
})

describe('summary validity', () => {
  it('keeps a summary when the data version moves', async () => {
    const { db, context } = await build()
    msg(db, 'm1', 'user', '一', 1)
    msg(db, 'm2', 'user', '二', 2)
    db.saveSummary({ id: 's', taskId: 't', userId: 'u', text: '摘要', from: 1, to: 1, dataVersion: 0 })
    db.bumpDataVersion('u')
    const history = await context.history({ task: { id: 't', user_id: 'u' }, rows: db.messages('t'), model: null, imagesDegradedTo: 0, render: async (row) => row.text })
    expect((history[0] as { content: string }).content).toContain('二')
    expect(db.activeSummary('t')?.text).toBe('摘要')
  })

  it('strips a deleted memory from stored blocks', async () => {
    const { db } = await build()
    db.addMemory({ id: 'm1', userId: 'u', text: '旧事实' })
    msg(db, 'm1', 'user', '第一句', 1, JSON.stringify({ now: '一点', memory: { residentHash: 'h', resident: [{ id: 'm1', text: '旧事实' }] } }))
    db.stripDynamicMemory('u', ['m1'])
    expect(db.message('m1')?.dynamic).not.toContain('旧事实')
  })
})

describe('usage shards', () => {
  it('sums first and follow exactly once', async () => {
    const { db } = await build()
    const usage = new UsageLedger(db)
    usage.record({ userId: 'u', purpose: 'chat', source: 'platform', inputTokens: 100, cachedInputTokens: 60, outputTokens: 10, taskId: 't', usagePhase: 'first' })
    usage.record({ userId: 'u', purpose: 'chat', source: 'platform', inputTokens: 50, cachedInputTokens: 30, outputTokens: 5, taskId: 't', usagePhase: 'follow' })
    expect(usage.sumAll('u', 0, Date.now() + 1_000)).toEqual({ input: 150, cachedInput: 90, output: 15 })
    expect(db.cacheStats(0)).toEqual([
      { phase: 'first', input: 100, cached: 60 },
      { phase: 'follow', input: 50, cached: 30 },
    ])
    const single = await build()
    single.usage.record({ userId: 'u', purpose: 'chat', source: 'platform', inputTokens: 40, cachedInputTokens: 0, outputTokens: 2, taskId: 't', usagePhase: 'first' })
    expect(single.usage.sumAll('u', 0, Date.now() + 1_000).input).toBe(40)
  })
})

describe('L1 stability', () => {
  it('keeps time out of the platform system', () => {
    expect(SYSTEM).not.toMatch(/现在是 \d{4}-\d{2}-\d{2}/)
  })

  it('orders connectors and their tools the same for two users', async () => {
    const { db } = await build()
    const { ConnectorStore } = await import('../src/connectors/store.js')
    const { ConnectorCrypto } = await import('../src/connectors/crypto.js')
    const store = new ConnectorStore(db.raw, new ConnectorCrypto(Buffer.alloc(32)))
    for (const id of ['a', 'b']) {
      db.createUser({ id, username: id, displayName: id, passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
      for (const [index, name] of (id === 'a' ? ['z', 'm'] : ['m', 'z']).entries()) {
        const row = { id: `${id}-${name}`, name, created_at: 1 }
        const tools = JSON.stringify([{ name: 'zeta', description: 'z', inputSchema: { required: ['b', 'a'], properties: { z: {}, a: {} } } }, { name: 'alpha', description: 'a', inputSchema: { required: ['a', 'b'], properties: { b: {}, a: {} } } }])
      db.raw.prepare("INSERT INTO connectors (id, user_id, kind, source, name, catalog_id, ref, tools_json, tools_hash, status, created_at, updated_at) VALUES (?, ?, 'mcp_remote', 'catalog', ?, 'x', 'x', ?, 'h', 'active', ?, ?)").run(row.id, id, row.name, tools, row.created_at, row.created_at)
      }
    }
    const { exposeConnectorTools } = await import('../src/connectors/expose.js')
    const shape = (userId: string): string[] => store.forUser(userId).map((row) => row.name)
    expect(shape('a')).toEqual(['m', 'z'])
    expect(shape('b')).toEqual(['m', 'z'])
    for (const userId of ['a', 'b']) {
      const tools = exposeConnectorTools(store, userId)
      const names = tools.map((tool) => tool.name.replace(/^connector_[0-9a-f]{8}_/, '').replace(/_[0-9a-f]{10}$/, ''))
      expect(names).toEqual(['alpha', 'zeta', 'alpha', 'zeta'])
      expect((tools[0]?.inputSchema as { required?: string[] }).required).toEqual(['a', 'b'])
    }
  })

  it('excludes the per-user builtin connector from the tool list', async () => {
    const { db } = await build()
    const { ConnectorStore } = await import('../src/connectors/store.js')
    const { ConnectorCrypto } = await import('../src/connectors/crypto.js')
    const store = new ConnectorStore(db.raw, new ConnectorCrypto(Buffer.alloc(32)))
    for (const id of ['a', 'b']) {
      db.createUser({ id, username: id, displayName: id, passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
      store.ensureBuiltin(id)
    }
    expect(store.forUser('a')).toHaveLength(0)
    expect(store.forUser('b')).toHaveLength(0)
  })
})

describe('memory eligibility', () => {
  const base = { kind: 'side', projectId: null, claimId: null, role: null, visitor: false, ownerTurn: true, memoryEnabled: true }
  it('stops visitors, other people and shared contexts', () => {
    expect(readsMemory(base)).toBe(true)
    expect(readsMemory({ ...base, visitor: true })).toBe(false)
    expect(readsMemory({ ...base, ownerTurn: false })).toBe(false)
    expect(readsMemory({ ...base, kind: 'cobuild' })).toBe(false)
    expect(readsMemory({ ...base, kind: 'group' })).toBe(false)
    expect(readsMemory({ ...base, kind: 'friend' })).toBe(false)
    expect(readsMemory({ ...base, projectId: 'p' })).toBe(false)
    expect(readsMemory({ ...base, claimId: 'c' })).toBe(false)
    expect(readsMemory({ ...base, role: 'open' })).toBe(false)
    expect(readsMemory({ ...base, memoryEnabled: false })).toBe(false)
  })
})

describe('image cut', () => {
  const row = (seq: number, count: number, round = `r${seq}`) => ({ id: `m${seq}`, seq, round_id: round, role: 'user', attachments: JSON.stringify(Array.from({ length: count }, (_, i) => `a${seq}-${i}.png`)) })
  it('ignores non-pictures and assistant rows', () => {
    const base = { id: 'm1', seq: 1, round_id: 'r1', role: 'user', attachments: JSON.stringify(['a.txt', 'b.xlsx', 'c.png']) }
    expect(degradeCut([base], 0)).toBe(0)
    const asAssistant = { ...base, id: 'm2', role: 'assistant' }
    expect(degradeCut([asAssistant], 0)).toBe(0)
  })

  it('keeps at most eight newest pictures and cuts on a round boundary', () => {
    expect(degradeCut([row(1, 3), row(3, 3), row(5, 3), row(7, 3)], 0)).toBe(3)
    expect(degradeCut([row(1, 6), row(3, 6)], 0)).toBe(1)
    expect(degradeCut(Array.from({ length: 30 }, (_, i) => row(i * 2 + 1, 1)), 0)).toBe(43)
    expect(degradeCut([row(1, 9)], 0)).toBe(0)
  })
})

describe('toolbox steps', () => {
  it('returns no table while nothing new was loaded', async () => {
    const { buildConnectorToolbox } = await import('../src/connectors/agent-tools.js')
    const connector = (id: string) => ({ id, name: id, tools: [{ name: 'one', description: 'd' }] })
    const store = { forUser: () => [connector('c1'), connector('c2')], secret: () => ({ values: {} }) } as never
    const service = { callTool: async () => 'ok', oauth: { getOwned: () => undefined } } as never
    const { exposeConnectorTools } = await import('../src/connectors/expose.js')
    expect(exposeConnectorTools(store, 'u')).toHaveLength(2)
    const box = buildConnectorToolbox(service, store, { taskId: 't', userId: 'u', emit: async () => undefined, signal: new AbortController().signal })
    expect(box.toolsForStep()).toBeUndefined()
    expect(Object.keys(box.tools)).toHaveLength(3)
    const dir = box.tools[Object.keys(box.tools).find((key) => key.startsWith('connector_dir_'))!] as { execute: (args: unknown, options: unknown) => Promise<unknown> }
    await dir.execute({}, { toolCallId: 'x', messages: [] })
    expect(box.toolsForStep()).toBeDefined()
    // R80's agent rebuilds the table on every later step once a load happened.
    expect(box.toolsForStep()).toBeDefined()
  })
})

describe('loaded connectors', () => {
  it('persists and reads back the loaded ids', async () => {
    const { db } = await build()
    db.setTaskLoadedConnectors('t', ['c1', 'c2'])
    expect(JSON.parse(db.task('t')!.loaded_connectors)).toEqual(['c1', 'c2'])
  })
})

describe('usage shards through a turn', () => {
  it('writes one follow row when the first step reports nothing', async () => {
    let calls = 0
    const server = http.createServer((request, response) => {
      request.resume()
      request.on('end', () => {
        calls += 1
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        if (calls === 1) {
          response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'noop', arguments: '{}' } }] }, finish_reason: null }] })}\n\n`)
          response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`)
        } else {
          response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '好' }, finish_reason: null }] })}\n\n`)
          response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
          response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, prompt_tokens_details: { cached_tokens: 0 } } })}\n\n`)
        }
        response.end('data: [DONE]\n\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const { tool } = await import('ai')
    const { jsonSchema } = await import('ai')
    const model: ChatTarget = {
      source: 'own', model: 'claude-x', contextWindow: 4_096, maxOutput: 100, cacheControl: 'none',
      languageModel: chatProvider({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', name: 't' }).chatModel('claude-x'),
    }
    const phases: string[] = []
    const seen: number[] = []
    const hooks: TurnHooks = {
      assistantStart: async () => 'a1', assistantToken: async () => undefined, assistantEnd: async () => undefined,
      reasoningToken: async () => undefined, reasoningEnd: async () => undefined, takePending: async () => [],
      isWaiting: () => false, setWaiting: () => undefined, isFinished: () => false, setFinished: () => undefined,
      signal: new AbortController().signal,
    }
    const result = await runTurn({
      deps: { config: { modelReasoning: false, modelMaxSteps: 4, modelMaxOutputTokens: 100, modelTimeoutMs: 5_000 } as never },
      taskId: 't', history: [], prompt: '做', model, hooks,
      tools: { noop: tool({ description: 'x', inputSchema: jsonSchema({ type: 'object', properties: {} }), execute: async () => 'ok' }) },
      onUsage: (phase, usage) => { phases.push(phase); seen.push(usage.inputTokens) },
    })
    server.close()
    expect(result.usageReported).toBe(true)
    expect(phases).toEqual(['follow'])
    expect(seen).toEqual([10])
  })
})

describe('cache mark refusal', () => {
  it('retries once without marks on a 400 and remembers the provider', async () => {
    let calls = 0
    let second = ''
    const server = http.createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => { body += chunk })
      request.on('end', () => {
        calls += 1
        if (calls === 1) {
          response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'cache_control ttl unsupported' } }))
          return
        }
        second = body
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '好' }, finish_reason: null }] })}\n\n`)
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
        response.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`)
        response.end('data: [DONE]\n\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const model: ChatTarget = {
      source: 'own', model: `claude-retry-${Date.now()}`, contextWindow: 4_096, maxOutput: 100, cacheControl: 'explicit',
      languageModel: chatProvider({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', name: 'own' }).chatModel('claude-x'),
    }
    const hooks: TurnHooks = {
      assistantStart: async () => 'a', assistantToken: async () => undefined, assistantEnd: async () => undefined,
      reasoningToken: async () => undefined, reasoningEnd: async () => undefined, takePending: async () => [],
      isWaiting: () => false, setWaiting: () => undefined, isFinished: () => false, setFinished: () => undefined,
      signal: new AbortController().signal,
    }
    const prompt = [{ type: 'text' as const, text: '问题', providerOptions: { openaiCompatible: CACHE_MARK } }]
    await runTurn({
      deps: { config: { modelReasoning: false, modelMaxSteps: 2, modelMaxOutputTokens: 100, modelTimeoutMs: 5_000 } as never },
      taskId: 't', history: [], prompt, model, hooks, tools: {},
    })
    server.close()
    expect(calls).toBe(2)
    expect(second).not.toContain('cache_control')
    expect(explicitMarks(model)).toBe(false)
  })
})

describe('cache capability', () => {
  it('reads the Magpie provider preset, not the address', () => {
    expect(explicitCacheModel('u1-anthropic/claude-sonnet-4-5')).toBe(true)
    expect(explicitCacheModel('u1-openrouter/openai/gpt-5')).toBe(true)
    expect(explicitCacheModel('u1-claude/claude-opus')).toBe(true)
    expect(explicitCacheModel('u1-custom/anthropic/claude-x')).toBe(true)
    expect(explicitCacheModel('group/main')).toBe(false)
    expect(explicitCacheModel('platform/deepseek-v4')).toBe(false)
  })
})

describe('cache marks', () => {
  const target = (model: string): ChatTarget => ({ source: 'own', model, contextWindow: 1000, maxOutput: 100, cacheControl: 'explicit' } as ChatTarget)

  it('marks at most four parts and strips them for the retry', () => {
    const background: UserContent = [{ type: 'text', text: '背景' }, { type: 'text', text: '用户层' }]
    const summary: UserContent = [{ type: 'text', text: '摘要' }]
    const prompt: UserContent = [{ type: 'text', text: '问题' }]
    markCaches(background, summary, prompt)
    const marked = [...background, ...summary, ...prompt].filter((part) => (part as { providerOptions?: { openaiCompatible?: typeof CACHE_MARK } }).providerOptions?.openaiCompatible)
    expect(marked).toHaveLength(4)
    const stripped = stripMarks([{ role: 'user', content: background }]) as ModelMessage[]
    expect(JSON.stringify(stripped)).not.toContain('cache_control')
  })

  it('remembers a refused provider', () => {
    const model = target('claude-x')
    expect(explicitMarks(model)).toBe(true)
    disableMarks(model)
    expect(explicitMarks(model)).toBe(false)
  })
})
