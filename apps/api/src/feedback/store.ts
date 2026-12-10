import type { DatabaseSync } from 'node:sqlite'

export type FeedbackStatus = 'new' | 'seen' | 'fixed' | 'wontfix'

export interface FeedbackRow {
  id: string
  user_id: string
  text: string
  page: string | null
  app_version: string | null
  device: string
  images: string
  status: FeedbackStatus
  note: string
  created_at: number
  updated_at: number
  /** Joined in list/detail reads for the admin panel. */
  username?: string
  display_name?: string
}

const VIEW = `SELECT f.*, u.username, u.display_name FROM feedback f LEFT JOIN users u ON u.id = f.user_id`

/** Feedback rows; the page and device travel with them for triage. */
export class FeedbackStore {
  readonly #db: DatabaseSync

  constructor(db: DatabaseSync) {
    this.#db = db
  }

  create(input: { id: string; userId: string; text: string; page?: string; appVersion?: string; device: unknown; images: string[] }): FeedbackRow {
    const now = Date.now()
    this.#db
      .prepare('INSERT INTO feedback (id, user_id, text, page, app_version, device, images, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.userId, input.text, input.page ?? null, input.appVersion ?? null, JSON.stringify(input.device ?? {}), JSON.stringify(input.images), now, now)
    return this.get(input.id)!
  }

  get(id: string): FeedbackRow | undefined {
    return this.#db.prepare(`${VIEW} WHERE f.id = ?`).get(id) as FeedbackRow | undefined
  }

  list(options: { status?: FeedbackStatus; before?: { at: number; id: string }; limit: number }): { rows: FeedbackRow[]; next: { at: number; id: string } | null } {
    const args: (string | number)[] = []
    let where = '1 = 1'
    if (options.status) {
      where += ' AND f.status = ?'
      args.push(options.status)
    }
    if (options.before) {
      where += ' AND (f.created_at < ? OR (f.created_at = ? AND f.id < ?))'
      args.push(options.before.at, options.before.at, options.before.id)
    }
    args.push(options.limit + 1)
    const rows = this.#db.prepare(`${VIEW} WHERE ${where} ORDER BY f.created_at DESC, f.id DESC LIMIT ?`).all(...args) as unknown as FeedbackRow[]
    const page = rows.slice(0, options.limit)
    const last = page.at(-1)
    return { rows: page, next: rows.length > options.limit && last ? { at: last.created_at, id: last.id } : null }
  }

  update(id: string, change: { status?: FeedbackStatus; note?: string }): FeedbackRow | undefined {
    const row = this.get(id)
    if (!row) return undefined
    this.#db
      .prepare('UPDATE feedback SET status = ?, note = ?, updated_at = ? WHERE id = ?')
      .run(change.status ?? row.status, change.note === undefined ? row.note : change.note, Date.now(), id)
    return this.get(id)
  }
}
