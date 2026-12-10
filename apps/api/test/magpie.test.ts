import { afterEach, describe, expect, it } from 'vitest'

import { MagpieClient, MagpieError, modelFor, targetOf } from '../src/magpie.js'
import type { ApiConfig } from '../src/config.js'
import type { ModelService } from '../src/models/service.js'
import { ModelError } from '../src/models/types.js'
import { FakeMagpie } from './fixtures/magpie-fake.js'

const fakes: FakeMagpie[] = []

async function gateway(): Promise<FakeMagpie> {
  const fake = new FakeMagpie()
  fakes.push(fake)
  await fake.start()
  return fake
}

afterEach(async () => {
  await Promise.all(fakes.splice(0).map((fake) => fake.stop()))
})

describe('magpie client', () => {
  it('refuses before any request when the admin key is empty', async () => {
    const fake = await gateway()
    const client = new MagpieClient(fake.base, '')
    await expect(client.presets()).rejects.toMatchObject({ category: 'model_service_down', message: '未启用自备模型网关' })
  })

  it('lists presets', async () => {
    const fake = await gateway()
    const client = new MagpieClient(fake.base, fake.adminKey)
    const presets = await client.presets()
    expect(presets.map((row) => row.id)).toContain('deepseek')
    expect(presets[0]?.name).not.toBe('')
  })

  it('adds a preset with its key and reports a bad key through test', async () => {
    const fake = await gateway()
    const client = new MagpieClient(fake.base, fake.adminKey)
    const provider = await client.saveProvider({ id: 'u1-deepseek', name: 'DeepSeek', preset: 'deepseek', key: 'sk-bad-key', isNew: true })
    expect(provider?.chat).toBe('https://api.deepseek.com/v1')
    const results = await client.testProvider('u1-deepseek')
    expect(results[0]?.ok).toBe(false)
    expect(results[0]?.status).toBe(401)
  })

  it('lists a custom provider model and limits', async () => {
    const fake = await gateway()
    fake.addProvider({ id: 'u1-own', chat: 'http://127.0.0.1:9/v1', models: [{ id: 'm', context: 32_000, output: 4_000 }] })
    const client = new MagpieClient(fake.base, fake.adminKey)
    const models = await client.providerModels('u1-own')
    expect(models).toEqual([{ id: 'm', context: 32_000, output: 4_000 }])
  })

  it('makes a key held to the platform and its own provider', async () => {
    const fake = await gateway()
    const client = new MagpieClient(fake.base, fake.adminKey)
    const key = await client.addGatewayKey('u1')
    expect(key.secret).toMatch(/^sk-magpie-key-user-/)
    await client.setKeyModels(key.id, ['platform/*', 'u1-*/*'])
    const held = fake.keys.get(key.id)
    expect(held?.models).toEqual(['platform/*', 'u1-*/*'])
  })

  it('maps a non-admin key to 403', async () => {
    const fake = await gateway()
    const client = new MagpieClient(fake.base, 'sk-wrong')
    const failure = await client.presets().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(MagpieError)
    expect((failure as MagpieError).status).toBe(403)
    expect((failure as MagpieError).code).toBe('gateway_key_not_admin')
  })

  it('says the service is down when nothing answers', async () => {
    const fake = await gateway()
    const base = fake.base
    await fake.stop()
    const client = new MagpieClient(base, fake.adminKey)
    const failure = await client.presets().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ModelError)
    expect((failure as ModelError).category).toBe('model_service_down')
  })
})


describe('modelFor', () => {
  const config = { modelBaseUrl: 'http://127.0.0.1:1/v1', modelApiKey: 'platform-key', modelName: 'platform/main', modelContextWindow: 64_000, modelMaxOutputTokens: 2_000 } as ApiConfig
  const own = {
    source: 'own' as const,
    baseUrl: 'http://127.0.0.1:2/v1',
    key: 'own-key',
    model: 'u1-x/m',
    contextWindow: 32_000,
    maxOutput: 4_000,
    fetch,
  }
  const models = { resolve: () => own } as unknown as ModelService

  it('keeps the platform model when the user chose nothing', () => {
    const target = modelFor({ config, models: { resolve: () => null } as unknown as ModelService }, 'u1', 'agent')
    expect(target).toMatchObject({ source: 'platform', model: 'platform/main', contextWindow: 64_000, maxOutput: 2_000 })
  })

  it('follows the user model for chat purposes', () => {
    const target = modelFor({ config, models }, 'u1', 'agent')
    expect(target).toMatchObject({ source: 'own', model: 'u1-x/m', contextWindow: 32_000, maxOutput: 4_000 })
  })

  it('keeps design and audit on the platform model', () => {
    expect(modelFor({ config, models }, 'u1', 'mint').source).toBe('platform')
  })

  it('counts an official snapshot as the platform paying', () => {
    expect(targetOf({ config }, { ...own, platform: true }).source).toBe('platform')
  })
})

describe('a key made beside an old one of the same name', () => {
  it('returns the new key, not the first with that name', async () => {
    const fake = await gateway()
    fake.addKey('u1')
    const client = new MagpieClient(fake.base, fake.adminKey)
    const made = await client.addGatewayKey('u1')
    expect([...fake.keys.values()].filter((row) => row.name === 'u1')).toHaveLength(2)
    expect(made.id).toBe([...fake.keys.values()].at(-1)?.id)
  })
})
