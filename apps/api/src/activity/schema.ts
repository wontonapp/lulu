import type { DatabaseSync } from 'node:sqlite'

/** Activities are campaigns/checkins; claims are the idempotency key. */
const DDL = `
CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('checkin', 'daily_task', 'campaign', 'invite')),
  title TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER,
  period TEXT NOT NULL CHECK (period IN ('daily', 'once')),
  condition TEXT,
  rewards TEXT NOT NULL,
  auto_grant INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activities_live ON activities(status, starts_at, ends_at);

CREATE TABLE IF NOT EXISTS activity_claims (
  activity_id TEXT NOT NULL REFERENCES activities(id),
  user_id TEXT NOT NULL,
  period_key TEXT NOT NULL,
  rewards TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (activity_id, user_id, period_key)
);
CREATE INDEX IF NOT EXISTS activity_claims_user ON activity_claims(user_id, created_at DESC);
`

export function ensureActivitySchema(raw: DatabaseSync): void {
  raw.exec(DDL)
  // The condition was renamed when "a task started today" became "a message
  // today"; old rows would otherwise hit the unknown-condition error. The
  // stock title moves with it, a title the operator chose stays as it is.
  raw
    .prepare("UPDATE activities SET condition = 'message_today', title = CASE WHEN title = '今天发一个任务' THEN '今天和噜噜聊一句' ELSE title END WHERE condition = 'task_used_today'")
    .run()
}
