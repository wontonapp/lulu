import { describe, expect, it } from 'vitest'

import { nextCronRun, parseCron } from '../src/cron.js'

const NY = 'America/New_York'
const at = (iso: string): number => Date.parse(iso)
const wall = (instant: number): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: NY, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(
    new Date(instant),
  )

describe('cron across DST shifts', () => {
  it('runs the hour that does not exist at the shifted wall time when the clock springs forward', () => {
    // 2026-03-08 02:00 America/New_York jumps to 03:00; 02:30 becomes 03:30 that day.
    const next = nextCronRun(parseCron('30 2 * * *'), NY, at('2026-03-08T05:00:00Z'))
    expect(next).not.toBeNull()
    expect(new Date(next!).toISOString()).toBe('2026-03-08T07:30:00.000Z')
    expect(wall(next!)).toContain('03:30')
  })

  it('takes the first copy of the repeated hour when the clock falls back', () => {
    // 2026-11-01 02:00 EDT becomes 01:00 EST: 01:30 happens twice, cron fires once.
    const first = nextCronRun(parseCron('30 1 * * *'), NY, at('2026-11-01T04:00:00Z'))
    expect(new Date(first!).toISOString()).toBe('2026-11-01T05:30:00.000Z')
    const second = nextCronRun(parseCron('30 1 * * *'), NY, first! + 1)
    expect(new Date(second!).toISOString()).toBe('2026-11-02T06:30:00.000Z')
    expect(wall(first!)).toContain('01:30')
    expect(wall(second!)).toContain('01:30')
  })

  it('a 09:00 daily run stays at local 09:00 either side of both shifts', () => {
    for (const iso of ['2026-03-07T15:00:00Z', '2026-11-01T03:00:00Z']) {
      const next = nextCronRun(parseCron('0 9 * * *'), NY, at(iso))
      expect(next).not.toBeNull()
      expect(next!).toBeGreaterThan(at(iso))
      expect(wall(next!)).toMatch(/09:00/)
    }
  })
})

  it('keeps firing every 15 minutes inside the second repeated hour', () => {
    // 06:10Z is 01:10 EST, the second pass through 01:00.
    const next = nextCronRun(parseCron('*/15 * * * *'), NY, at('2026-11-01T06:10:00Z'))
    expect(next).not.toBeNull()
    expect(new Date(next!).toISOString()).toBe('2026-11-01T06:15:00.000Z')
  })

  it('still reaches the next day from the second repeated hour', () => {
    const next = nextCronRun(parseCron('30 1 * * *'), NY, at('2026-11-01T06:10:00Z'))
    expect(new Date(next!).toISOString()).toBe('2026-11-01T06:30:00.000Z')
  })
