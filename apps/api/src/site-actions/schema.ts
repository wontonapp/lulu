import type { DatabaseSync } from 'node:sqlite'

export function ensureSiteActionsSchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS cards (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    actions TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'done', 'failed')),
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    decided_at INTEGER,
    result TEXT
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS cards_task ON cards(task_id, created_at DESC)')
  db.exec('CREATE INDEX IF NOT EXISTS cards_user_status ON cards(user_id, status, created_at DESC)')
}
