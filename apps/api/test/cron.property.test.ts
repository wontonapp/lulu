import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { nextCronRun, parseCron, type CronSpec } from '../src/cron.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100
const MINUTE = 60_000
const zones = ['Asia/Shanghai', 'America/New_York', 'Europe/Berlin', 'UTC'] as const

const formatterFor = (timeZone: string) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  })

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
function zoned(at: number, timeZone: string) {
  const fields: Record<string, string> = {}
  for (const part of formatterFor(timeZone).formatToParts(new Date(at))) {
    if (part.type !== 'literal') fields[part.type] = part.value
  }
  return {
    year: Number(fields.year),
    month: Number(fields.month),
    day: Number(fields.day),
    hour: Number(fields.hour === '24' ? '0' : fields.hour),
    minute: Number(fields.minute),
    weekday: WEEKDAYS.indexOf(fields.weekday as string),
  }
}

function matches(spec: CronSpec, at: number, timeZone: string): boolean {
  const parts = zoned(at, timeZone)
  if (!spec.minute.has(parts.minute) || !spec.hour.has(parts.hour) || !spec.month.has(parts.month)) return false
  const dom = spec.dom.has(parts.day)
  const dow = spec.dow.has(parts.weekday)
  if (spec.domStar && spec.dowStar) return true
  if (spec.domStar) return dow
  if (spec.dowStar) return dom
  return dom || dow
}

const expressions = fc
  .tuple(
    fc.constantFrom('*', '0', '15', '30', '45', '0,30'),
    fc.constantFrom('*', '0', '9', '12', '9-11'),
    fc.constantFrom('*', '1', '15', '31', '1-7'),
    fc.constantFrom('*', '1', '2', '6'),
    fc.constantFrom('*', '1', '1-5', '0'),
  )
  .map((fields) => fields.join(' '))

const instants = fc.integer({ min: Date.UTC(2025, 0, 1), max: Date.UTC(2028, 0, 1) })

describe('nextCronRun invariants', () => {
  it('returns a time after the cursor that matches the expression', () => {
    fc.assert(
      fc.property(expressions, instants, fc.constantFrom(...zones), (expression, after, timeZone) => {
        const spec = parseCron(expression)
        const next = nextCronRun(spec, timeZone, after)
        if (next === null) return
        expect(next).toBeGreaterThan(after)
        expect(next).toBeLessThanOrEqual(after + 367 * 24 * 60 * MINUTE)
        expect(matches(spec, next, timeZone), `${expression} @ ${new Date(next).toISOString()} ${timeZone}`).toBe(true)
      }),
      { numRuns: RUNS },
    )
  })

  it('agrees with a minute scan over a short horizon', () => {
    fc.assert(
      fc.property(fc.constantFrom('* * * * *', '*/5 * * * *', '0 * * * *', '30 9 * * *'), instants, (expression, after) => {
        const spec = parseCron(expression)
        const start = Math.ceil((after + 1) / MINUTE) * MINUTE
        let expected: number | null = null
        const limit = start + 3 * 24 * 60 * MINUTE
        for (let at = start; at <= limit; at += MINUTE) {
          if (matches(spec, at, 'Asia/Shanghai')) {
            expected = at
            break
          }
        }
        expect(nextCronRun(spec, 'Asia/Shanghai', after)).toBe(expected)
      }),
      { numRuns: Math.max(5, Math.floor(RUNS / 10)) },
    )
  })

  it('answers an impossible expression within a small budget', () => {
    const started = performance.now()
    fc.assert(
      fc.property(instants, (after) => {
        expect(nextCronRun(parseCron('0 9 31 2 *'), 'Asia/Shanghai', after)).toBeNull()
      }),
      { numRuns: Math.max(10, Math.floor(RUNS / 2)) },
    )
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})
