import { describe, expect, it } from 'vitest'

import { Quota } from '../src/quota.js'
import { makeStorage, sampleFile } from './helpers.js'

describe('quota', () => {
  it('counts both home and tasks', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    await sampleFile(storage.home('u1'), 'a.bin', 'x'.repeat(100))
    await sampleFile(storage.task('u1', 't1'), 'b.bin', 'y'.repeat(50))
    const quota = new Quota({ limit: async () => 1_000, scan: (user) => [storage.home(user), storage.tasksRoot(user)] })
    const used = await quota.bytes('u1')
    expect(used).toBeGreaterThanOrEqual(150)
    const usage = await quota.usage('u1')
    expect(usage.quotaBytes).toBe(1_000)
  })

  it('refuses a reservation over the limit and frees it when settled', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    await sampleFile(storage.home('u1'), 'a.bin', 'x'.repeat(100))
    const quota = new Quota({ limit: async () => 200, scan: (user) => [storage.home(user)] })
    await quota.bytes('u1')
    await quota.reserve('u1', 50)
    await expect(quota.reserve('u1', 100)).rejects.toThrow(/quota/)
    quota.settle('u1', 50)
    await expect(quota.reserve('u1', 100)).resolves.toBeUndefined()
  })

  it('never reports negative usage after settling a failed write', async () => {
    const storage = await makeStorage()
    await storage.createTask('u1', 't1')
    const quota = new Quota({ limit: async () => 100, scan: (user) => [storage.home(user)] })
    await quota.bytes('u1')
    await quota.reserve('u1', 40)
    quota.settle('u1', 40)
    expect(await quota.bytes('u1')).toBeGreaterThanOrEqual(0)
  })
})
