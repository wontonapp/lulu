import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type Harness, eventually, sandboxRuntime, startHarness } from './harness.ts'

let available = false
let harness: Harness | undefined

beforeAll(async () => {
  available = await sandboxRuntime()
  if (!available) console.warn('warm pool test skipped: docker, runsc/kata or image missing')
  else harness = await startHarness(60_000, { warm: { L1: 1, L2: 1 } })
}, 120_000)

afterAll(async () => {
  await harness?.close()
})

const stats = async () => (await harness!.request('GET', '/stats')).json
const warmOf = async (tier: 'L1' | 'L2') => {
  const body = await stats()
  return (body.sandboxes as { taskId: string; tier: string; sandboxId: string; state: string }[]).filter(
    (item) => item.tier === tier && item.taskId.startsWith('warm-') && item.state === 'ready',
  )
}
const byTask = async (taskId: string) => {
  const body = await stats()
  return (body.sandboxes as { taskId: string; tier: string; sandboxId: string }[]).find((item) => item.taskId === taskId)
}

const exec = async (taskId: string, callId: string, command: string) => {
  const answer = await harness!.request('POST', '/exec', { taskId, userId: 'u-warm', callId, command })
  expect(answer.status).toBe(200)
  return answer.json
}

describe('warm pool', () => {
  it('fills one slot per tier', async () => {
    if (!harness) return
    await harness.pool.warmUp()
    expect(await eventually(async () => (await warmOf('L1')).length === 1 && (await warmOf('L2')).length === 1, 180_000)).toBe(true)
  }, 240_000)
  it('hands the existing L1 container to the claiming task', async () => {
    if (!harness) return
    expect(await eventually(async () => (await warmOf('L1')).length === 1, 180_000)).toBe(true)
    const [warm] = await warmOf('L1')
    expect(warm).toBeDefined()

    const answer = await exec('t-claim-l1', 'c-1', 'git --version')
    expect(answer.tier).toBe('L1')

    const claimed = await byTask('t-claim-l1')
    expect(claimed?.sandboxId).toBe(warm!.sandboxId)
    // The slot is gone from the warm side; refill may already have added a new one.
    expect((await warmOf('L1')).every((item) => item.sandboxId !== warm!.sandboxId)).toBe(true)
  }, 240_000)

  it('mounts the claiming task tree, not the placeholder', async () => {
    if (!harness) return
    const written = await exec('t-claim-l1', 'c-2', 'echo hello > /task/probe.txt')
    expect(written.exitCode).toBe(0)
    const hostFile = path.join(harness.storageRoot, 'users', 'u-warm', 'tasks', 't-claim-l1', 'probe.txt')
    expect(await readFile(hostFile, 'utf8')).toBe('hello\n')
  }, 60_000)

  it('does not mark business containers warm', async () => {
    if (!harness) return
    // Let the refill from the first claim settle, then claim the new slot.
    expect(await eventually(async () => (await warmOf('L1')).length === 1, 180_000)).toBe(true)
    const before = await byTask('t-claim-l1')
    expect(before).toBeDefined()

    await exec('t-business-2', 'c-1', 'git --version')
    const after = await byTask('t-claim-l1')
    // With the old bug the second claim deleted the first task's container.
    expect(after?.sandboxId).toBe(before!.sandboxId)
    expect(await byTask('t-business-2')).toBeDefined()
  }, 240_000)

  it('hands the L2 warm container out directly', async () => {
    if (!harness) return
    expect(await eventually(async () => (await warmOf('L2')).length === 1, 180_000)).toBe(true)
    const [warm] = await warmOf('L2')
    const answer = await harness.request('POST', '/acquire', { taskId: 't-claim-l2', userId: 'u-warm', tier: 'L2', waitMs: 60_000 })
    expect(answer.status).toBe(200)
    expect(answer.json.sandbox.tier).toBe('L2')
    expect(answer.json.sandbox.sandboxId).toBe(warm!.sandboxId)
  }, 240_000)


  it('keeps distinct entries when the target is above one', async () => {
    if (!harness) return
    const two = await startHarness(60_000, { warm: { L1: 2, L2: 0 } })
    try {
      await two.pool.warmUp()
      expect(
        await eventually(async () => {
          const body = (await two.request('GET', '/stats')).json
          return (body.sandboxes as { tier: string }[]).filter((item) => item.tier === 'L1').length === 2
        }, 180_000),
      ).toBe(true)
    } finally {
      await two.close()
    }
  }, 240_000)
})
