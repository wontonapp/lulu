import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { CompactionGuard } from '../src/compaction-guard.js'
import { ContextBudget, type Summarizer } from '../src/context.js'
import { Db } from '../src/db.js'
import { EventLog } from '../src/eventlog.js'
import { applyFromSummary, mayExtract, type SummaryTask } from '../src/memory-summary.js'
import { foldFileName, foldOutput, isExempt } from '../src/tool-output.js'
import { UsageLedger } from '../src/usage.js'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function build(summarizer?: Summarizer) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-r77c-'))
  dirs.push(dir)
  const db = new Db(path.join(dir, 'test.db'))
  const log = new EventLog(path.join(dir, 'events'))
  const usage = new UsageLedger(db)
  const config = { modelBaseUrl: 'http://127.0.0.1:9/v1', modelApiKey: 'x', modelName: 'm', modelContextWindow: 32_768, modelMaxOutputTokens: 4_096 } as never
  const context = new ContextBudget({ db, log, usage, config, ...(summarizer ? { summarizer } : {}) })
  for (const id of ['u', 'other']) {
    db.createUser({ id, username: id, displayName: id, passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  }
  db.createTask({ id: 't', userId: 'u', kind: 'side', title: '', prompt: '', status: 'done' })
  db.createTask({ id: 'main', userId: 'u', kind: 'main', title: '', prompt: '', status: 'done' })
  return { db, context, dir }
}

function round(db: Db, index: number, rows = 2, from = 1): void {
  db.createRound(`r${index}`, 't')
  for (let at = 0; at < rows; at += 1) {
    db.addMessage({ id: `r${index}m${at}`, taskId: 't', role: at % 2 === 0 ? 'user' : 'assistant', text: `第 ${index} 轮第 ${at} 句`, roundId: `r${index}`, seq: from + index * rows + at })
  }
}

describe('roller', () => {
  it('compresses only uncovered rounds and keeps the newest six', async () => {
    const { db, context } = await build()
    for (let index = 0; index < 10; index += 1) round(db, index)
    const rows = db.messages('t')
    const rolling = context.roller(rows, 0)
    const rounds = new Set(rolling.map((row) => row.round_id))
    expect(rounds.size).toBe(4)
    expect(rounds.has('r0')).toBe(true)
    expect(rounds.has('r3')).toBe(true)
    expect(rounds.has('r4')).toBe(false)
    const covered = context.roller(db.messages('t'), 12)
    expect(new Set(covered.map((row) => row.round_id)).has('r0')).toBe(false)
    expect(covered.some((row) => row.round_id === 'r9')).toBe(false)
  })

  it('never takes the only remaining round', async () => {
    const { db, context } = await build()
    round(db, 0)
    expect(context.roller(db.messages('t'), 0)).toEqual([])
    round(db, 1, 2, 3)
    expect(context.roller(db.messages('t'), 0).every((row) => row.round_id === 'r0')).toBe(true)
  })
})

describe('threshold', () => {
  it('stays below the hard cap on small windows', async () => {
    const { context } = await build()
    const limits = { window: 16_384, output: 8_192 }
    expect(context.threshold(limits)).toBeLessThanOrEqual(Math.floor(context.hard(limits) * 0.8))
    expect(context.threshold({ window: 1_000_000, output: 4_096 })).toBe(100_000)
  })
})

describe('summary structure', () => {
  it('carries the pinned goal and accepts short originals', async () => {
    const summarizer: Summarizer = async () => ({ text: ['1. 用户明确说过的约定和边界', '2. 话题和进展', '3. 文件、网页、临时会话的线索', '4. 称呼和说话方式', '5. 已推翻的旧结论', '6. 试过但失败的做法'].join('\n短\n'), inputTokens: 10, outputTokens: 10 })
    const { db, context } = await build(summarizer)
    round(db, 0, 1)
    const packed = await context.compress({ task: { id: 't', user_id: 'u' }, rows: db.messages('t'), previous: '', pin: '首轮目标：做一张周报', model: null, signal: new AbortController().signal })
    expect(packed.text).toContain('1. 用户明确说过的约定和边界')
    expect(packed.pin).toBe('首轮目标：做一张周报')
  })
})

describe('memory admission', () => {
  it('rejects visitors, projects, co-build and memory_off', async () => {
    const { db } = await build()
    db.raw.prepare("UPDATE users SET memory_enabled = 1 WHERE id = 'u'").run()
    const user = db.user('u')!
    const base: SummaryTask = { id: 't', user_id: 'u', kind: 'side', project_id: null, cobuild_claim_id: null, cobuild_role: null, memory_off: 0 }
    expect(user.memory_enabled).toBe(1)
    expect(mayExtract(base, user, { userId: 'u', visitor: false, agentCheck: false })).toBe(true)
    expect(mayExtract(base, user, { userId: 'u', visitor: false, agentCheck: true })).toBe(false)
    expect(mayExtract({ ...base, kind: 'task' }, user, { userId: 'u', visitor: false, agentCheck: false })).toBe(false)
    expect(mayExtract({ ...base, kind: 'group' }, user, { userId: 'u', visitor: false, agentCheck: false })).toBe(false)
    expect(mayExtract({ ...base, kind: 'main', project_id: 'p' }, user, { userId: 'u', visitor: false, agentCheck: false })).toBe(false)
    expect(mayExtract({ ...base, kind: 'main', cobuild_claim_id: 'c' }, user, { userId: 'u', visitor: false, agentCheck: false })).toBe(false)
    expect(mayExtract({ ...base, kind: 'main', memory_off: 1 }, user, { userId: 'u', visitor: false, agentCheck: false })).toBe(false)
    expect(mayExtract(base, user, { userId: 'other', visitor: false, agentCheck: false })).toBe(false)
  })

  it('admission follows the acting user and the stored memory_off', async () => {
    const { db } = await build()
    db.raw.prepare("UPDATE users SET memory_enabled = 1 WHERE id = 'u'").run()
    const text = ['4. 称呼和说话方式', '- 用蓝色'].join('\n')
    expect(applyFromSummary(db, { id: 't', user_id: 'u', kind: 'side', project_id: null, cobuild_claim_id: null, cobuild_role: null, memory_off: 0 }, text, { userId: 'other', visitor: false, agentCheck: false })).toBe(0)
    db.raw.prepare("UPDATE tasks SET memory_off = 1 WHERE id = 't'").run()
    const stored = db.task('t')!
    expect(applyFromSummary(db, stored, text, { userId: 'u', visitor: false, agentCheck: false })).toBe(0)
    db.raw.prepare("UPDATE tasks SET memory_off = 0 WHERE id = 't'").run()
    db.raw.prepare("DELETE FROM memories WHERE user_id = 'u'").run()
    expect(applyFromSummary(db, db.task('t')!, text, { userId: 'u', visitor: false, agentCheck: false })).toBe(1)
  })

  it('writes deduped facts as auto and skips disabled memory', async () => {
    const { db } = await build()
    db.addMemory({ id: 'keep', userId: 'u', text: '旧事实' })
    const text = ['1. 用户明确说过的约定和边界', '- 旧事实', '- 每周四交周报', '4. 称呼和说话方式', '- 用蓝色'].join('\n')
    expect(applyFromSummary(db, { id: 't', user_id: 'u', kind: 'side', project_id: null, cobuild_claim_id: null, cobuild_role: null, memory_off: 0 }, text, { userId: 'u', visitor: false, agentCheck: false })).toBe(2)
    expect(db.memories('u').map((row) => row.text).sort()).toEqual(['旧事实', '用蓝色', '每周四交周报'].sort())
    expect(db.memories('u').find((row) => row.text === '用蓝色')?.origin).toBe('auto')
  })
})

describe('tool output', () => {
  it('exempts readers and keeps folded files line-readable', async () => {
    expect(isExempt('file_read')).toBe(true)
    expect(isExempt('read_help')).toBe(true)
    expect(isExempt('skill_load')).toBe(true)
    expect(isExempt('shell_run')).toBe(false)
    const { dir } = await build()
    const body = `${Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')}\n${'x'.repeat(500)}`
    const write = async (relative: string, content: string): Promise<void> => {
      await mkdir(path.dirname(path.join(dir, relative)), { recursive: true })
      await writeFile(path.join(dir, relative), content, 'utf8')
    }
    const folded = await foldOutput(body, write, 'call-1', 'shell_run')
    expect(folded.lines).toBeGreaterThan(200)
    expect(folded.value).toContain('.work/context/')
    expect(folded.value.length).toBeLessThan(2_600)
    const file = await readFile(path.join(dir, '.work/context', foldFileName('call-1', 'shell_run')), 'utf8')
    expect(file).toContain('line 199')
    expect(file.split('\n').length).toBeGreaterThan(200)
    expect(Math.max(...file.split('\n').slice(3).map((line) => line.length))).toBeLessThanOrEqual(260)
  })
})

describe('compaction guard observe', () => {
  it('releases a capped hold when the prompt halves', () => {
    const guard = new CompactionGuard()
    for (let i = 0; i < 3; i += 1) guard.settled(120, 100)
    expect(guard.can(130, 100, 2)).toBe(false)
    guard.observe(40, 100)
    expect(guard.can(90, 100, 3)).toBe(true)
  })
})

describe('compaction guard', () => {
  it('suspends after an ineffective pass and resumes after new rounds', () => {
    const guard = new CompactionGuard()
    expect(guard.can(100, 100, 1)).toBe(true)
    guard.settled(120, 100)
    expect(guard.can(130, 100, 2)).toBe(false)
    expect(guard.can(130, 100, 2)).toBe(false)
    for (let rounds = 3; rounds < 9; rounds += 1) guard.can(130, 100, rounds)
    expect(guard.can(130, 100, 10)).toBe(true)
  })
})
