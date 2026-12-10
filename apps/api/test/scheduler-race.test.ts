import { describe, expect, it, vi } from 'vitest'

import type { ScheduleRow } from '../src/db.js'
import { Scheduler } from '../src/scheduler.js'

const row = (id: string, due: number): ScheduleRow =>
  ({ id, user_id: 'u1', title: id, prompt: id, attachments: '[]', cron: '* * * * *', timezone: 'Asia/Shanghai', status: 'active', next_run_at: due, last_run_at: null, source_task_id: null, project_id: null, created_at: 0, updated_at: 0 }) as unknown as ScheduleRow

describe('scheduler concurrency', () => {
  it('runs one slow schedule once while another tick takes the next slot', async () => {
    const due = Date.now() - 1_000
    const rows = new Map([
      ['a', row('a', due)],
      ['b', row('b', due)],
    ])
    const runs: string[] = []
    const gate = Promise.withResolvers<void>()
    let slow = true
    const db = {
      user: () => ({ id: 'u1', username: 'u1', display_name: '', role: 'member', disabled: 0 }),
      scheduleRunsToday: () => 0,
      activeSchedules: () => [...rows.values()],
      dueSchedules: () => [...rows.values()].filter((one) => one.next_run_at !== null && one.next_run_at <= Date.now()),
      claimScheduleSlot: (id: string, at: number, now: number) => {
        const target = rows.get(id)
        if (!target || target.next_run_at !== at) return false
        target.next_run_at = null
        target.last_run_at = now
        runs.push(id)
        return true
      },
      updateSchedule: (id: string, change: { nextRunAt?: number | null }) => {
        const target = rows.get(id)
        if (target && change.nextRunAt !== undefined) target.next_run_at = change.nextRunAt
      },
      addScheduleRun: () => undefined,
    }
    const tasks = {
      create: async () => {
        if (slow) {
          slow = false
          await gate.promise
        }
        return { id: 'task' }
      },
      onSettled: () => undefined,
    }
    const scheduler = new Scheduler({
      config: { maxScheduleRunsPerDay: 10 } as never,
      db: db as never,
      tasks: tasks as never,
      notifier: {} as never,
      paths: { scheduleFiles: () => '/none' } as never,
    })
    const first = scheduler.tick()
    await vi.waitFor(() => expect(runs).toEqual(['a']))
    const second = scheduler.tick()
    gate.resolve()
    await Promise.all([first, second])
    await scheduler.tick()
    expect(runs).toEqual(['a', 'b'])
    scheduler.stop()
  })
})
