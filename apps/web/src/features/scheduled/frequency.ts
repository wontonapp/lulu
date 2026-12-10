export type FrequencyKind = 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly' | 'custom'

export const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** Builds the 5-field cron for the preset; custom passes the text through. */
export function cronFor(kind: FrequencyKind, time: string, weekday: number, dayOfMonth: number, month: number, custom: string): string {
  if (kind === 'custom') return custom.trim()
  const [hour = '9', minute = '0'] = time.split(':')
  const h = String(Number(hour))
  const m = String(Number(minute))
  if (kind === 'weekdays') return `${m} ${h} * * 1-5`
  if (kind === 'weekly') return `${m} ${h} * * ${weekday}`
  if (kind === 'monthly') return `${m} ${h} ${dayOfMonth} * *`
  if (kind === 'yearly') return `${m} ${h} ${dayOfMonth} ${month} *`
  return `${m} ${h} * * *`
}

/** Human sentence for a cron, built from the same presets we emit. */
export function describeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) return cron
  const [minute, hour, dom, month, dow] = parts as [string, string, string, string, string]
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return '自定义周期'
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  if (dom === '*' && month === '*' && dow === '*') return `每天 ${time}`
  if (dom === '*' && month === '*' && dow === '1-5') return `工作日 ${time}`
  if (dom === '*' && month === '*' && /^\d$/.test(dow)) return `每${WEEKDAY_NAMES[Number(dow)] ?? dow} ${time}`
  if (month === '*' && dow === '*' && /^\d+$/.test(dom)) return `每月 ${dom} 号 ${time}`
  if (/^\d+$/.test(month) && /^\d+$/.test(dom) && dow === '*') return `每年 ${month} 月 ${dom} 日 ${time}`
  if (/^\d+$/.test(month) && dom === '*' && dow === '*') return `${month} 月每天 ${time}`
  return '自定义周期'
}
