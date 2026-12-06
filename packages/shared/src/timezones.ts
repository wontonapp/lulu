/** Platform fallback when a user has not picked a timezone. */
export const DEFAULT_TIMEZONE = 'Asia/Shanghai'

export interface TimezoneOption {
  zone: string
  label: string
}

/** Picker options; any IANA name that Intl accepts is also valid in the API. */
export const COMMON_TIMEZONES: readonly TimezoneOption[] = [
  { zone: 'Asia/Shanghai', label: '北京时间' },
  { zone: 'Asia/Hong_Kong', label: '香港时间' },
  { zone: 'Asia/Taipei', label: '台北时间' },
  { zone: 'Asia/Tokyo', label: '东京时间' },
  { zone: 'Asia/Seoul', label: '首尔时间' },
  { zone: 'Asia/Singapore', label: '新加坡时间' },
  { zone: 'Asia/Kolkata', label: '印度时间' },
  { zone: 'Asia/Dubai', label: '迪拜时间' },
  { zone: 'Europe/London', label: '伦敦时间' },
  { zone: 'Europe/Paris', label: '巴黎时间' },
  { zone: 'Europe/Berlin', label: '柏林时间' },
  { zone: 'Europe/Moscow', label: '莫斯科时间' },
  { zone: 'America/New_York', label: '纽约时间' },
  { zone: 'America/Chicago', label: '芝加哥时间' },
  { zone: 'America/Denver', label: '丹佛时间' },
  { zone: 'America/Los_Angeles', label: '洛杉矶时间' },
  { zone: 'America/Sao_Paulo', label: '圣保罗时间' },
  { zone: 'Australia/Sydney', label: '悉尼时间' },
  { zone: 'Pacific/Auckland', label: '奥克兰时间' },
  { zone: 'UTC', label: 'UTC' },
]
