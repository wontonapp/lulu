import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

interface Turn {
  taskId: string
  system: string
}

const state: { reply: string; runs: Turn[]; onRun?: (taskId: string) => Promise<void> } = {
  reply: '好的',
  runs: [],
}

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async (input: {
    taskId: string
    prompt?: unknown
    prelude?: { content: string | { type: string; text?: string }[] }[]
    hooks: { assistantStart(): Promise<string>; assistantToken(text: string): Promise<void>; assistantEnd(id?: string): Promise<void>; setFinished(summary: string): void; signal: AbortSignal }
  }) => {
    state.runs.push({ taskId: input.taskId, system: (input.prelude?.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n') ?? '') + '\n' + (typeof input.prompt === 'string' ? input.prompt : '') })
    await state.onRun?.(input.taskId)
    await input.hooks.assistantStart()
    await input.hooks.assistantToken(state.reply)
    await input.hooks.assistantEnd()
    input.hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const apps: BuiltApp[] = []
let dir = ''

async function harness(): Promise<BuiltApp> {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-side-sync-'))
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
      defaultQuota: { maxConcurrentTasks: 4, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
      execUrl: 'http://127.0.0.1:1',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  return built
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function login(built: BuiltApp, username: string, password = 'password-123'): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password } })
  expect(response.statusCode, response.body).toBe(200)
  return cookieOf(response.headers['set-cookie'])
}

async function admin(built: BuiltApp): Promise<string> {
  return login(built, 'admin', 'admin-password-1')
}

async function user(built: BuiltApp, adminCookie: string, username: string): Promise<string> {
  const created = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: adminCookie },
    payload: { username, password: 'password-123', displayName: username },
  })
  expect(created.statusCode, created.body).toBe(201)
  return login(built, username)
}

function userId(built: BuiltApp, username: string): string {
  return (built.db.raw.prepare('SELECT id FROM users WHERE username = ?').get(username) as { id: string }).id
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 300 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
  expect(check(), label).toBe(true)
}

/** A finished side chat written straight to the database (no Agent run). */
function sideChat(built: BuiltApp, owner: string, title: string, parentId: string, progress = '', updatedAt?: number): string {
  const id = crypto.randomUUID()
  const now = updatedAt ?? Date.now()
  built.db.createTask({ id, userId: owner, kind: 'side', parentId, title, prompt: title, status: 'done' })
  if (progress !== '' || updatedAt !== undefined) {
    built.db.raw
      .prepare('UPDATE tasks SET progress_text = ?, updated_at = ? WHERE id = ?')
      .run(progress, now, id)
  }
  return id
}

async function mainMessage(built: BuiltApp, cookie: string, mainId: string, text: string): Promise<void> {
  const response = await built.app.inject({ method: 'POST', url: `/api/tasks/${mainId}/messages`, headers: { cookie }, payload: { text } })
  expect(response.statusCode, response.body).toBe(202)
}

beforeEach(() => {
  state.reply = '好的'
  state.runs = []
  state.onRun = undefined
})

afterEach(async () => {
  for (const built of apps.splice(0)) await built.app.close().catch(() => undefined)
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('side chats and the main chat', () => {

  it('names a new side chat from the first sentence', async () => {
    const built = await harness()
    const alice = await user(built, await admin(built), 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/agent/chats', headers: { cookie: alice } })
    const id = created.json().chat.id as string
    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie: alice }, payload: { text: '  第一句\n第二句  ' } })
    expect(sent.statusCode, sent.body).toBe(202)
    expect(built.db.task(id)?.title).toBe('第一句')
  })

  it('waits for real words before naming a side chat', async () => {
    const built = await harness()
    const alice = await user(built, await admin(built), 'alice')
    const created = await built.app.inject({ method: 'POST', url: '/api/agent/chats', headers: { cookie: alice } })
    const id = created.json().chat.id as string
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie: alice }, payload: { text: '  \n  ' } })
    expect(built.db.task(id)?.title).toBe('')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie: alice }, payload: { text: '后来这句' } })
    expect(built.db.task(id)?.title).toBe('后来这句')
  })
  it('gives the main Agent a recent side-chat directory with only the last 10, 7 days, alive and own', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = userId(built, 'alice')
    const main = built.db.ensureMainTask(aliceId)

    const old = sideChat(built, aliceId, '八天前的临时会话', main.id, '交付了「旧网页」', Date.now() - 8 * 86_400_000)
    const gone = sideChat(built, aliceId, '删掉的临时会话', main.id)
    built.db.raw.prepare('UPDATE tasks SET deleted_at = ? WHERE id = ?').run(Date.now(), gone)
    const made: string[] = []
    for (let i = 1; i <= 12; i += 1) made.push(sideChat(built, aliceId, `临时会话 ${i}`, main.id, `交付了「第${i}件」`, Date.now() - 12_000 + i))
    await user(built, adminCookie, 'bob')
    const bobId = userId(built, 'bob')
    const foreign = sideChat(built, bobId, '别人的临时会话', built.db.ensureMainTask(bobId).id)
    const card = crypto.randomUUID()
    built.db.createTask({ id: card, userId: aliceId, kind: 'task', parentId: main.id, title: '任务卡', prompt: '任务卡', status: 'done' })

    await mainMessage(built, alice, main.id, '在吗')
    await waitFor(() => state.runs.length >= 1, 'main run')
    const system = state.runs[0]!.system

    expect(system).toContain('临时会话目录')
    for (const id of made.slice(-10)) expect(system).toContain(id)
    expect(system).not.toContain(made[0])
    expect(system).not.toContain(made[1])
    expect(system).not.toContain(old)
    expect(system).not.toContain(gone)
    expect(system).not.toContain(foreign)
    expect(system).not.toContain(card)
    expect(system).toContain('交付了「第12件」')
    expect(system).toContain('临时会话 12')
    expect(system.length).toBeLessThan(1_200)
  })

  it('reports a side-round deliverable to the main chat without starting a run there', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = userId(built, 'alice')
    const main = built.db.ensureMainTask(aliceId)
    state.onRun = async (taskId) => {
      const task = built.db.task(taskId)!
      if (task.kind !== 'side') return
      const id = crypto.randomUUID()
      built.db.addDeliverable({ id, taskId, path: 'deliverables/海报.html', name: '海报网页', size: 120, mime: 'text/html' })
      await built.tasks.emit(taskId, 'deliverable.created', { taskId, deliverableId: id, name: '海报网页', path: 'deliverables/海报.html', size: 120, mime: 'text/html' })
    }

    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '做一张周末海报' } })
    expect([201, 202]).toContain(created.statusCode)
    const sideId = created.json().task.id as string
    await waitFor(() => built.db.task(sideId)?.status === 'done', 'side done')
    await new Promise((resolve) => setTimeout(resolve, 200))
    built.notifier.flush()
    const noticeRound = built.db.rounds(main.id).at(-1)!
    const notice = built.db.bubbles(noticeRound.id).find((row) => row.type === 'text')!
    expect(notice.text).toContain('海报网页')
    expect(notice.text).not.toContain('做好了')
    expect(noticeRound.ref_task_id).toBe(sideId)
    expect(built.db.rounds(sideId).map((row) => row.id)).not.toContain(noticeRound.id)
    expect(built.db.bubbles(noticeRound.id).some((bubble) => bubble.type === 'deliverable' && bubble.text === '海报网页')).toBe(true)
    // Only the side run happened; the notice did not wake the main Agent.
    expect(state.runs.map((run) => run.taskId)).toEqual([sideId])
  })

  it('stays quiet when a side round produced nothing', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = userId(built, 'alice')
    const main = built.db.ensureMainTask(aliceId)

    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '说句话' } })
    const sideId = created.json().task.id as string
    await waitFor(() => built.db.task(sideId)?.status === 'done', 'side done')
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(built.db.messages(main.id).filter((row) => row.role === 'assistant')).toEqual([])
  })

  it('sends the last assistant line when a tool split the round', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = userId(built, 'alice')
    const main = built.db.ensureMainTask(aliceId)
    state.reply = '我先查一下'

    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '查完再说' } })
    const sideId = created.json().task.id as string
    await waitFor(() => built.db.task(sideId)?.status === 'done', 'side done')
    const first = built.db.messages(sideId).find((row) => row.role === 'assistant')!
    built.db.addMessage({ id: 'final', taskId: sideId, role: 'assistant', text: '查到了，是这个', roundId: first.round_id!, seq: built.db.nextMessageSeq(sideId) })

    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${sideId}/to-main`, headers: { cookie: alice }, payload: { roundId: first.round_id } })
    expect(sent.statusCode, sent.body).toBe(200)
    const notice = built.db.messages(main.id).filter((row) => row.role === 'assistant').at(-1)!
    expect(notice.text).toContain('查到了，是这个')
    expect(notice.text).not.toContain('我先查一下')
  })

  it('sends one reply to the main chat once, truncating long text', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const bob = await user(built, adminCookie, 'bob')
    const aliceId = userId(built, 'alice')
    const main = built.db.ensureMainTask(aliceId)
    state.reply = 'x'.repeat(1_000)

    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '写长一点' } })
    const sideId = created.json().task.id as string
    await waitFor(() => built.db.task(sideId)?.status === 'done', 'side done')
    const round = built.db.messages(sideId).find((row) => row.role === 'assistant')!.round_id!

    const denied = await built.app.inject({ method: 'POST', url: `/api/tasks/${sideId}/to-main`, headers: { cookie: bob }, payload: { roundId: round } })
    expect(denied.statusCode).toBe(403)

    const first = await built.app.inject({ method: 'POST', url: `/api/tasks/${sideId}/to-main`, headers: { cookie: alice }, payload: { roundId: round } })
    expect(first.statusCode, first.body).toBe(200)
    const again = await built.app.inject({ method: 'POST', url: `/api/tasks/${sideId}/to-main`, headers: { cookie: alice }, payload: { roundId: round } })
    expect(again.statusCode).toBe(409)

    const notices = built.db.messages(main.id).filter((row) => row.role === 'assistant')
    expect(notices).toHaveLength(1)
    expect(notices[0]!.text).toContain('从临时会话「写长一点」带回：')
    expect(notices[0]!.text).toContain('去临时会话看全文')
    expect(notices[0]!.text.length).toBeLessThan(900)
    expect(built.db.round(round)!.sent_to_main).toBe(1)
    expect(built.db.round(notices[0]!.round_id!)!.ref_task_id).toBe(sideId)
  })

  it('starts a side chat from the main summary, on the first run only', async () => {
    const built = await harness()
    const adminCookie = await admin(built)
    const alice = await user(built, adminCookie, 'alice')
    const aliceId = userId(built, 'alice')
    const main = built.db.ensureMainTask(aliceId)
    built.db.saveSummary({ id: crypto.randomUUID(), taskId: main.id, userId: aliceId, text: '在挑周末去哪家咖啡馆', from: 1, to: 4, dataVersion: built.db.dataVersion(aliceId) })

    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice }, payload: { prompt: '顺手做张地图' } })
    const sideId = created.json().task.id as string
    await waitFor(() => built.db.task(sideId)?.status === 'done', 'side done')
    const firstSystem = state.runs.find((run) => run.taskId === sideId)!.system
    expect(firstSystem).toContain('主对话最近在聊')
    expect(firstSystem).toContain('在挑周末去哪家咖啡馆')
    expect(firstSystem).toContain('对外答应')
    expect(firstSystem).not.toContain('不替主人答应')

    await mainMessage(built, alice, sideId, '再改一版')
    await waitFor(() => state.runs.filter((run) => run.taskId === sideId).length === 2, 'second side run')
    const secondSystem = state.runs.filter((run) => run.taskId === sideId)[1]!.system
    expect(secondSystem).not.toContain('主对话最近在聊')
  })
})
