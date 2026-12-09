import type { DatabaseSync } from 'node:sqlite'

/**
 * R75: durable per-round steps behind the status panel and the reply entry.
 * Only summaries live here; raw arguments never do.
 */
export function ensureStepsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS round_steps (
      id TEXT PRIMARY KEY,
      call_id TEXT NOT NULL,
      round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      owner_user_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      title TEXT NOT NULL,
      target_json TEXT,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      duration_ms INTEGER,
      error TEXT,
      error_code TEXT,
      detail TEXT,
      note TEXT
    );
    CREATE INDEX IF NOT EXISTS round_steps_call ON round_steps(round_id, call_id);
    CREATE INDEX IF NOT EXISTS round_steps_round ON round_steps(round_id, seq);
    CREATE INDEX IF NOT EXISTS round_steps_task ON round_steps(task_id, started_at DESC);

  `)
}
