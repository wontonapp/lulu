import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const apps: BuiltApp[] = []
const dirs: string[] = []

async function harness(): Promise<{ built: BuiltApp; cookie: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-shutdown-'))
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
  await built.app.ready()
  apps.push(built)
  const registered = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `quit${dirs.length}`, password: 'password-123' } })
  return { built, cookie: String(registered.headers['set-cookie']).split(';')[0]! }
}

async function task(built: BuiltApp, cookie: string): Promise<string> {
  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '写点东西' } })
  return created.json().task.id as string
}

afterAll(async () => {
  for (const built of apps) await built.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('shutdown', () => {
  it('gives up after three seconds when an event write hangs', async () => {
    const { built, cookie } = await harness()
    const taskId = await task(built, cookie)
    const append = vi.spyOn(built.tasks.deps.log, 'append').mockImplementation(() => new Promise(() => undefined))
    void built.tasks.emit(taskId, 'server.draining', { at: 1 })
    const started = Date.now()
    const pending = await built.tasks.shutdown()
    expect(pending).toBeGreaterThan(0)
    expect(Date.now() - started).toBeLessThan(4_500)
    append.mockRestore()
  })

  it('waits for a file change event so it can be read after close', async () => {
    const { built, cookie } = await harness()
    const taskId = await task(built, cookie)
    void built.tasks.emit(taskId, 'file.changed', { taskId, path: 'out.txt', action: 'created' })
    expect(await built.tasks.shutdown()).toBe(0)
    const events = await built.tasks.deps.log.history(taskId)
    expect(events.some((event) => event.kind === 'file.changed')).toBe(true)
  })
})
