import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { Paths } from '../src/paths.js'
import type { ApiConfig } from '../src/config.js'
import { ImageGenService, type ImageGenServiceDeps } from '../src/imagegen/service.js'
import type { ImageGenProvider, ImageGenRequest, ImageGenStatus } from '../src/imagegen/provider.js'
import { PNG, until } from './mint-helpers.js'

class FakeProvider implements ImageGenProvider {
  readonly jobs = new Map<string, ImageGenStatus>()
  readonly submitted: ImageGenRequest[] = []
  #seq = 0

  async submit(request: ImageGenRequest): Promise<{ id: string; position: number }> {
    const id = `job-${(this.#seq += 1)}`
    const position = this.jobs.size + 1
    this.jobs.set(id, { state: 'queued', position, done: 0, results: [] })
    this.submitted.push(request)
    return { id, position }
  }

  status(id: string): ImageGenStatus | undefined {
    return this.jobs.get(id)
  }

  forget(id: string): void {
    this.jobs.delete(id)
  }

  land(id: string): void {
    const job = this.jobs.get(id)!
    job.results.push({ name: 'x.png', mime: 'image/png', bytes: PNG })
    job.done += 1
    if (job.done >= (this.submitted[Number(id.split('-')[1]) - 1]?.count ?? 1)) job.state = 'done'
  }

  fail(id: string, message = '上游出错'): void {
    const job = this.jobs.get(id)!
    job.state = 'failed'
    job.error = { category: 'upstream_error', message }
  }
}

interface BubbleRecord {
  id: string
  type: string
  text: string
  deliverableId?: string
  roundId: string
  taskId: string
}

const services: ImageGenService[] = []

afterEach(() => {
  for (const service of services.splice(0)) service.stop()
})

async function world() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-imagegen-'))
  const paths = new Paths({ storageRoot: path.join(dir, 'storage') } as ApiConfig)
  await mkdir(paths.task('u1', 't1'), { recursive: true })
  const provider = new FakeProvider()
  const bubbles = new Map<string, BubbleRecord>()
  const deliverables: { id: string; name: string; path: string; size: number; mime: string }[] = []
  const usage: { purpose: string; userId: string; outputTokens: number }[] = []
  const events: { kind: string; payload: Record<string, unknown> }[] = []
  const alerts: string[] = []
  const deps: ImageGenServiceDeps = {
    provider,
    db: {
      addBubble: (input: { id: string; type: string; text?: string; roundId: string; taskId: string }) => void bubbles.set(input.id, { ...input, text: input.text ?? '' }),
      setBubble: (id: string, input: { text: string; deliverableId?: string }) => void Object.assign(bubbles.get(id)!, input),
      addDeliverable: (input: { id: string; name: string; path: string; size: number; mime: string }) => void deliverables.push(input),
      raw: {} as never,
    } as unknown as ImageGenServiceDeps['db'],
    paths: {
      resolveReal: (userId, taskId, rel) => paths.resolveReal(userId, taskId, rel),
      writeBuffer: async (userId, taskId, rel, bytes) => {
        const target = paths.resolve(userId, taskId, rel)
        await mkdir(path.dirname(target), { recursive: true })
        await writeFile(target, bytes)
        return bytes.length
      },
      deliver: async (_userId, _taskId, rel, name) => {
        const source = paths.resolve('u1', 't1', rel)
        return { path: path.join(dir, 'delivered', name), size: (await readFile(source)).length }
      },
    },
    usage: {
      record: (input) => void usage.push(input),
      sum: (userId, _scope, _since, _until, purpose) => ({
        input: 0,
        cachedInput: 0,
        output: usage.filter((row) => row.purpose === purpose && row.userId === userId).length,
      }),
    },
    emit: async (_taskId, kind, payload) => void events.push({ kind, payload: payload as Record<string, unknown> }),
    wake: async (_taskId, text) => void alerts.push(text),
  }
  const service = new ImageGenService(deps)
  services.push(service)
  const ctx = { taskId: 't1', userId: 'u1', roundId: 'r1', timezone: 'Asia/Shanghai' }
  return { dir, paths, provider, bubbles, deliverables, usage, events, alerts, service, ctx }
}

describe('image generation service', () => {
  it('creates a pending card, then writes the picture and swaps the card for it', async () => {
    const w = await world()
    const result = (await w.service.submit(w.ctx, { prompt: '鹈鹕骑自行车' })) as { imageId: string }
    expect(w.events.map((event) => event.kind)).toEqual(['image.pending', 'image.progress'])
    expect(w.bubbles.get(result.imageId)?.text).toBe('正在画｜鹈鹕骑自行车')
    w.provider.land('job-1')
    await until(() => w.deliverables.length === 1)
    const [ready] = w.events.filter((event) => event.kind === 'image.ready')
    expect(ready?.payload.name).toBe('鹈鹕骑自行车.png')
    expect(w.bubbles.get(result.imageId)?.deliverableId).toBe(w.deliverables[0]!.id)
    expect(w.bubbles.get(result.imageId)?.text).toBe('鹈鹕骑自行车.png')
    expect((await readFile(path.join(w.dir, 'storage', 'users', 'u1', 'tasks', 't1', 'public', 'images', `${result.imageId}-1.png`))).length).toBe(PNG.length)
  })

  it('counts every requested picture in the usage ledger', async () => {
    const w = await world()
    await w.service.submit(w.ctx, { prompt: '两张', count: 3 })
    expect(w.usage).toHaveLength(3)
    expect(w.usage.every((row) => row.purpose === 'image' && row.outputTokens === 1)).toBe(true)
  })

  it('stops at twenty pictures a day with a plain message', async () => {
    const w = await world()
    for (let index = 0; index < 20; index += 1) w.usage.push({ purpose: 'image', userId: 'u1', outputTokens: 1 })
    await expect(w.service.submit(w.ctx, { prompt: '再来一张' })).rejects.toMatchObject({
      category: 'quota_exceeded',
      message: expect.stringContaining('明天再来'),
    })
    w.usage.pop()
    await expect(w.service.submit(w.ctx, { prompt: '两张', count: 2 })).rejects.toMatchObject({
      message: expect.stringContaining('还能画 1 张'),
    })
  })

  it('keeps the failure on the card and wakes the owner', async () => {
    const w = await world()
    const result = (await w.service.submit(w.ctx, { prompt: '画一只猫' })) as { imageId: string }
    w.provider.fail('job-1', '内容被上游拒了')
    await until(() => w.alerts.length === 1)
    expect(w.bubbles.get(result.imageId)?.text).toBe('没画成｜内容被上游拒了')
    expect(w.bubbles.get(result.imageId)?.deliverableId).toBeUndefined()
    expect(w.events.some((event) => event.kind === 'image.failed')).toBe(true)
    expect(w.alerts[0]).toContain('内容被上游拒了')
  })

  it('passes a workspace reference through and refuses a non-image', async () => {
    const w = await world()
    await writeFile(path.join(w.dir, 'storage', 'users', 'u1', 'tasks', 't1', 'cat.png'), PNG)
    await w.service.submit(w.ctx, { prompt: '照这张改', references: ['cat.png'] })
    expect(w.provider.submitted[0]?.references).toHaveLength(1)
    await writeFile(path.join(w.dir, 'storage', 'users', 'u1', 'tasks', 't1', 'cat.txt'), 'meow')
    await expect(w.service.submit(w.ctx, { prompt: '照这张改', references: ['cat.txt'] })).rejects.toMatchObject({ category: 'invalid_input' })
  })
})
