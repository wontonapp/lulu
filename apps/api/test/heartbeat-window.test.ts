import { afterEach, describe, expect, it, vi } from 'vitest'

import { inQuietHours, nextQuietStart, nextWake, nextWindowStart, parseQuietHours } from '../src/heartbeat.js'

afterEach(() => vi.useRealTimers())

describe('heartbeat quiet window', () => {
  it('waits until the user local window instead of using the server offset', () => {
    vi.useFakeTimers()
    // 07:00 in Taipei on a UTC server.
    const now = Date.parse('2026-05-31T23:00:00Z')
    expect(new Date(nextWindowStart(now, 'Asia/Taipei', 8)).toISOString()).toBe('2026-06-01T00:00:00.000Z')
  })

  it('keeps the wall hour across a spring-forward day', () => {
    vi.useFakeTimers()
    const now = Date.parse('2026-03-08T06:30:00Z') // 01:30 in New York
    expect(new Date(nextWindowStart(now, 'America/New_York', 8)).toISOString()).toBe('2026-03-08T12:00:00.000Z')
  })

  it('does not fall back when midnight is skipped', () => {
    vi.useFakeTimers()
    const now = Date.parse('2026-03-08T04:30:00Z') // 23:30 in Havana
    expect(new Date(nextWindowStart(now, 'America/Havana', 0)).toISOString()).toBe('2026-03-08T05:00:00.000Z')
  })

  it('moves to tomorrow once the window has ended', () => {
    vi.useFakeTimers()
    const now = Date.parse('2026-05-31T15:00:00Z') // 23:00 in Taipei
    expect(new Date(nextWindowStart(now, 'Asia/Taipei', 8)).toISOString()).toBe('2026-06-01T00:00:00.000Z')
  })

  it('wraps midnight and treats the end as exclusive', () => {
    const window = parseQuietHours('22:00-08:00')
    expect(inQuietHours({ year: 2026, month: 12, day: 4, hour: 23, minute: 0 }, window)).toBe(true)
    expect(inQuietHours({ year: 2026, month: 12, day: 5, hour: 7, minute: 59 }, window)).toBe(true)
    expect(inQuietHours({ year: 2026, month: 12, day: 5, hour: 8, minute: 0 }, window)).toBe(false)
    expect(inQuietHours({ year: 2026, month: 12, day: 4, hour: 21, minute: 59 }, window)).toBe(false)
  })

  it('moves to the next start after an overnight gap', () => {
    vi.useFakeTimers()
    const now = Date.parse('2026-12-04T12:30:00+08:00')
    expect(new Date(nextQuietStart(now, 'Asia/Shanghai', 22 * 60 + 30)).toISOString()).toBe('2026-12-04T14:30:00.000Z')
  })

  it('wakes now in active hours but waits for quiet hours to end', () => {
    vi.useFakeTimers()
    const noon = Date.parse('2026-12-04T12:00:00+08:00')
    const night = Date.parse('2026-12-04T23:00:00+08:00')
    expect(nextWake(noon, 'Asia/Shanghai', '22:00-08:00', null, 1_800_000)).toBe(noon + 1_000)
    expect(new Date(nextWake(night, 'Asia/Shanghai', '22:00-08:00', night - 1_800_000, 1_800_000)).toISOString()).toBe('2026-12-05T00:00:00.000Z')
  })

  it('falls back instead of breaking on an invalid zone', () => {
    vi.useFakeTimers()
    const noon = Date.parse('2026-12-04T12:00:00+08:00')
    expect(nextQuietStart(noon, 'Not/AZone', 22 * 60)).toBe(Date.parse('2026-12-04T22:00:00+08:00'))
  })

  it('keeps the interval in active hours', () => {
    vi.useFakeTimers()
    const now = Date.parse('2026-12-04T12:10:00+08:00')
    expect(nextWake(now, 'Asia/Shanghai', '22:00-08:00', Date.parse('2026-12-04T12:00:00+08:00'), 1_800_000)).toBe(Date.parse('2026-12-04T12:30:00+08:00'))
  })
})
