import { describe, expect, it } from 'vitest'
import { createLimit, LimitBusy } from '../src/limit.js'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('createLimit', () => {
  it('never runs more than max at once', async () => {
    const run = createLimit(2, 8, 1000)
    let active = 0
    let peak = 0
    await Promise.all(
      Array.from({ length: 6 }, () =>
        run(async () => {
          active += 1
          peak = Math.max(peak, active)
          await sleep(5)
          active -= 1
        }),
      ),
    )
    expect(peak).toBe(2)
  })

  it('hands a freed slot to the oldest waiter without a gap', async () => {
    const run = createLimit(1, 8, 1000)
    let active = 0
    let peak = 0
    const hold = run(async () => {
      active += 1
      peak = Math.max(peak, active)
      await sleep(30)
      active -= 1
    })
    await sleep(1)
    const one = run(async () => {
      active += 1
      peak = Math.max(peak, active)
      active -= 1
    })
    const two = run(async () => {
      active += 1
      peak = Math.max(peak, active)
      active -= 1
    })
    await Promise.all([hold, one, two])
    expect(peak).toBe(1)
  })

  it('removes a timed-out waiter so later callers still get through', async () => {
    const run = createLimit(1, 8, 25)
    let release = () => {}
    const hold = run(() => new Promise<void>((resolve) => (release = resolve)))
    await expect(run(() => Promise.resolve())).rejects.toBeInstanceOf(LimitBusy)
    release()
    await hold
    await expect(run(() => Promise.resolve())).resolves.toBeUndefined()
  })

  it('rejects when the queue is full', async () => {
    const run = createLimit(1, 1, 1000)
    let release = () => {}
    const hold = run(() => new Promise<void>((resolve) => (release = resolve)))
    await sleep(1)
    const queued = run(() => Promise.resolve())
    await expect(run(() => Promise.resolve())).rejects.toBeInstanceOf(LimitBusy)
    release()
    await hold
    await queued
  })
})
