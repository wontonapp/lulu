import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { nowLine, resolveTimezone } from '../src/clock.js'

describe('prompt clock', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-02T17:40:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders the user zone, not UTC', () => {
    expect(nowLine('Asia/Shanghai')).toBe('现在是 2026-12-03 星期四 01:40（北京时间，UTC+8）')
    expect(nowLine('America/New_York')).toBe('现在是 2026-12-02 星期三 12:40（纽约时间，UTC-5）')
    expect(nowLine('UTC')).toBe('现在是 2026-12-02 星期三 17:40（UTC，UTC+0）')
  })

  it('handles DST and half-hour offsets', () => {
    vi.setSystemTime(new Date('2026-07-01T12:00:00Z'))
    expect(nowLine('America/New_York')).toContain('08:00（纽约时间，UTC-4）')
    expect(nowLine('Asia/Kolkata')).toContain('17:30（印度时间，UTC+5:30）')
  })

  it('resolves preference, then fallback, then Asia/Shanghai', () => {
    expect(resolveTimezone('Asia/Tokyo', 'UTC')).toBe('Asia/Tokyo')
    expect(resolveTimezone('', 'Europe/Paris')).toBe('Europe/Paris')
    expect(resolveTimezone('Nowhere/Bogus', 'Nowhere/Bogus')).toBe('Asia/Shanghai')
  })
})
