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
 * Any message the reader sent today (Shanghai) counts, in any conversation:
 * the main chat is one long task and never "starts" anew, and a group or DM
 * line is just as much a sign of life. System lines written as the reader
 * (scheduled auto-runs, heartbeat checks, spawned task cards, image-failure
 * wakes) are excluded, as are guests and the assistant.
 */
const messageToday: ConditionChecker = (db, userId, at) => {
  const dayStart = shanghaiDayStart(at)
  const row = db.raw
    .prepare(
      `SELECT 1 FROM messages m JOIN tasks t ON t.id = m.task_id
       WHERE m.role = 'user' AND m.sender_id = ? AND m.created_at >= ?
         AND t.agent_check = 0
         AND NOT (t.depth > 0 AND m.seq = 1)
         AND COALESCE(json_extract(m.dynamic, '$.systemWake'), 0) = 0
         AND NOT EXISTS (SELECT 1 FROM schedule_runs sr WHERE sr.task_id = m.task_id AND sr.trigger = 'schedule' AND m.seq = 1)
       LIMIT 1`,
    )
    .get(userId, dayStart)
  return row !== undefined
}

const CONDITIONS: Record<string, ConditionChecker> = { message_today: messageToday }

export function conditionKnown(name: string): boolean {
  return CONDITIONS[name] !== undefined
}

export function conditionMet(db: Db, name: string | null, userId: string, at: number): boolean {
  if (name === null) return true
  const checker = CONDITIONS[name]
  if (!checker) throw new Error(`unknown activity condition: ${name}`)
  return checker(db, userId, at)
}
