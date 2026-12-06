import { ANALYTICS_EVENTS } from '@cellar/shared'

import type { Db } from '../db.js'

export interface Step {
  event: string
  props?: Record<string, string>
}

interface EventRow {
  user_id: string
  name: string
  props: string
  at: number
}

function propsMatch(raw: string, wanted: Record<string, string> | undefined): boolean {
  if (!wanted) return true
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return false
  }
  return Object.entries(wanted).every(([key, value]) => parsed[key] === value)
}

/** Read-side aggregation; every query is an index range over `at` or a user. */
export class AnalyticsQuery {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  overview(days: number, now = Date.now()): {
    active: { day: number; week: number; month: number }
    signups: { day: string; users: number }[]
    retention: { cohort: string; size: number; weeks: number[] }[]
    lulu: { sent: number; replied: number; medianReplyMs: number | null }
    churn: { id: string; username: string; displayName: string; lastAt: number; last: { name: string; at: number }[] }[]
  } {
    const from = now - days * 86_400_000
    const distinct = (since: number): number => {
      const row = this.#db.raw.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM analytics_events WHERE at >= ? AND user_id IS NOT NULL').get(since) as { n: number }
      return row.n
    }
    const signups = this.#db.raw
      .prepare("SELECT strftime('%Y-%m-%d', created_at / 1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS users FROM users WHERE is_anonymous = 0 AND created_at >= ? GROUP BY day ORDER BY day")
      .all(from) as { day: string; users: number }[]

    const weekStart = (time: number): number => {
      const date = new Date(time)
      const midnight = new Date(date.getFullYear(), date.getMonth(), date.getDate())
      const weekday = (midnight.getDay() + 6) % 7
      return midnight.getTime() - weekday * 86_400_000
    }
    const cohortFrom = now - 8 * 7 * 86_400_000
    const users = this.#db.raw.prepare('SELECT id, created_at FROM users WHERE is_anonymous = 0 AND created_at >= ?').all(cohortFrom) as { id: string; created_at: number }[]
    const activity = this.#db.raw.prepare('SELECT user_id, at FROM analytics_events WHERE user_id IS NOT NULL AND at >= ?').all(cohortFrom) as { user_id: string; at: number }[]
    const byUser = new Map<string, number[]>()
    for (const row of activity) {
      const list = byUser.get(row.user_id) ?? []
      list.push(row.at)
      byUser.set(row.user_id, list)
    }
    const cohorts = new Map<number, { ids: string[] }>()
    for (const user of users) {
      const start = weekStart(user.created_at)
      const cohort = cohorts.get(start) ?? { ids: [] }
      cohort.ids.push(user.id)
      cohorts.set(start, cohort)
    }
    const retention = [...cohorts.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([start, cohort]) => ({
        cohort: new Date(start).toISOString().slice(0, 10),
        size: cohort.ids.length,
        weeks: Array.from({ length: 8 }, (_, week) => {
          const begin = start + week * 7 * 86_400_000
          const end = begin + 7 * 86_400_000
          return cohort.ids.filter((id) => (byUser.get(id) ?? []).some((at) => at >= begin && at < end)).length
        }),
      }))

    const proactive = this.#db.raw.prepare("SELECT COUNT(*) AS n FROM analytics_events WHERE name = 'lulu.proactive' AND at >= ?").get(from) as { n: number }
    const delays = (this.#db.raw.prepare("SELECT props FROM analytics_events WHERE name = 'lulu.replied' AND at >= ?").all(from) as { props: string }[])
      .map((row) => {
        try {
          return Number((JSON.parse(row.props) as { delayMs?: number }).delayMs ?? NaN)
        } catch {
          return NaN
        }
      })
      .filter((value) => Number.isFinite(value))
      .sort((left, right) => left - right)
    const churnFrom = now - 7 * 86_400_000
    const churned = this.#db.raw
      .prepare(`SELECT u.id, u.username, u.display_name, MAX(e.at) AS last_at FROM users u JOIN analytics_events e ON e.user_id = u.id
        WHERE u.is_anonymous = 0 GROUP BY u.id HAVING last_at < ? ORDER BY last_at ASC LIMIT 30`)
      .all(churnFrom) as { id: string; username: string; display_name: string; last_at: number }[]
    const lastEvents = this.#db.raw.prepare('SELECT name, at FROM analytics_events WHERE user_id = ? ORDER BY at DESC LIMIT 3')
    return {
      active: { day: distinct(now - 86_400_000), week: distinct(now - 7 * 86_400_000), month: distinct(now - 30 * 86_400_000) },
      signups,
      retention,
      lulu: { sent: proactive.n, replied: delays.length, medianReplyMs: delays.length === 0 ? null : delays[Math.floor(delays.length / 2)]! },
      churn: churned.map((row) => ({
        id: row.id,
        username: row.username,
        displayName: row.display_name,
        lastAt: row.last_at,
        last: lastEvents.all(row.id) as { name: string; at: number }[],
      })),
    }
  }

  funnel(steps: Step[], from: number, to: number, withinMs: number): { step: Step; users: number; dropped: number }[] {
    if (steps.length === 0) return []
    const names = [...new Set(steps.map((step) => step.event))]
    const placeholders = names.map(() => '?').join(', ')
    const rows = this.#db.raw
      .prepare(`SELECT user_id, name, props, at FROM analytics_events WHERE name IN (${placeholders}) AND at >= ? AND at <= ? AND user_id IS NOT NULL ORDER BY user_id, at`)
      .all(...names, from, to) as unknown as EventRow[]
    const byUser = new Map<string, EventRow[]>()
    for (const row of rows) {
      const list = byUser.get(row.user_id) ?? []
      list.push(row)
      byUser.set(row.user_id, list)
    }
    const counts = steps.map(() => 0)
    for (const events of byUser.values()) {
      let cursor = -Infinity
      let entered = -Infinity
      for (const [index, step] of steps.entries()) {
        const hit = events.find((event) => event.at > cursor && event.name === step.event && propsMatch(event.props, step.props))
        if (!hit) break
        if (index === 0) entered = hit.at
        if (hit.at - entered > withinMs) break
        counts[index]! += 1
        cursor = hit.at
      }
    }
    return steps.map((step, index) => ({ step, users: counts[index]!, dropped: index === 0 ? 0 : counts[index - 1]! - counts[index]! }))
  }

  features(from: number): { feature: string; events: { name: string; users: number; count: number }[]; users: number; count: number }[] {
    const rows = this.#db.raw
      .prepare('SELECT name, user_id FROM analytics_events WHERE at >= ?')
      .all(from) as { name: string; user_id: string | null }[]
    const usage = new Map<string, { n: number; users: Set<string> }>()
    for (const row of rows) {
      const entry = usage.get(row.name) ?? { n: 0, users: new Set<string>() }
      entry.n += 1
      if (row.user_id) entry.users.add(row.user_id)
      usage.set(row.name, entry)
    }
    const features = new Map<string, { feature: string; events: { name: string; users: number; count: number }[]; users: number; count: number; userSet: Set<string> }>()
    for (const [name, def] of Object.entries(ANALYTICS_EVENTS)) {
      const entry = features.get(def.feature) ?? { feature: def.feature, events: [], users: 0, count: 0, userSet: new Set<string>() }
      const used = usage.get(name)
      for (const user of used?.users ?? []) entry.userSet.add(user)
      entry.events.push({ name, users: used?.users.size ?? 0, count: used?.n ?? 0 })
      entry.count += used?.n ?? 0
      features.set(def.feature, entry)
    }
    return [...features.values()].map(({ userSet, ...entry }) => ({ ...entry, users: userSet.size })).sort((left, right) => left.count - right.count || left.feature.localeCompare(right.feature))
  }

  timeline(userId: string, before: number, limit: number): { id: number; name: string; props: string; path: string | null; device: string | null; at: number; experiments: string | null }[] {
    return this.#db.raw
      .prepare('SELECT id, name, props, path, device, at, experiments FROM analytics_events WHERE user_id = ? AND at < ? ORDER BY at DESC, id DESC LIMIT ?')
      .all(userId, before, limit) as never
  }
}
