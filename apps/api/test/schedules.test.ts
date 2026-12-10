import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks, prelude, prompt }: { hooks: { setFinished(summary: string): void }; prelude?: { content: string | { type: string; text?: string }[] }[]; prompt?: unknown }) => {
    seen.push((prelude?.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => p.text ?? '').join(''))).join('\n') ?? '') + '\n' + (typeof prompt === 'string' ? prompt : ''))
    hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

const closers: (() => Promise<void>)[] = []
const seen: (string | undefined)[] = []

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(extra: Record<string, unknown> = {}): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-schedules-'))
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
      ...extra,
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
  return { built, cookie: cookieOf(login.headers['set-cookie']) }
}

async function waitFor(check: () => boolean, ms = 4_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('scheduled tasks', () => {
  it('copies source attachments when STORAGE_ROOT itself is a symlink', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'atelier-schedules-root-'))
    const link = path.join(outside, 'storage')
    await mkdir(path.join(outside, 'real'))
    await symlink(path.join(outside, 'real'), link)
    const { built, cookie } = await harness({ storageRoot: link })
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: 'src' } })
    const id = created.json().task.id as string
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/files/mkdir`, headers: { cookie }, payload: { path: 'uploads' } })
    const dir = built.tasks.deps.paths.task(built.db.task(id)!.user_id, id)
    await writeFile(path.join(dir, 'uploads', 'a.txt'), 'A')
    await built.app.inject({ method: 'POST', url: `/api/tasks/${id}/messages`, headers: { cookie }, payload: { text: 'file', attachments: ['uploads/a.txt'] } })
    const made = await built.app.inject({ method: 'POST', url: '/api/schedules', headers: { cookie }, payload: { prompt: 'again', cron: '0 9 * * *', sourceTaskId: id } })
    expect(made.statusCode, made.body).toBe(201)
    const scheduleId = made.json().schedule.id as string
    expect(await readFile(path.join(link, '.meta', 'schedules', built.db.task(id)!.user_id, scheduleId, 'uploads', 'a.txt'), 'utf8')).toBe('A')
  })

  it('validates cron and computes the next run', async () => {
    const { built, cookie } = await harness()
    const bad = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: 'x', cron: '61 * * * *' },
    })
    expect(bad.statusCode).toBe(400)

    const created = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: '每天汇报', cron: '0 9 * * *', timezone: 'Asia/Shanghai' },
    })
    expect(created.statusCode).toBe(201)
    const schedule = created.json().schedule
    expect(schedule.nextRunAt).toBeTruthy()
    expect(schedule.status).toBe('active')
  })

  it('refuses a snapshot directory that became a symlink outside', async () => {
    const { built, cookie } = await harness()
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers: { cookie },
      payload: { prompt: '带附件', attachments: ['uploads/leak.txt'] },
    })
    const taskId = created.json().task.id as string
    const taskDir = built.tasks.deps.paths.task(built.db.task(taskId)!.user_id, taskId)
    await mkdir(path.join(taskDir, 'uploads'), { recursive: true })
    await writeFile(path.join(taskDir, 'uploads', 'leak.txt'), 'inside')

    const schedule = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: '每天跑', cron: '0 9 * * *', sourceTaskId: taskId },
    })
    const id = schedule.json().schedule.id as string
    const row = built.db.schedule(id)!
    const snapshot = built.tasks.deps.paths.scheduleFiles(row.user_id, row.id)
    // Replace the snapshot dir with a link to a prepared outside directory.
    const outside = await mkdtemp(path.join(os.tmpdir(), 'snapshot-out-'))
    closers.push(async () => rm(outside, { recursive: true, force: true }))
    await writeFile(path.join(outside, 'leak.txt'), 'host')
    await rm(snapshot, { recursive: true, force: true })
    await symlink(outside, snapshot)

    const run = await built.app.inject({ method: 'POST', url: `/api/schedules/${id}/run`, headers: { cookie } })
    expect(run.statusCode).toBe(409)
    expect(run.json().error.message).toContain('snapshot')
  })

  it('runs a leftover guest schedule', async () => {
    const { built } = await harness()
    const guestId = randomUUID()
    built.db.createUser({
      id: guestId,
      username: `guest-${guestId.slice(0, 6)}`,
      displayName: '游客',
      passwordHash: 'x',
      role: 'member',
      quota: { maxConcurrentTasks: 10, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      anonymous: true,
    })
    built.db.createSchedule({ id: 'guest-schedule', userId: guestId, title: '孤儿', prompt: '孤儿定时', attachments: [], cron: '0 9 * * *', timezone: 'Asia/Shanghai', nextRunAt: Date.now() - 1_000 })

    await built.scheduler.tick()
    expect(built.db.schedule('guest-schedule')!.status).toBe('active')
    expect(built.db.scheduleRuns('guest-schedule', 5)[0]?.status).toBe('created')
  })

  it('runs a due schedule once, records it and notifies on completion', async () => {
    const { built, cookie } = await harness()
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: '定时汇报', title: '早上九点', cron: '0 9 * * *' },
    })
    const id = created.json().schedule.id as string
    built.db.updateSchedule(id, { nextRunAt: Date.now() - 1_000 })

    await built.scheduler.tick()
    const detail = await built.app.inject({ method: 'GET', url: `/api/schedules/${id}`, headers: { cookie } })
    const schedule = detail.json().schedule
    expect(schedule.runs).toHaveLength(1)
    expect(schedule.runs[0].taskId).toBeTruthy()
    expect(schedule.runs[0].status).toBe('created')
    // The slot moved into the future so the next tick cannot fire it again.
    expect(Date.parse(schedule.nextRunAt)).toBeGreaterThan(Date.now())

    const taskId = schedule.runs[0].taskId as string
    await waitFor(() => built.db.task(taskId)?.status === 'done')
    // The completion notification is written just after the status settles.
    let feed = { json: () => ({ unread: 0, notifications: [] as { kind: string; taskId: string }[] }) }
    const deadline = Date.now() + 4_000
    while (feed.json().unread === 0 && Date.now() < deadline) {
      feed = await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } })
      if (feed.json().unread === 0) await new Promise((resolve) => setTimeout(resolve, 20))
    }
    expect(feed.json().unread).toBe(1)
    expect(feed.json().notifications[0]?.kind).toBe('schedule_done')
    expect(feed.json().notifications[0]?.taskId).toBe(taskId)
  })

  it('scheduled task prompt carries the owner local date', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-12-02T17:40:00Z'))
    try {
      seen.length = 0
      const { built, cookie } = await harness()
      const created = await built.app.inject({
        method: 'POST',
        url: '/api/schedules',
        headers: { cookie },
        payload: { prompt: '播报', cron: '0 9 * * *' },
      })
      const id = created.json().schedule.id as string
      expect((await built.app.inject({ method: 'POST', url: `/api/schedules/${id}/run`, headers: { cookie } })).statusCode).toBe(202)
      await waitFor(() => seen.length === 1)
      expect(seen[0]).toContain('现在是 2026-12-03 星期四 01:40（北京时间，UTC+8）')
    } finally {
      vi.useRealTimers()
    }
  })

  it('pause stops due runs; run-now works while paused', async () => {
    const { built, cookie } = await harness()
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: 'x', cron: '0 9 * * *' },
    })
    const id = created.json().schedule.id as string
    const paused = await built.app.inject({
      method: 'PATCH',
      url: `/api/schedules/${id}`,
      headers: { cookie },
      payload: { status: 'paused' },
    })
    expect(paused.json().schedule.status).toBe('paused')
    expect(paused.json().schedule.nextRunAt).toBeNull()

    const run = await built.app.inject({ method: 'POST', url: `/api/schedules/${id}/run`, headers: { cookie } })
    expect(run.statusCode).toBe(202)
    const detail = await built.app.inject({ method: 'GET', url: `/api/schedules/${id}`, headers: { cookie } })
    expect(detail.json().schedule.runs).toHaveLength(1)
  })

  it('lets admins see schedules but hides them from other members', async () => {
    const { built, cookie } = await harness()
    for (const username of ['member-a', 'member-b']) {
      const created = await built.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { cookie },
        payload: { username, password: 'password-123' },
      })
      expect(created.statusCode).toBe(201)
    }
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'member-a', password: 'password-123' } })
    const memberCookie = cookieOf(login.headers['set-cookie'])
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie: memberCookie },
      payload: { prompt: 'x', cron: '0 9 * * *' },
    })
    const scheduleId = created.json().schedule.id as string
    const asAdmin = await built.app.inject({ method: 'GET', url: `/api/schedules/${scheduleId}`, headers: { cookie } })
    expect(asAdmin.statusCode).toBe(200)

    const loginB = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'member-b', password: 'password-123' } })
    const other = await built.app.inject({
      method: 'GET',
      url: `/api/schedules/${scheduleId}`,
      headers: { cookie: cookieOf(loginB.headers['set-cookie']) },
    })
    expect(other.statusCode).toBe(404)
  })

  it('rejects cron faster than 15 minutes', async () => {
    const { built, cookie } = await harness()
    const fast = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: 'x', cron: '*/10 * * * *' },
    })
    expect(fast.statusCode).toBe(400)
    expect(fast.json().error.message).toContain('最短间隔 15 分钟')

    const ok = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: 'x', cron: '*/15 * * * *' },
    })
    expect(ok.statusCode).toBe(201)
  })

  it('caps active schedules per user', async () => {
    const { built, cookie } = await harness({ maxActiveSchedules: 2 })
    for (let index = 0; index < 2; index += 1) {
      const created = await built.app.inject({
        method: 'POST',
        url: '/api/schedules',
        headers: { cookie },
        payload: { prompt: `x${index}`, cron: '0 9 * * *' },
      })
      expect(created.statusCode).toBe(201)
    }
    const blocked = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: 'third', cron: '0 9 * * *' },
    })
    expect(blocked.statusCode).toBe(429)
    expect(blocked.json().error.message).toContain('最多保留 2 个')

    // A paused one frees the slot, and resuming past the cap is refused.
    const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json().user
    const first = built.db.schedulesByUser(me.id)[0]!
    await built.app.inject({ method: 'PATCH', url: `/api/schedules/${first.id}`, headers: { cookie }, payload: { status: 'paused' } })
    const allowed = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: 'third', cron: '0 9 * * *' },
    })
    expect(allowed.statusCode).toBe(201)
    const resume = await built.app.inject({
      method: 'PATCH',
      url: `/api/schedules/${first.id}`,
      headers: { cookie },
      payload: { status: 'active' },
    })
    expect(resume.statusCode).toBe(429)
  })

  it('toggles once through the patch route', async () => {
    const { built, cookie } = await harness()
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: '体检测试', cron: '0 9 * * *' },
    })
    expect(created.statusCode).toBe(201)
    const id = created.json().schedule.id as string
    expect(built.db.schedule(id)?.once).toBe(0)

    const on = await built.app.inject({ method: 'PATCH', url: `/api/schedules/${id}`, headers: { cookie }, payload: { once: true } })
    expect(on.statusCode).toBe(200)
    expect(built.db.schedule(id)?.once).toBe(1)

    const off = await built.app.inject({ method: 'PATCH', url: `/api/schedules/${id}`, headers: { cookie }, payload: { once: false } })
    expect(off.statusCode).toBe(200)
    expect(built.db.schedule(id)?.once).toBe(0)
  })

  it('skips a slot after the daily run budget and notifies in-site', async () => {
    const { built, cookie } = await harness({ maxScheduleRunsPerDay: 1 })
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: '每天汇报', title: '每天一次', cron: '0 9 * * *' },
    })
    const id = created.json().schedule.id as string

    built.db.updateSchedule(id, { nextRunAt: Date.now() - 1_000 })
    await built.scheduler.tick()
    built.db.updateSchedule(id, { nextRunAt: Date.now() - 500 })
    await built.scheduler.tick()

    const detail = (await built.app.inject({ method: 'GET', url: `/api/schedules/${id}`, headers: { cookie } })).json().schedule
    expect(detail.runs.map((run: { status: string }) => run.status).sort()).toEqual(['created', 'skipped'])
    const skipped = detail.runs.find((run: { status: string }) => run.status === 'skipped')
    expect(skipped?.error).toContain('上限 1 个')
    expect(Date.parse(detail.nextRunAt)).toBeGreaterThan(Date.now())

    const feed = (await built.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } })).json()
    expect(feed.notifications.some((item: { kind: string }) => item.kind === 'schedule_skipped')).toBe(true)
  })

  it('lets admins list every schedule and pause one', async () => {
    const { built, cookie } = await harness()
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: 'x', title: '全局可见', cron: '0 9 * * *' },
    })
    const id = created.json().schedule.id as string

    const listed = await built.app.inject({ method: 'GET', url: '/api/admin/schedules', headers: { cookie } })
    expect(listed.statusCode).toBe(200)
    expect(listed.json().schedules.map((row: { id: string }) => row.id)).toContain(id)

    const paused = await built.app.inject({
      method: 'PATCH',
      url: `/api/admin/schedules/${id}`,
      headers: { cookie },
      payload: { status: 'paused' },
    })
    expect(paused.statusCode).toBe(200)
    expect(paused.json().schedule.status).toBe('paused')
    expect(paused.json().schedule.nextRunAt).toBeNull()
  })

  it('rejects a project the creator is not in', async () => {
    const { built, cookie } = await harness()
    const makeUser = async (name: string): Promise<string> => {
      const created = await built.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { cookie },
        payload: { username: name, password: 'password-123' },
      })
      expect(created.statusCode, created.body).toBe(201)
      const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: name, password: 'password-123' } })
      return cookieOf(login.headers['set-cookie'])
    }
    const owner = await makeUser('sched-owner')
    const outsider = await makeUser('sched-outsider')
    const project = await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: owner }, payload: { name: '甲项目' } })
    const projectId = project.json().project.id as string
    const body = { prompt: '每周汇总', cron: '0 9 * * 1', projectId }
    expect((await built.app.inject({ method: 'POST', url: '/api/schedules', headers: { cookie: outsider }, payload: body })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'POST', url: '/api/schedules', headers: { cookie: owner }, payload: body })).statusCode).toBe(201)
  })
})
