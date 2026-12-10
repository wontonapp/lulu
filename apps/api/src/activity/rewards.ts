import { randomUUID } from 'node:crypto'

import type { Mint } from '../mint/service.js'
import { itemById, parseManifest } from '../mint/items.js'
import { HttpError } from '../tasks.js'
import type { ActivityRow } from './conditions.js'

/** One fixed campaign row; only registration claims it, so old accounts are not backfilled. */
export const SIGNUP_ACTIVITY = 'signup-bonus'

export type Reward =
  | { type: 'credits'; amount: number; tradable: boolean }
  | { type: 'potion'; transformId: string }
  | { type: 'pet'; characterId: string }

export type GrantedReward = Reward & { delivered: boolean }

export function parseRewards(row: ActivityRow): Reward[] {
  return JSON.parse(row.rewards) as Reward[]
}

export function validateRewards(raw: unknown): Reward[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, 'invalid_input', 'rewards 至少一项')
  return raw.map((item) => {
    if (item === null || typeof item !== 'object') throw new HttpError(400, 'invalid_input', '奖励形状不对')
    const entry = item as Record<string, unknown>
    switch (entry.type) {
      case 'credits': {
        const amount = entry.amount
        if (!Number.isInteger(amount) || (amount as number) < 1) throw new HttpError(400, 'invalid_input', '额度奖励要是正整数')
        return { type: 'credits', amount: amount as number, tradable: entry.tradable !== false }
      }
      case 'potion':
      case 'pet': {
        const key = entry.type === 'potion' ? 'transformId' : 'characterId'
        const id = entry[key]
        if (typeof id !== 'string') throw new HttpError(400, 'invalid_input', `${key} 必填`)
        return entry.type === 'potion' ? { type: 'potion', transformId: id } : { type: 'pet', characterId: id }
      }
      default:
        throw new HttpError(400, 'invalid_input', '不认识的奖励类型')
    }
  })
}

function creditReason(activity: ActivityRow): string {
  if (activity.id === SIGNUP_ACTIVITY) return 'signup_bonus'
  if (activity.kind === 'checkin') return 'checkin'
  if (activity.kind === 'daily_task') return 'daily_task'
  return 'activity_reward'
}

/**
 * Item rewards come out of a definition. `edition_size = NULL` is unlimited;
 * a limited design, platform or user, answers sold_out when exhausted.
 */
function takeDesign(mint: Mint, definitionId: string, kind: 'pet' | 'potion'): { definitionId: string; name: string } {
  const item = itemById(mint.db, definitionId)
  if (!item) throw new HttpError(404, 'not_found', '活动引用的设计不存在')
  if (item.kind !== (kind === 'pet' ? 'character' : 'transform')) throw new HttpError(409, 'conflict', '设计类型不对')
  if (item.status !== 'active') throw new HttpError(409, 'sold_out', '这个设计已经下架，领不到了')
  if (item.edition_size !== null) {
    const changed = mint.db.raw
      .prepare('UPDATE item_definitions SET issued = issued + 1 WHERE id = ? AND issued < edition_size')
      .run(definitionId)
    if (changed.changes === 0) throw new HttpError(409, 'sold_out', '设计份数发完了')
  } else {
    mint.db.raw.prepare('UPDATE item_definitions SET issued = issued + 1 WHERE id = ?').run(definitionId)
  }
  return { definitionId, name: parseManifest(item).name }
}

/** Issued inside the claim transaction; returns the real delivery outcome. */
export function grantRewards(mint: Mint, activity: ActivityRow, userId: string, at: number): GrantedReward[] {
  const rewards = parseRewards(activity)
  const reason = creditReason(activity)
  return rewards.map((reward) => {
    if (reward.type === 'credits') {
      mint.credits.grantTo(userId, reward.amount, reward.tradable ? 'tradable' : 'bound', reason, activity.id, at)
      return { ...reward, delivered: true }
    }
    const design = takeDesign(mint, reward.type === 'potion' ? reward.transformId : reward.characterId, reward.type)
    if (reward.type === 'potion') {
      mint.db.raw
        .prepare('INSERT INTO potions (id, transform_id, holder_id, via, paid_by, source, status, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)')
        .run(randomUUID(), design.definitionId, userId, 'activity', activity.id, 'unused', at)
      mint.ledger.append(at, { definitionId: design.definitionId, type: 'grant', to: userId })
      return { ...reward, delivered: true }
    }
    mint.db.raw
      .prepare('INSERT INTO pets (id, owner_id, character_id, name, via, paid_by, source, status, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)')
      .run(randomUUID(), userId, design.definitionId, design.name, 'activity', activity.id, 'active', at)
    mint.ledger.append(at, { definitionId: design.definitionId, type: 'grant', to: userId })
    return { ...reward, delivered: true }
  })
}
