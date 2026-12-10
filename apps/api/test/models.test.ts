import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { classifyModelError } from '../src/models/types.js'
import { FakeMagpie } from './fixtures/magpie-fake.js'

const closers: (() => Promise<void>)[] = []
const fakes: FakeMagpie[] = []

export interface Account {
  cookie: string
  id: string
}

async function harness(adminKey?: string): Promise<{ built: BuiltApp; admin: Account }> {
  const fake = new FakeMagpie()
  fakes.push(fake)
  await fake.start()
  fake.addProvider({ id: 'platform', name: 'platform', models: [{ id: 'main', context: 200_000, output: 8_000 }] })
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-models-'))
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
      modelApiKey: 'platform-key',
      modelAdminKey: adminKey ?? fake.adminKey,
      modelBaseUrl: `${fake.base}/v1`,
      modelName: 'platform/group/main',
      execUrl: 'http://127.0.0.1:1',
      modelTimeoutMs: 15_000,
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  return { built, admin: await who(built, cookieOf(login.headers['set-cookie'])) }
}

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function who(built: BuiltApp, cookie: string): Promise<Account> {
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { cookie, id: (me.json() as { user: { id: string } }).user.id }
}

async function member(built: BuiltApp, admin: Account, username: string): Promise<Account> {
  const created = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin.cookie }, payload: { username, password: 'password-123' } })
  return who(built, cookieOf(created.headers['set-cookie']))
}

async function addPreset(built: BuiltApp, account: Account, preset = 'deepseek', key = 'sk-good'): Promise<{ provider: { id: string }; models: { id: string; contextWindow?: number }[] }> {
  const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: account.cookie }, payload: { preset, key } })
  expect(response.statusCode, response.body).toBe(201)
  return response.json() as { provider: { id: string }; models: { id: string; contextWindow?: number }[] }
}

async function runTask(built: BuiltApp, cookie: string, text: string): Promise<{ status: string; modelSource: string; messages: { role: string; text: string }[]; error?: { category: string } }> {
  const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: text } })
  const id = (created.json() as { task: { id: string } }).task.id
  for (let i = 0; i < 200; i += 1) {
    const body = (await built.app.inject({ method: 'GET', url: `/api/tasks/${id}`, headers: { cookie } })).json() as { task: { status: string; modelSource: string; error?: { category: string } }; messages: { role: string; text: string }[] }
    if (!['running', 'queued'].includes(body.task.status)) return { ...body.task, messages: body.messages }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('task did not settle')
}

beforeEach(() => {
  closers.length = 0
  fakes.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
  await Promise.all(fakes.splice(0).map((fake) => fake.stop()))
})

describe('model presets through magpie', () => {
  it('lists presets with the added marks', async () => {
    const { built, admin } = await harness()
    const before = (await built.app.inject({ method: 'GET', url: '/api/models/presets', headers: { cookie: admin.cookie } })).json() as { presets: { id: string; added: boolean; zones: { id: string }[]; defaultZone: string }[] }
    expect(before.presets.map((row) => row.id)).toContain('deepseek')
    expect(before.presets.map((row) => row.id)).toContain('kimi-code-plan-global')
    expect(before.presets.every((row) => !row.added)).toBe(true)
    expect(before.presets.find((row) => row.id === 'deepseek')).toMatchObject({ defaultZone: 'global', zones: [{ id: 'global' }, { id: 'cn' }] })
    expect(before.presets.find((row) => row.id === 'moonshot')?.zones ?? before.presets.find((row) => row.id === 'moonshot')?.zones).toEqual([{ id: 'public', name: '公网' }])
    await addPreset(built, admin)
    const after = (await built.app.inject({ method: 'GET', url: '/api/models/presets', headers: { cookie: admin.cookie } })).json() as { presets: { id: string; added: boolean }[] }
    expect(after.presets.find((row) => row.id === 'deepseek')?.added).toBe(true)
  })

  it('adds a preset with only its key and lists its models', async () => {
    const { built, admin } = await harness()
    const result = await addPreset(built, admin)
    expect(result.provider.id).toMatch(/^u[0-9a-f]{32}-deepseek$/)
    expect(result.models[0]?.contextWindow).toBe(128_000)
    const listed = (await built.app.inject({ method: 'GET', url: '/api/models', headers: { cookie: admin.cookie } })).json() as { providers: { id: string; hint: string }[] }
    expect(listed.providers.map((row) => row.id)).toEqual([result.provider.id])
    expect(listed.providers[0]?.hint).toMatch(/^sk-…/)
    expect(JSON.stringify(listed)).not.toContain('sk-good')
  })

  it('turns BYOK off without an admin key and touches no gateway', async () => {
    const { built, admin } = await harness('')
    await fakes[0]!.stop()
    built.db.raw.prepare('INSERT INTO user_magpie (user_id, key_iv, key_tag, key_ciphertext, key_hint, provider_id, model, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(admin.id, '', '', '', '', 'u1-deepseek', 'old-model', Date.now())
    const listed = await built.app.inject({ method: 'GET', url: '/api/models', headers: { cookie: admin.cookie } })
    expect(listed.statusCode).toBe(200)
    expect(listed.json()).toMatchObject({ providers: [], choice: null })
    const presets = await built.app.inject({ method: 'GET', url: '/api/models/presets', headers: { cookie: admin.cookie } })
    expect(presets.statusCode).toBe(200)
    expect((presets.json() as { presets: unknown[] }).presets).toEqual([])
  })

  it('rejects a preset whose address is loopback', async () => {
    const { built, admin } = await harness()
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { preset: 'ollama', key: 'k' } })
    expect(response.statusCode).toBe(422)
    expect((response.json() as { error: { message: string } }).error.message).toContain('地址不允许')
  })

  it('adds a preset in the chosen zone at that zone address', async () => {
    const { built, admin } = await harness()
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { preset: 'deepseek', zone: 'cn', key: 'sk-good' } })
    expect(response.statusCode).toBe(201)
    const body = response.json() as { provider: { id: string; zone: string; baseUrl: string } }
    expect(body.provider.zone).toBe('cn')
    expect(body.provider.baseUrl).toBe('https://api.deepseek.com/v1')
    const bad = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { preset: 'deepseek', zone: 'nowhere', key: 'sk-good' } })
    expect(bad.statusCode).toBe(422)
  })

  it('calls a refused custom address connect_failed with the proxy words', async () => {
    const { built, admin } = await harness()
    fakes[0]!.refuseAddress = true
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { baseUrl: 'https://8.8.8.8/v1', key: 'k' } })
    expect(response.statusCode).toBe(422)
    const body = response.json() as { error: { category: string; message: string } }
    expect(body.error.category).toBe('connect_failed')
    expect(body.error.message).toContain('地址不允许')
  })

  it('calls a redirect that landed on host loopback an address refusal', async () => {
    const { built, admin } = await harness()
    fakes[0]!.loopbackDial = true
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { baseUrl: 'https://8.8.8.8/v1', key: 'k' } })
    expect(response.statusCode).toBe(422)
    const body = response.json() as { error: { category: string; message: string } }
    expect(body.error.category).toBe('connect_failed')
    expect(body.error.message).toContain('地址不允许')
  })

  it('falls back to the preset name when the form sends an empty one', async () => {
    const { built, admin } = await harness()
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { preset: 'deepseek', key: 'sk-good', name: '' } })
    expect(response.statusCode).toBe(201)
    expect((response.json() as { provider: { name: string } }).provider.name).toBe('DeepSeek')
  })

  it('calls a wrong management key the gateway being down', async () => {
    const { built, admin } = await harness('sk-wrong')
    const response = await built.app.inject({ method: 'GET', url: '/api/models', headers: { cookie: admin.cookie } })
    expect(response.statusCode).toBe(503)
    expect((response.json() as { error: { category: string } }).error.category).toBe('model_service_down')
  })

  it('removes a provider whose key is refused', async () => {
    const { built, admin } = await harness()
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { preset: 'deepseek', key: 'sk-bad-nope' } })
    expect(response.statusCode).toBe(422)
    expect((response.json() as { error: { category: string } }).error.category).toBe('key_invalid')
    const listed = (await built.app.inject({ method: 'GET', url: '/api/models', headers: { cookie: admin.cookie } })).json() as { providers: unknown[] }
    expect(listed.providers).toEqual([])
  })

  it('rejects a loopback or mapped-private address before the gateway sees it', async () => {
    const { built, admin } = await harness()
    for (const baseUrl of ['http://127.0.0.1:9/v1', 'https://[::ffff:10.0.0.1]/v1', 'https://[::1]/v1']) {
      const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { baseUrl, key: 'k' } })
      expect(response.statusCode).toBe(422)
      expect((response.json() as { error: { message: string } }).error.message).toContain('地址不允许')
    }
  })

  it('removes a custom provider that lists no models', async () => {
    const { built, admin } = await harness()
    fakes[0]!.defaultModels = []
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { baseUrl: 'http://127.0.0.1:9/v1', key: 'k' } })
    expect(response.statusCode).toBe(422)
  })
})

describe('the pick and the turn', () => {
  it('stores the limits Magpie gives with the choice', async () => {
    const { built, admin } = await harness()
    const added = await addPreset(built, admin)
    const chosen = await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie: admin.cookie }, payload: { providerId: added.provider.id, model: 'deepseek-reasoner' } })
    expect(chosen.statusCode, chosen.body).toBe(200)
    const limits = await built.app.inject({ method: 'PUT', url: '/api/models/limits', headers: { cookie: admin.cookie }, payload: { providerId: added.provider.id, model: 'deepseek-reasoner', contextWindow: 100_000, maxOutput: 8_000 } })
    expect(limits.json().limits).toMatchObject({ contextWindow: 100_000, maxOutput: 8_000 })
    const resolved = built.models.resolve(admin.id)!
    expect(resolved).toMatchObject({ model: `${added.provider.id}/deepseek-reasoner`, contextWindow: 100_000, maxOutput: 8_000, baseUrl: `${fakes[0]!.base}/v1` })
  })

  it('refuses a model the provider does not list', async () => {
    const { built, admin } = await harness()
    const added = await addPreset(built, admin)
    const response = await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie: admin.cookie }, payload: { providerId: added.provider.id, model: 'nope' } })
    expect(response.statusCode).toBe(422)
    expect((response.json() as { error: { category: string } }).error.category).toBe('model_not_found')
  })

  it('uses the own model with the user key and records the source', async () => {
    const { built, admin } = await harness()
    const added = await addPreset(built, admin)
    await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie: admin.cookie }, payload: { providerId: added.provider.id, model: 'deepseek-chat' } })
    const task = await runTask(built, admin.cookie, '你好')
    expect(task.status).toBe('done')
    expect(task.modelSource).toBe('own')
    expect(task.messages.at(-1)?.text).toContain('网关说')
  })

  it('does not fall back when the own model breaks', async () => {
    const { built, admin } = await harness()
    const added = await addPreset(built, admin)
    await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie: admin.cookie }, payload: { providerId: added.provider.id, model: 'deepseek-chat' } })
    fakes[0]!.chatStatus = 401
    const task = await runTask(built, admin.cookie, '你好')
    expect(task.status).toBe('failed')
    expect(task.error?.category).toBe('key_invalid')
    expect(task.messages.map((row) => row.text).join('')).not.toContain('平台')
  })

  it('separates the users: A cannot use B model', async () => {
    const { built, admin } = await harness()
    await addPreset(built, admin, 'moonshot')
    const b = await member(built, admin, 'bob')
    const theirs = await addPreset(built, b)
    // A picks B's provider by hand, as if the pick had been stored before.
    built.modelStore.setLimits(admin.id, theirs.provider.id, 'deepseek-chat', { contextWindow: 32_000, maxOutput: 1_000 })
    built.modelStore.choose(admin.id, theirs.provider.id, 'deepseek-chat')
    const task = await runTask(built, admin.cookie, '你好')
    expect(task.status).toBe('failed')
    expect(task.error?.category).toBe('key_invalid')
  })

  it('calls a platform 401 generic, not the user key', async () => {
    const { built, admin } = await harness()
    fakes[0]!.chatStatus = 401
    const task = await runTask(built, admin.cookie, '你好')
    expect(task.status).toBe('failed')
    expect(task.error?.category).toBe('model_unavailable')
  })

  it('says the gateway is down for the platform model too', async () => {
    const { built, admin } = await harness()
    await fakes[0]!.stop()
    const task = await runTask(built, admin.cookie, '你好')
    expect(task.status).toBe('failed')
    expect(task.error?.category).toBe('model_service_down')
  })

  it('says the gateway is down', async () => {
    const { built, admin } = await harness()
    const added = await addPreset(built, admin)
    await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie: admin.cookie }, payload: { providerId: added.provider.id, model: 'deepseek-chat' } })
    await fakes[0]!.stop()
    const task = await runTask(built, admin.cookie, '你好')
    expect(task.status).toBe('failed')
    expect(task.error?.category).toBe('model_service_down')
  })

  it('keeps the platform model when nothing is chosen', async () => {
    const { built, admin } = await harness()
    const task = await runTask(built, admin.cookie, '你好')
    expect(task.status).toBe('done')
    expect(task.modelSource).toBe('platform')
  })
})

describe('categories', () => {
  it('maps upstream statuses', () => {
    expect(classifyModelError(401, '')).toBe('key_invalid')
    expect(classifyModelError(404, '')).toBe('model_not_found')
    expect(classifyModelError(429, '')).toBe('rate_limited')
    expect(classifyModelError(500, '')).toBe('upstream_error')
    expect(classifyModelError(undefined, 'ECONNREFUSED')).toBe('connect_failed')
  })
})

describe('the user gateway key', () => {
  it('holds the new key, not a stale one with the same name', async () => {
    const { built, admin } = await harness()
    const fake = fakes[0]!
    const prefix = `u${admin.id.replaceAll('-', '')}`
    fake.addKey(prefix, ['platform/*'])
    await addPreset(built, admin)
    const same = [...fake.keys.values()].filter((row) => row.name === prefix)
    expect(same).toHaveLength(1)
    expect(same[0]?.models).toEqual(['platform/*', `${prefix}-*/*`])
  })

  it('serializes two first adds for one user and keeps one working key', async () => {
    const { built, admin } = await harness()
    const fake = fakes[0]!
    fake.delayKeys = 40
    await Promise.all([addPreset(built, admin, 'deepseek'), addPreset(built, admin, 'moonshot')])
    const prefix = `u${admin.id.replaceAll('-', '')}`
    const same = [...fake.keys.values()].filter((row) => row.name === prefix)
    expect(same).toHaveLength(1)
    expect(same[0]?.models).toEqual(['platform/*', `${prefix}-*/*`])
    expect(built.modelStore.key(admin.id)).toBe(same[0]?.secret)
  })

  it('rolls the provider back when the gateway tests nothing', async () => {
    const { built, admin } = await harness()
    const fake = fakes[0]!
    fake.emptyTest = true
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { preset: 'moonshot', key: 'sk-good' } })
    expect(response.statusCode).toBe(422)
    expect([...fake.providers.keys()].filter((id) => id !== 'platform')).toHaveLength(0)
  })

  it('rolls the provider back when the model hold cannot be set', async () => {
    const { built, admin } = await harness()
    const fake = fakes[0]!
    fake.failModels = true
    const response = await built.app.inject({ method: 'POST', url: '/api/models/providers', headers: { cookie: admin.cookie }, payload: { preset: 'moonshot', key: 'sk-good' } })
    expect(response.statusCode).toBe(422)
    expect([...fake.providers.keys()].filter((id) => id !== 'platform')).toHaveLength(0)
    expect([...fake.keys.values()].filter((row) => row.name !== 'platform')).toHaveLength(0)
  })
})

describe('purgeUser', () => {
  it('removes the Magpie providers and key and the local rows', async () => {
    const { built, admin } = await harness()
    const b = await member(built, admin, 'carol')
    const added = await addPreset(built, b)
    await built.app.inject({ method: 'PUT', url: '/api/models/choice', headers: { cookie: b.cookie }, payload: { providerId: added.provider.id, model: 'deepseek-chat' } })
    const prefix = `u${b.id.replaceAll('-', '')}`
    await built.models.purgeUser(b.id)
    expect([...fakes[0]!.providers.keys()].filter((id) => id.startsWith(`${prefix}-`))).toHaveLength(0)
    expect([...fakes[0]!.keys.values()].filter((row) => row.name === prefix)).toHaveLength(0)
    expect(built.modelStore.choice(b.id)).toBeNull()
    expect(built.modelStore.key(b.id)).toBeNull()
  })
})
