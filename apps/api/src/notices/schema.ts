import type { DatabaseSync } from 'node:sqlite'

/** Safety lifecycle records and the live status strip on a conversation. */
export function ensureNoticeSchema(raw: DatabaseSync): void {
  raw.exec(`
    CREATE TABLE IF NOT EXISTS safety_events (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      source_kind TEXT NOT NULL CHECK (source_kind IN ('group', 'dm')),
      source_id TEXT NOT NULL,
      source_name TEXT NOT NULL,
      requester_id TEXT,
      requester_name TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('stop', 'unavailable', 'restore')),
      detail TEXT,
      excerpt TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS safety_events_owner ON safety_events(owner_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS task_status_notes (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      detail TEXT,
      updated_at INTEGER NOT NULL,
      expires_at INTEGER,
      PRIMARY KEY (task_id, agent_id, kind)
    );
  `)
}
