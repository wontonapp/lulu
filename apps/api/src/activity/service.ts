import { randomUUID } from 'node:crypto'
import { itemById, viewItem } from '../mint/items.js'
import type { MediaClip } from '../mint/media.js'

import type { Db } from '../db.js'
import { HttpError } from '../tasks.js'
import type { Mint } from '../mint/service.js'
import { conditionKnown, conditionMet, type ActivityRow } from './conditions.js'
import { shanghaiDay } from './day.js'
import { grantRewards, parseRewards, SIGNUP_ACTIVITY, validateRewards, type GrantedReward, type Reward } from './rewards.js'

export interface ActivityView {
  id: string
  kind: string
  title: string
  startsAt: string
  endsAt: string | null
  period: 'daily' | 'once'
  condition: string | null
  rewards: (Reward & { preview?: { portrait: string | null; clip?: MediaClip } | null })[]
  autoGrant: boolean
  claimed: boolean
  eligible: boolean
}

const DEFAULT_ACTIVITIES: { id: string; kind: ActivityRow['kind']; title: string; period: ActivityRow['period']; condition: string | null; rewards: Reward[] }[] = [
  { id: 'daily-checkin', kind: 'checkin', title: '每日签到', period: 'daily', condition: null, rewards: [{ type: 'credits', amount: 1, tradable: true }] },
  {
    id: 'daily-task',
    kind: 'daily_task',
    title: '今天和噜噜聊一句',
    period: 'daily',
    condition: 'message_today',
    rewards: [{ type: 'credits', amount: 1, tradable: true }],
  },
  { id: SIGNUP_ACTIVITY, kind: 'campaign', title: '注册奖励', period: 'once', condition: null, rewards: [{ type: 'credits', amount: 10, tradable: true }] },
]

export const NEWCOMER_ACTIVITY = 'newcomer-vouchers'

export class Activities {
  readonly #db: Db
  readonly #mint: Mint

  constructor(db: Db, mint: Mint) {
    this.#db = db
    this.#mint = mint
  }

  row(id: string): ActivityRow | undefined {
    return this.#db.raw.prepare('SELECT * FROM activities WHERE id = ?').get(id) as unknown as ActivityRow | undefined
  }

  ensureDefaults(): void {
    const at = this.#mint.now()
    // Vouchers are gone. Strip them once from rows an older install keeps;
    // a campaign left with no reward at all is ended, not refilled.
    const rows = this.#db.raw.prepare("SELECT * FROM activities WHERE rewards LIKE '%mint_voucher%'").all() as unknown as ActivityRow[]
    for (const row of rows) {
      const rewards = parseRewards(row).filter((reward) => (reward.type as string) !== 'mint_voucher')
      this.#db.raw.prepare('UPDATE activities SET rewards = ?, status = ? WHERE id = ?')
        .run(JSON.stringify(rewards), rewards.length === 0 ? 'ended' : row.status, row.id)
    }
    for (const item of DEFAULT_ACTIVITIES) {
      this.#db.raw
        .prepare(
          `INSERT OR IGNORE INTO activities (id, kind, title, starts_at, ends_at, period, condition, rewards, auto_grant, status, created_by, created_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 0, 'active', 'system', ?)`,
        )
        .run(item.id, item.kind, item.title, 0, item.period, item.condition, JSON.stringify(item.rewards), at)
    }
    this.#db.raw
      .prepare(
        `INSERT OR IGNORE INTO activities (id, kind, title, starts_at, ends_at, period, condition, rewards, auto_grant, status, created_by, created_at)
         VALUES (?, 'campaign', '新人礼：三张铸造券', ?, NULL, 'once', NULL, '[]', 1, 'ended', 'system', ?)`,
      )
      .run(NEWCOMER_ACTIVITY, 0, at)
  }

  #periodKey(row: ActivityRow, at: number): string {
    return row.period === 'daily' ? shanghaiDay(at) : 'once'
  }

  #claimOf(row: ActivityRow, userId: string, at: number): boolean {
    return this.#db.raw
      .prepare('SELECT 1 FROM activity_claims WHERE activity_id = ? AND user_id = ? AND period_key = ?')
      .get(row.id, userId, this.#periodKey(row, at)) !== undefined
  }

  ensureAutoGrants(userId: string): void {
    const at = this.#mint.now()
    const rows = this.#db.raw
      .prepare("SELECT * FROM activities WHERE auto_grant = 1 AND status = 'active' AND (ends_at IS NULL OR ends_at > ?)")
      .all(at) as unknown as ActivityRow[]
    for (const row of rows) {
      if (this.#claimOf(row, userId, at)) continue
      try {
        this.#mint.tx(() => this.#claim(row, userId, at))
      } catch (error) {
        if (!(error instanceof HttpError && error.code === 'already_claimed')) throw error
      }
    }
  }

  /**
   * Registration only queues the claim: the auth library may still hold a
   * transaction, so the payout itself is attempted here and retried on first
   * access when that transaction is still open.
   */
  grantSignup(userId: string): void {
    const at = this.#mint.now()
    this.#db.raw
      .prepare("INSERT OR IGNORE INTO activity_claims (activity_id, user_id, period_key, rewards, created_at) VALUES (?, ?, 'once', '[]', ?)")
      .run(SIGNUP_ACTIVITY, userId, at)
    try {
      this.#settleSignup(userId)
    } catch (error) {
      if (!String((error as Error).message).includes('within a transaction')) throw error
    }
  }

  #settleSignup(userId: string): void {
    const row = this.row(SIGNUP_ACTIVITY)
    if (!row) return
    this.#mint.tx(() => {
      const claim = this.#db.raw
        .prepare("SELECT rewards FROM activity_claims WHERE activity_id = ? AND user_id = ? AND period_key = 'once'")
        .get(SIGNUP_ACTIVITY, userId) as { rewards: string } | undefined
      if (!claim || claim.rewards !== '[]') return
      const rewards = grantRewards(this.#mint, row, userId, this.#mint.now())
      this.#db.raw
        .prepare("UPDATE activity_claims SET rewards = ? WHERE activity_id = ? AND user_id = ? AND period_key = 'once'")
        .run(JSON.stringify(rewards), SIGNUP_ACTIVITY, userId)
    })
  }

  onAccess(userId: string): void {
    this.#mint.tx(() => {
      this.#mint.ensureUser(userId)
      this.#settleSignup(userId)
    })
    this.ensureAutoGrants(userId)
  }

  #live(at: number): ActivityRow[] {
    return this.#db.raw
      .prepare("SELECT * FROM activities WHERE status = 'active' AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?) ORDER BY created_at")
      .all(at, at) as unknown as ActivityRow[]
  }

  #rewards(row: ActivityRow): ActivityView['rewards'] {
    return parseRewards(row).map((reward) => {
      if (reward.type !== 'pet' && reward.type !== 'potion') return reward
      const item = itemById(this.#db, reward.type === 'pet' ? reward.characterId : reward.transformId)
      if (!item) return { ...reward, preview: null }
      const view = viewItem(this.#db, item)
      const clip = view.clips[0]
      return { ...reward, preview: { portrait: view.portrait, ...(clip ? { clip } : {}) } }
    })
  }


  list(userId: string): ActivityView[] {
    this.onAccess(userId)
    const at = this.#mint.now()
    const rows = this.#live(at)
    return rows
      .filter((row) => !row.auto_grant && row.id !== SIGNUP_ACTIVITY)
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        startsAt: new Date(row.starts_at).toISOString(),
        endsAt: row.ends_at === null ? null : new Date(row.ends_at).toISOString(),
        period: row.period,
        condition: row.condition,
        rewards: this.#rewards(row),
        autoGrant: row.auto_grant === 1,
        claimed: this.#claimOf(row, userId, at),
        eligible: !this.#claimOf(row, userId, at) && conditionMet(this.#db, row.condition, userId, at),
      }))
  }

  adminList(status: 'active' | 'ended' | 'all' = 'all'): (ActivityView & { status: string; claims: number; createdBy: string; autoGrant: boolean })[] {
    const rows = (
      status === 'all'
        ? this.#db.raw.prepare('SELECT * FROM activities ORDER BY created_at DESC').all()
        : this.#db.raw.prepare('SELECT * FROM activities WHERE status = ? ORDER BY created_at DESC').all(status)
    ) as unknown as ActivityRow[]
    return rows.map((row) => {
      const claims = this.#db.raw.prepare('SELECT COUNT(*) AS n FROM activity_claims WHERE activity_id = ?').get(row.id) as { n: number }
      return {
        id: row.id,
        kind: row.kind,
        title: row.title,
        startsAt: new Date(row.starts_at).toISOString(),
        endsAt: row.ends_at === null ? null : new Date(row.ends_at).toISOString(),
        period: row.period,
        condition: row.condition,
        rewards: parseRewards(row),
        autoGrant: row.auto_grant === 1,
        claimed: false,
        eligible: true,
        status: row.status,
        createdBy: row.created_by,
        claims: claims.n,
        // Same filter as grantAll: everyone registered who has not claimed once.
        grantTargets: (this.#db.raw.prepare("SELECT COUNT(*) AS n FROM users u WHERE u.is_anonymous = 0 AND u.system_kind IS NULL AND NOT EXISTS (SELECT 1 FROM activity_claims c WHERE c.activity_id = ? AND c.user_id = u.id AND c.period_key = 'once')").get(row.id) as { n: number }).n,
      }
    })
  }

  claim(userId: string, id: string): { claimed: boolean; rewards: GrantedReward[] } {
    this.onAccess(userId)
    const at = this.#mint.now()
    return this.#mint.tx(() => {
      const row = this.row(id)
      if (!row) throw new HttpError(404, 'not_found', '活动不存在')
      if (row.status === 'ended' || (row.ends_at !== null && row.ends_at <= at)) throw new HttpError(409, 'activity_ended', '活动结束了')
      if (row.starts_at > at) throw new HttpError(409, 'not_eligible', '活动还没开始')
      if (this.#claimOf(row, userId, at)) throw new HttpError(409, 'already_claimed', '这次已经领过了')
      if (!conditionMet(this.#db, row.condition, userId, at)) throw new HttpError(409, 'not_eligible', '条件还没满足')
      const rewards = this.#claim(row, userId, at)
      return { claimed: true, rewards }
    })
  }

  #claim(row: ActivityRow, userId: string, at: number): GrantedReward[] {
    try {
      this.#db.raw
        .prepare('INSERT INTO activity_claims (activity_id, user_id, period_key, rewards, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(row.id, userId, this.#periodKey(row, at), '[]', at)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_SQLITE_ERROR') throw new HttpError(409, 'already_claimed', '已经领过了')
      throw error
    }
    const rewards = grantRewards(this.#mint, row, userId, at)
    this.#db.raw.prepare('UPDATE activity_claims SET rewards = ? WHERE activity_id = ? AND user_id = ? AND period_key = ?').run(
      JSON.stringify(rewards),
      row.id,
      userId,
      this.#periodKey(row, at),
    )
    return rewards
  }

  create(actorId: string, input: Record<string, unknown>): ActivityView {
    const kind = input.kind
    const kinds = ['checkin', 'daily_task', 'campaign', 'invite']
    if (typeof kind !== 'string' || !kinds.includes(kind)) throw new HttpError(400, 'invalid_input', 'kind 不对')
    const title = typeof input.title === 'string' ? input.title.trim() : ''
    if (title === '' || title.length > 120) throw new HttpError(400, 'invalid_input', '标题 1–120 字')
    const period = input.period === 'once' ? 'once' : input.period === 'daily' ? 'daily' : null
    if (!period) throw new HttpError(400, 'invalid_input', 'period 只能是 daily 或 once')
    const rewards = validateRewards(input.rewards)
    const startsAt = typeof input.startsAt === 'number' ? input.startsAt : this.#mint.now()
    const endsAt = typeof input.endsAt === 'number' ? input.endsAt : null
    if (endsAt !== null && endsAt <= startsAt) throw new HttpError(400, 'invalid_input', '结束时间要晚于开始时间')
    const condition = typeof input.condition === 'string' && input.condition !== '' ? input.condition : null
    if (condition !== null && !conditionKnown(condition)) throw new HttpError(400, 'invalid_input', '不认识的条件')
    const id = typeof input.id === 'string' ? input.id : randomUUID()
    if (this.row(id)) throw new HttpError(409, 'conflict', '活动 id 已存在')
    const at = this.#mint.now()
    this.#db.raw
      .prepare(
        `INSERT INTO activities (id, kind, title, starts_at, ends_at, period, condition, rewards, auto_grant, status, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(id, kind, title, startsAt, endsAt, period, condition, JSON.stringify(rewards), input.autoGrant === true ? 1 : 0, actorId, at)
    return this.view(this.row(id)!, actorId)
  }

  view(row: ActivityRow, userId: string): ActivityView {
    const at = this.#mint.now()
    return {
      id: row.id,
      kind: row.kind,
      title: row.title,
      startsAt: new Date(row.starts_at).toISOString(),
      endsAt: row.ends_at === null ? null : new Date(row.ends_at).toISOString(),
      period: row.period,
      condition: row.condition,
      rewards: this.#rewards(row),
      autoGrant: row.auto_grant === 1,
      claimed: this.#claimOf(row, userId, at),
      eligible: !this.#claimOf(row, userId, at) && conditionMet(this.#db, row.condition, userId, at),
    }
  }

  end(id: string): ActivityView {
    const row = this.row(id)
    if (!row) throw new HttpError(404, 'not_found', '活动不存在')
    this.#db.raw.prepare("UPDATE activities SET status = 'ended' WHERE id = ?").run(id)
    return this.view(this.row(id)!, 'system')
  }

  grantAll(id: string): { granted: number; skipped: number } {
    const row = this.row(id)
    if (!row) throw new HttpError(404, 'not_found', '活动不存在')
    const at = this.#mint.now()
    const users = this.#db.raw.prepare('SELECT id FROM users WHERE is_anonymous = 0 AND system_kind IS NULL').all() as unknown as { id: string }[]
    let granted = 0
    let skipped = 0
    for (const user of users) {
      this.#mint.tx(() => {
        const key = this.#periodKey(row, at)
        const existing = this.#db.raw
          .prepare('SELECT 1 FROM activity_claims WHERE activity_id = ? AND user_id = ? AND period_key = ?')
          .get(id, user.id, key)
        if (existing) {
          skipped += 1
          return
        }
        this.#db.raw
          .prepare('INSERT INTO activity_claims (activity_id, user_id, period_key, rewards, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(id, user.id, key, '[]', at)
        const rewards = grantRewards(this.#mint, row, user.id, at)
        this.#db.raw
          .prepare('UPDATE activity_claims SET rewards = ? WHERE activity_id = ? AND user_id = ? AND period_key = ?')
          .run(JSON.stringify(rewards), id, user.id, key)
        granted += 1
      })
    }
    return { granted, skipped }
  }
}
