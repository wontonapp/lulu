import { randomUUID } from 'node:crypto'

import type { Db } from './db.js'
import type { UsageLedger } from './usage.js'

export const QUOTA_PERIODS = ['hour', 'day', 'week'] as const
export type QuotaPeriod = (typeof QUOTA_PERIODS)[number]
export type QuotaAction = 'pause' | 'remind'
export type QuotaScopeKind = 'all' | 'friends' | 'groups' | 'friend' | 'group'

const PERIOD_WORDS: Record<string, QuotaPeriod> = { 小时: 'hour', 天: 'day', 周: 'week', h: 'hour', d: 'day', w: 'week' }
const PERIOD_LABEL: Record<QuotaPeriod, string> = { hour: '小时', day: '天', week: '周' }

export interface UsageLimit {
  scope: QuotaScopeKind
  key: string
  name: string
  points: number
  period: QuotaPeriod
  action: QuotaAction
  line: number
}

export interface QuotaChat {
  kind: 'friend' | 'group'
  id: string
  name: string
}

export interface QuotaCheck {
  estimated: boolean
  rule: UsageLimit
  limit: number
  used: number
  grant: number
  resetsAt: number
}

export interface TokenUsage {
  input: number
  cachedInput: number
  output: number
}

/**
 * Prompt-cache hits bill at a tenth: the same ratio upstream providers charge,
 * and about 1/50 on our gateway. Input already counts the cached part, so only
 * the uncached remainder bills in full.
 */
export const CACHED_INPUT_WEIGHT = 0.1

export function billableTokens(usage: TokenUsage): number {
  const cached = Math.min(Math.max(0, usage.cachedInput), Math.max(0, usage.input))
  return usage.input - cached + cached * CACHED_INPUT_WEIGHT + usage.output
}

export function pointsOf(usage: TokenUsage, tokensPerPoint: number): number {
  return Math.ceil(billableTokens(usage) / tokensPerPoint)
}

const DAY = 86_400_000

function zoneParts(time: number, timeZone: string): { year: number; month: number; day: number; hour: number; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  }).formatToParts(new Date(time))
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')),
  }
}

function zoneOffset(time: number, timeZone: string): number {
  const parts = zoneParts(time, timeZone)
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour) - Math.floor(time / 3_600_000) * 3_600_000
}

function zonedTime(input: { year: number; month: number; day: number; hour: number }, timeZone: string): number {
  const wall = Date.UTC(input.year, input.month - 1, input.day, input.hour)
  let guess = wall - zoneOffset(wall, timeZone)
  guess = wall - zoneOffset(guess, timeZone)
  return guess
}

export function quotaWindow(period: QuotaPeriod, now: number, timeZone: string): { start: number; end: number } {
  const local = zoneParts(now, timeZone)
  if (period === 'hour') {
    const start = zonedTime(local, timeZone)
    return { start, end: start + 3_600_000 }
  }
  let date = new Date(Date.UTC(local.year, local.month - 1, local.day))
  if (period === 'week') date = new Date(date.getTime() - local.weekday * DAY)
  const base = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: 0 }
  const start = zonedTime(base, timeZone)
  if (period === 'day') return { start, end: zonedTime({ ...base, day: base.day + 1 }, timeZone) }
  return { start, end: zonedTime({ ...base, day: base.day + 7 }, timeZone) }
}

export function parseLimits(text: string): { rules: UsageLimit[]; errors: { line: number; message: string }[] } {
  const rules: UsageLimit[] = []
  const errors: { line: number; message: string }[] = []
  const seen = new Map<string, number>()
  text.split('\n').forEach((lineText, lineIndex) => {
    const line = lineIndex + 1
    let current: { kind: QuotaScopeKind; name: string; key: string } | null = null
    for (const raw of lineText.split(';')) {
      const value = raw.trim()
      if (value === '') continue
      const scope = value.match(/^(全部|所有好友|所有群)\s*:\s*(.+)$/) ?? value.match(/^(好友|群)\s*:\s*([^:]+?)\s*:\s*(.+)$/)
      let rest: string
      if (scope) {
        const simple = ['全部', '所有好友', '所有群'].includes(scope[1]!)
        const kind: QuotaScopeKind = simple ? ({ 全部: 'all', 所有好友: 'friends', 所有群: 'groups' } as const)[scope[1]!]! : scope[1] === '好友' ? 'friend' : 'group'
        const name = simple ? scope[1]! : scope[2]!.trim()
        if (!simple && name === '') {
          errors.push({ line, message: `${scope[1]}后面要写名字` })
          current = null
          continue
        }
        current = { kind, name, key: simple ? kind : `${kind}:${name}` }
        rest = (simple ? scope[2]! : scope[3]!).trim()
      } else if (current) {
        rest = value
      } else {
        errors.push({ line, message: '写法是 范围: 数量点/周期 动作' })
        continue
      }
      const amount = rest.match(/^(\d+)\s*点\s*\/\s*(\S+)\s*(.*)$/)
      if (!amount) {
        errors.push({ line, message: '数量写法是 500点/天' })
        continue
      }
      const points = Number(amount[1])
      if (!Number.isSafeInteger(points) || points <= 0) {
        errors.push({ line, message: '数量要是正整数' })
        continue
      }
      const period = PERIOD_WORDS[amount[2]!.toLowerCase()]
      if (!period) {
        errors.push({ line, message: '周期只能是小时、天、周' })
        continue
      }
      const actionText = amount[3]!.trim().replace(/^;+$/, '')
      if (actionText !== '' && actionText !== '暂停' && actionText !== '提醒') {
        errors.push({ line, message: '动作只能是暂停或提醒' })
        continue
      }
      const slot = `${current.key}/${period}`
      const previous = seen.get(slot)
      if (previous !== undefined) {
        errors.push({ line, message: `和第 ${previous} 行重复了` })
        continue
      }
      seen.set(slot, line)
      rules.push({ scope: current.kind, key: current.key, name: current.name, points, period, action: actionText === '提醒' ? 'remind' : 'pause', line })
    }
  })
  for (const rule of rules) {
    if (rule.period !== 'day') continue
    const weekly = rules.find((other) => other.key === rule.key && other.period === 'week')
    if (weekly && rule.points > weekly.points) {
      errors.push({ line: weekly.line, message: `${periodLabel(rule.period)}的额度比每周的还高` })
    }
  }
  return { rules, errors }
}

export function periodLabel(period: QuotaPeriod): string {
  return PERIOD_LABEL[period]
}
export function presetText(preset: { total: number; friend: number }): string {
  return `全部: ${preset.total}点/天 暂停; 所有好友: ${preset.friend}点/天 暂停`
}

const SCOPE_START = /^(全部|所有好友|所有群|好友|群)\s*:/

export function writeDayRule(text: string, kind: '好友' | '群', name: string, points: number | null): string {
  const scope = `${kind}: ${name}`
  const norm = (part: string) => part.trim().replace(/\s+/g, ' ')
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  const index = lines.findIndex((line) => line.split(';').some((part) => norm(part).startsWith(norm(scope))))
  if (index < 0) return points === null ? lines.join('\n') : [...lines, `${scope}: ${points}点/天 暂停`].join('\n')
  const parts = lines[index]!.split(';')
  const start = parts.findIndex((part) => norm(part).startsWith(norm(scope)))
  let end = start + 1
  while (end < parts.length && !SCOPE_START.test(parts[end]!.trim())) end += 1
  const prefix = parts[start]!.match(new RegExp(`^(\\s*${kind}\\s*:\\s*.*?\\s*:)`))?.[1] ?? `${scope}:`
  const fragments = parts.slice(start, end).flatMap((part, offset) => {
    const body = offset === 0 ? part.slice(prefix.length) : part
    return body.split(';').map((fragment) => fragment.trim()).filter((fragment) => fragment !== '' && !/点\s*\/\s*天/.test(fragment))
  })
  if (points !== null) fragments.unshift(`${points}点/天 暂停`)
  if (fragments.length > 0) parts.splice(start, end - start, `${prefix} ${fragments.join('; ')}`)
  else parts.splice(start, end - start)
  lines[index] = parts.filter((part) => part.trim() !== '').map((part) => part.trim()).join('; ')
  return lines.join('\n')
}

export class QuotaService {
  readonly #db: Db
  readonly #usage: UsageLedger
  readonly #config: { quotaTokensPerPoint: number; quotaPresets: { key: string; label: string; total: number; friend: number }[]; defaultGroupPoints: number }

  constructor(db: Db, config: { quotaTokensPerPoint: number; quotaPresets: { key: string; label: string; total: number; friend: number }[]; defaultGroupPoints: number }, usage: UsageLedger) {
    this.#db = db
    this.#usage = usage
    this.#config = config
  }

  get tokensPerPoint(): number {
    return this.#config.quotaTokensPerPoint
  }

  get presets(): { key: string; label: string; total: number; friend: number }[] {
    return this.#config.quotaPresets
  }

  get defaultGroupPoints(): number {
    return this.#config.defaultGroupPoints
  }

  text(userId: string): string {
    return this.#db.usageRules(userId)?.text ?? ''
  }

  rules(userId: string): UsageLimit[] {
    return parseLimits(this.text(userId)).rules
  }

  points(tokens: number): number {
    return this.pointsOf({ input: tokens, cachedInput: 0, output: 0 })
  }

  pointsOf(usage: TokenUsage): number {
    return pointsOf(usage, this.tokensPerPoint)
  }

  #applies(rule: UsageLimit, chat?: QuotaChat): boolean {
    if (rule.scope === 'all') return true
    if (!chat) return false
    if (rule.scope === 'friends') return chat.kind === 'friend'
    if (rule.scope === 'groups') return chat.kind === 'group'
    return rule.scope === chat.kind && (rule.name === chat.name || rule.name === chat.id)
  }

  #used(userId: string, rule: UsageLimit, start: number, end: number, chat?: QuotaChat): number {
    if (rule.scope === 'all') return this.pointsOf(this.#usage.sumAll(userId, start, end))
    if (!chat) return 0
    const sum = rule.scope === 'friends'
      ? this.#usage.sumKind(userId, 'friend', start, end)
      : rule.scope === 'groups'
        ? this.#usage.sumKind(userId, 'group', start, end)
        : this.#usage.sum(userId, `${chat.kind}:${chat.id}`, start, end)
    return this.pointsOf(sum)
  }

  #check(userId: string, rule: UsageLimit, timeZone: string, now: number, chat?: QuotaChat): QuotaCheck {

    const { start, end } = quotaWindow(rule.period, now, timeZone)
    const used = this.#used(userId, rule, start, end, chat)
    const estimated = rule.scope === 'all'
      ? this.#db.usageHasEstimated(userId, null, start, end)
      : rule.scope === 'friends'
        ? this.#db.usageHasEstimated(userId, 'friend', start, end)
        : rule.scope === 'groups'
          ? this.#db.usageHasEstimated(userId, 'group', start, end)
          : this.#db.usageHasEstimated(userId, `${rule.scope}:${chat?.id ?? rule.name}`, start, end)
    const grant = this.#db
      .usageGrants(userId, now)
      .filter((row) => (row.scope === 'all' || row.scope === rule.key) && row.period === rule.period)
      .reduce((sum, row) => sum + row.points, 0)
    return { estimated, rule, limit: rule.points + grant, used, grant, resetsAt: end }
  }

  /**
   * Rules that would be crossed by a call, nearest scope first: this chat,
   * then every chat of its kind, then the whole account.
   */
  checks(userId: string, timeZone: string, estimateTokens = 0, now = Date.now(), chat?: QuotaChat): { paused: QuotaCheck[]; reminded: QuotaCheck[]; all: QuotaCheck[] } {
    const all: QuotaCheck[] = []
    for (const rule of this.rules(userId)) {
      if (!this.#applies(rule, chat)) continue
      const check = this.#check(userId, rule, timeZone, now, chat)
      if (check.used + this.points(estimateTokens) > check.limit) all.push(check)
    }
    const rank = (check: QuotaCheck): number => check.rule.scope === 'all' ? 2 : check.rule.key === `${chat?.kind}:${chat?.name}` ? 0 : 1
    all.sort((a, b) => rank(a) - rank(b))
    const near: QuotaCheck[] = []
    const points = this.points(estimateTokens)
    for (const rule of this.rules(userId)) {
      if (!this.#applies(rule, chat)) continue
      const check = this.#check(userId, rule, timeZone, now, chat)
      if (check.used + points > check.limit) continue
      if (check.used === 0 || check.used + points < Math.ceil(check.limit * 0.8)) continue
      near.push({ ...check, rule: { ...rule, key: `${rule.key}@80`, action: 'remind' } })
    }
    if (chat?.kind === 'group' && chat.id !== '') {
      const check = this.defaultGroup(userId, { kind: 'group', id: chat.id, name: chat.name }, timeZone, now)
      if (check.used > 0 && check.used + points <= check.limit && check.used + points >= Math.ceil(check.limit * 0.8)) near.push({ ...check, rule: { ...check.rule, key: `${check.rule.key}@80`, action: 'remind' } })
    }
    return { paused: all.filter((check) => check.rule.action === 'pause'), reminded: [...near, ...all.filter((check) => check.rule.action === 'remind')], all }
  }

  state(userId: string, rule: UsageLimit, timeZone: string, now = Date.now(), chat?: QuotaChat): QuotaCheck {
    return this.#check(userId, rule, timeZone, now, chat)
  }

  defaultGroup(userId: string, chat: { kind: 'group'; id: string; name: string }, timeZone: string, now = Date.now()): QuotaCheck {
    const rule: UsageLimit = { scope: 'group', key: `group:${chat.id}`, name: chat.name, points: this.defaultGroupPoints, period: 'day', action: 'pause', line: 0 }
    return this.#check(userId, rule, timeZone, now, chat)
  }

  snapshot(userId: string, timeZone: string, now = Date.now(), chat?: QuotaChat): { rules: UsageLimit[]; checks: QuotaCheck[] } {
    const rules = this.rules(userId).filter((rule) => this.#applies(rule, chat))
    return { rules, checks: rules.map((rule) => this.#check(userId, rule, timeZone, now, chat)) }
  }

  limitMessage(check: QuotaCheck): string {
    const reset = new Date(check.resetsAt).toISOString()
    return `到了用量上限：${check.rule.name} ${check.limit} 点/${periodLabel(check.rule.period)}，${reset} 恢复`
  }

  save(userId: string, text: string, userAgent: string): void {
    const before = this.text(userId)
    this.#db.saveUsageRules(userId, text.trim())
    this.#db.addUsageChange({ id: randomUUID(), userId, before, after: text.trim(), userAgent })
  }

  grant(userId: string, scope: string, period: QuotaPeriod, points: number, timeZone: string, userAgent = '', now = Date.now()): UsageCheck {
    const end = quotaWindow(period, now, timeZone).end
    this.#db.addUsageGrant({ id: randomUUID(), userId, scope, period, points, expiresAt: end })
    this.#db.addUsageChange({
      id: randomUUID(),
      userId,
      before: this.text(userId),
      after: `临时加 ${points}点/${periodLabel(period)}（${new Date(end).toISOString()} 失效）`,
      userAgent,
    })
    return { scope, period, points, expiresAt: end }
  }
}

export interface UsageCheck {
  scope: string
  period: QuotaPeriod
  points: number
  expiresAt: number
}
