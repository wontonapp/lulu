import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type Harness, sandboxRuntime, startHarness } from './harness.ts'

let available = false
let harness: Harness | undefined

beforeAll(async () => {
  available = await sandboxRuntime()
  if (!available) console.warn('single container test skipped: docker, runsc/kata or image missing')
  else harness = await startHarness(60_000)
}, 120_000)

afterAll(async () => {
  await harness?.close()
})

describe('one container per task', () => {
  it('replaces the shell container when the browser tier starts', async () => {
    if (!harness) return
    const shell = await harness.request('POST', '/exec', { taskId: 't-single', userId: 'u-single', callId: 'c-1', command: 'git --version' })
    expect(shell.status).toBe(200)
    expect(shell.json.tier).toBe('L1')

    const browser = await harness.request('POST', '/acquire', { taskId: 't-single', userId: 'u-single', tier: 'L2', waitMs: 60_000 })
    expect(browser.status).toBe(200)
    expect(browser.json.sandbox.tier).toBe('L2')

    const listed = await harness.docker.raw.listContainers({
      all: true,
      filters: { label: ['demo-atelier.task=t-single', `demo-atelier.instance=${harness.instance}`] },
    })
    expect(listed.length).toBe(1)

    // Later shell lines run where the browser runs, so localhost agrees.
    const later = await harness.request('POST', '/exec', { taskId: 't-single', userId: 'u-single', callId: 'c-2', command: 'echo still-here' })
    expect(later.status).toBe(200)
    expect(later.json.tier).toBe('L2')
    expect(later.json.stdout).toBe('still-here\n')
  }, 240_000)
})
