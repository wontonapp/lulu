import { CronExpressionParser } from 'cron-parser'

export interface CronSpec {
  expression: string
  minute: Set<number>
  hour: Set<number>
  dom: Set<number>
  month: Set<number>
  dow: Set<number>
  domStar: boolean
  dowStar: boolean
  /** An explicit day-of-month no selected month can reach; it never fires. */
  invalid?: true
}

const FIELDS = /^[\d*,/-]+(?: [\d*,/-]+){4}$/

const parseFields = (expression: string) => CronExpressionParser.parse(expression, { strict: false }).fields
const setOf = (values: (number | string)[]): Set<number> => new Set(values.map(Number))

/** Parses a 5-field cron expression; invalid input throws. */
export function parseCron(expression: string): CronSpec {
  if (!FIELDS.test(expression.trim())) throw new Error('cron needs 5 fields of digits, , * / -')
  const parts = expression.trim().split(/\s+/)
  const domRaw = parts[2]!
  const dowRaw = parts[4]!
  const domStar = domRaw.startsWith('*')
  const dowStar = dowRaw.startsWith('*')
  const schedule = domStar && !dowStar ? [...parts.slice(0, 2), '*', ...parts.slice(3)] : parts
  let fields
  try {
    fields = parseFields(parts.join(' '))
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'Invalid explicit day of month definition') throw error
    if (dowStar) return { expression, minute: new Set(), hour: new Set(), dom: new Set(), month: new Set(), dow: new Set(), domStar, dowStar, invalid: true }
    // The weekday rescues an unreachable day; keep the real day set for tests.
    fields = parseFields([...parts.slice(0, 2), '*', ...parts.slice(3)].join(' '))
    const withDay = parseFields([...parts.slice(0, 3), '1,3,5,7,8,10,12', ...parts.slice(4)].join(' ')).dayOfMonth
    const dow = setOf(fields.dayOfWeek.values)
    if (dow.has(7)) {
      dow.delete(7)
      dow.add(0)
    }
    return {
      expression: [...parts.slice(0, 2), '*', ...parts.slice(3)].join(' '),
      minute: setOf(fields.minute.values),
      hour: setOf(fields.hour.values),
      dom: setOf(withDay.values),
      month: setOf(fields.month.values),
      dow,
      domStar,
      dowStar,
    }
  }
  const dow = setOf(fields.dayOfWeek.values)
  if (dow.has(7)) {
    dow.delete(7)
    dow.add(0)
  }
  return {
    expression: schedule.join(' '),
    minute: setOf(fields.minute.values),
    hour: setOf(fields.hour.values),
    dom: setOf(fields.dayOfMonth.values),
    month: setOf(fields.month.values),
    dow,
    domStar,
    dowStar,
  }
}

export function assertTimezone(timezone: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date())
  } catch {
    throw new Error(`unknown timezone "${timezone}"`)
  }
}

/** First matching minute strictly after `afterMs`, or null when there is none. */
export function nextCronRun(spec: CronSpec, timezone: string, afterMs: number): number | null {
  if (spec.invalid) return null
  try {
    const next = CronExpressionParser.parse(spec.expression, { currentDate: new Date(afterMs), tz: timezone, strict: false })
    for (let step = 0; step < 64; step += 1) {
      const at = next.next().getTime()
      if (at > afterMs) return at
    }
    return null
  } catch {
    return null
  }
}
