import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

import type { ApiConfig } from './config.js'
import { nextCronRun, parseCron } from './cron.js'
import type { Db, ScheduleRow } from './db.js'
import type { Notifier } from './notify.js'
import type { Paths } from './paths.js'
import { DueTimer } from './due-timer.js'
import { toSessionUser } from './auth.js'
import type { TaskManager } from './tasks.js'

const RUN_LIMIT_MS = 24 * 60 * 60_000

function attachmentsOf(row: ScheduleRow): string[] {
  try {
    const parsed = JSON.parse(row.attachments) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function nextRunFor(cron: string, timezone: string, after: number): number | null {
  return nextCronRun(parseCron(cron), timezone, after)
}

/** True when two consecutive runs are closer than `minMinutes`. */
export function tooFrequent(cron: string, timezone: string, minMinutes: number, after = Date.now()): boolean {
  const first = nextRunFor(cron, timezone, after)
  if (first === null) return false
  const second = nextRunFor(cron, timezone, first)
  return second !== null && second - first < minMinutes * 60_000
}

/** Fires due schedules once per slot; one missed slot is made up on boot. */
export class Scheduler {
  readonly #deps: { config: ApiConfig; db: Db; tasks: TaskManager; notifier: Notifier; paths: Paths }
  readonly #wake = new DueTimer(() => {
    this.#inFlight = this.tick().finally(() => this.#arm())
  }, 1_000)
  readonly #firing = new Set<string>()
  #running: Promise<void> | undefined
  #catchUp: Promise<void> | undefined
  #inFlight: Promise<void> = Promise.resolve()
  #again = false
  #stopping = false

  constructor(deps: { config: ApiConfig; db: Db; tasks: TaskManager; notifier: Notifier; paths: Paths }) {
    this.#deps = deps
  }

  /** A live schedule must keep the clock running even on a quiet box. */
  hasActiveSchedules(): boolean {
    if (!this.#deps.db.open) return false
    return this.#deps.db.raw.prepare("SELECT 1 FROM schedules WHERE status = 'active' LIMIT 1").get() !== undefined
  }

  /** Anything written in the last day means the box is not a cold demo. */
  hasRecentActivity(hours = 24): boolean {
    if (!this.#deps.db.open) return false
    const cutoff = Date.now() - hours * 60 * 60_000
    return (
      this.#deps.db.raw
        .prepare(
          `SELECT 1 FROM tasks WHERE created_at > ? OR updated_at > ?
           UNION ALL SELECT 1 FROM messages WHERE created_at > ?
           UNION ALL SELECT 1 FROM schedules WHERE created_at > ? LIMIT 1`,
        )
        .get(cutoff, cutoff, cutoff, cutoff) !== undefined
    )
  }

  start(): void {
    this.#stopping = false
    this.#arm()
    if (this.#wake.armed && this.#catchUp !== undefined) return
    this.#catchUp = this.catchUp()
      .catch(() => undefined)
      .finally(() => {
        this.#catchUp = undefined
        this.#arm()
      })
  }

  /** Cancel the timer and wait for a firing tick, so the DB can close after. */
  async stop(): Promise<void> {
    this.#stopping = true
    this.#wake.cancel()
    await this.#inFlight.catch(() => undefined)
  }

  /** Waits for an in-flight tick so the caller may close the database. */
  async stopAndDrain(): Promise<void> {
    await this.stop()
    await Promise.all([this.#running, this.#catchUp])
  }

  /** A pending wake-up exists (tests and the admin view use this). */
  get armed(): boolean {
    return this.#wake.armed
  }

  /** A schedule was created, changed or fired: move the wake-up. */
  wake(): void {
    if (this.#stopping) {
      this.start()
      return
    }
    this.#arm()
  }

  /** Next due instant among active schedules; no schedules means no timer. */
  #arm(): void {
    // A tick's finally must not re-arm after shutdown.
    if (this.#stopping) return
    let soonest = Number.POSITIVE_INFINITY
    for (const row of this.#deps.db.activeSchedules()) {
      const at = row.next_run_at
      if (at !== null && at < soonest) soonest = at
    }
    if (Number.isFinite(soonest)) this.#wake.at(soonest)
    else this.#wake.cancel()
  }

  /** After a restart: run each overdue schedule once, then schedule ahead. */
  async catchUp(): Promise<void> {
    const now = Date.now()
    for (const row of this.#deps.db.activeSchedules()) {
      try {
        if (row.next_run_at === null) {
          this.#deps.db.updateSchedule(row.id, { nextRunAt: this.#next(row, now) })
          continue
        }
        if (row.next_run_at <= now && now - row.next_run_at <= RUN_LIMIT_MS) {
          await this.#fire(row, row.next_run_at)
        } else if (row.next_run_at <= now) {
          this.#deps.db.updateSchedule(row.id, { nextRunAt: this.#next(row, now) })
        }
      } catch {
        // Keep booting; the schedule stays as it was and the next tick retries.
      }
    }
  }

  async tick(): Promise<void> {
    this.#again = true
    if (this.#running) return this.#running
    this.#running = this.#drainTicks().finally(() => {
      this.#running = undefined
    })
    return this.#running
  }

  /** One loop even when callers tick concurrently; a wake during a run queues another pass. */
  async #drainTicks(): Promise<void> {
    while (this.#again && !this.#stopping) {
      this.#again = false
      const now = Date.now()
      for (const row of this.#deps.db.dueSchedules(now)) {
        const scheduledFor = row.next_run_at ?? now
        await this.#fire(row, scheduledFor)
      }
    }
    if (!this.#stopping) this.#arm()
  }

  #next(row: ScheduleRow, after: number): number | null {
    try {
      return nextRunFor(row.cron, row.timezone, after)
    } catch {
      return null
    }
  }

  async #fire(row: ScheduleRow, scheduledFor: number): Promise<void> {
    if (this.#firing.has(row.id)) return
    this.#firing.add(row.id)
    const runId = randomUUID()
    try {
      const user = this.#deps.db.user(row.user_id)
      if (!user || user.disabled === 1) throw new Error('账号不存在或已停用')
      // Leftover guest rows cannot sign in and have no UI to take their output.
      const dayStart = new Date()
      dayStart.setHours(0, 0, 0, 0)
      const limit = this.#deps.config.maxScheduleRunsPerDay
      const startedToday = this.#deps.db.scheduleRunsToday(row.user_id, dayStart.getTime())
      // Claim the slot before creating the task so a slow create never double-fires.
      const scheduledForValue = row.next_run_at ?? scheduledFor
      if (!this.#deps.db.claimScheduleSlot(row.id, scheduledForValue, Date.now())) return
      if (startedToday >= limit) {
        const reason = `今天由定时触发的对话已有 ${startedToday} 个（上限 ${limit} 个），这次先跳过；手动“立即跑”不受影响。`
        this.#deps.db.addScheduleRun({ id: runId, scheduleId: row.id, scheduledFor, status: 'skipped', trigger: 'schedule', error: reason })
        this.#deps.notifier.notifyScheduleSkipped(row, reason)
        if (row.once === 1) this.#deps.db.updateSchedule(row.id, { status: 'paused', nextRunAt: null })
        else this.#deps.db.updateSchedule(row.id, { nextRunAt: this.#next(row, Math.max(scheduledFor, Date.now())) })
        return
      }
      const inherit = await this.#inherit(row)
      const task = await this.#deps.tasks.create(toSessionUser(user), {
        prompt: row.prompt,
        attachments: inherit ? [] : attachmentsOf(row),
        ...(row.project_id ? { projectId: row.project_id } : {}),
      }, inherit ? { inheritFrom: inherit } : {})
      this.#deps.db.addScheduleRun({ id: runId, scheduleId: row.id, scheduledFor, status: 'created', trigger: 'schedule', taskId: task.id })
      this.#deps.tasks.onSettled(task.id, (settled) => {
        this.#deps.notifier.notifyScheduledTask(settled, row.id, row.title)
      })
      if (row.once === 1) this.#deps.db.updateSchedule(row.id, { status: 'paused', nextRunAt: null })
      else this.#deps.db.updateSchedule(row.id, { nextRunAt: this.#next(row, Math.max(scheduledFor, Date.now())) })
    } catch (error) {
      this.#deps.db.addScheduleRun({
        id: runId,
        scheduleId: row.id,
        scheduledFor,
        status: 'error',
        trigger: 'schedule',
        error: error instanceof Error ? error.message : String(error),
      })
      if (row.once === 1) this.#deps.db.updateSchedule(row.id, { status: 'paused', nextRunAt: null })
      else this.#deps.db.updateSchedule(row.id, { nextRunAt: this.#next(row, Date.now()) })
    } finally {
      this.#firing.delete(row.id)
    }
  }

  /** "立即跑一次" — does not move the regular slot. */
  async runNow(row: ScheduleRow): Promise<{ taskId: string }> {
    if (this.#firing.has(row.id)) throw new Error('这次定时正在启动')
    const user = this.#deps.db.user(row.user_id)
    if (!user || user.disabled === 1) throw new Error('账号不存在或已停用')
    this.#firing.add(row.id)
    try {
      const inherit = await this.#inherit(row)
      const task = await this.#deps.tasks.create(toSessionUser(user), {
        prompt: row.prompt,
        attachments: inherit ? [] : attachmentsOf(row),
        ...(row.project_id ? { projectId: row.project_id } : {}),
      }, inherit ? { inheritFrom: inherit } : {})
      this.#deps.db.addScheduleRun({ id: randomUUID(), scheduleId: row.id, scheduledFor: Date.now(), status: 'created', trigger: 'manual', taskId: task.id })
      this.#deps.db.updateSchedule(row.id, { lastRunAt: Date.now() })
      this.#deps.tasks.onSettled(task.id, (settled) => {
        this.#deps.notifier.notifyScheduledTask(settled, row.id, row.title)
      })
      return { taskId: task.id }
    } finally {
      this.#firing.delete(row.id)
    }
  }

  async #inherit(row: ScheduleRow): Promise<{ taskId: string; dir?: string; files: string[] } | undefined> {
    const files = attachmentsOf(row)
    if (files.length === 0) return undefined
    const snapshot = this.#deps.paths.scheduleFiles(row.user_id, row.id)
    // Only trust the documented, server-computed path: the directory itself
    // must be a real directory and not a symlink somewhere else.
    const info = await lstat(snapshot).catch(() => undefined)
    if (info !== undefined) {
      if (!info.isDirectory()) throw new Error(`schedule snapshot is not a directory: ${snapshot}`)
      const real = await realpath(snapshot)
      const expected = path.join(await realpath(this.#deps.paths.root), '.meta', 'schedules', row.user_id, row.id, 'uploads')
      if (real !== expected) throw new Error(`schedule snapshot moved: ${snapshot} -> ${real}`)
      return { taskId: row.source_task_id ?? row.id, dir: snapshot, files }
    }
    if (!row.source_task_id || !this.#deps.db.task(row.source_task_id)) return undefined
    return { taskId: row.source_task_id, files }
  }
}
