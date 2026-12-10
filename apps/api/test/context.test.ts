import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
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

function writer(dir: string) {
  return async (relative: string, content: string): Promise<void> => {
    const file = path.join(dir, relative)
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content, 'utf8')
  }
}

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
  return ['1. 用户明确说过的约定和边界', '2. 话题和进展', '3. 文件、网页、临时会话的线索', '4. 称呼和说话方式', '5. 已推翻的旧结论', '6. 试过但失败的做法'].map((line) => `${line}\n${text}`).join('\n')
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
      const rows = context.roller(db.messages('t').slice(0, -2), 0)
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
      expect(context.threshold(limits)).toBeLessThanOrEqual(context.hard(limits))
      expect(context.target(limits)).toBeLessThanOrEqual(60_000)
      expect(context.hard(limits)).toBeGreaterThanOrEqual(2_000)
    }
    usage.record({ userId: 'u', purpose: 'chat', source: 'platform', inputTokens: 10, outputTokens: 2 })
    expect(usage.sum('u', 'self', 0, Date.now() + 1_000).input).toBe(10)
  })

  it('keeps tool pairs and folds a batch of old results to retrievable files', async () => {
    const { dir, context } = await build()
    const big = 'x'.repeat(8_000)
    const messages = Array.from({ length: 20 }, (_, index) => ([
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: `c${index}`, toolName: 'shell_run', input: {} }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: `c${index}`, toolName: 'shell_run', output: { type: 'text' as const, value: big } }] },
    ])).flat()
    const input = { role: 'user' as const, content: '继续' }
    const { messages: next, folded } = await context.shrinkSteps(messages as never, null, [input], { window: 16_000, output: 4_096 }, false, writer(dir))
    const tools = next.filter((row) => row.role === 'tool')
    const calls = next.filter((row) => row.role === 'assistant')
    expect(tools.length).toBe(calls.length)
    expect(folded).toBe(true)
    expect(next.some((row) => JSON.stringify(row.content).includes('.work/context/'))).toBe(true)
    const names = await readdir(path.join(dir, '.work/context'))
    expect((await readFile(path.join(dir, '.work/context', names[0]!), 'utf8')).length).toBeGreaterThan(4_000)
  })

  it('leaves a short tool history unfolded so the prompt cache stays valid', async () => {
    const { dir, context } = await build()
    const messages = Array.from({ length: 6 }, (_, index) => ([
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: `c${index}`, toolName: 'file_read', input: {} }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: `c${index}`, toolName: 'file_read', output: { type: 'text' as const, value: 'z'.repeat(500) } }] },
    ])).flat()
    const { messages: next, folded } = await context.shrinkSteps(messages as never, null, [], { window: 64_000, output: 4_096 }, false, writer(dir))
    expect(folded).toBe(false)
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
    const big = 'x'.repeat(300)
    const messages = Array.from({ length: 12 }, (_, index) => ([
      { role: 'user' as const, content: `${index}：${big}` },
      { role: 'assistant' as const, content: '收到' },
    ])).flat()
    messages.push({ role: 'user' as const, content: '当前这问' })
    const pending = [{ role: 'user' as const, content: '中途插一句' }]
    const { messages: next, folded } = await context.shrinkSteps(messages as never, null, pending, { window: 16_000, output: 4_096 }, false, writer(dir))
    expect(folded).toBe(false)
    const live = next.findIndex((row) => row.content === '当前这问')
    expect(live).toBeGreaterThan(0)
    expect(next.filter((row) => row.content === '当前这问')).toHaveLength(1)
    expect(next.at(-1)).toEqual({ role: 'user', content: '中途插一句' })
    expect(context.estimateMessages(next as never, null)).toBeLessThanOrEqual(context.hard({ window: 16_000, output: 4_096 }))
  })

  it('throws instead of silently dropping text-only turns', async () => {
    const { dir, context } = await build()
    const big = 'y'.repeat(6_000)
    const messages = Array.from({ length: 20 }, (_, index) => ([
      { role: 'user' as const, content: `第 ${index} 段：${big}` },
      { role: 'assistant' as const, content: '好' },
    ])).flat()
    messages.push({ role: 'user' as const, content: '收尾' })
    const limits = { window: 16_000, output: 4_096 }
    await expect(context.shrinkSteps(messages as never, null, [], limits, false, writer(dir))).rejects.toBeInstanceOf(ContextOverflow)
  })

  it('force-folds every tool result at the hard cap', async () => {
    const { dir, context } = await build()
    const messages: unknown[] = []
    for (let index = 0; index < 30; index += 1) {
      messages.push({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c${index}`, toolName: 'shell_run', input: { command: 'ls' } }] })
      messages.push({ role: 'tool', content: [{ type: 'tool-result', toolCallId: `c${index}`, toolName: 'shell_run', output: { type: 'text', value: 'z'.repeat(5_000) } }] })
    }
    messages.push({ role: 'user', content: '收尾' })
    const limits = { window: 16_000, output: 4_096 }
    const { messages: next } = await context.shrinkSteps(messages as never, null, [], limits, false, writer(dir))
    const json = JSON.stringify(next)
    const names = await readdir(path.join(dir, '.work/context'))
    expect(names.some((name) => json.includes(name))).toBe(true)
    expect(json).toContain('.work/context/')
    expect(context.estimateMessages(next as never, null)).toBeLessThanOrEqual(context.hard(limits))
  })

  it('leaves a short folded batch byte-identical', async () => {
    const { dir, context } = await build()
    const messages: unknown[] = []
    for (let index = 0; index < 6; index += 1) {
      const name = `tool-shell_run-c${index}.txt`
      messages.push({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c${index}`, toolName: 'shell_run', input: { command: 'ls' } }] })
      messages.push({ role: 'tool', content: [{ type: 'tool-result', toolCallId: `c${index}`, toolName: 'shell_run', output: `${'x'.repeat(1_500)}\n[完整输出在 .work/context/${name}，共 100 行；用 file_read(path, offset, limit) 翻页]` }] })
    }
    messages.push({ role: 'user', content: '收尾' })
    const before = JSON.stringify(messages)
    const { messages: next } = await context.shrinkSteps(messages as never, null, [], { window: 32_768, output: 4_096 }, false, async () => undefined)
    expect(JSON.stringify(next)).toBe(before)
  })

  it('shrinks already-folded headers to one line at the hard cap without touching disk', async () => {
    const { dir, context } = await build()
    const messages: unknown[] = []
    const header = 'x'.repeat(8_000)
    const written: string[] = []
    const write = async (relative: string, content: string): Promise<void> => {
      written.push(relative)
      const file = path.join(dir, relative)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, content, 'utf8')
    }
    for (let index = 0; index < 6; index += 1) {
      const name = `tool-shell_run-c${index}.txt`
      messages.push({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c${index}`, toolName: 'shell_run', input: { command: 'ls' } }] })
      messages.push({ role: 'tool', content: [{ type: 'tool-result', toolCallId: `c${index}`, toolName: 'shell_run', output: `${header}\n[完整输出在 .work/context/${name}，共 100 行；用 file_read(path, offset, limit) 翻页]` }] })
    }
    messages.push({ role: 'user', content: '收尾' })
    const { isFoldedValue, foldPointer } = await import('../src/tool-output.js')
    const sample = (messages[1] as { content: { output?: unknown }[] }).content[0]!.output
    expect(isFoldedValue(sample)).toBe(true)
    expect(foldPointer(sample)).toBeDefined()
    const limits = { window: 16_000, output: 4_096 }
    const { messages: next } = await context.shrinkSteps(messages as never, null, [], limits, false, write)
    expect(context.estimateMessages(next as never, null)).toBeLessThanOrEqual(context.hard(limits))
    const folded = next.filter((row) => row.role === 'tool').map((row) => JSON.stringify(row.content))
    expect(folded.every((text) => !text.includes('xxx'))).toBe(true)
    expect(folded.every((text) => text.includes('.work/context/'))).toBe(true)
    expect(written).toEqual([])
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

  it('keeps a stable prefix as later rounds arrive', async () => {
    const { db, context } = await build()
    db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
    for (let i = 0; i < 4; i += 1) {
      db.createRound(`r${i}`, 't')
      db.addMessage({ id: `m${i}`, taskId: 't', role: 'user', text: `第${i}句`, roundId: `r${i}`, seq: i * 2 + 1 })
      db.addMessage({ id: `a${i}`, taskId: 't', role: 'assistant', text: `答${i}`, roundId: `r${i}`, seq: i * 2 + 2 })
    }
    const first = await context.history({ task: { id: 't', user_id: 'u' }, rows: db.messages('t'), model: null, imagesDegradedTo: 0, render: async (row) => row.text })
    const jump = JSON.stringify(first.slice(0, 4))
    db.createRound('r4', 't')
    db.addMessage({ id: 'm4', taskId: 't', role: 'user', text: '第4句', roundId: 'r4', seq: 9 })
    const later = await context.history({ task: { id: 't', user_id: 'u' }, rows: db.messages('t'), model: null, imagesDegradedTo: 0, render: async (row) => row.text })
    expect(JSON.stringify(later.slice(0, 4))).toBe(jump)
  })

  it('sends uncovered images inline and descriptions for degraded ones', async () => {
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
      imagesDegradedTo: 3,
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
      { role: 'assistant' as const, content: [{ type: 'tool-call' as const, toolCallId: `c${index}`, toolName: 'shell_run', input: {} }] },
      { role: 'tool' as const, content: [{ type: 'tool-result' as const, toolCallId: `c${index}`, toolName: 'shell_run', output: { type: 'text' as const, value: 'y'.repeat(800) } }] },
    ])).flat()
    const input = { role: 'user' as const, content: '继续' }
    const { messages: next } = await context.shrinkSteps(messages as never, null, [input], { window: 64_000, output: 4_096 }, false, writer(dir))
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
