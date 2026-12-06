import type { Db } from '../db.js'
import { shanghaiDayStart } from './day.js'

export interface ActivityRow {
  id: string
  kind: 'checkin' | 'daily_task' | 'campaign' | 'invite'
  title: string
  starts_at: number
  ends_at: number | null
  period: 'daily' | 'once'
  condition: string | null
  rewards: string
  auto_grant: number
  status: 'active' | 'ended'
  created_by: string
  created_at: number
}

export type ConditionChecker = (db: Db, userId: string, at: number) => boolean

/**
 * A task only counts when it actually ran: an assistant message or a finished
 * plan step exists, or the run reached done. An empty prompt, a cancelled
 * create, or a guest's task do not count.
 */
const taskUsedToday: ConditionChecker = (db, userId, at) => {
  const row = db.raw
    .prepare(
      `SELECT 1 FROM tasks t WHERE t.user_id = ? AND t.status <> 'cancelled' AND t.prompt <> '' AND t.created_at >= ?
         AND (t.status = 'done'
           OR EXISTS (SELECT 1 FROM messages m WHERE m.task_id = t.id AND m.role = 'assistant')
           OR EXISTS (SELECT 1 FROM steps s WHERE s.task_id = t.id AND s.status = 'done'))
       LIMIT 1`,
    )
    .get(userId, shanghaiDayStart(at))
  return row !== undefined
}

const CONDITIONS: Record<string, ConditionChecker> = { task_used_today: taskUsedToday }

export function conditionKnown(name: string): boolean {
  return CONDITIONS[name] !== undefined
}

export function conditionMet(db: Db, name: string | null, userId: string, at: number): boolean {
  if (name === null) return true
  const checker = CONDITIONS[name]
  if (!checker) throw new Error(`unknown activity condition: ${name}`)
  return checker(db, userId, at)
}
