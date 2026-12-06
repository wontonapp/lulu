import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { type Harness, eventually, sandboxRuntime, startHarness } from './harness.ts'

let available = false
let harness: Harness | undefined

beforeAll(async () => {
  available = await sandboxRuntime()
  if (!available) console.warn('tier consistency test skipped: docker, runsc/kata or image missing')
  else harness = await startHarness(60_000)
}, 120_000)

afterAll(async () => {
  await harness?.close()
})

const exec = async (taskId: string, callId: string, command: string, projectId?: string) => {
  const answer = await harness!.request('POST', '/exec', { taskId, userId: 'u-tier', callId, command, ...(projectId ? { projectId } : {}) })
  expect(answer.status).toBe(200)
  return answer.json
}

describe('shell tier consistency', () => {
  it('keeps a task on L1 and resolves loopback from there', async () => {
    if (!harness) return
    const acquired = await harness.request('POST', '/acquire', { taskId: 't-tier', userId: 'u-tier' })
    expect(acquired.json.sandbox.tier).toBe('L0')

    const escalated = await exec('t-tier', 'c-1', 'git --version')
    expect(escalated.tier).toBe('L1')
    expect(escalated.exitCode).toBe(0)

    // A server started in L1 is visible to a loopback curl from the next line.
    const started = await exec('t-tier', 'c-2', 'nohup python3 -m http.server 8099 >/tmp/http.log 2>&1 &')
    expect(started.tier).toBe('L1')
    const reachable = await eventually(async () => {
      const probe = await exec('t-tier', 'c-3', "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8099/")
      return probe.tier === 'L1' && probe.stdout === '200'
    }, 10_000)
    expect(reachable).toBe(true)

    // Builtins stay on L1 too, so the shell does not flip back underneath.
    const builtin = await exec('t-tier', 'c-4', 'echo still-there')
    expect(builtin.tier).toBe('L1')
    expect(builtin.stdout).toBe('still-there\n')
  }, 240_000)

  it('remounts when project access changes between turns', async () => {
    if (!harness) return
    const project = path.join(harness.storageRoot, 'projects', 'p-one')
    await mkdir(project, { recursive: true })
    await writeFile(path.join(project, 'marker.txt'), 'mounted\n')

    const first = await exec('t-proj', 'c-p1', 'cat /project/marker.txt', 'p-one')
    expect(first.stdout).toBe('mounted\n')

    // The same task, now running for a user who lost the project.
    const without = await exec('t-proj', 'c-p2', 'ls /project')
    expect(without.exitCode).not.toBe(0)

    // Re-added: a fresh mount must appear without waiting for the idle sweep.
    const again = await exec('t-proj', 'c-p3', 'cat /project/marker.txt', 'p-one')
    expect(again.stdout).toBe('mounted\n')
  }, 240_000)

  it('passes TZ to both sandbox tiers', async () => {
    if (!harness) return
    const l0 = await harness.request('POST', '/exec', {
      taskId: 't-tz',
      userId: 'u-tier',
      callId: 'c-tz-l0',
      command: 'date',
      env: { TZ: 'Asia/Shanghai' },
    })
    expect(l0.json.stdout).toContain('CST')

    const l1 = await harness.request('POST', '/exec', {
      taskId: 't-tz',
      userId: 'u-tier',
      callId: 'c-tz-l1',
      command: 'date',
      tier: 'L1',
      env: { TZ: 'Asia/Shanghai' },
    })
    expect(l1.json.tier).toBe('L1')
    expect(l1.json.stdout).toContain('CST')
  }, 240_000)
})
