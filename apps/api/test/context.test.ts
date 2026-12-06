import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { ContextBudget, ContextOverflow, type Summarizer } from '../src/context.js'
import { Db } from '../src/db.js'
import { EventLog } from '../src/eventlog.js'
import { UsageLedger } from '../src/usage.js'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function build(summarizer?: Summarizer) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-context-'))
  dirs.push(dir)
  const db = new Db(path.join(dir, 'test.db'))
  const log = new EventLog(path.join(dir, 'events'))
  const usage = new UsageLedger(db)
  const config = { modelBaseUrl: 'http://127.0.0.1:9/v1', modelApiKey: 'x', modelName: 'm', modelContextWindow: 32_768, modelMaxOutputTokens: 4_096 } as never
  const context = new ContextBudget({ db, log, usage, config, ...(summarizer ? { summarizer } : {}) })
  return { dir, db, log, usage, context }
}

function sections(text: string): string {
  return ['1. 用户明确说过的约定和边界', '2. 话题和进展', '3. 文件、网页、旁聊的线索', '4. 称呼和说话方式', '5. 已推翻的旧结论', '6. 试过但失败的做法'].map((line) => `${line}\n${text}`).join('\n')
}

describe('context budget', () => {
  it('compresses 200 rounds three times and keeps the oldest and newest agreements', async () => {
    let convention = ''
    const summarizer: Summarizer = async ({ prompt }) => {
      if (prompt.includes('新约定：蓝')) convention = '新约定：蓝'
      else if (convention === '') convention = '最早约定：苹果'
      return { text: sections(convention), inputTokens: 100, outputTokens: 20 }
    }
    const { db, context } = await build(summarizer)
    db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
    let seq = 1
    for (let index = 0; index < 200; index += 1) {
      const round = `r${index}`
      db.createRound(round, 't')
      db.addMessage({ id: `m${index}`, taskId: 't', role: 'user', text: index === 0 ? '最早约定：苹果' : index === 199 ? '新约定：蓝' : `第 ${index} 轮 ${'内容'.repeat(50)}`, roundId: round, seq: seq++ })
      db.addMessage({ id: `a${index}`, taskId: 't', role: 'assistant', text: '收到，照做。', roundId: round, seq: seq++ })
    }
    let previous = ''
    for (let pass = 0; pass < 3; pass += 1) {
      const rows = context.roller(db.messages('t').slice(0, -2))
      expect(rows.length).toBeGreaterThan(0)
      const packed = await context.compress({ task: { id: 't', user_id: 'u' }, rows, previous, model: null, signal: new AbortController().signal })
      db.saveSummary({ id: `s${pass}`, taskId: 't', userId: 'u', text: packed.text, from: packed.from, to: packed.to, dataVersion: 0 })
      previous = packed.text
    }
    const summary = db.activeSummary('t')!
    expect(summary.text).toContain('最早约定：苹果')
    if (previous.includes('新约定')) expect(previous).toContain('新约定：蓝')
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM model_usage WHERE purpose = ?').get('compact')).toEqual({ n: 3 })
  })

  it('uses each window for thresholds and the hard cap', async () => {
    const { db, context, usage } = await build()
    db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    for (const window of [32_768, 131_072, 1_048_576]) {
      const limits = { window, output: 4_096 }
      expect(context.threshold(limits)).toBe(Math.min(Math.floor(window * 0.7), 100_000))
      expect(context.target(limits)).toBe(Math.min(Math.floor(window * 0.5), 60_000))
      expect(context.hard(limits)).toBe(window - 4_096 - 1_024)
    }
    usage.record({ userId: 'u', purpose: 'chat', source: 'platform', inputTokens: 10, outputTokens: 2 })
    expect(usage.sum('u', 'self', 0, Date.now() + 1_000).input).toBe(10)
  })

  it('keeps tool pairs and folds a batch of old results to retrievable files', async () => {
    const { dir, context } = await build()
    const big = 'x'.repeat(8_000)
    const messages = Array.from({ length: 20 }, (_, index) => ([
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: `c${index}`, toolName: 'file.read', input: {} }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: `c${index}`, toolName: 'file.read', output: { type: 'text' as const, value: big } }] },
    ])).flat()
    const input = { role: 'user' as const, content: '继续' }
    const next = await context.shrinkSteps(messages as never, dir, null, [input], new AbortController().signal, { window: 16_000, output: 4_096 })
    const tools = next.filter((row) => row.role === 'tool')
    const calls = next.filter((row) => row.role === 'assistant')
    expect(tools.length).toBe(calls.length)
    const folded = next.some((row) => JSON.stringify(row.content).includes('.work/context/'))
    expect(folded).toBe(true)
    const names = await readdir(path.join(dir, '.work/context'))
    expect((await readFile(path.join(dir, '.work/context', names[0]!), 'utf8')).length).toBeGreaterThan(4_000)
  })

  it('leaves a short tool history unfolded so the prompt cache stays valid', async () => {
    const { dir, context } = await build()
    const messages = Array.from({ length: 6 }, (_, index) => ([
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: `c${index}`, toolName: 'file.read', input: {} }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: `c${index}`, toolName: 'file.read', output: { type: 'text' as const, value: 'z'.repeat(500) } }] },
    ])).flat()
    const next = await context.shrinkSteps(messages as never, dir, null, [], new AbortController().signal, { window: 64_000, output: 4_096 })
    expect(JSON.stringify(next)).not.toContain('.work/context/')
  })

  it('fails without replacing the summary when validation keeps failing', async () => {
    const summarizer: Summarizer = async () => ({ text: '太短', inputTokens: 1, outputTokens: 1 })
    const { db, context } = await build(summarizer)
    db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
    const row = db.addMessage({ id: 'm', taskId: 't', role: 'user', text: '原话'.repeat(100), seq: 1 })
    db.saveSummary({ id: 'old', taskId: 't', userId: 'u', text: sections('旧摘要'), from: 0, to: 0, dataVersion: 0 })
    await expect(context.compress({ task: { id: 't', user_id: 'u' }, rows: [row], previous: '旧', model: null, signal: new AbortController().signal })).rejects.toBeInstanceOf(ContextOverflow)
    expect(db.activeSummary('t')?.text).toContain('旧摘要')
    expect(db.messages('t')).toHaveLength(1)
  })

  it('keeps the live prompt once, at the end, and keeps an interjection', async () => {
    const { dir, context } = await build()
    const big = 'x'.repeat(3_000)
    const messages = Array.from({ length: 12 }, (_, index) => ([
      { role: 'user' as const, content: `${index}：${big}` },
      { role: 'assistant' as const, content: '收到' },
    ])).flat()
    messages.push({ role: 'user' as const, content: '当前这问' })
    const pending = [{ role: 'user' as const, content: '中途插一句' }]
    const next = await context.shrinkSteps(messages as never, dir, null, pending, new AbortController().signal, { window: 16_000, output: 4_096 })
    const live = next.findIndex((row) => row.content === '当前这问')
    expect(live).toBeGreaterThan(0)
    expect(next.filter((row) => row.content === '当前这问')).toHaveLength(1)
    expect(next[live + 1]?.content).toContain('进度检查点')
    expect(next.at(-1)).toEqual({ role: 'user', content: '中途插一句' })
    expect(context.estimateMessages(next as never, null)).toBeLessThanOrEqual(context.hard({ window: 16_000, output: 4_096 }))
  })

  it('cuts more than once when one cut is still too big', async () => {
    const { dir, context } = await build()
    const big = 'y'.repeat(6_000)
    const messages = Array.from({ length: 20 }, (_, index) => ([
      { role: 'user' as const, content: `第 ${index} 段：${big}` },
      { role: 'assistant' as const, content: '好' },
    ])).flat()
    messages.push({ role: 'user' as const, content: '收尾' })
    const limits = { window: 16_000, output: 4_096 }
    const next = await context.shrinkSteps(messages as never, dir, null, [], new AbortController().signal, limits)
    expect(next.length).toBeLessThan(messages.length)
    expect(next[0]?.role).toBe('user')
    expect(next.some((row) => row.content === '收尾')).toBe(true)
    expect(context.estimateMessages(next as never, null)).toBeLessThanOrEqual(context.hard(limits))
  })

  it('accepts a summary longer than only the new transcript', async () => {
    const summarizer: Summarizer = async () => ({ text: sections('a'.repeat(120)), inputTokens: 1, outputTokens: 1 })
    const { db, context } = await build(summarizer)
    db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
    const row = db.addMessage({ id: 'm', taskId: 't', role: 'user', text: '旧'.repeat(80), seq: 1 })
    const packed = await context.compress({ task: { id: 't', user_id: 'u' }, rows: [row], previous: 'x'.repeat(5_000), model: null, signal: new AbortController().signal })
    expect(packed.text.length).toBeGreaterThan(transcriptLength(row.text))
    expect(packed.text.length).toBeLessThan(5_000 + row.text.length)
  })

  it('refuses a prompt that cannot fit the hard cap at a small window but allows a big one', async () => {
    const { context } = await build()
    const huge = [{ content: '字'.repeat(400_000) }]
    expect(() => context.guard(huge, null, { window: 32_768, output: 4_096 }, 0, 0)).toThrow(ContextOverflow)
    expect(() => context.guard(huge, null, { window: 1_048_576, output: 8_192 }, 0, 0)).not.toThrow()
  })

  it('keeps a stable prefix as later rounds arrive', async () => {
    const { db, context } = await build()
    db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
    for (let i = 0; i < 4; i += 1) {
      db.createRound(`r${i}`, 't')
      db.addMessage({ id: `m${i}`, taskId: 't', role: 'user', text: `第${i}句`, roundId: `r${i}`, seq: i * 2 + 1 })
      db.addMessage({ id: `a${i}`, taskId: 't', role: 'assistant', text: `答${i}`, roundId: `r${i}`, seq: i * 2 + 2 })
    }
    const first = await context.history({ task: { id: 't', user_id: 'u' }, rows: db.messages('t'), model: null, dataVersion: db.dataVersion('u'), render: async (row) => row.text })
    const jump = JSON.stringify(first.slice(0, 4))
    db.createRound('r4', 't')
    db.addMessage({ id: 'm4', taskId: 't', role: 'user', text: '第4句', roundId: 'r4', seq: 9 })
    const later = await context.history({ task: { id: 't', user_id: 'u' }, rows: db.messages('t'), model: null, dataVersion: db.dataVersion('u'), render: async (row) => row.text })
    expect(JSON.stringify(later.slice(0, 4))).toBe(jump)
  })

  it('sends the newest two image turns and descriptions for older ones', async () => {
    const { db, context } = await build()
    db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
    for (let i = 0; i < 4; i += 1) {
      db.createRound(`r${i}`, 't')
      db.addMessage({ id: `m${i}`, taskId: 't', role: 'user', text: `第${i}句`, attachments: ['uploads/a.png'], roundId: `r${i}`, seq: i * 2 + 1 })
      db.addMessage({ id: `a${i}`, taskId: 't', role: 'assistant', text: `答${i}`, roundId: `r${i}`, seq: i * 2 + 2 })
      db.setImageDescription(`m${i}`, 'uploads/a.png', `第${i}张的图注`)
    }
    const rendered: string[] = []
    const rows = await context.history({
      task: { id: 't', user_id: 'u' },
      rows: db.messages('t'),
      model: null,
      dataVersion: db.dataVersion('u'),
      render: async (row) => {
        rendered.push(row.id)
        return [{ type: 'file', mediaType: 'image/png', data: { type: 'data', data: Buffer.from('x') } }, { type: 'text', text: row.text }]
      },
    })
    expect(rendered).toEqual(['m2', 'm3'])
    expect(JSON.stringify(rows[0]?.content)).toContain('第0张的图注')
    expect(JSON.stringify(rows[2]?.content)).toContain('第1张的图注')
    expect(JSON.stringify(rows[4]?.content)).toContain('"data"')
    expect(JSON.stringify(rows[6]?.content)).toContain('"data"')
  })

  it('keeps tool call and result paired through 120 oversized steps', async () => {
    const { dir, context } = await build()
    const messages = Array.from({ length: 120 }, (_, index) => ([
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: `c${index}`, toolName: 'file.read', input: {} }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: `c${index}`, toolName: 'file.read', output: { type: 'text' as const, value: 'y'.repeat(800) } }] },
    ])).flat()
    const input = { role: 'user' as const, content: '继续' }
    const next = await context.shrinkSteps(messages as never, dir, null, [input], new AbortController().signal, { window: 64_000, output: 4_096 })
    expect(next.filter((row) => row.role === 'assistant').length).toBe(next.filter((row) => row.role === 'tool').length)
    expect(next.length).toBeLessThanOrEqual(messages.length + 2)
    expect(JSON.stringify(next)).toContain('.work/context/')
  })

  it('invalidates summaries and raises the data version on delete', async () => {
    const { db } = await build()
    db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
    db.saveSummary({ id: 's', taskId: 't', userId: 'u', text: sections('x'), from: 1, to: 2, dataVersion: 0 })
    db.invalidateUserSummaries('u')
    expect(db.activeSummary('t')).toBeUndefined()
    expect(db.dataVersion('u')).toBe(1)
  })
})

function transcriptLength(text: string): number {
  return `用户：${text}`.length
}
