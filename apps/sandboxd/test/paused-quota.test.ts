import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type Harness, eventually, sandboxRuntime, startHarness } from './harness.ts'

let available = false
let harness: Harness | undefined

beforeAll(async () => {
  available = await sandboxRuntime()
  if (!available) console.warn('paused quota test skipped: docker, runsc/kata or image missing')
  // One CPU per user: a paused task must not lock the next one out.
  else harness = await startHarness(60_000, { limits: { maxUserCpu: 1 } })
}, 120_000)

afterAll(async () => {
  await harness?.close()
})

const exec = async (taskId: string, callId: string) => {
  const answer = await harness!.request('POST', '/exec', { taskId, userId: 'u-quota', callId, command: 'git --version' })
  return answer
}

describe('paused sandboxes and the personal quota', () => {
  it('lets another task start while a paused one holds the CPU allowance', async () => {
    if (!harness) return
    const first = await exec('t-paused', 'c-1')
    expect(first.status).toBe(200)
    expect(first.json.tier).toBe('L1')

    await harness.request('POST', '/pause', { taskId: 't-paused' })
    expect(await eventually(async () => (await harness!.stateOf('t-paused')) === 'paused', 20_000)).toBe(true)

    const second = await exec('t-next', 'c-2')
    expect(second.status).toBe(200)
    expect(second.json.tier).toBe('L1')
  }, 240_000)
})
