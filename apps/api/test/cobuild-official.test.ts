import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const dirs: string[] = []
const apps: BuiltApp[] = []

async function build(dir: string): Promise<BuiltApp> {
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
      modelAdminKey: '',
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  return built
}

afterAll(async () => {
  for (const built of apps) await built.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('official model fallback', () => {
  it('uses the config model when BYOK is off even with a saved provider row', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-official-off-'))
    dirs.push(dir)
    const built = await build(dir)
    built.db.raw.prepare("INSERT INTO cobuild_models (role, provider_id, model, context_window, max_output, supports_vision, updated_at) VALUES ('review', 'uplatform-x', 'm', 1000, 100, 0, ?)").run(Date.now())
    const snapshot = built.officialModels.snapshot('review')
    expect(snapshot.kind).toBe('config')
    const config = built.officialModels.resolve(snapshot).model
    expect(config).toMatchObject({ key: 'test', model: built.config.modelName, contextWindow: built.config.modelContextWindow, maxOutput: built.config.modelMaxOutputTokens })
    const frozen = { kind: 'provider' as const, providerId: 'uplatform-x', model: 'frozen', contextWindow: 1, maxOutput: 2, supportsVision: true }
    expect(built.officialModels.resolve(frozen).model).toMatchObject({ model: built.config.modelName, contextWindow: built.config.modelContextWindow, maxOutput: built.config.modelMaxOutputTokens })
  })
})

describe('official lulu seed', () => {
  it('creates one system account, names its agent, and stays idempotent', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-official-'))
    dirs.push(dir)
    const first = await build(dir)
    const row = first.db.raw.prepare("SELECT * FROM users WHERE system_kind = 'official_lulu'").get() as
      | { id: string; username: string; display_name: string; role: string }
      | undefined
    expect(row?.username).toBe('lulu-official')
    expect(row?.display_name).toBe('噜噜官方')
    expect(row?.role).toBe('member')
    expect(first.db.agent(row!.id)?.name).toBe('噜噜官方')
    await first.app.close()

    const second = await build(dir)
    const count = second.db.raw.prepare("SELECT COUNT(*) AS n FROM users WHERE system_kind = 'official_lulu'").get() as { n: number } | undefined
    expect(count?.n).toBe(1)
    const listed = await second.app.inject({ method: 'GET', url: '/api/admin/users', headers: { 'x-api-key': 'test-ops-key' } })
    expect(listed.statusCode, listed.body).toBe(200)
    const official = (listed.json().users as { username: string; systemKind: string | null }[]).find((user) => user.username === 'lulu-official')
    expect(official?.systemKind).toBe('official_lulu')
  })
})
