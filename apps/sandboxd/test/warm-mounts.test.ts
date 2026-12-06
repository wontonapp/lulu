import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { eventually, type Harness, sandboxRuntime, startHarness } from './harness.ts'

let available = false
let harness: Harness | undefined

beforeAll(async () => {
  available = await sandboxRuntime()
  if (!available) console.warn('warm mounts test skipped: docker, runsc/kata or image missing')
  else harness = await startHarness(60_000, { warm: { L1: 1, L2: 0 } })
}, 120_000)

afterAll(async () => {
  await harness?.close()
})

describe('warm containers', () => {
  it('mounts the claiming task tree, not the warm placeholder', async () => {
    if (!harness) return
    await harness.pool.warmUp()
    const ready = await eventually(async () => {
      const { json } = await harness!.request('GET', '/stats')
      return (json.sandboxes as { taskId: string }[]).some((item) => item.taskId.startsWith('warm-'))
    }, 180_000)
    expect(ready).toBe(true)

    const exec = async (taskId: string, callId: string, command: string) => {
      const answer = await harness.request('POST', '/exec', { taskId, userId: 'u-warm', callId, command })
      expect(answer.status).toBe(200)
      return answer.json
    }
    const upgraded = await exec('t-warm', 'c-1', 'git --version')
    expect(upgraded.tier).toBe('L1')
    const written = await exec('t-warm', 'c-2', 'echo hello > /task/probe.txt')
    expect(written.exitCode).toBe(0)

    const hostFile = path.join(harness.storageRoot, 'users', 'u-warm', 'tasks', 't-warm', 'probe.txt')
    expect(await readFile(hostFile, 'utf8')).toBe('hello\n')
  }, 240_000)
})
