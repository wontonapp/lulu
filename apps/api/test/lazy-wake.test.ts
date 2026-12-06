import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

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
    built.agentCheck.stop()
    built.genScheduler.stop()
    built.app.server.closeAllConnections()
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, cookie: cookieOf(login.headers['set-cookie']) }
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
    built.agentCheck.stop()
    // The official account ships with checks on; start from all-off.
    built.db.raw.prepare('UPDATE agents SET check_enabled = 0').run()
    built.agentCheck.wake()
    expect(built.agentCheck.armed).toBe(false)
    const on = await built.app.inject({ method: 'PATCH', url: '/api/agent/check', headers: { cookie }, payload: { enabled: true } })
    console.log('after on', built.db.raw.prepare('SELECT user_id, check_enabled FROM agents').all(), on.json())
    expect(on.statusCode).toBe(200)
    expect(built.agentCheck.armed).toBe(true)
    const off = await built.app.inject({ method: 'PATCH', url: '/api/agent/check', headers: { cookie }, payload: { enabled: false } })
    console.log('off', off.statusCode, off.json(), built.db.raw.prepare('SELECT user_id, check_enabled FROM agents').all(), built.agentCheck.armed)
    expect(built.agentCheck.armed).toBe(false)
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
