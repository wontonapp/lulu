import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.setConfig({ testTimeout: 60_000 })

const state = { calls: 0, mode: 'hold' as 'hold' | 'throw', tools: {} as Record<string, { execute(args: Record<string, unknown>, options: { toolCallId: string }): Promise<unknown> }>, cardStatus: new Map<string, string>() }

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async ({ taskId, tools }: { taskId: string; tools: Record<string, { execute(args: Record<string, unknown>, options: { toolCallId: string }): Promise<unknown> }> }) => {
      state.calls += 1
      state.tools = tools
      if (state.mode === 'throw') {
        await new Promise((resolve) => setTimeout(resolve, 20))
        throw new Error('stub model exploded')
      }
      // Stay running until the test settles the card by hand.
      await new Promise<void>((resolve) => {
        const check = setInterval(() => {
          if (['done', 'failed', 'cancelled'].includes(state.cardStatus.get(taskId) ?? '')) {
            clearInterval(check)
            resolve()
          }
        }, 20)
      })
      return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
    },
  }
})
const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-card-feed-'))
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
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { built, cookie, userId: (me.json() as { user: { id: string } }).user.id }
}

async function waitFor(check: () => Promise<boolean> | boolean, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

beforeEach(() => {
  state.calls = 0
  state.mode = 'hold'
  state.tools = {}
  state.cardStatus.clear()
})

async function settle(built: BuiltApp, cardId: string, status: 'done' | 'failed' | 'cancelled'): Promise<void> {
  state.cardStatus.set(cardId, status)
  built.tasks.setStatus(built.db.task(cardId)!, status)
}

describe('cards in the main chat', () => {
  it('replays the cards dispatched in a round with their current status', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    const round = 'round-cards'
    built.db.createRound(round, main.id)
    const first = await built.tasks.dispatch(main, session, round, '做网页', '做一个网页')
    const second = await built.tasks.dispatch(main, session, round, '做表格', '做一个表格')
    await settle(built, first.taskId, 'done')
    await settle(built, second.taskId, 'failed')

    built.db.replaceSteps(first.taskId, ['一', '二'])
    built.db.updateStep(first.taskId, built.db.steps(first.taskId)[0]!.id, { status: 'done' })
    const history = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/history`, headers: { cookie } })
    const row = (history.json().rounds as { round: { id: string }; tasks: { id: string; title: string; status: string; done?: number; total?: number }[] }[]).find((entry) => entry.round.id === round)!
    expect(row.tasks.map((card) => [card.title, card.status])).toEqual([['做网页', 'done'], ['做表格', 'failed']])
    expect(row.tasks[0]).toMatchObject({ done: 1, total: 2 })
    expect(row.tasks[1]!.done).toBeUndefined()
  })

  it('feeds status and plan progress as task.card on the dispatching round only', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    const round = 'round-feed'
    built.db.createRound(round, main.id)
    const card = await built.tasks.dispatch(main, session, round, '做网页', '做一个网页')
    await waitFor(() => state.calls >= 1)

    const plan = state.tools['plan_update']!
    await plan.execute({ steps: ['一', '二', '三'] }, { toolCallId: 'p1' })
    const steps = built.db.steps(card.taskId)
    await plan.execute({ stepId: steps[0]!.id, status: 'done' }, { toolCallId: 'p2' })
    await plan.execute({ stepId: steps[1]!.id, status: 'done' }, { toolCallId: 'p3' })

    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/events/history`, headers: { cookie } })
    const rows = events.json().events as { kind: string; payload: Record<string, unknown> }[]
    const cards = rows.filter((row) => row.kind === 'task.card')
    expect(cards.length).toBeGreaterThanOrEqual(3)
    expect(cards.every((row) => row.payload.roundId === round && row.payload.cardId === card.taskId)).toBe(true)
    expect(cards.at(-1)!.payload).toMatchObject({ done: 2, total: 3, status: 'running' })
    expect(rows.filter((row) => row.kind === 'task.status')).toEqual([])
    expect(rows.filter((row) => row.kind === 'plan.updated')).toEqual([])
  })

  it('does not feed again when the plan text changes but progress stays', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    const round = 'round-detail'
    built.db.createRound(round, main.id)
    const card = await built.tasks.dispatch(main, session, round, '做网页', '做一个网页')
    await waitFor(() => state.calls >= 1)
    const plan = state.tools['plan_update']!
    await plan.execute({ steps: ['一', '二'] }, { toolCallId: 'p1' })
    const step = built.db.steps(card.taskId)[0]!
    const before = (await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/events/history`, headers: { cookie } })).json().events.filter((row: { kind: string }) => row.kind === 'task.card').length
    await plan.execute({ stepId: step.id, status: 'running', detail: '正在做' }, { toolCallId: 'p2' })
    const after = (await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/events/history`, headers: { cookie } })).json().events.filter((row: { kind: string }) => row.kind === 'task.card').length
    expect(after).toBe(before)
  })

  it('feeds skipped steps as progress', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    const round = 'round-skip'
    built.db.createRound(round, main.id)
    const card = await built.tasks.dispatch(main, session, round, '做网页', '做一个网页')
    await waitFor(() => state.calls >= 1)
    const plan = state.tools['plan_update']!
    await plan.execute({ steps: ['一', '二'] }, { toolCallId: 'p1' })
    await plan.execute({ stepId: built.db.steps(card.taskId)[0]!.id, status: 'skipped' }, { toolCallId: 'p2' })
    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/events/history`, headers: { cookie } })
    const last = (events.json().events as { kind: string; payload: { done?: number; total?: number } }[]).filter((row) => row.kind === 'task.card').at(-1)!
    expect(last.payload).toMatchObject({ done: 1, total: 2 })
  })

  it('keeps side parents off the event', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const side = await built.tasks.create(session, { prompt: '旁聊' })
    const round = 'round-side'
    built.db.createRound(round, side.id)
    built.tasks.setStatus(built.db.task(side.id)!, 'done')
    await built.tasks.dispatch(side, session, round, '做网页', '做一个网页')
    await waitFor(() => state.calls >= 1)
    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${side.id}/events/history`, headers: { cookie } })
    expect((events.json().events as { kind: string }[]).filter((row) => row.kind === 'task.card')).toEqual([])
  })

  it('says the first title on the running card, not the prompt sentence', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    const round = 'round-title'
    built.db.createRound(round, main.id)
    await built.tasks.dispatch(main, session, round, '茶饮观察', '把这三种茶做成网页')
    await waitFor(() => state.calls >= 1)
    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/events/history`, headers: { cookie } })
    const first = (events.json().events as { kind: string; payload: Record<string, unknown> }[]).find((row) => row.kind === 'task.card' && row.payload.status === 'running')!
    expect(first.payload.title).toBe('茶饮观察')
  })

  it('feeds a failed card when the model throws', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    const round = 'round-throw'
    built.db.createRound(round, main.id)
    state.mode = 'throw'
    const card = await built.tasks.dispatch(main, session, round, '做网页', '做一个网页')
    await waitFor(async () => built.db.task(card.taskId)?.status === 'failed')
    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/events/history`, headers: { cookie } })
    const rows = (events.json().events as { kind: string; payload: Record<string, unknown> }[]).filter((row) => row.kind === 'task.card')
    expect(rows.some((row) => row.payload.status === 'failed')).toBe(true)
  })

  it('feeds interrupted cards on restart', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const main = built.db.ensureMainTask(owner.id)
    built.db.createTask({ id: 'stale-card', userId: owner.id, kind: 'task', parentId: main.id, batchId: 'round-boot', title: '做网页', prompt: '做一个网页', status: 'running' })
    built.tasks.recover()
    await waitFor(async () => built.db.task('stale-card')?.status === 'interrupted')
    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/events/history`, headers: { cookie } })
    const rows = (events.json().events as { kind: string; payload: Record<string, unknown> }[]).filter((row) => row.kind === 'task.card')
    expect(rows.some((row) => row.payload.status === 'interrupted')).toBe(true)
  })

  it('keeps task cards out of a side history read by another project member', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const peer = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie }, payload: { username: 'peer', password: 'password-123' } })
    const peerId = (peer.json() as { user: { id: string } }).user.id
    built.db.createProject({ id: 'p1', ownerId: owner.id, name: '项目', description: '', requirements: '', icon: '', color: '' })
    built.db.addProjectMember('p1', peerId, 'read')
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'peer', password: 'password-123' } })
    const peerCookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
    built.db.createTask({ id: 'side-p', userId: owner.id, kind: 'side', parentId: built.db.ensureMainTask(owner.id).id, projectId: 'p1', title: '旁聊', prompt: 'x', status: 'done' })
    built.db.createRound('side-round', 'side-p')
    const card = await built.tasks.dispatch(built.db.task('side-p')!, { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never, 'side-round', '做网页', '做一个网页')
    await waitFor(() => state.calls >= 1)

    // Only the main chat carries cards; a side chat never does, so a project
    // member reading it sees no titles or statuses of the owner's cards.
    const mine = await built.app.inject({ method: 'GET', url: `/api/tasks/side-p/history`, headers: { cookie } })
    expect((mine.json().rounds[0] as { tasks?: unknown[] }).tasks).toBeUndefined()
    const theirs = await built.app.inject({ method: 'GET', url: `/api/tasks/side-p/history`, headers: { cookie: peerCookie } })
    expect((theirs.json().rounds[0] as { tasks?: unknown[] }).tasks).toBeUndefined()
    expect(card.taskId).not.toBe('')
  })

  it('names a cancelled card once', async () => {
    const { built, cookie, userId } = await harness()
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const main = built.db.ensureMainTask(owner.id)
    const round = 'round-stop'
    built.db.createRound(round, main.id)
    const card = await built.tasks.dispatch(main, session, round, '查资料', '查一下资料')
    await waitFor(() => state.calls >= 1)
    await settle(built, card.taskId, 'cancelled')

    const events = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/events/history`, headers: { cookie } })
    const cards = (events.json().events as { kind: string; payload: Record<string, unknown> }[]).filter((row) => row.kind === 'task.card')
    expect(cards.filter((row) => row.payload.status === 'cancelled')).toHaveLength(1)
  })
})
