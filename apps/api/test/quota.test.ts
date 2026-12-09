import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { billableTokens, parseLimits, pointsOf, QuotaService, quotaWindow, writeDayRule } from '../src/quota.js'
import { UsageLedger } from '../src/usage.js'
import { TOOLS } from '@cellar/shared'

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; admin: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-api-quota-'))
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
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: cookieOf(login.headers['set-cookie']) }
}

async function user(built: BuiltApp, admin: string): Promise<string> {
  const created = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username: 'alice', password: 'password-123' } })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'password-123' } })
  expect(created.statusCode).toBe(201)
  return cookieOf(login.headers['set-cookie'])
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function waitFor(check: () => Promise<boolean>, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

const GOOD = [
  '全部: 500点/天 暂停',
  '全部: 120点/小时 提醒; 2000点/周 暂停',
  '好友:小明: 50点/天 暂停',
  '群:国庆日本游: 30点/小时 提醒; 150点/天 暂停',
  '所有好友: 20点/小时 暂停; 200点/周 暂停',
  '所有群: 100点/天 暂停',
]

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('usage limit parser', () => {
  it('parses the six agreed forms', async () => {
    const { built } = await harness()
    const userRow = built.db.userByUsername('admin')!
    for (const value of GOOD) {
      const response = await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie: '' }, payload: { text: value, confirm: true } })
      expect(response.statusCode, response.body).toBe(401)
      void userRow
    }
    const { built: second, admin } = await harness()
    const cookie = await user(second, admin)
    for (const value of GOOD) {
      const response = await second.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie }, payload: { text: value, confirm: true } })
      expect(response.statusCode, response.body).toBe(200)
      expect(response.json().saved).toBe(true)
    }
  })

  it('explains bad periods, actions, duplicates and contradictions', async () => {
    const { built, admin } = await harness()
    const cookie = await user(built, admin)
    const save = (text: string) => built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie }, payload: { text } })
    const period = await save('全部: 500点/月 暂停')
    expect(period.statusCode, period.body).toBe(400)
    expect(period.json().error.message).toContain('周期只能是小时、天、周')
    const action = await save('全部: 500点/天 停一下')
    expect(action.statusCode).toBe(400)
    expect(action.json().error.message).toContain('动作只能是暂停或提醒')
    const duplicate = await save('全部: 500点/天; 全部: 600点/天')
    expect(duplicate.statusCode).toBe(400)
    expect(duplicate.json().error.message).toContain('重复')
    const contradiction = await save('全部: 3000点/天 暂停; 全部: 2000点/周 暂停')
    expect(contradiction.statusCode).toBe(400)
    expect(contradiction.json().error.message).toContain('比每周的还高')
  })
})

describe('day rule writer', () => {
  it('replaces the day segment in place, even when it shares the scope part', () => {
    const text = '全部: 100点/天 暂停; 群: 周五评审: 10点/天 暂停'
    expect(writeDayRule(text, '群', '周五评审', 20)).toBe('全部: 100点/天 暂停; 群: 周五评审: 20点/天 暂停')
    expect(parseLimits(writeDayRule(text, '群', '周五评审', 20)).errors).toEqual([])
  })

  it('keeps other periods and removes the day segment on null', () => {
    const text = '群: 周五评审: 10点/天 暂停; 100点/周 提醒'
    expect(writeDayRule(text, '群', '周五评审', 20)).toBe('群: 周五评审: 20点/天 暂停; 100点/周 提醒')
    expect(writeDayRule(text, '群', '周五评审', null)).toBe('群: 周五评审: 100点/周 提醒')
  })

  it('appends a line only for a new scope', () => {
    expect(writeDayRule('全部: 100点/天 暂停', '群', '新群', 5)).toBe('全部: 100点/天 暂停\n群: 新群: 5点/天 暂停')
    expect(writeDayRule('全部: 100点/天 暂停', '群', '新群', null)).toBe('全部: 100点/天 暂停')
  })
})

describe('usage limit owner locks', () => {
  it('accepts only browser sessions', async () => {
    const { built, admin } = await harness()
    const cookie = await user(built, admin)
    const body = { text: '全部: 100点/天 暂停' }
    const anonymous = await built.app.inject({ method: 'PUT', url: '/api/agent/limits', payload: body })
    expect(anonymous.statusCode).toBe(401)
    const ops = await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { 'x-api-key': 'test-ops-key' }, payload: body })
    expect(ops.statusCode).toBe(403)
    const browser = await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie }, payload: body })
    expect(browser.statusCode, browser.body).toBe(200)
  })

  it('keeps an append-only change log', async () => {
    const { built, admin } = await harness()
    const cookie = await user(built, admin)
    const save = (text: string) => built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie, 'user-agent': 'test-browser' }, payload: { text } })
    await save('全部: 100点/天 暂停')
    await save('全部: 120点/天 暂停')
    const alice = built.db.userByUsername('alice')!
    const changes = built.db.usageChanges(alice.id)
    expect(changes).toHaveLength(2)
    expect(changes[0]).toMatchObject({ before_text: '全部: 100点/天 暂停', after_text: '全部: 120点/天 暂停', user_agent: 'test-browser' })
    expect(() => built.db.raw.prepare('UPDATE usage_changes SET after_text = ?').run('x')).toThrow('append-only')
    expect(() => built.db.raw.prepare('DELETE FROM usage_changes').run()).toThrow('append-only')
  })

  it('asks before doubling or clearing the total limit', async () => {
    const { built, admin } = await harness()
    const cookie = await user(built, admin)
    const save = (text: string, confirm?: boolean) => built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie }, payload: { text, ...(confirm ? { confirm: true } : {}) } })
    await save('全部: 100点/天 暂停')
    const double = await save('全部: 250点/天 暂停')
    expect(double.json().needsConfirm).toBe(true)
    expect(built.db.usageRules(built.db.userByUsername('alice')!.id)!.text).toBe('全部: 100点/天 暂停')
    expect((await save('全部: 250点/天 暂停', true)).json().saved).toBe(true)
    const clear = await save('')
    expect(clear.json().needsConfirm).toBe(true)
  })
})

describe('quota windows and grants', () => {
  it('resets on natural local day and Monday', () => {
    const zone = 'Asia/Shanghai'
    const friday = Date.parse('2026-12-04T10:00:00+08:00')
    expect(quotaWindow('day', friday, zone)).toEqual({ start: Date.parse('2026-12-04T00:00:00+08:00'), end: Date.parse('2026-12-05T00:00:00+08:00') })
    expect(quotaWindow('week', friday, zone).start).toBe(Date.parse('2026-11-30T00:00:00+08:00'))
    expect(quotaWindow('week', friday, zone).end).toBe(Date.parse('2026-12-07T00:00:00+08:00'))
  })

  it('adds points only until the period ends', async () => {
    const { built, admin } = await harness()
    const cookie = await user(built, admin)
    await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie }, payload: { text: '全部: 100点/小时 暂停' } })
    const grant = await built.app.inject({ method: 'POST', url: '/api/agent/limits/grant', headers: { cookie }, payload: { scope: 'all', period: 'hour', points: 20 } })
    expect(grant.statusCode, grant.body).toBe(200)
    const alice = built.db.userByUsername('alice')!
    expect(built.db.usageGrants(alice.id)[0]?.points).toBe(20)
    expect(built.db.usageChanges(alice.id)[0]?.after_text).toContain('临时加 20点/小时')
    const past = built.db.usageGrants(alice.id)[0]!.expires_at + 1
    expect(built.db.usageGrants(alice.id, past)).toHaveLength(0)
  })
})

describe('agent read-only quota tool', () => {
  it('has a remaining tool and no setter', async () => {
    const names = TOOLS.map((tool) => tool.name)
    expect(names).toContain('quota_remaining')
    expect(names.filter((name) => name.startsWith('quota_'))).toEqual(['quota_remaining'])
  })
})

describe('point accounting', () => {
  it('counts the cached part of the input once, at a tenth', () => {
    const usage = { input: 1_000, cachedInput: 900, output: 100 }
    expect(billableTokens(usage)).toBe(290)
    expect(pointsOf(usage, 1_000)).toBe(1)
  })

  it('charges the account cap and the group cap the same points', async () => {
    const { built, admin } = await harness()
    await user(built, admin)
    const alice = built.db.userByUsername('alice')!
    built.db.addUsage({ id: 'u-cache', userId: alice.id, scope: 'group:g1', purpose: 'chat', source: 'platform', inputTokens: 1_000, cachedInputTokens: 900, outputTokens: 100 })
    const account = built.quota.state(alice.id, { scope: 'all', key: 'all', name: '全部', points: 100, period: 'day', action: 'pause', line: 0 }, 'Asia/Shanghai')
    const group = built.quota.defaultGroup(alice.id, { kind: 'group', id: 'g1', name: '一班' }, 'Asia/Shanghai')
    expect(account.used).toBe(1)
    expect(group.used).toBe(account.used)
  })
})

describe('quota ledger', () => {
  it('counts already spent tokens before the next call', async () => {
    const { built, admin } = await harness()
    const cookie = await user(built, admin)
    const alice = built.db.userByUsername('alice')!
    await built.app.inject({ method: 'PUT', url: '/api/agent/limits', headers: { cookie }, payload: { text: '全部: 5点/天 暂停' } })
    built.usage.record({ userId: alice.id, purpose: 'chat', source: 'platform', inputTokens: 4_000, outputTokens: 1_000 })
    const main = built.db.ensureMainTask(alice.id)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '跑' } })
    await waitFor(async () => built.db.task(main.id)!.status === 'failed')
    expect(built.db.task(main.id)!.error_category).toBe('quota_exceeded')
    // The limit is a failed round, not something the model said.
    expect(built.db.messages(main.id).filter((row) => row.role === 'assistant')).toHaveLength(0)
    const rounds = built.db.raw.prepare('SELECT summary FROM rounds WHERE task_id = ?').all(main.id) as { summary: string }[]
    expect(JSON.parse(rounds[0]!.summary)).toMatchObject({ ok: false, category: 'quota_exceeded' })
    expect(JSON.parse(rounds[0]!.summary).error).toContain('quota_exceeded')
    // A reader that only sees events must learn the run ended.
    const events = await built.log.history(main.id)
    const last = events.filter((event) => event.kind === 'task.status').at(-1)
    expect(last?.payload).toMatchObject({ status: 'failed' })
    expect(events.filter((event) => event.kind === 'round.finished').at(-1)?.payload).toMatchObject({ status: 'failed', category: 'quota_exceeded' })
    expect(events.filter((event) => event.kind === 'task.failed').at(-1)?.payload).toMatchObject({ category: 'quota_exceeded' })
  })
})

describe('near-limit reminders', () => {
  it('reminds at 80 percent without waiting for the limit', async () => {
    const { built, admin } = await harness()
    await user(built, admin)
    const alice = built.db.userByUsername('alice')!
    const ledger = new UsageLedger(built.db)
    const quota = new QuotaService(built.db, built.config, ledger)
    quota.save(alice.id, '全部: 100点/天 提醒', 'test')
    ledger.record({ userId: alice.id, scope: 'self', purpose: 'chat', source: 'platform', inputTokens: Math.ceil(built.config.quotaTokensPerPoint * 81), outputTokens: 0, taskId: built.db.ensureMainTask(alice.id).id })
    const checks = quota.checks(alice.id, 'Asia/Shanghai', 10)
    const reminded = checks.reminded
    expect(reminded.some((check) => check.rule.key === 'all@80')).toBe(true)
    expect(quota.checks(alice.id, 'Asia/Shanghai', 10).paused).toHaveLength(0)
  })

  it('gives the same reminder for the default group cap', async () => {
    const { built, admin } = await harness()
    await user(built, admin)
    const alice = built.db.userByUsername('alice')!
    const ledger = new UsageLedger(built.db)
    const quota = new QuotaService(built.db, built.config, ledger)
    const task = built.db.ensureMainTask(alice.id)
    ledger.record({ userId: alice.id, scope: 'group:g1', purpose: 'chat', source: 'platform', inputTokens: Math.ceil(built.config.quotaTokensPerPoint * (built.config.defaultGroupPoints * 0.85)), outputTokens: 0, taskId: task.id })
    const reminded = quota.checks(alice.id, 'Asia/Shanghai', 10, Date.now(), { kind: 'group', id: 'g1', name: '测试群' }).reminded
    expect(reminded.some((check) => check.rule.key === 'group:g1@80')).toBe(true)
  })
})
