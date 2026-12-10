import type { DatabaseSync } from 'node:sqlite'

/**
 * Instant-upload index and the per-user daily byte counter. `source_path` is
 * storage-relative; the hash is of the bytes the client sent (before any
 * server-side transform), while `stored_size` describes the finished file.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS upload_hashes (
  caller_id TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  transform TEXT NOT NULL,
  source_size INTEGER NOT NULL,
  stored_size INTEGER NOT NULL,
  source_task_id TEXT NOT NULL,
  source_path TEXT NOT NULL,
  source_mtime_ms INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (caller_id, sha256, transform, source_task_id, source_path)
);
CREATE INDEX IF NOT EXISTS upload_hashes_lookup ON upload_hashes(caller_id, sha256, transform, created_at DESC);
CREATE INDEX IF NOT EXISTS upload_hashes_source ON upload_hashes(source_task_id, source_path);

CREATE TABLE IF NOT EXISTS upload_daily (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
`

export function ensureUploadSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
}
