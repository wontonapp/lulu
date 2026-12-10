import { describe, expect, it } from 'vitest'

import { Db } from '../src/db.js'
import { Scheduler } from '../src/scheduler.js'

function schedulerFor(db: Db): Scheduler {
  return new Scheduler({
    config: {} as never,
    db,
    tasks: {} as never,
    notifier: {} as never,
    paths: {} as never,
  })
}

describe('cold start', () => {
  it('leaves the clock off until something is written', () => {
    const db = new Db(':memory:')
    const scheduler = schedulerFor(db)
    expect(scheduler.hasRecentActivity()).toBe(false)
    db.raw.prepare("INSERT INTO users (id, username, display_name, email) VALUES ('u', 'u', 'u', 'u@x')").run()
    const now = Date.now()
    db.raw
      .prepare("INSERT INTO tasks (id, user_id, title, prompt, status, created_at, updated_at) VALUES ('t', 'u', 't', 't', 'done', ?, ?)")
      .run(now, now)
    expect(scheduler.hasRecentActivity()).toBe(true)
    expect(scheduler.hasActiveSchedules()).toBe(false)
    db.raw
      .prepare("INSERT INTO schedules (id, user_id, title, prompt, attachments, cron, timezone, status, created_at, updated_at) VALUES ('s', 'u', 's', 's', '[]', '* * * * *', 'UTC', 'active', 0, 0)")
      .run()
    expect(scheduler.hasActiveSchedules()).toBe(true)
    db.close()
  })
})
