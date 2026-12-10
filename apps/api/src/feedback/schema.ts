import type { DatabaseSync } from 'node:sqlite'

/** In-app feedback with the context it came from; admins triage it in the panel. */
const DDL = `
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  page TEXT,
  app_version TEXT,
  device TEXT NOT NULL DEFAULT '{}',
  images TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen', 'fixed', 'wontfix')),
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS feedback_created ON feedback(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS feedback_status ON feedback(status, created_at DESC, id DESC);
`

export function ensureFeedbackSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
}
