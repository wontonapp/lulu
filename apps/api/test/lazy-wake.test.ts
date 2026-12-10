import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('ai', async (orig) => ({
  ...(await orig<typeof import('ai')>()),
  generateText: async (input: { system?: string }) => ({ text: input.system?.includes('检查员') ? JSON.stringify({ level: 'pass', reason: 'x', hit: false }) : JSON.stringify({ has_new_info: { reason: 'x', value: true }, is_pleasantry_or_waiting: { reason: 'x', value: false }, is_looping: { reason: 'x', value: false } }), totalUsage: { inputTokens: 10, outputTokens: 5 } }),
}))

const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-wake-'))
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
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    built.scheduler.stop()
    built.heartbeat.stop()
    built.genScheduler.stop()
    built.app.server.closeAllConnections()
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  built.db.raw.prepare('UPDATE users SET onboarded_at = ? WHERE username = ?').run(Date.now(), 'admin')
  return { built, cookie }
}

describe('lazy wake-ups', () => {
  it('the schedule timer only exists while a schedule does', async () => {
    const { built, cookie } = await harness()
    built.scheduler.stop()
    expect(built.scheduler.armed).toBe(false)
    const created = await built.app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: { cookie },
      payload: { prompt: '定时汇报', title: '九点', cron: '0 9 * * *' },
    })
    expect(built.scheduler.armed).toBe(true)
    await built.app.inject({ method: 'DELETE', url: `/api/schedules/${created.json().schedule.id}`, headers: { cookie } })
    expect(built.scheduler.armed).toBe(false)
  })

  it('the agent check timer follows the switch', async () => {
    const { built, cookie } = await harness()
    built.heartbeat.stop()
    // The official account ships with checks on; start from all-off.
    built.db.raw.prepare("UPDATE agents SET heartbeat_enabled = 0, quiet_hours = '00:00-23:59'").run()
    built.heartbeat.wake()
    expect(built.heartbeat.armed).toBe(false)
    const on = await built.app.inject({ method: 'PATCH', url: '/api/agent/heartbeat', headers: { cookie }, payload: { enabled: true } })
    console.log('after on', built.db.raw.prepare('SELECT user_id, heartbeat_enabled FROM agents').all(), on.json())
    expect(on.statusCode).toBe(200)
    expect(built.heartbeat.armed).toBe(true)
    const off = await built.app.inject({ method: 'PATCH', url: '/api/agent/heartbeat', headers: { cookie }, payload: { enabled: false } })
    console.log('off', off.statusCode, off.json(), built.db.raw.prepare('SELECT user_id, heartbeat_enabled FROM agents').all(), built.heartbeat.armed)
    expect(built.heartbeat.armed).toBe(false)
  })

  it('arms the check when the first agent page creates an agent', async () => {
    const { built, cookie } = await harness()
    built.heartbeat.stop()
    built.db.raw.prepare('DELETE FROM agents').run()
    built.heartbeat.wake()
    expect(built.heartbeat.armed).toBe(false)
    const response = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    expect(response.statusCode).toBe(200)
    expect(built.db.agent(built.db.userByUsername('admin')!.id)).toBeTruthy()
    expect(built.heartbeat.armed).toBe(true)
  })

  it('re-arms the agent check after a timezone change', async () => {
    const { built, cookie } = await harness()
    const wake = vi.spyOn(built.heartbeat, 'wake')
    const response = await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie }, payload: { timezone: 'UTC' } })
    expect(response.statusCode).toBe(200)
    expect(wake).toHaveBeenCalled()
  })

  it('the generation loop sleeps without jobs and wakes for a queue watcher', async () => {
    const { built } = await harness()
    built.genScheduler.start()
    await vi.waitFor(() => expect(built.genScheduler.armed).toBe(false))
    const leave = built.genScheduler.subscribe(() => undefined)
    await vi.waitFor(() => expect(built.genScheduler.armed).toBe(true))
    leave()
    await vi.waitFor(() => expect(built.genScheduler.armed).toBe(false))
  })
})
