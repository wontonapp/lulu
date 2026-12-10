// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { useOrderPoll } from '../src/features/pets/order-page'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('polls while the order stream is down', async () => {
  const refetch = vi.fn()
  renderHook(() => useOrderPoll({ refetch }, 'down', false))
  await vi.advanceTimersByTimeAsync(3_000)
  expect(refetch).toHaveBeenCalled()
})

it('stops while the stream is live and starts again when it drops', async () => {
  const refetch = vi.fn()
  const view = renderHook((props: { live: 'live' | 'down' }) => useOrderPoll({ refetch }, props.live, false), { initialProps: { live: 'live' as 'live' | 'down' } })
  await vi.advanceTimersByTimeAsync(6_000)
  expect(refetch).not.toHaveBeenCalled()
  view.rerender({ live: 'down' })
  await vi.advanceTimersByTimeAsync(3_000)
  expect(refetch).toHaveBeenCalled()
})
