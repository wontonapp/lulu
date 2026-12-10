import type { DatabaseSync } from 'node:sqlite'

/** One speech style per user; clearing or disabling the skill clears the row. */
export function ensureSpeechStyleSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS speech_style (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      connector_id TEXT NOT NULL,
      skill_name TEXT NOT NULL,
      rule TEXT NOT NULL DEFAULT '',
      content_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('extracting', 'ready', 'failed')),
      error_category TEXT,
      message TEXT,
      run_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `)
}
