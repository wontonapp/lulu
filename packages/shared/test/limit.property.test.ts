import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { createLimit, LimitBusy } from '../src/limit.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('bounded semaphore', () => {
  it('never runs more than max at once and frees every slot afterwards', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 0, max: 3 }), fc.integer({ min: 1, max: 16 }), async (max, queue, total) => {
        const run = createLimit(max, queue, 200)
        let active = 0
        let peak = 0
        const outcomes = await Promise.all(
          Array.from({ length: total }, () =>
            run(async () => {
              active += 1
              peak = Math.max(peak, active)
              await Promise.resolve()
              active -= 1
            }).then(
              () => 'ok' as const,
              (error: unknown) => (error instanceof LimitBusy ? ('busy' as const) : Promise.reject(error)),
            ),
          ),
        )
        expect(peak).toBeLessThanOrEqual(max)
        expect(outcomes.filter((one) => one === 'busy').length).toBeLessThanOrEqual(Math.max(0, total - max - queue))
        // Everything is released: max more slots must all be available now.
        let fresh = 0
        await Promise.all(
          Array.from({ length: max }, () =>
            run(async () => {
              fresh += 1
            }),
          ),
        )
        expect(fresh).toBe(max)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('serves waiters in arrival order', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 6 }), async (count) => {
        const run = createLimit(1, count, 500)
        const order: number[] = []
        const gate = Promise.withResolvers<void>()
        const first = run(() => gate.promise)
        const queued = Array.from({ length: count }, (_, index) => run(async () => void order.push(index)))
        gate.resolve()
        await first
        await Promise.all(queued)
        expect(order).toEqual(Array.from({ length: count }, (_, index) => index))
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('an erroring task still releases its slot', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), async (max) => {
        const run = createLimit(max, max, 200)
        await Promise.all(
          Array.from({ length: max }, () =>
            run(() => Promise.reject(new Error('boom'))).catch(() => undefined),
          ),
        )
        await expect(run(async () => 'fine')).resolves.toBe('fine')
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('a full queue rejects immediately and timed-out waiters do not hold slots', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 2 }), async (queue) => {
        const run = createLimit(1, queue, 30)
        const gate = Promise.withResolvers<void>()
        const hold = run(() => gate.promise)
        const waiting = Array.from({ length: queue }, () => run(async () => 'queued'))
        await expect(run(async () => 'late')).rejects.toBeInstanceOf(LimitBusy)
        const settled = await Promise.allSettled(waiting)
        expect(settled.filter((one) => one.status === 'rejected' && one.reason instanceof LimitBusy)).toHaveLength(queue)
        gate.resolve()
        await hold
        await expect(run(async () => 'after')).resolves.toBe('after')
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })
})
