import { afterEach, describe, expect, it, vi } from 'vitest'

import { DueTimer } from '../src/due-timer.js'
import { nextWake } from '../src/heartbeat.js'

afterEach(() => vi.useRealTimers())

const at = (hour: number, minute = 0): number => Date.parse(`2026-12-04T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`)

describe('heartbeat clock', () => {
  it('wakes on the interval in the daytime', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at(12))
    let calls = 0
    const timer = new DueTimer(() => {
      calls += 1
    })
    timer.at(nextWake(at(12), 'Asia/Shanghai', '22:00-08:00', at(12), 30 * 60_000))
    await vi.advanceTimersByTimeAsync(29 * 60_000)
    expect(calls).toBe(0)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(calls).toBe(1)
  })

  it('stays asleep through quiet hours and wakes at their end', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(at(23))
    let calls = 0
    const timer = new DueTimer(() => {
      calls += 1
    })
    timer.at(nextWake(at(23), 'Asia/Shanghai', '22:00-08:00', at(23), 30 * 60_000))
    await vi.advanceTimersByTimeAsync(8 * 60 * 60_000)
    expect(calls).toBe(0)
    await vi.advanceTimersByTimeAsync(61 * 60_000)
    expect(calls).toBe(1)
  })
})
