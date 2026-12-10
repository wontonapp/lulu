import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent.js')>()
  return {
    ...actual,
    runTurn: async () => ({ status: 'failed', hitLimit: true, usage: { inputTokens: 1, outputTokens: 1 } }),
  }
})

const apps: BuiltApp[] = []
const dirs: string[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-step-limit-'))
  dirs.push(dir)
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
  apps.push(built)
  await built.app.ready()
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, cookie: cookieOf(login.headers['set-cookie']) }
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function waitFor(check: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not reached')
}

afterEach(async () => {
  for (const built of apps.splice(0)) await built.app.close().catch(() => undefined)
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('a round that runs out of steps', () => {
  it('keeps its own category on the round and the task', async () => {
    const { built, cookie } = await harness()
    const main = built.db.ensureMainTask(built.db.userByUsername('admin')!.id)
    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '把报销表整理一下' } })
    expect(sent.statusCode).toBe(202)
    await waitFor(() => built.db.raw.prepare('SELECT 1 FROM rounds WHERE task_id = ? AND status = \'failed\'').get(main.id) !== undefined)

    expect(built.db.task(main.id)!.error_category).toBe('step_limit')
    const rounds = built.db.raw.prepare('SELECT status, summary FROM rounds WHERE task_id = ?').all(main.id) as { status: string; summary: string }[]
    expect(rounds).toHaveLength(1)
    expect(rounds[0]!.status).toBe('failed')
    expect(JSON.parse(rounds[0]!.summary)).toMatchObject({ ok: false, category: 'step_limit' })

    const events = await built.log.history(main.id)
    expect(events.filter((event) => event.kind === 'round.finished').at(-1)?.payload).toMatchObject({ status: 'failed', category: 'step_limit' })
    expect(events.filter((event) => event.kind === 'task.failed').at(-1)?.payload).toMatchObject({ category: 'step_limit' })

    const again = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/continue`, headers: { cookie } })
    expect(again.statusCode).toBe(202)
  })
})
