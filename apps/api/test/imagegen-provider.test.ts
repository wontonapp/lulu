import { describe, expect, it } from 'vitest'

import type { ImageBackendConfig } from '../src/config.js'
import type { ImageBackend, ImageResult } from '../src/gen/image.js'
import { HealthPool } from '../src/gen/pool.js'
import { BackendError } from '../src/gen/types.js'
import { LocalImageGenProvider } from '../src/imagegen/local.js'
import type { ImageGenRequest } from '../src/imagegen/provider.js'
import { FakeImage, PNG, until } from './mint-helpers.js'

const REQUEST: ImageGenRequest = { prompt: '一只戴帽子的猫', width: 1024, height: 1024, count: 1, references: [] }

function harness(factory?: (id: string) => FakeImage) {
  const fake = factory ? factory('card') : new FakeImage('card')
  const pool = new HealthPool<ImageBackendConfig, ImageBackend>(
    [{ id: 'card', type: 'openai-images', baseUrl: 'http://card', label: 'card', device: 'gpu0', maxConcurrent: 1 }],
    () => fake,
  )
  let videoBusy = false
  const db = {
    raw: { prepare: () => ({ get: () => (videoBusy ? { n: 1 } : undefined) }) },
  } as never
  const provider = new LocalImageGenProvider({ pool, db, callTimeoutMs: 2_000, queueTimeoutMs: 20_000 })
  return {
    fake,
    provider,
    setVideoBusy: (value: boolean) => {
      videoBusy = value
    },
  }
}

async function settled(provider: LocalImageGenProvider, id: string) {
  await until(() => provider.status(id)?.state === 'done' || provider.status(id)?.state === 'failed', 15_000)
  return provider.status(id)!
}

describe('local image provider', () => {
  it('submits, runs one job at a time in arrival order and returns its files', async () => {
    const { fake, provider } = harness()
    const gate = Promise.withResolvers<void>()
    fake.gate = gate.promise
    const first = await provider.submit({ ...REQUEST, references: [{ name: 'a.png', mime: 'image/png', bytes: PNG }] })
    const second = await provider.submit({ ...REQUEST, count: 2 })
    expect(second.position).toBe(2)
    await until(() => provider.status(first.id)?.state === 'running')

    expect(fake.active).toBe(1)
    gate.resolve()
    const one = await settled(provider, first.id)
    const two = await settled(provider, second.id)
    expect(one.results.map((file) => file.bytes.length)).toEqual([PNG.length])
    expect(two.done).toBe(2)
    expect(fake.peak).toBe(1)
    provider.stop()
  })

  it('waits while a mint job holds the card instead of pushing in front', async () => {
    const { provider, setVideoBusy } = harness()
    setVideoBusy(true)
    const job = await provider.submit(REQUEST)
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(provider.status(job.id)?.state).toBe('queued')
    setVideoBusy(false)
    expect((await settled(provider, job.id)).state).toBe('done')
    provider.stop()
  })

  it('retries a busy card and completes', async () => {
    const { fake, provider } = harness()
    fake.busy = 1
    const job = await provider.submit({ ...REQUEST, references: [{ name: 'a.png', mime: 'image/png', bytes: PNG }] })
    expect((await settled(provider, job.id)).state).toBe('done')
    provider.stop()
  })

  it('reports an unreachable backend after a few dispatches', async () => {
    const { fake, provider } = harness()
    fake.failEdit = 9
    const job = await provider.submit({ ...REQUEST, references: [{ name: 'a.png', mime: 'image/png', bytes: PNG }] })
    const view = await settled(provider, job.id)
    expect(view.state).toBe('failed')
    expect(view.error?.category).toBe('upstream_unavailable')
    provider.stop()
  })

  it('reports a content refusal without retrying forever', async () => {
    class Refusing extends FakeImage {
      override async edit(): Promise<ImageResult> {
        throw new BackendError('400 content_policy_violation: too many bicycles')
      }
    }
    const { provider } = harness(() => new Refusing('card'))
    const job = await provider.submit({ ...REQUEST, references: [{ name: 'a.png', mime: 'image/png', bytes: PNG }] })
    const view = await settled(provider, job.id)
    expect(view.error?.category).toBe('upstream_error')
    expect(view.error?.message).toContain('内容被上游拒了')
    provider.stop()
  })

  it('times a call that never answers out', async () => {
    const { fake, provider } = harness()
    fake.gate = Promise.withResolvers<void>().promise
    const job = await provider.submit({ ...REQUEST, references: [{ name: 'a.png', mime: 'image/png', bytes: PNG }] })
    const view = await settled(provider, job.id)
    expect(view.error?.category).toBe('upstream_timeout')
    provider.stop()
  })

  it('refuses at submit when every machine is offline', async () => {
    const { fake, provider } = harness()
    fake.online = false
    await expect(provider.submit(REQUEST)).rejects.toMatchObject({ category: 'upstream_unavailable' })
    provider.stop()
  })
})
