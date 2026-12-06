import { afterEach, describe, expect, it, vi } from 'vitest'

import { DueTimer } from '../src/due-timer.js'

afterEach(() => vi.useRealTimers())

describe('DueTimer', () => {
  it('fires once at the requested instant and then stays idle', async () => {
    vi.useFakeTimers()
    const fired: number[] = []
    const timer = new DueTimer(() => fired.push(Date.now()))
    timer.in(1_000)
    expect(timer.armed).toBe(true)
    await vi.advanceTimersByTimeAsync(999)
    expect(fired).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(fired).toHaveLength(1)
    expect(timer.armed).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fired).toHaveLength(1)
  })

  it('keeps the earlier instant when a later one arrives', async () => {
    vi.useFakeTimers()
    const fired: number[] = []
    const timer = new DueTimer(() => fired.push(Date.now()))
    timer.in(1_000)
    timer.in(5_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fired).toHaveLength(1)
  })

  it('moves the wake-up earlier and cancels cleanly', async () => {
    vi.useFakeTimers()
    const fired: number[] = []
    const timer = new DueTimer(() => fired.push(Date.now()))
    timer.in(5_000)
    timer.in(1_000)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fired).toHaveLength(1)
    timer.in(5_000)
    timer.cancel()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fired).toHaveLength(1)
  })
})

describe('long waits', () => {
  it('splits a month-away wake-up instead of overflowing', async () => {
    vi.useFakeTimers()
    const fired: number[] = []
    const timer = new DueTimer(() => fired.push(Date.now()))
    timer.in(30 * 24 * 60 * 60_000)
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(fired).toEqual([])
    expect(timer.armed).toBe(true)
    await vi.advanceTimersByTimeAsync(29 * 24 * 60 * 60_000)
    expect(fired).toHaveLength(1)
    vi.useRealTimers()
  })
})
