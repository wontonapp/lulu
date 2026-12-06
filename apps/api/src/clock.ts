import { COMMON_TIMEZONES, DEFAULT_TIMEZONE } from '@cellar/shared'

const ZONE_LABELS = new Map(COMMON_TIMEZONES.map((option) => [option.zone, option.label]))

export function isValidTimezone(zone: string): boolean {
  if (zone.trim() === '') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0)
    return true
  } catch {
    return false
  }
}

export function resolveTimezone(preference: string | null | undefined, fallback: string): string {
  const preferred = preference?.trim() ?? ''
  if (isValidTimezone(preferred)) return preferred
  return isValidTimezone(fallback) ? fallback : DEFAULT_TIMEZONE
}

/** `GMT+08:00` -> `+8`, `GMT-05:30` -> `-5:30`, `GMT` -> `+0`. */
function utcOffset(zone: string, at: Date): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
    .formatToParts(at)
    .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT'
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name)
  if (!match) return '+0'
  const [, sign, hours, minutes] = match
  const hour = Number(hours)
  return minutes === '00' ? `${sign}${hour}` : `${sign}${hour}:${minutes}`
}

/**
 * One prompt line, e.g. `现在是 2026-12-03 星期四 01:40（北京时间，UTC+8）`.
 * The zone's own offset is read at `at`, so DST is handled.
 */
export function nowLine(zone: string, at: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at)
  const get = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? ''
  const date = `${get('year')}-${get('month')}-${get('day')}`
  const label = ZONE_LABELS.get(zone) ?? zone
  return `现在是 ${date} ${get('weekday')} ${get('hour')}:${get('minute')}（${label}，UTC${utcOffset(zone, at)}）`
}
