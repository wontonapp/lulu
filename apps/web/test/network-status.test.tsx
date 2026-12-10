// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LinkStatus } from '../src/components/network-status'
import { ApiError } from '../src/lib/api'
import { noteFailure, noteSuccess, resetNetworkForTest } from '../src/lib/network'

const lost = () => noteFailure(new ApiError('network', 0, 'lost'))
const sign = () => screen.queryByRole('status')
const retry = () => sign()?.querySelector('button') ?? null

beforeEach(() => {
  vi.useFakeTimers()
  // The health probe finds no route, so the link stays bad until a test says otherwise.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))))
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  resetNetworkForTest()
})

afterEach(() => {
  cleanup()
  resetNetworkForTest()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('the link sign in the top bar', () => {
  it('stays dark through a drop shorter than ten seconds', async () => {
    render(<LinkStatus />)
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(9_000))
    expect(sign()).toBeNull()
    act(() => noteSuccess())
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    expect(sign()).toBeNull()
  })

  it('lights after ten seconds as a retry, and says why only once the link has stayed bad', async () => {
    render(<LinkStatus />)
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(10_100))
    expect(retry()?.disabled).toBe(false)
    expect(sign()!.textContent).toBe('')
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(sign()!.textContent).not.toBe('')
  })

  it('tries the link again on a tap', async () => {
    render(<LinkStatus />)
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(10_100))
    const probes = vi.mocked(fetch).mock.calls.length
    fireEvent.click(retry()!)
    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(probes)
  })

  it('a sign that was seen turns into "back" for a moment, and a new break makes it a retry again', async () => {
    render(<LinkStatus />)
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(10_100))
    act(() => noteSuccess())
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(retry()?.disabled).toBe(true)
    expect(sign()!.textContent).toBe('')
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(10_100))
    expect(retry()?.disabled).toBe(false)
    act(() => noteSuccess())
    await act(() => vi.advanceTimersByTimeAsync(2_100))
    expect(sign()).toBeNull()
  })

  it('a sign that had said why says it is back, too', async () => {
    render(<LinkStatus />)
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(30_100))
    act(() => noteSuccess())
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(retry()?.disabled).toBe(true)
    expect(sign()!.textContent).not.toBe('')
  })

  it('keeps counting when one kind of trouble turns into another', async () => {
    render(<LinkStatus />)
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(6_000))
    act(() => noteFailure(new ApiError('internal', 500, 'boom')))
    await act(() => vi.advanceTimersByTimeAsync(4_100))
    expect(retry()?.disabled).toBe(false)
  })

  it('a sign that appears after the link has long been bad says why at once', async () => {
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(30_100))
    render(<LinkStatus />)
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(sign()!.textContent).not.toBe('')
  })

  it('every sign on screen counts from the same moment the link went bad', async () => {
    render(<LinkStatus place="float" />)
    act(lost)
    await act(() => vi.advanceTimersByTimeAsync(10_100))
    // A page with a bar opens while the link is still down: its sign is lit at once.
    render(<LinkStatus />)
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getAllByRole('status')).toHaveLength(2)
  })
})
