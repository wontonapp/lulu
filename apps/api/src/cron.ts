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

/** Parses a 5-field cron expression; invalid input throws. */
export function parseCron(expression: string): CronSpec {
  if (expression.trim().split(/\s+/).length !== 5) throw new Error('cron needs 5 fields')
  let fields
  try {
    fields = CronExpressionParser.parse(expression, { strict: false }).fields
  } catch (error) {
    if (error instanceof Error && error.message === 'Invalid explicit day of month definition') {
      return { expression, minute: new Set(), hour: new Set(), dom: new Set(), month: new Set(), dow: new Set(), domStar: false, dowStar: false, invalid: true }
    }
    throw error
  }
  const dow = new Set(fields.dayOfWeek.values.map((value) => Number(value)))
  if (dow.has(7)) {
    dow.delete(7)
    dow.add(0)
  }
  return {
    expression,
    minute: new Set(fields.minute.values.map(Number)),
    hour: new Set(fields.hour.values.map(Number)),
    dom: new Set(fields.dayOfMonth.values.map(Number)),
    month: new Set(fields.month.values.map(Number)),
    dow,
    domStar: fields.dayOfMonth.isWildcard,
    dowStar: fields.dayOfWeek.isWildcard,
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
    let cursor = afterMs
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const at = CronExpressionParser.parse(spec.expression, { currentDate: new Date(cursor), tz: timezone, strict: false }).next().getTime()
      if (at > afterMs) return at
      cursor = at
    }
    return null
  } catch {
    return null
  }
}
