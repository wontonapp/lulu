import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type Harness, eventually, sandboxRuntime, startHarness } from './harness.ts'

let available = false
let harness: Harness | undefined

beforeAll(async () => {
  available = await sandboxRuntime()
  if (!available) console.warn('instance isolation test skipped: docker, runsc/kata or image missing')
  else harness = await startHarness(60_000)
}, 120_000)

afterAll(async () => {
  await harness?.close()
})

async function sideContainer(name: string, labels: Record<string, string>): Promise<string> {
  const container = await harness!.docker.raw.createContainer({
    name,
    Image: 'demo-atelier-sandbox:dev',
    Cmd: ['/bin/bash', '-c', 'sleep infinity'],
    Labels: labels,
    HostConfig: {
      Runtime: 'runsc',
      ReadonlyRootfs: true,
      Tmpfs: { '/tmp': 'rw,size=16m' },
      NetworkMode: 'none',
    },
  })
  await container.start()
  return container.id
}

describe('instance isolation', () => {
  it('names and labels containers with the instance', async () => {
    if (!harness) return
    const answer = await harness.request('POST', '/exec', { taskId: 't-own', userId: 'u-iso', callId: 'c-1', command: 'git --version' })
    expect(answer.status).toBe(200)
    const listed = await harness.docker.raw.listContainers({
      all: true,
      filters: { label: [`demo-atelier.instance=${harness.instance}`] },
    })
    expect(listed.length).toBe(1)
    expect(listed[0]!.Names.some((name) => name.startsWith(`/demo-atelier-sbx-${harness.instance}-`))).toBe(true)
  }, 120_000)

  it('sweeps only its own containers', async () => {
    if (!harness) return
    const own = await harness.docker.raw.listContainers({
      all: true,
      filters: { label: [`demo-atelier.instance=${harness.instance}`] },
    })
    expect(own.length).toBe(1)
    const suffix = randomUUID().slice(0, 8)
    const foreign = await sideContainer(`r6-foreign-${suffix}`, {
      'demo-atelier.component': 'sandbox',
      'demo-atelier.instance': 'r6-foreign-other',
    })
    const legacy = await sideContainer(`r6-legacy-${suffix}`, { 'demo-atelier.component': 'sandbox' })
    try {
      await harness.pool.sweep()
      const alive = async (id: string) =>
        (await harness!.docker.raw.listContainers({ all: true })).some((container) => container.Id === id)
      expect(await alive(own[0]!.Id)).toBe(true)
      expect(await alive(foreign)).toBe(true)
      // Containers from before the label existed still get cleaned up.
      expect(await eventually(async () => !(await alive(legacy)), 10_000)).toBe(true)
    } finally {
      await harness.docker.remove(foreign)
      await harness.docker.remove(legacy)
    }
  }, 60_000)
})
