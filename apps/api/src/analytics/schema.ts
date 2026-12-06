import type { DatabaseSync } from 'node:sqlite'

/** Behaviour events and experiments; created next to the rest of the schema. */
export function ensureAnalyticsSchema(db: DatabaseSync): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS analytics_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  session_id TEXT,
  name TEXT NOT NULL,
  at INTEGER NOT NULL,
  path TEXT,
  device TEXT,
  experiments TEXT,
  props TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS analytics_events_at ON analytics_events(at);
CREATE INDEX IF NOT EXISTS analytics_events_user_at ON analytics_events(user_id, at);
CREATE INDEX IF NOT EXISTS analytics_events_name_at ON analytics_events(name, at);

CREATE TABLE IF NOT EXISTS experiments (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'experiment' CHECK (kind IN ('experiment', 'flag')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'running', 'stopped')),
  audience TEXT NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'admins')),
  rollout INTEGER NOT NULL DEFAULT 100 CHECK (rollout BETWEEN 0 AND 100),
  primary_metric TEXT,
  guardrail_metrics TEXT NOT NULL DEFAULT '[]',
  starts_at INTEGER,
  ends_at INTEGER,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS experiment_variants (
  experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  weight INTEGER NOT NULL CHECK (weight > 0),
  PRIMARY KEY (experiment_id, name)
);
CREATE TABLE IF NOT EXISTS experiment_assignments (
  key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  variant TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  PRIMARY KEY (key, user_id)
);
CREATE TABLE IF NOT EXISTS experiment_exposures (
  key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (key, user_id)
);
`)
}
