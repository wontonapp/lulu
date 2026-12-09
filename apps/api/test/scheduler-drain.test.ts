import { describe, expect, it } from 'vitest'

import type { ScheduleRow } from '../src/db.js'
import { Scheduler } from '../src/scheduler.js'

describe('scheduler shutdown', () => {
  it('waits for the running tick and does not re-arm after stop', async () => {
    const gate = Promise.withResolvers<void>()
    let activeCalls = 0
    const row = {
      id: 'a', user_id: 'u1', title: 'a', prompt: 'a', attachments: '[]', cron: '* * * * *', timezone: 'Asia/Shanghai',
      status: 'active', once: 0, next_run_at: Date.now() - 1_000, last_run_at: null, source_task_id: null, project_id: null, created_at: 0, updated_at: 0,
    } as unknown as ScheduleRow
    const db = {
      open: true,
      user: () => ({ id: 'u1', username: 'u1', display_name: '', role: 'member', disabled: 0 }),
      scheduleRunsToday: () => 0,
      activeSchedules: () => {
        activeCalls += 1
        return [row]
      },
      dueSchedules: () => [row],
      claimScheduleSlot: () => true,
      updateSchedule: () => undefined,
      addScheduleRun: () => undefined,
    }
    const tasks = {
      create: async () => {
        await gate.promise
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
    const running = scheduler.tick()
    let drained = false
    const stopping = scheduler.stopAndDrain().then(() => {
      drained = true
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(drained).toBe(false)
    gate.resolve()
    await Promise.all([running, stopping])
    expect(drained).toBe(true)
    expect(activeCalls).toBe(0)
  })

  function oneShot(runsToday = 0, create = async () => ({ id: 'task' })): { updates: Record<string, unknown>[]; scheduler: Scheduler } {
    const updates: Record<string, unknown>[] = []
    const row = {
      id: 'a', user_id: 'u1', title: 'a', prompt: 'a', attachments: '[]', cron: '0 8 8 12 *', timezone: 'Asia/Shanghai',
      status: 'active', once: 1, next_run_at: Date.now() - 1_000, last_run_at: null, source_task_id: null, project_id: null, created_at: 0, updated_at: 0,
    } as unknown as ScheduleRow
    const db = {
      open: true,
      user: () => ({ id: 'u1', username: 'u1', display_name: '', role: 'member', disabled: 0 }),
      scheduleRunsToday: () => runsToday,
      activeSchedules: () => [row],
      dueSchedules: () => [row],
      claimScheduleSlot: () => true,
      updateSchedule: (_id: string, change: Record<string, unknown>) => updates.push(change),
      addScheduleRun: () => undefined,
    }
    const scheduler = new Scheduler({
      config: { maxScheduleRunsPerDay: 10 } as never,
      db: db as never,
      tasks: { create, onSettled: () => undefined } as never,
      notifier: { notifyScheduleSkipped: () => undefined } as never,
      paths: { scheduleFiles: () => '/none' } as never,
    })
    return { updates, scheduler }
  }

  it('pauses a one-time reminder after it fires', async () => {
    const { updates, scheduler } = oneShot()
    await scheduler.tick()
    expect(updates).toContainEqual({ status: 'paused', nextRunAt: null })
  })

  it('also ends a one-time reminder when the daily cap skips it', async () => {
    const { updates, scheduler } = oneShot(10)
    await scheduler.tick()
    expect(updates).toContainEqual({ status: 'paused', nextRunAt: null })
  })

  it('also ends a one-time reminder when starting the task throws', async () => {
    const { updates, scheduler } = oneShot(0, async () => {
      throw new Error('no sandbox')
    })
    await scheduler.tick()
    expect(updates).toContainEqual({ status: 'paused', nextRunAt: null })
  })
})
