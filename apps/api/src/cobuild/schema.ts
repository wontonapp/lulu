import type { DatabaseSync } from 'node:sqlite'

/**
 * Cobuild tables and the hard caps. Counts live here because a stale service
 * check must not let a fourth claim or a fourth live build through.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS cobuilds (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  brief TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('timed', 'goal', 'long')),
  goal_points INTEGER NOT NULL DEFAULT 0,
  progress_points INTEGER NOT NULL DEFAULT 0,
  opens_at INTEGER NOT NULL,
  closes_at INTEGER,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'closed', 'archived')),
  hall_summary TEXT NOT NULL DEFAULT '',
  hall_next TEXT NOT NULL DEFAULT '',
  card_md TEXT NOT NULL DEFAULT '',
  card_version INTEGER NOT NULL DEFAULT 0,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  page_task_id TEXT,
  build_task_id TEXT,
  lead_task_id TEXT,
  group_id TEXT,
  template_commit TEXT,
  official_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  open_model_use_id TEXT,
  open_task_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cobuilds_status ON cobuilds(status, opens_at);

CREATE TABLE IF NOT EXISTS cobuild_cards (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  proposer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('feature', 'bugfix', 'research', 'contest', 'trial')),
  needs_vote INTEGER NOT NULL DEFAULT 0,
  needs_dep INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  acceptance TEXT NOT NULL,
  paths TEXT NOT NULL DEFAULT '[]',
  size TEXT NOT NULL DEFAULT 'S' CHECK (size IN ('S', 'M')),
  core INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'rejected', 'open', 'claimed', 'done')),
  likes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cobuild_cards_board ON cobuild_cards(build_id, status, likes DESC);

CREATE TABLE IF NOT EXISTS cobuild_card_likes (
  card_id TEXT NOT NULL REFERENCES cobuild_cards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (card_id, user_id)
);

CREATE TABLE IF NOT EXISTS cobuild_claims (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES cobuild_cards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  side_task_id TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  deadline_at INTEGER NOT NULL,
  released_at INTEGER,
  reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS cobuild_claim_one ON cobuild_claims(build_id, user_id) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS cobuild_claims_due ON cobuild_claims(deadline_at) WHERE released_at IS NULL;

CREATE TABLE IF NOT EXISTS cobuild_card_notes (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES cobuild_cards(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cobuild_notes_card ON cobuild_card_notes(card_id, created_at);

CREATE TABLE IF NOT EXISTS cobuild_submissions (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  card_id TEXT NOT NULL REFERENCES cobuild_cards(id) ON DELETE CASCADE,
  claim_id TEXT NOT NULL REFERENCES cobuild_claims(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  head_commit TEXT NOT NULL,
  description TEXT NOT NULL,
  agent_pet_id TEXT,
  status TEXT NOT NULL DEFAULT 'checking' CHECK (status IN ('checking', 'check_failed', 'reviewing', 'merged', 'rejected', 'conflict', 'voting', 'reverted', 'banned')),
  changed_files INTEGER NOT NULL DEFAULT 0,
  changed_lines INTEGER NOT NULL DEFAULT 0,
  diff_bytes INTEGER NOT NULL DEFAULT 0,
  diff_path TEXT,
  check_detail TEXT,
  review_task_id TEXT,
  preview_key TEXT,
  page_version INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cobuild_submissions_card ON cobuild_submissions(card_id, created_at DESC);

CREATE TABLE IF NOT EXISTS cobuild_checks (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES cobuild_submissions(id) ON DELETE CASCADE,
  step TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pass', 'fail')),
  detail TEXT,
  ms INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  UNIQUE (submission_id, step)
);

CREATE TABLE IF NOT EXISTS cobuild_decisions (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES cobuild_submissions(id) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('merge', 'reject', 'vote')),
  reason TEXT,
  by_task_id TEXT,
  model_use_id TEXT,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cobuild_merges (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL REFERENCES cobuild_submissions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  commit_sha TEXT NOT NULL,
  page_id TEXT NOT NULL,
  page_version INTEGER NOT NULL,
  merged_at INTEGER NOT NULL,
  reverted_at INTEGER,
  revert_commit TEXT,
  reverted_by TEXT,
  revert_failed TEXT
);
CREATE INDEX IF NOT EXISTS cobuild_merges_build ON cobuild_merges(build_id, merged_at DESC);

CREATE TABLE IF NOT EXISTS cobuild_card_versions (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  md TEXT NOT NULL,
  chars INTEGER NOT NULL,
  by_user_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (build_id, version)
);

CREATE TABLE IF NOT EXISTS cobuild_votes (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('contest', 'next', 'direction')),
  options TEXT NOT NULL,
  description_md TEXT NOT NULL DEFAULT '',
  closes_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  result TEXT,
  decided_by TEXT CHECK (decided_by IN ('vote', 'official')),
  reason TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cobuild_votes_due ON cobuild_votes(closes_at) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS cobuild_ballots (
  vote_id TEXT NOT NULL REFERENCES cobuild_votes(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  option_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (vote_id, user_id)
);

CREATE TABLE IF NOT EXISTS cobuild_reports (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('battle', 'stage')),
  body_md TEXT NOT NULL,
  model_use_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cobuild_titles (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('first', 'bug', 'champion', 'scout', 'finale')),
  submission_id TEXT NOT NULL REFERENCES cobuild_submissions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  UNIQUE (build_id, user_id, kind)
);

CREATE INDEX IF NOT EXISTS cobuild_titles_user ON cobuild_titles(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS cobuild_abuse (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL REFERENCES cobuild_submissions(id) ON DELETE CASCADE,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reverted', 'cleared', 'restored')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cobuild_daily (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  submissions INTEGER NOT NULL DEFAULT 0,
  new_cards INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS cobuild_models (
  role TEXT PRIMARY KEY CHECK (role IN ('open', 'lead', 'review', 'report')),
  provider_id TEXT,
  model TEXT,
  context_window INTEGER NOT NULL DEFAULT 32768,
  max_output INTEGER NOT NULL DEFAULT 4096,
  supports_vision INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cobuild_model_uses (
  id TEXT PRIMARY KEY,
  build_id TEXT NOT NULL REFERENCES cobuilds(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('open', 'lead', 'review', 'report')),
  provider_id TEXT,
  provider_name TEXT NOT NULL,
  model TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cobuild_model_uses_build ON cobuild_model_uses(build_id, at DESC);
`

/** The caps are triggers so two app instances cannot both admit the last slot. */
const TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS cobuild_claim_cap BEFORE INSERT ON cobuild_claims WHEN NEW.released_at IS NULL
BEGIN
  SELECT CASE WHEN (SELECT COUNT(*) FROM cobuild_claims WHERE user_id = NEW.user_id AND released_at IS NULL) >= (SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'cobuild_max_claims')
    THEN RAISE(ABORT, 'claim_cap') END;
  SELECT CASE WHEN (SELECT type FROM cobuild_cards WHERE id = NEW.card_id) = 'trial'
    THEN RAISE(ABORT, 'trial_not_claimable') END;
  SELECT CASE WHEN (SELECT type FROM cobuild_cards WHERE id = NEW.card_id) = 'contest'
    AND (SELECT COUNT(*) FROM cobuild_claims WHERE card_id = NEW.card_id AND released_at IS NULL) >= (SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'cobuild_max_contest')
    THEN RAISE(ABORT, 'contest_full') END;
  SELECT CASE WHEN (SELECT type FROM cobuild_cards WHERE id = NEW.card_id) NOT IN ('contest', 'trial')
    AND (SELECT COUNT(*) FROM cobuild_claims WHERE card_id = NEW.card_id AND released_at IS NULL) >= 1
    THEN RAISE(ABORT, 'card_taken') END;
END;

CREATE TRIGGER IF NOT EXISTS cobuild_live_cap_insert BEFORE INSERT ON cobuilds WHEN NEW.status = 'live'
BEGIN
  SELECT CASE WHEN (SELECT COUNT(*) FROM cobuilds WHERE status = 'live') >=
    (SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'cobuild_max_live')
    THEN RAISE(ABORT, 'live_cap') END;
END;

CREATE TRIGGER IF NOT EXISTS cobuild_live_cap_update BEFORE UPDATE OF status ON cobuilds
WHEN NEW.status = 'live' AND OLD.status <> 'live'
BEGIN
  SELECT CASE WHEN (SELECT COUNT(*) FROM cobuilds WHERE status = 'live') >=
    (SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'cobuild_max_live')
    THEN RAISE(ABORT, 'live_cap') END;
END;
`

/**
 * Adds the task/user columns this feature needs. Every step is guarded so the
 * migration is idempotent on databases written by either branch.
 */
export function ensureCobuildSchema(raw: DatabaseSync): void {
  // A half-run migration leaves this; keep it when the new table is absent.
  const leftover = raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cobuild_models_old'").get()
  const target = raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cobuild_models'").get()
  if (leftover) {
    if (target) raw.exec('DROP TABLE cobuild_models_old')
    else raw.exec('ALTER TABLE cobuild_models_old RENAME TO cobuild_models')
  }
  // model_providers is gone; a provider is a Magpie id now.
  const providerFks = raw.prepare("PRAGMA foreign_key_list('cobuild_models')").all() as unknown as unknown[]
  if (providerFks.length > 0) {
    raw.exec('PRAGMA foreign_keys = OFF')
    raw.exec('BEGIN IMMEDIATE')
    try {
      raw.exec(`
        ALTER TABLE cobuild_models RENAME TO cobuild_models_old;
        CREATE TABLE cobuild_models (
          role TEXT PRIMARY KEY CHECK (role IN ('open', 'lead', 'review', 'report')),
          provider_id TEXT,
          model TEXT,
          context_window INTEGER NOT NULL DEFAULT 32768,
          max_output INTEGER NOT NULL DEFAULT 4096,
          supports_vision INTEGER NOT NULL DEFAULT 0,
          updated_by TEXT,
          updated_at INTEGER NOT NULL
        );
        INSERT OR IGNORE INTO cobuild_models SELECT * FROM cobuild_models_old;
        DROP TABLE cobuild_models_old;
      `)
      raw.exec('COMMIT')
    } catch (error) {
      raw.exec('ROLLBACK')
      throw error
    } finally {
      raw.exec('PRAGMA foreign_keys = ON')
    }
  }
  raw.exec(DDL)
  raw.exec(TRIGGERS)
  raw.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('cobuild_max_live', '3')").run()
  raw.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('cobuild_max_claims', '3')").run()
  raw.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('cobuild_max_contest', '5')").run()

  const taskCols = raw.prepare('PRAGMA table_info(tasks)').all() as unknown as { name: string }[]
  for (const [name, ddl] of [
    ['toolset', 'ALTER TABLE tasks ADD COLUMN toolset TEXT'],
    ['cobuild_role', 'ALTER TABLE tasks ADD COLUMN cobuild_role TEXT'],
    ['cobuild_claim_id', 'ALTER TABLE tasks ADD COLUMN cobuild_claim_id TEXT'],
    ['model_snapshot', 'ALTER TABLE tasks ADD COLUMN model_snapshot TEXT'],
  ] as const) {
    if (!taskCols.some((col) => col.name === name)) raw.exec(ddl)
  }
  const userCols = raw.prepare('PRAGMA table_info(users)').all() as unknown as { name: string }[]
  if (!userCols.some((col) => col.name === 'system_kind')) raw.exec('ALTER TABLE users ADD COLUMN system_kind TEXT')
  raw.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_system_kind ON users(system_kind) WHERE system_kind IS NOT NULL')
  const buildCols = raw.prepare('PRAGMA table_info(cobuilds)').all() as unknown as { name: string }[]
  if (!buildCols.some((col) => col.name === 'open_task_id')) raw.exec('ALTER TABLE cobuilds ADD COLUMN open_task_id TEXT')
  if (!buildCols.some((col) => col.name === 'hall_next')) raw.exec("ALTER TABLE cobuilds ADD COLUMN hall_next TEXT NOT NULL DEFAULT ''")
  const submissionCols = raw.prepare('PRAGMA table_info(cobuild_submissions)').all() as unknown as { name: string }[]
  if (!submissionCols.some((col) => col.name === 'check_detail')) raw.exec('ALTER TABLE cobuild_submissions ADD COLUMN check_detail TEXT')
}
