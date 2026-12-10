import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { ActivityStep } from '@cellar/shared'

import { AgentSteps, stepVisibleTo } from '../src/agent-steps/service.js'
import { Db } from '../src/db.js'

const dirs: string[] = []
let db: Db
let events: ActivityStep[]
let steps: AgentSteps

beforeEach(() => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'atelier-steps-'))
  dirs.push(dir)
  db = new Db(path.join(dir, 'db.sqlite'))
  db.createUser({
    id: 'u1',
    username: 'u1',
    displayName: 'U1',
    passwordHash: '',
    role: 'member',
    quota: { maxConcurrentTasks: 10, maxStorageBytes: 1e9, maxCpu: 1, maxMemoryMb: 512 },
  })
  db.createTask({ id: 't1', userId: 'u1', title: '任务', prompt: '做点事', status: 'running' })
  db.createRound('r1', 't1', 'u1')
  events = []
  steps = new AgentSteps({ db, emit: async (_taskId, step) => events.push(step) })
})

afterEach(() => {
  db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const call = (name: string, args: Record<string, unknown>, callId = 'c1') =>
  steps.note('t1', 'r1', 'u1', 'tool.call', { taskId: 't1', roundId: 'r1', callId, name, args })
const result = (ok: boolean, value: unknown, extra: Record<string, unknown> = {}) =>
  steps.note('t1', 'r1', 'u1', 'tool.result', { taskId: 't1', roundId: 'r1', callId: 'c1', ok, result: value, ...extra })

describe('agent steps', () => {
  it('never puts an unknown tool name in the step title', () => {
    call('brand_new.tool', { query: 'abc' })
    const [step] = steps.list('t1', 'r1')
    expect(step!.title).not.toContain('brand_new.tool')
    expect(step!.title).toBeTruthy()
  })

  it('turns a search into a redacted, clickable summary', () => {
    call('web_search', { query: '上海 天气', token: 'sk-live-123456789' })
    result(true, {
      query: '上海 天气',
      results: [
        { title: '明天天气', url: 'https://weather.example.com/a?utm=x#top' },
        { title: '第二篇', url: 'https://b.example.org/p' },
      ],
    })
    const [step] = steps.list('t1', 'r1')
    expect(step!.status).toBe('done')
    expect(step!.target).toEqual({ kind: 'count', value: 2, unit: 'hits' })
    const detail = step!.detail as { hits: { url: string; site: string }[] }
    expect(detail.hits).toHaveLength(2)
    expect(detail.hits[0]!.url).toBe('https://weather.example.com/a')
    expect(detail.hits[0]!.site).toBe('weather.example.com')
    expect(events.at(-1)?.status).toBe('done')
  })

  it('strips tokens, headers, JSON credentials and host paths', () => {
    call('shell_run', { command: 'TOKEN=abc123 curl -H "Authorization: Bearer xyz98765432" /tmp/run.sh' })
    result(false, undefined, {
      error: 'failed at /tmp/x.py and /Users/me/a.png; Cookie: sid=secretvalue; {"access_token":"ya29.abcdefghijklmnopqrstuvwxyz"}',
      category: 'tool_failed',
    })
    const [step] = steps.list('t1', 'r1')
    const text = JSON.stringify(step)
    expect(text).not.toContain('xyz98765432')
    expect(text).not.toContain('secretvalue')
    expect(text).not.toContain('ya29.abcdefghijklmnopqrstuvwxyz')
    expect(text).toContain('x.py')
    expect(step!.status).toBe('failed')
    expect(step!.errorCode).toBe('tool_failed')
  })

  it('keeps running steps honest when a round is cancelled', () => {
    call('shell_run', { command: 'sleep 5' })
    steps.settleRound('r1', 't1', 'cancelled')
    const [step] = steps.list('t1', 'r1')
    expect(step!.status).toBe('stopped')
    expect(step!.endedAt).not.toBeNull()
  })

  it('marks a lost round as unknown, not done', () => {
    call('web_fetch', { url: 'https://example.com/a' })
    steps.settleRound('r1', 't1', 'failed')
    expect(steps.list('t1', 'r1')[0]!.status).toBe('unknown')
  })

  it('caps a round at 40 steps', () => {
    for (let index = 0; index < 45; index += 1) call('remember', { text: String(index) }, `c${index}`)
    expect(steps.list('t1', 'r1')).toHaveLength(40)
  })

  it('keeps summaries but drops details beyond 100 rounds', () => {
    call('web_search', { query: 'q' })
    result(true, { query: 'q', results: [] })
    db.raw.prepare('UPDATE rounds SET started_at = 1 WHERE id = ?').run('r1')
    for (let index = 0; index < 101; index += 1) {
      const id = `old${index}`
      db.createRound(id, 't1', 'u1')
      db.raw.prepare('UPDATE rounds SET started_at = ? WHERE id = ?').run(1_000 + index, id)
      db.finishRound(id, 'done', { tools: 0, durationMs: 1, ok: true })
    }
    steps.settleRound('r1', 't1', 'done')
    const row = db.roundStep('t1', steps.list('t1', 'r1')[0]!.id)
    expect(row?.detail).toBeNull()
    expect(row?.title).toBeTruthy()
    expect(row?.title).not.toContain('web_search')
  })

  it('keeps the same callId apart across rounds', () => {
    db.createRound('r2', 't1', 'u1')
    call('web_search', { query: 'one' }, 'same')
    steps.note('t1', 'r2', 'u1', 'tool.call', { taskId: 't1', roundId: 'r2', callId: 'same', name: 'web_search', args: { query: 'two' } })
    expect(steps.list('t1', 'r1')[0]!.title).toContain('one')
    expect(steps.list('t1', 'r2')[0]!.title).toContain('two')
  })

  it('strips absolute host paths from file targets and details', () => {
    call('file_read', { path: '/Users/me/project/a.txt' })
    result(true, { path: '/tmp/run/a.txt', bytes: 12 })
    const [step] = steps.list('t1', 'r1')
    expect((step!.target as { name: string; path: string }).path).toBe('project/a.txt')
    expect((step!.detail as { path: string }).path).toBe('run/a.txt')
    expect(JSON.stringify(step)).not.toContain('/Users/')
    expect(JSON.stringify(step)).not.toContain('/tmp/')
  })

  it('redacts secrets in non-connector output and ask options', () => {
    const secret = 'no-prefix-secret-value'
    const encoded = encodeURIComponent(secret)
    const guarded = new AgentSteps({ db, needles: () => [secret, encoded], emit: async (_taskId, step) => events.push(step) })
    guarded.note('t1', 'r1', 'u1', 'tool.call', { taskId: 't1', roundId: 'r1', callId: 'c9', name: 'shell_run', args: { command: `curl ${secret}` } })
    guarded.note('t1', 'r1', 'u1', 'tool.result', { taskId: 't1', roundId: 'r1', callId: 'c9', ok: true, result: { stdout: `token ${encoded}` } })
    guarded.note('t1', 'r1', 'u1', 'tool.call', { taskId: 't1', roundId: 'r1', callId: 'a9', name: 'ask_user', args: { question: '选哪个' } })
    guarded.note('t1', 'r1', 'u1', 'ask.user', { taskId: 't1', roundId: 'r1', questionId: 'q', question: '选哪个', options: [secret] })
    const text = JSON.stringify(guarded.list('t1', 'r1'))
    expect(text).not.toContain(secret)
    expect(text).not.toContain(encoded)
    expect(text).toContain('[REDACTED]')
  })

  it('keeps ask detail after the ack result', () => {
    call('ask_user', { question: '选哪个', options: ['甲', '乙'] }, 'ask')
    steps.note('t1', 'r1', 'u1', 'ask.user', { taskId: 't1', roundId: 'r1', questionId: 'q', question: '选哪个', options: ['甲', '乙'] })
    steps.note('t1', 'r1', 'u1', 'tool.result', { taskId: 't1', roundId: 'r1', callId: 'ask', ok: true, result: '已转给用户' })
    expect(steps.list('t1', 'r1')[0]!.detail).toMatchObject({ question: '选哪个', options: ['甲', '乙'] })
  })

  it('counts every overflowing step', () => {
    for (let index = 0; index < 44; index += 1) call('remember', { text: String(index) }, `c${index}`)
    expect(steps.list('t1', 'r1').at(-1)!.note).toBe('还有 4 步没记下')
  })

  it('trims multibyte detail by bytes without dropping the code shape', () => {
    call('python_run', { code: 'print(1)' })
    result(true, { stdout: '中'.repeat(900), exitCode: 0 })
    const detail = steps.list('t1', 'r1')[0]!.detail as { language: string; tail: string }
    expect(detail.language).toBe('python')
    expect(Buffer.byteLength(JSON.stringify(detail), 'utf8')).toBeLessThanOrEqual(2_048)
  })

  it('redacts connector secrets from a failed code tail', () => {
    const secret = 'plain-secret-0987'
    const encoded = encodeURIComponent(secret)
    const base64 = Buffer.from(secret).toString('base64')
    const guarded = new AgentSteps({ db, needles: () => [secret, encoded, base64], emit: async (_taskId, step) => events.push(step) })
    guarded.note('t1', 'r1', 'u1', 'tool.call', { taskId: 't1', roundId: 'r1', callId: 'py', name: 'python_run', args: { code: 'print(1)' } })
    guarded.note('t1', 'r1', 'u1', 'terminal.output', { taskId: 't1', roundId: 'r1', callId: 'py', stream: 'stdout', chunk: `${secret} ${encoded} ${base64}` })
    guarded.note('t1', 'r1', 'u1', 'tool.result', { taskId: 't1', roundId: 'r1', callId: 'py', ok: false, error: '炸了', category: 'tool_failed' })
    const tail = (guarded.list('t1', 'r1')[0]!.detail as { tail: string }).tail
    expect(tail).toContain('[REDACTED]')
    expect(tail).not.toContain(secret)
    expect(tail).not.toContain(encoded)
    expect(tail).not.toContain(base64)
  })

  it('maps connectors and skills from connector metadata', () => {
    const guarded = new AgentSteps({ db, connector: () => ({ name: '飞书', skill: true }), emit: async (_taskId, step) => events.push(step) })
    guarded.note('t1', 'r1', 'u1', 'tool.call', { taskId: 't1', roundId: 'r1', callId: 'k1', name: 'connector_tag/x', args: {}, connectorId: 'c1', mutating: false })
    guarded.note('t1', 'r1', 'u1', 'tool.result', { taskId: 't1', roundId: 'r1', callId: 'k1', ok: true, result: '完成', connectorId: 'c1' })
    const [step] = guarded.list('t1', 'r1')
    expect(step!.kind).toBe('skill')
    expect(step!.title).toBe('在读取 飞书')
    expect(step!.target).toMatchObject({ kind: 'connector', name: '飞书', readOnly: true })
    expect((step!.detail as { result: string }).result).toBe('完成')
  })

  it('keeps an async image running after the round ends and lands the result', () => {
    steps.note('t1', 'r1', 'u1', 'tool.call', { taskId: 't1', roundId: 'r1', callId: 'img', name: 'image_generate', args: { prompt: '猫' } })
    steps.note('t1', 'r1', 'u1', 'tool.result', { taskId: 't1', roundId: 'r1', callId: 'img', ok: true, result: { imageId: 'i1' } })
    steps.settleRound('r1', 't1', 'done')
    expect(steps.list('t1', 'r1')[0]!.status).toBe('running')
    steps.note('t1', 'r1', 'u1', 'image.ready', { taskId: 't1', roundId: 'r1', imageId: 'i1', deliverableId: 'd1', name: 'a.png', mime: 'image/png', size: 1, index: 0, count: 1 })
    expect(steps.list('t1', 'r1')[0]!.status).toBe('done')
  })

  it('caps detail JSON at 2 KB', () => {
    call('shell_run', { command: 'cat big' })
    result(true, { stdout: 'x'.repeat(9_000), exitCode: 0 })
    const detail = steps.list('t1', 'r1')[0]!.detail as { tail: string }
    expect(Buffer.byteLength(JSON.stringify(detail), 'utf8')).toBeLessThanOrEqual(2_048)
  })

  it('marks running steps unknown when the process restarts', () => {
    call('shell_run', { command: 'sleep' })
    db.setTaskStatus('t1', 'running')
    db.restartInterrupted()
    expect(steps.list('t1', 'r1')[0]!.status).toBe('unknown')
  })

  it('cascades steps when the task is deleted', () => {
    call('web_search', { query: 'q' })
    db.hardDeleteTask('t1')
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM round_steps').get() as { n: number }).n).toBe(0)
  })

  it('will not read a step through another task id', () => {
    call('web_search', { query: 'q' })
    db.createTask({ id: 't2', userId: 'u1', title: '别的任务', prompt: 'x', status: 'running' })
    const id = steps.list('t1', 'r1')[0]!.id
    expect(steps.wire('t1', id)?.id).toBe(id)
    expect(steps.wire('t2', id)).toBeUndefined()
  })

  it('shows a step to its round owner and to ops only', () => {
    expect(stepVisibleTo('u1', 'u1')).toBe(true)
    expect(stepVisibleTo('ops', 'u1')).toBe(true)
    expect(stepVisibleTo('u2', 'u1')).toBe(false)
  })

  it('keeps the owner on every step for filtering', () => {
    call('web_search', { query: 'q' })
    expect(steps.list('t1', 'r1')[0]!.ownerUserId).toBe('u1')
  })
})
