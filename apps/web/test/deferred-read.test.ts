// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cancelRead, rememberRead, scheduleRead, takeRead } from '../src/features/chat/deferred-read'
import { dropKept } from '../src/lib/kept'
import { setCacheOwner } from '../src/lib/query-cache'

beforeEach(() => {
  vi.useFakeTimers()
  setCacheOwner('u1', true)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('deferred read mark', () => {
  it('reports the visible message seq, not an event stream seq', () => {
    rememberRead('t1', 26)
    const send = vi.fn()
    scheduleRead('t1', 1_000, send)
    vi.advanceTimersByTime(1_050)
    expect(send).toHaveBeenCalledWith(26)
  })

  it('keeps only the furthest line', () => {
    rememberRead('t1', 26)
    rememberRead('t1', 20)
    const send = vi.fn()
    scheduleRead('t1', 1_000, send)
    vi.advanceTimersByTime(1_050)
    expect(send).toHaveBeenCalledWith(26)
  })

  it('drops a pending send when the chat is reopened', () => {
    rememberRead('t1', 26)
    const send = vi.fn()
    scheduleRead('t1', 1_000, send)
    expect(takeRead('t1')).toBe(26)
    vi.advanceTimersByTime(1_050)
    expect(send).not.toHaveBeenCalled()
  })

  it('drops everything on sign out', () => {
    rememberRead('t1', 26)
    const send = vi.fn()
    scheduleRead('t1', 1_000, send)
    setCacheOwner(null, false)
    dropKept()
    vi.advanceTimersByTime(1_050)
    expect(send).not.toHaveBeenCalled()
    expect(takeRead('t1')).toBeUndefined()
  })

  it('cancels a scheduled send', () => {
    rememberRead('t1', 26)
    const send = vi.fn()
    scheduleRead('t1', 1_000, send)
    cancelRead('t1')
    vi.advanceTimersByTime(1_050)
    expect(send).not.toHaveBeenCalled()
  })
})
