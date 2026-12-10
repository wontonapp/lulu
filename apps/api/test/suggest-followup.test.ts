import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const state = {
  calls: 0,
  answer: '{"items":[{"label":"把结论写成三点","prompt":"把结论写成三点"},{"label":"再补一版字数控制","prompt":"再补一版字数控制"}]}' as string | 'throw',
  hold: false,
  gates: [] as (() => void)[],
  retries: [] as number[],
}

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
  quickStream: async (input: { onText(text: string): void; maxRetries?: number }) => {
    state.calls += 1
    state.retries.push(input.maxRetries ?? -1)
    if (state.hold) {
      const gate = Promise.withResolvers<void>()
      state.gates.push(gate.resolve)
      await gate.promise
    }
    if (state.answer === 'throw') throw new Error('model down')
    input.onText(state.answer)
    return { usage: { inputTokens: 120, outputTokens: 30, cachedInputTokens: 40 } }
  },
}))

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; userId: string; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-suggest-'))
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
      modelAdminKey: 'test-admin',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const raw = Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: (raw ?? '').split(';')[0] ?? '' } })
  const body: { user: { id: string } } = me.json()
  return { built, userId: body.user.id, cookie: (raw ?? '').split(';')[0] ?? '' }
}

interface Fixture {
  taskId: string
  roundId: string
}

async function finishedRound(built: BuiltApp, userId: string, reply = '这次的调研结论有三条，预算、时间和人选都写进了报告里，另外附了一版对比表。'): Promise<Fixture> {
  const task = built.db.ensureMainTask(userId)
  const roundId = randomUUID()
  built.db.createRound(roundId, task.id)
  built.db.addMessage({ id: randomUUID(), taskId: task.id, role: 'user', text: '帮我做个调研', roundId, seq: 1 })
  built.db.addMessage({ id: randomUUID(), taskId: task.id, role: 'assistant', text: reply, roundId, seq: 2 })
  built.db.addBubble({ id: randomUUID(), roundId, taskId: task.id, type: 'text', text: reply })
  built.db.finishRound(roundId, 'done', { tools: 0, durationMs: 10, ok: true })
  built.log.streamOpened(task.id)
  await built.log.append(task.id, 'round.finished', { taskId: task.id, roundId, status: 'done', tools: 0, durationMs: 10, ok: true })
  return { taskId: task.id, roundId }
}

async function events(built: BuiltApp, taskId: string): Promise<string[]> {
  return (await built.log.history(taskId)).map((event) => event.kind)
}

beforeEach(() => {
  state.calls = 0
  state.answer = '{"items":[{"label":"把结论写成三点","prompt":"把结论写成三点"},{"label":"再补一版字数控制","prompt":"再补一版字数控制"}]}'
  state.hold = false
  state.gates = []
  state.retries = []
})

afterEach(async () => {
  for (const open of state.gates.splice(0)) open()
  await Promise.all(closers.splice(0).map((close) => close()))
})

function sideTask(built: BuiltApp, userId: string, id: string, status: 'done' | 'running' | 'interrupted' | 'cancelled' = 'done'): void {
  built.db.createTask({ id, userId, kind: 'side', title: id, prompt: '目标', status })
}

function roundFor(built: BuiltApp, taskId: string, status: 'done' | 'failed' = 'done'): string {
  const roundId = randomUUID()
  built.db.createRound(roundId, taskId)
  built.db.addBubble({ id: randomUUID(), roundId, taskId, type: 'text', text: '这条回复写得够长，长度超过二十五个字，用来触发后续问题的生成检查。' })
  built.db.finishRound(roundId, status, { tools: 0, durationMs: 10, ok: status === 'done' })
  return roundId
}

async function finish(built: BuiltApp, taskId: string, roundId: string): Promise<void> {
  await built.log.append(taskId, 'round.finished', { taskId, roundId, status: 'done', tools: 0, durationMs: 10, ok: true })
}

describe('follow-up suggestions', () => {
  it('appends questions and records platform usage after a watched round ends', async () => {
    const { built, userId } = await harness()
    const { taskId, roundId } = await finishedRound(built, userId)
    await vi.waitFor(async () => expect(await events(built, taskId)).toContain('round.follow_ups'), { timeout: 5_000 })
    const one = (await built.log.history(taskId, 0)).find((event) => event.kind === 'round.follow_ups')
    expect(one?.payload.items).toHaveLength(2)
    const usage = built.db.raw.prepare("SELECT purpose, input_tokens, cached_input_tokens FROM model_usage WHERE purpose = 'predict_followup'").all() as { purpose: string; input_tokens: number; cached_input_tokens: number }[]
    expect(usage).toHaveLength(1)
    expect(usage[0]?.input_tokens).toBe(120)
    expect(usage[0]?.cached_input_tokens).toBe(40)
    // Platform-paid helper: not counted into a user's points.
    expect(built.db.usageSumAll(userId, 0, Date.now())).toEqual({ input: 0, cachedInput: 0, output: 0 })
  })

  it('serves stored follow-ups with the task until a newer round starts', async () => {
    const { built, userId, cookie } = await harness()
    const { taskId } = await finishedRound(built, userId)
    await vi.waitFor(async () => expect(await events(built, taskId)).toContain('round.follow_ups'), { timeout: 5_000 })
    const first = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
    const body = first.json() as { followUps?: { items: { label: string }[] } }
    expect(body.followUps?.items).toHaveLength(2)
    built.db.createRound(randomUUID(), taskId)
    const after = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
    expect((after.json() as { followUps?: unknown }).followUps).toBeUndefined()
  })

  it('stays quiet for failures, short replies, waiting turns, and closed switches', async () => {
    const { built, userId } = await harness()
    const task = built.db.ensureMainTask(userId)
    built.log.streamOpened(task.id)

    // Failed round.
    const failed = randomUUID()
    built.db.createRound(failed, task.id)
    built.db.addBubble({ id: randomUUID(), roundId: failed, taskId: task.id, type: 'text', text: '够长的一条回复，用来过长度检查，但是这一轮是失败的。' })
    built.db.finishRound(failed, 'failed', { tools: 0, durationMs: 10, ok: false })
    await built.log.append(task.id, 'round.finished', { taskId: task.id, roundId: failed, status: 'failed', tools: 0, durationMs: 10, ok: false })

    // Short reply.
    const short = randomUUID()
    built.db.createRound(short, task.id)
    built.db.addBubble({ id: randomUUID(), roundId: short, taskId: task.id, type: 'text', text: '好的。' })
    built.db.finishRound(short, 'done', { tools: 0, durationMs: 10, ok: true })
    await built.log.append(task.id, 'round.finished', { taskId: task.id, roundId: short, status: 'done', tools: 0, durationMs: 10, ok: true })

    // Waiting for the user.
    built.db.setTaskStatus(task.id, 'waiting_user')
    const waiting = randomUUID()
    built.db.createRound(waiting, task.id)
    built.db.addBubble({ id: randomUUID(), roundId: waiting, taskId: task.id, type: 'text', text: '这条回复够长了，问的是你要选哪一个方案，选好了我就继续往下做。' })
    built.db.finishRound(waiting, 'done', { tools: 0, durationMs: 10, ok: true })
    await built.log.append(task.id, 'round.finished', { taskId: task.id, roundId: waiting, status: 'done', tools: 0, durationMs: 10, ok: true })

    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(state.calls).toBe(0)
    expect(await events(built, task.id)).not.toContain('round.follow_ups')

    // Switch off.
    built.db.setTaskStatus(task.id, 'done')
    built.db.updateProfile(userId, { suggestFollowups: false })
    const off = await finishedRound(built, userId)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(state.calls).toBe(0)
    expect(await events(built, off.taskId)).not.toContain('round.follow_ups')
  })

  it('drops the work when the user already sent the next line', async () => {
    const { built, userId } = await harness()
    const task = built.db.ensureMainTask(userId)
    const first = randomUUID()
    built.db.createRound(first, task.id)
    built.db.addBubble({ id: randomUUID(), roundId: first, taskId: task.id, type: 'text', text: '这条回复很长，长到足够触发后续问题，但是用户已经开始说话了。' })
    built.db.finishRound(first, 'done', { tools: 0, durationMs: 10, ok: true })
    built.db.createRound(randomUUID(), task.id)
    built.log.streamOpened(task.id)
    await built.log.append(task.id, 'round.finished', { taskId: task.id, roundId: first, status: 'done', tools: 0, durationMs: 10, ok: true })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(state.calls).toBe(0)
    expect(await events(built, task.id)).not.toContain('round.follow_ups')
  })


  it('records shown and accepted counts without text', async () => {
    const { built, cookie } = await harness()
    const bad = await built.app.inject({ method: 'POST', url: '/api/suggest/telemetry', headers: { cookie }, payload: { kind: 'shown', source: 'nope', surface: 'desktop' } })
    expect(bad.statusCode).toBe(400)
    const ok = await built.app.inject({ method: 'POST', url: '/api/suggest/telemetry', headers: { cookie }, payload: { kind: 'accepted', source: 'history', surface: 'mobile' } })
    expect(ok.statusCode).toBe(200)
    await built.analytics.drained()
    const rows = built.db.raw.prepare("SELECT name, props FROM analytics_events WHERE name LIKE 'suggest.%'").all() as { name: string; props: string }[]
    expect(rows).toHaveLength(1)
    expect(rows[0]?.name).toBe('suggest.accepted')
    expect(JSON.parse(rows[0]!.props)).toEqual({ source: 'history', surface: 'mobile' })
  })
  it('logs a model failure without touching the round', async () => {
    const { built, userId } = await harness()
    state.answer = 'throw'
    const { taskId } = await finishedRound(built, userId)
    await vi.waitFor(async () => {
      const logs = (await built.log.history(taskId)).filter((event) => event.kind === 'log')
      expect(logs.some((event) => String(event.payload.message).includes('后续问题没生成'))).toBe(true)
    }, { timeout: 5_000 })
    expect(await events(built, taskId)).not.toContain('round.follow_ups')
  })

  it('only generates for a task that is done', async () => {
    const { built, userId } = await harness()
    for (const status of ['interrupted', 'running', 'cancelled'] as const) {
      const id = `t-${status}`
      sideTask(built, userId, id, status)
      const roundId = roundFor(built, id)
      built.log.streamOpened(id)
      await finish(built, id, roundId)
      await new Promise((resolve) => setTimeout(resolve, 120))
      expect(state.calls, status).toBe(0)
      built.log.streamClosed(id)
    }
    sideTask(built, userId, 't-done', 'done')
    const roundId = roundFor(built, 't-done')
    built.log.streamOpened('t-done')
    await finish(built, 't-done', roundId)
    await vi.waitFor(() => expect(state.calls).toBe(1))
  })

  it('skips a round while the user is typing, and regenerates after typing stops', async () => {
    const { built, userId } = await harness()
    sideTask(built, userId, 't-type')
    built.log.streamOpened('t-type')
    await built.log.append('t-type', 'chat.typing', { taskId: 't-type', userId, hasText: true })
    const first = roundFor(built, 't-type')
    await finish(built, 't-type', first)
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(state.calls).toBe(0)
    await built.log.append('t-type', 'chat.typing', { taskId: 't-type', userId, hasText: false })
    const second = roundFor(built, 't-type')
    await finish(built, 't-type', second)
    await vi.waitFor(() => expect(state.calls).toBe(1))
  })

  it('drops work past the concurrency cap and uses no model retries', async () => {
    const { built, userId } = await harness()
    state.hold = true
    for (const id of ['c1', 'c2', 'c3']) {
      sideTask(built, userId, id)
      built.log.streamOpened(id)
      await finish(built, id, roundFor(built, id))
    }
    await vi.waitFor(() => expect(state.calls).toBe(2))
    for (const open of state.gates.splice(0)) open()
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(state.calls).toBe(2)
    expect(state.retries.every((value) => value === 0)).toBe(true)
  })

  it('opens a circuit after three failures and closes it later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { built, userId } = await harness()
    state.answer = 'throw'
    for (const id of ['f1', 'f2', 'f3']) {
      sideTask(built, userId, id)
      built.log.streamOpened(id)
      await finish(built, id, roundFor(built, id))
      await new Promise((resolve) => setTimeout(resolve, 120))
    }
    expect(state.calls).toBe(3)
    state.answer = '{"items":[]}'
    sideTask(built, userId, 'f4')
    built.log.streamOpened('f4')
    await finish(built, 'f4', roundFor(built, 'f4'))
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(state.calls).toBe(3)
    vi.setSystemTime(Date.now() + 31_000)
    sideTask(built, userId, 'f5')
    built.log.streamOpened('f5')
    await finish(built, 'f5', roundFor(built, 'f5'))
    await vi.waitFor(() => expect(state.calls).toBe(4))
    vi.useRealTimers()
  })

  it('stays off the platform model for a user with their own model', async () => {
    const { built, userId } = await harness()
    built.modelStore.setKey(userId, 'key')
    built.db.raw.prepare('UPDATE user_magpie SET provider_id = ?, model = ? WHERE user_id = ?').run('own', 'm', userId)
    built.modelStore.setLimits(userId, 'own', 'm', {})
    const { taskId } = await finishedRound(built, userId)
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(state.calls).toBe(0)
    expect(await events(built, taskId)).not.toContain('round.follow_ups')
  })

  it('aborts an in-flight answer when the user starts typing', async () => {
    const { built, userId } = await harness()
    state.hold = true
    const { taskId } = await finishedRound(built, userId)
    await vi.waitFor(() => expect(state.calls).toBe(1))
    await built.log.append(taskId, 'chat.typing', { taskId, userId, hasText: true })
    for (const open of state.gates.splice(0)) open()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(await events(built, taskId)).not.toContain('round.follow_ups')
  })

  it('stops in-flight work on shutdown', async () => {
    const { built, userId } = await harness()
    state.hold = true
    const { taskId } = await finishedRound(built, userId)
    await vi.waitFor(() => expect(state.calls).toBe(1))
    built.suggestFollowUps.stopAll()
    for (const open of state.gates.splice(0)) open()
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(await events(built, taskId)).not.toContain('round.follow_ups')
  })

  it('keeps platform-paid usage out of the plain usage view', async () => {
    const { built, userId } = await harness()
    built.db.addUsage({ id: randomUUID(), userId, scope: 'self', purpose: 'chat', source: 'platform', inputTokens: 10, cachedInputTokens: 0, outputTokens: 5 })
    built.db.addUsage({ id: randomUUID(), userId, scope: 'self', purpose: 'predict_followup', source: 'platform', inputTokens: 100, cachedInputTokens: 0, outputTokens: 50, billed: false })
    const until = Date.now() + 1
    expect(built.db.usageSum(userId, 'self', 0, until)).toEqual({ input: 10, cachedInput: 0, output: 5 })
    expect(built.db.usageSum(userId, 'self', 0, until, 'predict_followup', false)).toEqual({ input: 100, cachedInput: 0, output: 50 })
  })

  it('hides stored follow-ups when the switch is off', async () => {
    const { built, userId, cookie } = await harness()
    const { taskId } = await finishedRound(built, userId)
    await vi.waitFor(async () => expect(await events(built, taskId)).toContain('round.follow_ups'))
    built.db.updateProfile(userId, { suggestFollowups: false })
    const off = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
    expect((off.json() as { followUps?: unknown }).followUps).toBeUndefined()
  })
})
