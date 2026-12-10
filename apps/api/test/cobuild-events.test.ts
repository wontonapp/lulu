import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

const cookieOf = (header: string | string[] | undefined): string => ((Array.isArray(header) ? header[0] : header) ?? '').split(';')[0] ?? ''

async function harness() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-events-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'), sessionSecret: 'test-session-secret', previewSecret: 'test-preview-secret',
      adminPasswordFile: passwordFile, modelApiKey: 'test', testDefaults: true,
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    built.app.server.closeAllConnections()
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const admin = cookieOf((await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })).headers['set-cookie'])
  const port = await built.app.listen({ host: '127.0.0.1', port: 0 })
  return { built, admin, port }
}

async function member(built: BuiltApp, name: string): Promise<{ id: string; cookie: string }> {
  const made = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: name, password: 'password-123' } })
  return { id: made.json().user.id as string, cookie: cookieOf(made.headers['set-cookie']) }
}

type Stream = { text: string; abort: AbortController; ready: Promise<void>; done: boolean; closed: () => boolean }

function stream(url: string, cookie: string, headers: Record<string, string> = {}): Stream {
  const abort = new AbortController()
  const out: Stream = { text: '', abort, ready: Promise.resolve(), done: false, closed: () => out.done }
  out.ready = (async () => {
    const response = await fetch(url, { headers: { cookie, accept: 'text/event-stream', ...headers }, signal: abort.signal })
    expect(response.status).toBe(200)
    void (async () => {
      const reader = response.body!.getReader()
      const decoder = new TextDecoder()
      try {
        for (;;) {
          const next = await reader.read()
          if (next.done) { out.done = true; return }
          out.text += decoder.decode(next.value, { stream: true })
        }
      } catch { out.done = true }
    })()
  })()
  return out
}

async function waitFor(check: () => boolean, ms = 5_000): Promise<void> {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: ms, interval: 20 })
}

describe('cobuild event stream', () => {
  it('delivers every participant action to the build, not to another build', async () => {
    const { built, admin, port } = await harness()
    const alice = await member(built, 'alice')
    const bob = await member(built, 'bob')
    const carol = await member(built, 'carol')
    const firstTask = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '共建一' } })).json().task.id as string
    const secondTask = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '共建二' } })).json().task.id as string
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, created_at, updated_at) VALUES ('b1', '一', '', 'long', 0, 'live', ?, 0, 0)").run(firstTask)
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, created_at, updated_at) VALUES ('b2', '二', '', 'long', 0, 'live', ?, 0, 0)").run(secondTask)
    const card = (await built.app.inject({ method: 'POST', url: '/api/cobuild/b1/cards', headers: { cookie: bob.cookie }, payload: { type: 'feature', title: '加提示', goal: '有提示', acceptance: '看得到', paths: ['public/**'], size: 'S' } })).json().card.id as string
    const second = (await built.app.inject({ method: 'POST', url: '/api/cobuild/b1/cards', headers: { cookie: bob.cookie }, payload: { type: 'bugfix', title: '修提示', goal: '提示正常', acceptance: '正常', paths: ['public/**'], size: 'S' } })).json().card.id as string
    const third = (await built.app.inject({ method: 'POST', url: '/api/cobuild/b1/cards', headers: { cookie: bob.cookie }, payload: { type: 'bugfix', title: '再修提示', goal: '并进去', acceptance: '正常', paths: ['public/**'], size: 'S' } })).json().card.id as string
    const vote = built.votes.open('b1', { kind: 'direction', options: [{ label: '甲', description: '走甲' }, { label: '乙', description: '走乙' }] })

    const a = stream(`${port}/api/cobuild/b1/events`, alice.cookie)
    const c = stream(`${port}/api/cobuild/b2/events`, carol.cookie)
    await Promise.all([a.ready, c.ready])
    closers.push(async () => { a.abort.abort(); c.abort.abort() })

    expect((await built.app.inject({ method: 'POST', url: `/api/cobuild/b1/cards/${card}/like`, headers: { cookie: bob.cookie } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: `/api/cobuild/b1/cards/${card}/like`, headers: { cookie: bob.cookie } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: `/api/cobuild/b1/cards/${card}/notes`, headers: { cookie: bob.cookie }, payload: { text: '这里再清楚点' } })).statusCode).toBe(201)
    expect((await built.app.inject({ method: 'POST', url: `/api/cobuild/votes/${vote.id}/ballot`, headers: { cookie: bob.cookie }, payload: { optionId: (JSON.parse(vote.options) as { id: string }[])[0]!.id } })).statusCode).toBe(200)
    const hinted: string[] = []
    built.userEvents.subscribe(alice.id, 0, (events) => { for (const event of events) if (event.kind === 'cobuild') hinted.push((event.payload as { buildId: string }).buildId) })
    built.cobuild.decide('b1', second, 'accept', {})
    built.cobuild.decide('b1', third, 'merge', { intoCardId: second, reason: '重复' })
    built.cobuild.decide('b1', card, 'reject', { reason: '范围太大' })
    built.cobuild.hall('b1', '今晚继续')
    await built.log.append(firstTask, 'cobuild.check', { buildId: 'b1', submissionId: 's1', step: 'tests', status: 'fail', detail: '一条没过' })
    await built.log.append(firstTask, 'task.notice', { taskId: firstTask, text: '内部' })
    await built.log.append(firstTask, 'cobuild.abuse', { buildId: 'b1', submissionId: 's1', status: 'reported' })
    await built.log.append(firstTask, 'cobuild.model_use', { buildId: 'b1', taskId: firstTask, role: 'lead', providerName: 'p', model: 'm' })
    await built.log.append(secondTask, 'cobuild.check', { buildId: 'b2', submissionId: 'other', step: 'tests', status: 'pass' })

    await waitFor(() => ['cobuild.card', 'cobuild.card_note', 'cobuild.vote', 'cobuild.check'].every((kind) => a.text.includes(`"kind":"${kind}"`)))
    await waitFor(() => c.text.includes('"submissionId":"other"'))
    await waitFor(() => hinted.includes('b1'))
    expect((a.text.match(/"status":"like"/g) ?? []).length).toBe(1)
    expect(a.text).toContain('"status":"open"')
    expect(a.text).toContain('"status":"rejected"')
    expect(a.text).toContain('"status":"done"')
    expect(a.text).toContain(`"cardId":"${second}","status":"updated"`)
    expect(a.text).toContain('"status":"ballot"')
    expect(a.text).toContain('"counts":')
    expect(a.text).not.toContain('"submissionId":"other"')
    expect(c.text).not.toContain('"submissionId":"s1"')
    expect(a.text).not.toContain('"kind":"task.notice"')
    expect(a.text).not.toContain('"kind":"cobuild.abuse"')
    expect(a.text).not.toContain('"kind":"cobuild.model_use"')
  }, 20_000)

  it('keeps a draft build for admins only', async () => {
    const { built, admin, port } = await harness()
    const alice = await member(built, 'alice')
    const task = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '草稿' } })).json().task.id as string
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, created_at, updated_at) VALUES ('draft', '草稿', '', 'long', 0, 'draft', ?, 0, 0)").run(task)
    expect((await built.app.inject({ method: 'GET', url: '/api/cobuild/draft/events' })).statusCode).toBe(401)
    expect((await built.app.inject({ method: 'GET', url: '/api/cobuild/draft/events', headers: { cookie: alice.cookie } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: '/api/cobuild/draft', headers: { cookie: admin } })).json().build.buildTaskId).toBe(task)
    const mine = stream(`${port}/api/cobuild/draft/events`, admin)
    await mine.ready
    closers.push(async () => mine.abort.abort())
    await built.log.append(task, 'cobuild.hall', { buildId: 'draft', summary: '内部草稿' })
    await waitFor(() => mine.text.includes('"summary":"内部草稿"'))
  }, 20_000)
  it('replays the gap from Last-Event-ID', async () => {
    const { built, admin, port } = await harness()
    const alice = await member(built, 'alice')
    const bob = await member(built, 'bob')
    const task = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '续传' } })).json().task.id as string
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, created_at, updated_at) VALUES ('b1', '一', '', 'long', 0, 'live', ?, 0, 0)").run(task)
    const card = (await built.app.inject({ method: 'POST', url: '/api/cobuild/b1/cards', headers: { cookie: bob.cookie }, payload: { type: 'feature', title: '加提示', goal: '有提示', acceptance: '看得到', paths: ['public/**'], size: 'S' } })).json().card.id as string
    const first = stream(`${port}/api/cobuild/b1/events`, alice.cookie)
    await first.ready
    await built.app.inject({ method: 'POST', url: `/api/cobuild/b1/cards/${card}/like`, headers: { cookie: bob.cookie } })
    await waitFor(() => /id: [^:]+:\d+/.test(first.text))
    const cursor = /id: ([^\n]+)/.exec(first.text)![1]!
    first.abort.abort()
    await built.app.inject({ method: 'POST', url: `/api/cobuild/b1/cards/${card}/notes`, headers: { cookie: bob.cookie }, payload: { text: '第一条' } })
    await built.app.inject({ method: 'POST', url: `/api/cobuild/b1/cards/${card}/notes`, headers: { cookie: bob.cookie }, payload: { text: '第二条' } })
    const again = stream(`${port}/api/cobuild/b1/events`, alice.cookie, { 'last-event-id': cursor })
    await again.ready
    closers.push(async () => again.abort.abort())
    await waitFor(() => (again.text.match(/cobuild.card_note/g) ?? []).length === 2)
    expect(again.text).not.toContain('event: resync')
  }, 20_000)

  it('evicts the oldest stream over the per-user limit', async () => {
    const { built, admin, port } = await harness()
    const alice = await member(built, 'alice')
    const task = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '上限' } })).json().task.id as string
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, created_at, updated_at) VALUES ('b1', '一', '', 'long', 0, 'live', ?, 0, 0)").run(task)
    const all = Array.from({ length: 65 }, () => stream(`${port}/api/cobuild/b1/events`, alice.cookie))
    await Promise.all(all.map((one) => one.ready))
    closers.push(async () => { for (const one of all) one.abort.abort() })
    await waitFor(() => all[0]!.closed())
    expect(all[0]!.text).toContain('event: evicted')
    expect(all[64]!.closed()).toBe(false)
  }, 20_000)

  it('closes a draft stream when the session dies or the admin is demoted', async () => {
    const { built, admin, port } = await harness()
    const task = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '草稿' } })).json().task.id as string
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, created_at, updated_at) VALUES ('draft', '草稿', '', 'long', 0, 'draft', ?, 0, 0)").run(task)
    const adminId = built.db.userByUsername('admin')!.id
    const demoted = stream(`${port}/api/cobuild/draft/events`, admin)
    const expired = stream(`${port}/api/cobuild/draft/events`, admin)
    await Promise.all([demoted.ready, expired.ready])
    closers.push(async () => { demoted.abort.abort(); expired.abort.abort() })
    built.db.raw.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(adminId)
    built.db.deleteUserSessions(adminId)
    await waitFor(() => demoted.closed() && expired.closed(), 40_000)
  }, 45_000)

  it('broadcasts hall changes only to live /api/events subscribers and skips drafts', async () => {
    const { built, port } = await harness()
    const alice = await member(built, 'alice')
    const offline = await member(built, 'offline')
    const task = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: alice.cookie }, payload: { prompt: '大厅' } })).json().task.id as string
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, created_at, updated_at) VALUES ('live', '一', '', 'long', 0, 'live', ?, 0, 0)").run(task)
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, created_at, updated_at) VALUES ('draft', '草稿', '', 'long', 0, 'draft', ?, 0, 0)").run(task)
    const hall = stream(`${port}/api/events`, alice.cookie)
    await hall.ready
    closers.push(async () => hall.abort.abort())
    built.cobuild.hall('draft', '内部')
    built.cobuild.hall('live', '公开')
    await waitFor(() => hall.text.includes('"buildId":"live"'))
    expect(hall.text).not.toContain('"buildId":"draft"')
    const replay = built.userEvents.subscribe(offline.id, 0, () => undefined).replay
    expect(replay.some((event) => event.kind === 'cobuild')).toBe(false)
  }, 20_000)

  it('sends normal reject and vote decisions on the review channel', async () => {
    const { built, admin, port } = await harness()
    const alice = await member(built, 'alice')
    const bob = await member(built, 'bob')
    const task = (await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie: admin }, payload: { prompt: '审核' } })).json().task.id as string
    built.db.raw.prepare("UPDATE tasks SET cobuild_role = 'lead' WHERE id = ?").run(task)
    built.db.raw.prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, build_task_id, lead_task_id, created_at, updated_at) VALUES ('b1', '一', '', 'long', 0, 'live', ?, ?, 0, 0)").run(task, task)
    const card = (await built.app.inject({ method: 'POST', url: '/api/cobuild/b1/cards', headers: { cookie: bob.cookie }, payload: { type: 'feature', title: '改', goal: '好', acceptance: '行', paths: ['public/**'], size: 'S' } })).json().card.id as string
    built.db.raw.prepare("INSERT INTO cobuild_claims (id, build_id, card_id, user_id, side_task_id, base_commit, claimed_at, deadline_at) VALUES ('k', 'b1', ?, ?, ?, 'x', 0, 0)").run(card, bob.id, task)
    for (const id of ['s1', 's2']) {
      built.db.raw.prepare("INSERT INTO cobuild_submissions (id, build_id, card_id, claim_id, user_id, agent_user_id, branch, base_commit, head_commit, description, status, review_task_id, created_at) VALUES (?, 'b1', ?, 'k', ?, ?, 'b', 'x', 'y', '', 'reviewing', ?, 0)").run(id, card, bob.id, bob.id, task)
    }
    const a = stream(`${port}/api/cobuild/b1/events`, alice.cookie)
    await a.ready
    closers.push(async () => a.abort.abort())
    built.cobuild.reject('s1', task, '不合要求')
    built.cobuild.toVote('s2', task)
    await waitFor(() => a.text.includes('"decision":"reject"') && a.text.includes('"decision":"vote"'))
  }, 20_000)

})
