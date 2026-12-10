import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 60_000 })
import { buildApp, type BuiltApp } from '../src/app.js'

const closers: (() => Promise<void>)[] = []

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; admin: string; dir: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-cold-open-'))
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
      defaultQuota: { maxConcurrentTasks: 2, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { username: 'admin', password: 'admin-password-1' },
  })
  const cookie = cookieOf(login.headers['set-cookie'])
  const admin = built.db.userByUsername('admin')!.id
  return { built, cookie, admin, dir }
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('cold open', () => {
  it('says where to start replaying and carries the opening sentence', async () => {
    const { built, cookie, admin } = await harness()
    const taskId = 'task-a'
    built.db.createTask({ id: taskId, userId: admin, kind: 'main', title: '长对话', prompt: '', status: 'done' })
    // One finished round, then a running one.
    const done = 'round-done'
    built.db.createRound(done, taskId)
    built.db.addMessage({ id: done, taskId, role: 'user', text: '画个鹈鹕', seq: 1 })
    await built.log.append(taskId, 'round.started', { taskId, roundId: done })
    await built.log.append(taskId, 'message.user', { taskId, roundId: done, messageId: done, text: '画个鹈鹕' })
    await built.log.append(taskId, 'round.finished', { taskId, roundId: done, status: 'done', tools: 0, durationMs: 5, ok: true })
    built.db.finishRound(done, 'done', { tools: 0, durationMs: 5, ok: true })

    const idle = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history`, headers: { cookie } })
    expect(idle.statusCode, idle.body).toBe(200)
    expect(idle.json()).toMatchObject({ liveFrom: 3, lastSeq: 3 })
    expect(idle.json().rounds[0].user).toMatchObject({ text: '画个鹈鹕' })

    const running = 'round-running'
    built.db.createRound(running, taskId)
    await built.log.append(taskId, 'round.started', { taskId, roundId: running })
    const busy = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history`, headers: { cookie } })
    expect(busy.json()).toMatchObject({ liveFrom: 4, lastSeq: 4 })
    // The finished round still says done; only the live one is replayed.
    expect(busy.json().rounds.find((row: { round: { id: string } }) => row.round.id === done).round.status).toBe('done')

    await built.log.append(taskId, 'round.finished', { taskId, roundId: running, status: 'done', tools: 0, durationMs: 5, ok: true })
    built.db.finishRound(running, 'done', { tools: 0, durationMs: 5, ok: true })
    const settled = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history`, headers: { cookie } })
    expect(settled.json()).toMatchObject({ liveFrom: 5, lastSeq: 5 })
  })

  it('replays a backlog bigger than one history page without a gap', async () => {
    const { built, cookie, admin } = await harness()
    const taskId = 'task-b'
    built.db.createTask({ id: taskId, userId: admin, kind: 'side', title: '积压', prompt: '', status: 'running' })
    for (let index = 1; index <= 3_000; index += 1) {
      await built.log.append(taskId, 'log', { level: 'info', message: String(index) })
    }
    const response = await built.app.inject({
      method: 'GET',
      url: `/api/tasks/${taskId}/events?after=0&until=3000`,
      headers: { cookie, accept: 'text/event-stream' },
    })
    expect(response.statusCode).toBe(200)
    const ids = [...response.body.matchAll(/^id: (?:[^:\n]+:)?(\d+)$/gm)].map((match) => Number(match[1]))
    expect(ids).toHaveLength(3_000)
    expect(ids.at(0)).toBe(1)
    expect(ids.at(-1)).toBe(3_000)
    for (let index = 1; index < ids.length; index += 1) expect(ids[index]).toBe(ids[index - 1]! + 1)
  }, 120_000)

  it('puts liveFrom on the task detail the workspace opens', async () => {
    const { built, cookie, admin } = await harness()
    const taskId = 'task-c'

    built.db.createTask({ id: taskId, userId: admin, kind: 'side', title: '详情', prompt: '', status: 'running' })
    const roundId = 'round-c'
    built.db.createRound(roundId, taskId)
    await built.log.append(taskId, 'round.started', { taskId, roundId })
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
    expect(detail.statusCode, detail.body).toBe(200)
    expect(detail.json()).toMatchObject({ liveFrom: 1, lastSeq: 1 })
  })

  it('replays the round whose question is still unanswered', async () => {
    const { built, cookie, admin } = await harness()
    const taskId = 'task-ask'
    built.db.createTask({ id: taskId, userId: admin, kind: 'task', title: '等回答', prompt: '', status: 'done' })
    const earlier = 'round-earlier'
    built.db.createRound(earlier, taskId)
    await built.log.append(taskId, 'round.started', { taskId, roundId: earlier })
    await built.log.append(taskId, 'round.finished', { taskId, roundId: earlier, status: 'done', tools: 0, durationMs: 5, ok: true })
    built.db.finishRound(earlier, 'done', { tools: 0, durationMs: 5, ok: true })
    const asked = 'round-asked'
    built.db.createRound(asked, taskId)
    const started = await built.log.append(taskId, 'round.started', { taskId, roundId: asked })
    await built.log.append(taskId, 'ask.user', { taskId, roundId: asked, questionId: 'q1', question: '用哪个颜色？', options: ['暖色', '冷色'] })
    const finished = await built.log.append(taskId, 'round.finished', { taskId, roundId: asked, status: 'done', tools: 1, durationMs: 5, ok: true })
    built.db.finishRound(asked, 'done', { tools: 1, durationMs: 5, ok: true })
    built.db.setTaskStatus(taskId, 'waiting_user')

    for (const url of [`/api/tasks/${taskId}`, `/api/tasks/${taskId}/history`]) {
      const waiting = await built.app.inject({ method: 'GET', url, headers: { cookie } })
      expect(waiting.statusCode, waiting.body).toBe(200)
      expect(waiting.json().liveFrom).toBe(started.seq)
    }

    // Once the task is no longer waiting, the settled round comes from the table again.
    built.db.setTaskStatus(taskId, 'done')
    const settled = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}`, headers: { cookie } })
    expect(settled.json().liveFrom).toBe(finished.seq)
  })

  it('keeps liveFrom scoped to the owner', async () => {
    const { built, cookie, admin } = await harness()
    const taskId = 'task-d'
    built.db.createTask({ id: taskId, userId: admin, kind: 'main', title: '私有', prompt: '', status: 'done' })
    const other = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'bob', password: 'bob-password' } })
    const bob = cookieOf(other.headers['set-cookie'])
    const response = await built.app.inject({ method: 'GET', url: `/api/tasks/${taskId}/history`, headers: { cookie: bob } })
    expect(response.statusCode).toBe(404)
  })
})

describe('settled rounds', () => {
  it('closes rounds a restart killed', async () => {
    const { built, admin } = await harness()
    const taskId = 'task-r'
    built.db.createTask({ id: taskId, userId: admin, kind: 'side', title: '重启', prompt: '', status: 'running' })
    const roundId = 'round-r'
    built.db.createRound(roundId, taskId)
    await built.log.append(taskId, 'round.started', { taskId, roundId })
    const settled = built.db.restartInterrupted()
    expect(settled.rounds.map((round) => round.roundId)).toContain(roundId)
    expect(built.db.round(roundId)?.status).toBe('failed')
  })

  it('closes the round of a queued message when the task is cancelled', async () => {
    const { built, cookie, admin } = await harness()
    const taskId = 'task-q'
    built.db.createTask({ id: taskId, userId: admin, kind: 'side', title: '排队', prompt: '', status: 'queued' })
    const roundId = 'round-q'
    built.db.createRound(roundId, taskId)
    await built.log.append(taskId, 'round.started', { taskId, roundId })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/stop`, headers: { cookie } })
    expect(built.db.round(roundId)?.status).toBe('cancelled')
  })
})
