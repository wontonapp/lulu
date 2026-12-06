import type { Db } from '../db.js'

export interface StoredEvent {
  userId: string | null
  sessionId: string | null
  name: string
  at: number
  path: string | null
  device: string | null
  experiments: string | null
  props: string
}

/** Batch writes only: one transaction per tick, nothing on the request path. */
export class AnalyticsStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  insertMany(events: StoredEvent[]): void {
    if (events.length === 0) return
    const insert = this.#db.raw.prepare(
      'INSERT INTO analytics_events (user_id, session_id, name, at, path, device, experiments, props) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    this.#db.raw.exec('BEGIN')
    try {
      for (const event of events) insert.run(event.userId, event.sessionId, event.name, event.at, event.path, event.device, event.experiments, event.props)
      this.#db.raw.exec('COMMIT')
    } catch (error) {
      this.#db.raw.exec('ROLLBACK')
      throw error
    }
  }

  pruneBefore(at: number): number {
    return this.#db.raw.prepare('DELETE FROM analytics_events WHERE at < ?').run(at).changes as number
  }

  count(): number {
    const row = this.#db.raw.prepare('SELECT COUNT(*) AS n FROM analytics_events').get() as { n: number }
    return row.n
  }
}
