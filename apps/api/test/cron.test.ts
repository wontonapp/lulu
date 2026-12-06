import { afterEach, describe, expect, it, vi } from 'vitest'

import { nextCronRun, parseCron } from '../src/cron.js'

const at = (iso: string): number => Date.parse(iso)

describe('cron parsing', () => {
  it('expands lists, ranges and steps', () => {
    const spec = parseCron('0,30 9-11 */2 * 1-5')
    expect([...spec.minute]).toEqual([0, 30])
    expect([...spec.hour]).toEqual([9, 10, 11])
    expect([...spec.dom]).toEqual([1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31])
    expect(spec.dowStar).toBe(false)
  })

  it('maps sunday 7 to 0 and rejects bad fields', () => {
    expect(parseCron('0 9 * * 7').dow.has(0)).toBe(true)
    expect(() => parseCron('0 9 * *')).toThrow()
    expect(() => parseCron('61 9 * * *')).toThrow()
  })
})

describe('next run', () => {
  it('finds the next daily slot in the requested timezone', () => {
    // 2026-01-01 08:00 Shanghai = 00:00Z.
    const next = nextCronRun(parseCron('30 9 * * *'), 'Asia/Shanghai', at('2026-01-01T00:00:00Z'))
    expect(new Date(next!).toISOString()).toBe('2026-01-01T01:30:00.000Z')
  })

  it('skips the weekend for weekdays', () => {
    // Friday 2026-01-02 10:00 Shanghai; next weekday 09:00 is Monday the 5th.
    const next = nextCronRun(parseCron('0 9 * * 1-5'), 'Asia/Shanghai', at('2026-01-02T02:00:00Z'))
    expect(new Date(next!).toISOString()).toBe('2026-01-05T01:00:00.000Z')
  })

  it('skips months without day 31', () => {
    // After 2026-01-31 09:00 Shanghai the next 31st is March.
    const next = nextCronRun(parseCron('0 9 31 * *'), 'Asia/Shanghai', at('2026-01-31T01:00:00Z'))
    expect(new Date(next!).toISOString()).toBe('2026-03-31T01:00:00.000Z')
  })

  it('ORs day-of-month and day-of-week when both are set', () => {
    // After Monday 2026-01-05 10:00, the 15th matches even though it is Thursday.
    const next = nextCronRun(parseCron('0 9 15 * 1'), 'Asia/Shanghai', at('2026-01-05T02:00:00Z'))
    expect(new Date(next!).toISOString()).toBe('2026-01-12T01:00:00.000Z')
    const later = nextCronRun(parseCron('0 9 15 * 1'), 'Asia/Shanghai', at('2026-01-12T02:00:00Z'))
    expect(new Date(later!).toISOString()).toBe('2026-01-15T01:00:00.000Z')
  })

  it('handles a timezone west of UTC', () => {
    // 2026-01-01 12:00 New York = 17:00Z; the next 09:00 local is the 2nd at 14:00Z.
    const next = nextCronRun(parseCron('0 9 * * *'), 'America/New_York', at('2026-01-01T17:00:00Z'))
    expect(new Date(next!).toISOString()).toBe('2026-01-02T14:00:00.000Z')
  })
})

describe('bounded search', () => {
  afterEach(() => vi.restoreAllMocks())

  it('does not walk every minute for an expression that never matches', () => {
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
    const next = nextCronRun(parseCron('0 9 31 2 *'), 'Asia/Shanghai', at('2026-01-01T00:00:00Z'))
    expect(next).toBeNull()
    expect(spy.mock.calls.length).toBeLessThan(10_000)
  })
})
