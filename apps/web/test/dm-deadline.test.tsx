// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useDeadline } from '../src/features/friends/dm-page'

afterEach(() => vi.useRealTimers())

describe('takeover deadline', () => {
  it('ticks at the earlier of two takeover ends', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const start = Date.now()
    const { result } = renderHook(() => useDeadline(start + 1_000, start + 25_000))
    expect(result.current).toBe(start)
    act(() => vi.advanceTimersByTime(1_050))
    expect(result.current).toBeGreaterThanOrEqual(start + 1_000)
    expect(result.current).toBeLessThan(start + 25_000)
  })
})
