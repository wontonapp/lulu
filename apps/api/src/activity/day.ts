/**
 * Activity days are Asia/Shanghai natural days. Shanghai has no DST, so the
 * midnight is a fixed +08:00 offset from the key's date; the key itself comes
 * from Intl so the rest of the code cannot drift.
 */
export const ACTIVITY_TIMEZONE = 'Asia/Shanghai'
const FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: ACTIVITY_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export function shanghaiDay(at: number): string {
  const parts = FORMAT.formatToParts(new Date(at))
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function shanghaiDayStart(at: number): number {
  return Date.parse(`${shanghaiDay(at)}T00:00:00+08:00`)
}
