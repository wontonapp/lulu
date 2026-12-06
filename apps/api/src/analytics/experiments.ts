import { createHash, randomUUID } from 'node:crypto'


import { ANALYTICS_EVENTS } from '@cellar/shared'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import type { Analytics } from './service.js'
import { srmP, twoProportionP, wilson, winProbability } from './stats.js'

export const MIN_SAMPLE = 100

export interface MetricSpec {
  type: 'conversion' | 'rate'
  event: string
  denominator?: string
  windowDays: number
}

export interface ExperimentRow {
  id: string
  key: string
  name: string
  kind: 'experiment' | 'flag'
  status: 'draft' | 'running' | 'stopped'
  audience: 'all' | 'admins'
  rollout: number
  primary_metric: string | null
  guardrail_metrics: string
  starts_at: number | null
  ends_at: number | null
  created_at: number
  created_by: string
}

interface VariantRow {
  experiment_id: string
  name: string
  weight: number
}

interface CacheEntry {
  experiment: ExperimentRow
  variants: VariantRow[]
}

export interface VariantResult {
  name: string
  weight: number
  exposed: number
  converters: number
  rate: number
  rateCi95: [number, number]
  lift: number | null
  ci95: [number, number]
  pValue: number
  winProbability: number
  guardrails: { key: string; value: number; ratio: number }[]
}

export interface ExperimentResults {
  experiment: ExperimentRow
  primary: MetricSpec | null
  variants: VariantResult[]
  method: string
  caveat: string | null
  srm: { p: number; alarm: boolean }
}

function metric(raw: unknown): MetricSpec {
  if (raw === null || typeof raw !== 'object') throw new HttpError(400, 'invalid_input', 'metric must be an object')
  const input = raw as Record<string, unknown>
  const type = input.type === 'rate' ? 'rate' : 'conversion'
  const event = String(input.event ?? '')
  if (!Object.hasOwn(ANALYTICS_EVENTS, event)) throw new HttpError(400, 'invalid_input', `unknown metric event ${event}`)
  const denominator = type === 'rate' ? String(input.denominator ?? '') : undefined
  if (denominator !== undefined && !Object.hasOwn(ANALYTICS_EVENTS, denominator)) throw new HttpError(400, 'invalid_input', `unknown denominator ${denominator}`)
  const windowDays = Number(input.windowDays ?? 7)
  if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 90) throw new HttpError(400, 'invalid_input', 'windowDays must be 1-90')
  return { type, event, ...(denominator ? { denominator } : {}), windowDays }
}

export function bucketOf(key: string, userId: string): number {
  const digest = createHash('sha256').update(`${key}:${userId}`).digest()
  return digest.readUInt32BE(0) % 10_000
}

export class Experiments {
  readonly #db: Db
  #analytics: Analytics | null = null
  #cache = new Map<string, CacheEntry>()

  constructor(db: Db) {
    this.#db = db
    this.reload()
  }

  setAnalytics(analytics: Analytics): void {
    this.#analytics = analytics
    analytics.setAssignments(this)
  }

  /** Key -> running/draft rows; reloaded after every admin write. */
  reload(): void {
    this.#cache.clear()
    const rows = this.#db.raw.prepare('SELECT * FROM experiments WHERE status != \'stopped\'').all() as unknown as ExperimentRow[]
    const variants = this.#db.raw.prepare('SELECT * FROM experiment_variants ORDER BY weight DESC, name').all() as unknown as VariantRow[]
    for (const row of rows) this.#cache.set(row.key, { experiment: row, variants: variants.filter((variant) => variant.experiment_id === row.id) })
  }

  list(): (ExperimentRow & { variants: { name: string; weight: number }[]; exposed: number })[] {
    const rows = this.#db.raw.prepare('SELECT * FROM experiments ORDER BY created_at DESC').all() as unknown as ExperimentRow[]
    const variants = this.#db.raw.prepare('SELECT experiment_id, name, weight FROM experiment_variants').all() as unknown as VariantRow[]
    const exposed = this.#db.raw.prepare('SELECT key, COUNT(*) AS n FROM experiment_exposures GROUP BY key').all() as { key: string; n: number }[]
    const counts = new Map(exposed.map((row) => [row.key, row.n]))
    return rows.map((row) => ({
      ...row,
      variants: variants.filter((variant) => variant.experiment_id === row.id).map(({ name, weight }) => ({ name, weight })),
      exposed: counts.get(row.key) ?? 0,
    }))
  }

  get(id: string): ExperimentRow {
    const row = this.#db.raw.prepare('SELECT * FROM experiments WHERE id = ?').get(id) as unknown as ExperimentRow | undefined
    if (!row) throw new HttpError(404, 'not_found', '实验不存在')
    return row
  }

  create(createdBy: string, input: Record<string, unknown>, now = Date.now()): ExperimentRow {
    const key = String(input.key ?? '')
    if (!/^[a-z][a-z0-9_.-]{1,63}$/.test(key)) throw new HttpError(400, 'invalid_input', 'key 用小写字母开头的 2-64 位小写字母、数字、点、下划线或横线')
    if (this.#db.raw.prepare('SELECT 1 FROM experiments WHERE key = ?').get(key)) throw new HttpError(409, 'conflict', '这个 key 已经有了')
    const name = String(input.name ?? '').trim()
    if (name === '' || name.length > 80) throw new HttpError(400, 'invalid_input', '名字要不空且不超过 80 字')
    const kind = input.kind === 'flag' ? 'flag' : 'experiment'
    const audience = input.audience === 'admins' ? 'admins' : 'all'
    const rollout = Number(input.rollout ?? 100)
    if (!Number.isInteger(rollout) || rollout < 0 || rollout > 100) throw new HttpError(400, 'invalid_input', 'rollout 要在 0-100')
    const rawVariants = Array.isArray(input.variants) ? (input.variants as Record<string, unknown>[]) : []
    if (rawVariants.length < 2 || rawVariants.length > 4) throw new HttpError(400, 'invalid_input', '要有 2-4 个分组')
    const seen = new Set<string>()
    const variants = rawVariants.map((variant) => {
      const name = String(variant.name ?? '')
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name)) throw new HttpError(400, 'invalid_input', '分组名用小写字母开头的小写字母、数字、下划线或横线')
      if (seen.has(name)) throw new HttpError(400, 'invalid_input', `分组 ${name} 重复了`)
      seen.add(name)
      const weight = Number(variant.weight ?? 0)
      if (!Number.isInteger(weight) || weight < 1) throw new HttpError(400, 'invalid_input', `分组 ${name} 的权重要是正整数`)
      return { name, weight }
    })
    const sum = variants.reduce((total, variant) => total + variant.weight, 0)
    const weights = variants.map((variant) => Math.max(1, Math.round((variant.weight / sum) * 10_000)))
    let left = 10_000 - weights.reduce((total, weight) => total + weight, 0)
    const ordered = [...weights.keys()].sort((a, b) => weights[b]! - weights[a]!)
    for (const index of ordered) {
      const room = left > 0 ? Infinity : weights[index]! - 1
      const step = left > 0 ? left : Math.min(-left, room)
      weights[index] = weights[index]! + (left > 0 ? step : -step)
      left -= left > 0 ? step : -step
      if (left === 0) break
    }
    // The share is proportional rather than exact until here; zero weights fail the CHECK.
    for (const [index, variant] of variants.entries()) variant.weight = weights[index]!
    const primary = kind === 'experiment' ? metric(input.primaryMetric) : input.primaryMetric ? metric(input.primaryMetric) : null
    const guardrails = Array.isArray(input.guardrails) ? input.guardrails.map((item) => metric(item)) : []
    const startsAt = input.startsAt === undefined || input.startsAt === null ? null : Number(input.startsAt)
    const endsAt = input.endsAt === undefined || input.endsAt === null ? null : Number(input.endsAt)
    if (startsAt !== null && !Number.isFinite(startsAt)) throw new HttpError(400, 'invalid_input', 'startsAt 不是时间')
    if (endsAt !== null && !Number.isFinite(endsAt)) throw new HttpError(400, 'invalid_input', 'endsAt 不是时间')
    if (startsAt !== null && endsAt !== null && endsAt <= startsAt) throw new HttpError(400, 'invalid_input', '结束要晚于开始')
    const row: ExperimentRow = {
      id: randomUUID(),
      key,
      name,
      kind,
      status: 'draft',
      audience,
      rollout,
      primary_metric: primary ? JSON.stringify(primary) : null,
      guardrail_metrics: JSON.stringify(guardrails),
      starts_at: startsAt,
      ends_at: endsAt,
      created_at: now,
      created_by: createdBy,
    }
    this.#db.raw.exec('BEGIN')
    try {
      this.#db.raw
        .prepare('INSERT INTO experiments (id, key, name, kind, status, audience, rollout, primary_metric, guardrail_metrics, starts_at, ends_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(row.id, key, name, kind, row.status, audience, rollout, row.primary_metric, row.guardrail_metrics, startsAt, endsAt, now, createdBy)
      const insert = this.#db.raw.prepare('INSERT INTO experiment_variants (experiment_id, name, weight) VALUES (?, ?, ?)')
      for (const variant of variants) insert.run(row.id, variant.name, variant.weight)
      this.#db.raw.exec('COMMIT')
    } catch (error) {
      this.#db.raw.exec('ROLLBACK')
      throw error
    }
    this.reload()
    return row
  }

  setStatus(id: string, status: 'draft' | 'running' | 'stopped'): ExperimentRow {
    const row = this.get(id)
    this.#db.raw.prepare('UPDATE experiments SET status = ? WHERE id = ?').run(status, row.id)
    this.reload()
    return this.get(id)
  }

  #eligible(experiment: ExperimentRow, user: { id: string; role: 'admin' | 'member' }, now: number): boolean {
    if (experiment.status !== 'running') return false
    if (experiment.starts_at !== null && experiment.starts_at > now) return false
    if (experiment.ends_at !== null && experiment.ends_at <= now) return false
    if (experiment.audience === 'admins' && user.role !== 'admin') return false
    return experiment.rollout >= 100 || bucketOf(`rollout:${experiment.key}`, user.id) < experiment.rollout * 100
  }

  #variantFor(entry: CacheEntry, user: { id: string; role: 'admin' | 'member' }, now: number, expose: boolean): { variant: string; exposed: boolean } {
    const existing = this.#db.raw.prepare('SELECT variant FROM experiment_assignments WHERE key = ? AND user_id = ?').get(entry.experiment.key, user.id) as { variant: string } | undefined
    let variant = existing?.variant
    if (!variant) {
      const point = bucketOf(`variant:${entry.experiment.key}`, user.id)
      let cursor = 0
      variant = entry.variants.at(-1)!.name
      for (const candidate of entry.variants) {
        cursor += candidate.weight
        if (point < cursor) {
          variant = candidate.name
          break
        }
      }
      this.#db.raw.prepare('INSERT INTO experiment_assignments (key, user_id, variant, first_at) VALUES (?, ?, ?, ?)').run(entry.experiment.key, user.id, variant, now)
    }
    this.#analytics?.rememberGroups(user.id, entry.experiment.key, variant)
    const first = this.#db.raw.prepare('INSERT OR IGNORE INTO experiment_exposures (key, user_id, at) VALUES (?, ?, ?)').run(entry.experiment.key, user.id, now)
    if (expose && first.changes > 0) this.#analytics?.track({ id: user.id }, 'experiment.exposure', { key: entry.experiment.key, variant })
    return { variant, exposed: first.changes > 0 || existing !== undefined }
  }

  /** Server-side evaluation. Unknown/off/draft still answer with control. */
  variantFor(key: string, user: { id: string; role: 'admin' | 'member' }, now = Date.now()): { variant: string; enabled: boolean; enrolled: boolean } {
    const entry = this.#cache.get(key)
    if (!entry || !this.#eligible(entry.experiment, user, now)) return { variant: 'control', enabled: false, enrolled: false }
    const result = this.#variantFor(entry, user, now, true)
    return { variant: result.variant, enabled: result.variant !== 'control', enrolled: true }
  }

  /** For event snapshots; assignments only, no exposure. */
  groupsFor(userId: string): Record<string, string> {
    const rows = this.#db.raw.prepare('SELECT key, variant FROM experiment_assignments WHERE user_id = ?').all(userId) as { key: string; variant: string }[]
    return Object.fromEntries(rows.map((row) => [row.key, row.variant]))
  }

  results(id: string, now = Date.now()): ExperimentResults {
    const experiment = this.get(id)
    const primary = experiment.primary_metric ? (JSON.parse(experiment.primary_metric) as MetricSpec) : null
    const guardrails = JSON.parse(experiment.guardrail_metrics) as MetricSpec[]
    const variants = this.#db.raw.prepare('SELECT name, weight FROM experiment_variants WHERE experiment_id = ? ORDER BY weight DESC, name').all(experiment.id) as unknown as { name: string; weight: number }[]
    const exposures = this.#db.raw.prepare('SELECT user_id, at FROM experiment_exposures WHERE key = ?').all(experiment.key) as { user_id: string; at: number }[]
    const assignments = this.#db.raw.prepare('SELECT user_id, variant FROM experiment_assignments WHERE key = ?').all(experiment.key) as { user_id: string; variant: string }[]
    const groupOf = new Map(assignments.map((row) => [row.user_id, row.variant]))
    const byVariant = new Map<string, { user_id: string; at: number }[]>()
    for (const exposure of exposures) {
      const variant = groupOf.get(exposure.user_id)
      if (!variant) continue
      const list = byVariant.get(variant) ?? []
      list.push(exposure)
      byVariant.set(variant, list)
    }
    const count = (event: string, since: number, until: number, users: Set<string>): number => {
      if (users.size === 0) return 0
      const rows = this.#db.raw
        .prepare(`SELECT DISTINCT user_id FROM analytics_events WHERE name = ? AND at >= ? AND at <= ? AND user_id IN (${[...users].map(() => '?').join(',')})`)
        .all(event, since, until, ...users) as { user_id: string }[]
      return rows.length
    }
    const rows = variants.map((variant) => {
      const listed = byVariant.get(variant.name) ?? []
      const users = new Set(listed.map((row) => row.user_id))
      const window = primary ? primary.windowDays * 86_400_000 : 0
      const till = Math.min(now, experiment.ends_at ?? now)
      const since = listed.length === 0 ? till : Math.min(...listed.map((row) => row.at), till)
      const converters = primary ? count(primary.event, primary.type === 'conversion' ? since : since, till, users) : 0
      const denominators = primary?.type === 'rate' && primary.denominator ? count(primary.denominator, since, till, users) : users.size
      const perUser = new Map(listed.map((row) => [row.user_id, row.at + window]))
      const converted = primary
        ? primary.type === 'conversion'
          ? [...users].filter((user) => {
              const until = Math.min(perUser.get(user)!, till)
              return count(primary.event, since, until, new Set([user])) > 0
            }).length
          : converters
        : 0
      return {
        name: variant.name,
        weight: variant.weight,
        exposed: users.size,
        converters: converted,
        rate: denominators === 0 ? 0 : converted / denominators,
        guardrails: guardrails.map((spec) => {
          const numerator = count(spec.event, since, till, users)
          const denominator = count(spec.denominator ?? spec.event, since, till, users)
          return { key: spec.event + (spec.denominator ? `/${spec.denominator}` : ''), value: numerator, ratio: denominator === 0 ? 0 : numerator / denominator }
        }),
      }
    })
    const control = rows.find((row) => row.name === 'control') ?? rows[0]
    const srm = srmP(rows.map((row) => row.exposed), rows.map((row) => row.weight))
    const withStats = rows.map((row) => {
      const diff = control ? row.rate - control.rate : 0
      const se = Math.sqrt((row.rate * (1 - row.rate)) / Math.max(1, row.exposed) + (control ? (control.rate * (1 - control.rate)) / Math.max(1, control.exposed) : 0))
      return {
        ...row,
        rateCi95: wilson(row.converters, row.exposed),
        lift: control && control.rate > 0 && row !== control ? (row.rate - control.rate) / control.rate : null,
        ci95: [Math.max(-1, diff - 1.96 * se), Math.min(1, diff + 1.96 * se)] as [number, number],
        pValue: control && row !== control ? twoProportionP(control.converters, control.exposed, row.converters, row.exposed) : 1,
        winProbability: control && row !== control ? winProbability(control.converters, control.exposed, row.converters, row.exposed) : 1,
      }
    })
    const tooFew = withStats.some((row) => row.exposed < MIN_SAMPLE)
    return {
      experiment,
      primary,
      variants: withStats,
      method: '两比例 z 检验（双侧 p 值未在表内展开），转化率 Wilson 95% 区间，胜率用 Beta(1,1) 正态近似',
      caveat: primary === null ? '这个开关还没定主要指标' : tooFew ? `每组不到 ${MIN_SAMPLE} 人，还看不出来` : null,
      srm: { p: srm, alarm: srm < 0.001 && exposures.length >= MIN_SAMPLE },
    }
  }
}
