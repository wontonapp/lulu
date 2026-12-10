import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { FakeMagpie } from './fixtures/magpie-fake.js'

const apps: BuiltApp[] = []
const dirs: string[] = []
let built: BuiltApp
const fake = new FakeMagpie()

beforeAll(async () => {
  await fake.start()
  fake.addProvider({ id: 'platform', models: [] })
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-models-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  built = await buildApp({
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
      modelAdminKey: fake.adminKey,
      modelBaseUrl: `${fake.base}/v1`,
      testDefaults: true,
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
})

afterAll(async () => {
  await fake.stop()
  for (const app of apps) await app.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

const ops = { 'x-api-key': 'test-ops-key' }

describe('official models', () => {
  it('stores a platform provider and a role choice without exposing the key', async () => {
    {
      const made = await built.app.inject({ method: 'POST', url: '/api/admin/model-providers', headers: ops, payload: { name: '官方网关', baseUrl: 'https://8.8.8.8/v1', key: 'sk-secret-1234' } })
      expect(made.statusCode, made.body).toBe(201)
      const id = made.json().provider.id as string
      expect(made.json().provider.hint).toBe('sk-…1234')
      const saved = await built.app.inject({ method: 'PUT', url: '/api/admin/cobuild-models/review', headers: ops, payload: { providerId: id, model: 'custom-model', contextWindow: 128_000, maxOutput: 8_000, supportsVision: false } })
      expect(saved.statusCode, saved.body).toBe(200)
      expect((saved.json() as { roles: { role: string }[] }).roles).toMatchObject([{ role: 'review' }])
      const listed = await built.app.inject({ method: 'GET', url: '/api/admin/model-providers', headers: ops })
      expect(listed.json().providers[0].key).toBeUndefined()
      expect(listed.json().providers[0].hint).toBe('sk-…1234')
      expect(listed.json().roles).toMatchObject([{ role: 'review', model: 'custom-model', supports_vision: 0 }])
      expect((await built.app.inject({ method: 'POST', url: `/api/admin/model-providers/${id}/test`, headers: ops })).json().models[0].id).toBe('custom-model')
      expect((await built.app.inject({ method: 'DELETE', url: `/api/admin/model-providers/${id}`, headers: ops })).statusCode).toBe(422)
    }
  })

  it('rejects a loopback official address under the strict user proxy', async () => {
    const response = await built.app.inject({ method: 'POST', url: '/api/admin/model-providers', headers: ops, payload: { baseUrl: 'http://127.0.0.1:9/v1', key: 'k' } })
    expect(response.statusCode).toBe(422)
    expect((response.json() as { error: { message: string } }).error.message).toContain('地址不允许')
  })

  it('says the gateway is down instead of 500', async () => {
    await fake.stop()
    const response = await built.app.inject({ method: 'POST', url: '/api/admin/model-providers', headers: ops, payload: { baseUrl: 'https://8.8.8.8/v1', key: 'k' } })
    expect(response.statusCode).toBe(503)
    expect((response.json() as { error: { category: string } }).error.category).toBe('model_service_down')
  })

  it('rejects a role without a model and non-admins', async () => {
    expect((await built.app.inject({ method: 'PUT', url: '/api/admin/cobuild-models/lead', headers: ops, payload: {} })).statusCode).toBe(422)
    expect((await built.app.inject({ method: 'GET', url: '/api/admin/model-providers' })).statusCode).toBe(401)
  })
})
