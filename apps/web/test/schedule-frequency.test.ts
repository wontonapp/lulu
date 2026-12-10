import { describe, expect, it } from 'vitest'

import { cronFor, describeCron } from '../src/features/scheduled/frequency'

describe('schedule frequency', () => {
  it('describes a dated yearly reminder instead of falling back to custom', () => {
    const text = describeCron('0 8 8 12 *')
    expect(text).not.toBe(describeCron('*/5 * * * *'))
    expect(text).toContain('12')
    expect(text).toContain('8')
    expect(text).toContain('08:00')
  })

  it('builds the same yearly cron back from the preset', () => {
    expect(cronFor('yearly', '08:00', 1, 8, 12, '')).toBe('0 8 8 12 *')
  })

  it('keeps the plain presets', () => {
    const daily = describeCron(cronFor('daily', '08:00', 1, 1, 1, ''))
    const monthly = describeCron(cronFor('monthly', '08:00', 1, 8, 1, ''))
    expect(daily).toContain('08:00')
    expect(monthly).toContain('8')
    expect([daily, monthly]).not.toContain(describeCron('*/5 * * * *'))
  })
})
