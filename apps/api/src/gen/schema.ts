import type { DatabaseSync } from 'node:sqlite'

/**
 * Generation queue schema. Jobs persist so a restart picks up whatever was
 * mid-flight; files are separate rows so a draft and the final design share
 * one stored mp4 instead of copying it per owner.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS gen_files (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  item_id TEXT,
  draft_id TEXT,
  order_id TEXT,
  pet_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gen_files_draft ON gen_files(draft_id);
CREATE INDEX IF NOT EXISTS gen_files_order ON gen_files(order_id);

CREATE TABLE IF NOT EXISTS mint_attempts (
  id TEXT PRIMARY KEY,
  order_id TEXT REFERENCES mint_orders(id) ON DELETE CASCADE,
  potion_id TEXT,
  user_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  run INTEGER NOT NULL DEFAULT 1,
  /** The paid extra point this attempt burned, so an audit refund can give it back. */
  charged INTEGER NOT NULL DEFAULT 0,
  charged_bound INTEGER NOT NULL DEFAULT 0,
  charged_tradable INTEGER NOT NULL DEFAULT 0,
  plan TEXT NOT NULL,
  planned INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'assembling', 'done', 'failed')),
  check_result TEXT,
  result_files TEXT,
  error_category TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS mint_attempts_order ON mint_attempts(order_id, ordinal) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS mint_attempts_state ON mint_attempts(state);
-- One live attempt per order, so a lost status race cannot double-dispatch.
CREATE UNIQUE INDEX IF NOT EXISTS mint_attempts_live ON mint_attempts(order_id) WHERE order_id IS NOT NULL AND state IN ('running', 'assembling');

CREATE TABLE IF NOT EXISTS gen_jobs (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES mint_attempts(id) ON DELETE CASCADE,
  order_id TEXT REFERENCES mint_orders(id) ON DELETE CASCADE,
  pet_id TEXT NOT NULL,
  action_index INTEGER NOT NULL,
  run INTEGER NOT NULL DEFAULT 1,
  action_name TEXT NOT NULL,
  motion TEXT NOT NULL,
  duration_sec REAL NOT NULL,
  prompt TEXT NOT NULL,
  seed TEXT NOT NULL,
  portrait_file TEXT NOT NULL,
  /** video = motion clip, image = still (portrait) that later clips use. */
  kind TEXT NOT NULL DEFAULT 'video' CHECK (kind IN ('video', 'image')),
  /** Image reference for an edit job. */
  ref_file_id TEXT,
  /** Second image reference: a close-up of the reference face. */
  ref_extra_file_id TEXT,
  /** Third image reference: the owner's own photo. */
  ref_photo_file_id TEXT,
  /** Index in the plan whose produced file becomes this job's reference. */
  ref_from INTEGER,
  /** Job that must be done first (the portrait a clip is animated from). */
  depends_on TEXT,
  /** Images are audited before their dependants run; one retry. */
  audit INTEGER NOT NULL DEFAULT 0,
  check_fails INTEGER NOT NULL DEFAULT 0,
  /** Busy backend: earliest dispatch time; not a failure count. */
  retry_at INTEGER,
  /** Seed re-rolls after a frame mismatch; one is allowed. */
  frame_tries INTEGER NOT NULL DEFAULT 0,
  /** Seed re-rolls after an audit block; one is allowed and separate from frame_tries. */
  quality_tries INTEGER NOT NULL DEFAULT 0,
  /** Worst frame scores from the last check, as JSON. */
  frame_check TEXT,
  /** Last image-audit verdict, as JSON. */
  audit_result TEXT,
  /** One rejected frame kept for the failure card. */
  frame_thumb_file_id TEXT,
  backend_id TEXT,
  remote_id TEXT,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'dispatched', 'running', 'done', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  progress INTEGER NOT NULL DEFAULT 0,
  eta_seconds INTEGER,
  error_category TEXT,
  error TEXT,
  file_id TEXT REFERENCES gen_files(id),
  preview_file_id TEXT REFERENCES gen_files(id),
  cover_file_id TEXT REFERENCES gen_files(id),
  detail_file_id TEXT REFERENCES gen_files(id),
  small_file_id TEXT REFERENCES gen_files(id),
  preview_small_file_id TEXT REFERENCES gen_files(id),
  created_at INTEGER NOT NULL,
  dispatched_at INTEGER,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS gen_jobs_queue ON gen_jobs(state, created_at);
CREATE INDEX IF NOT EXISTS gen_jobs_attempt ON gen_jobs(attempt_id);

CREATE TABLE IF NOT EXISTS gen_job_tries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL REFERENCES gen_jobs(id) ON DELETE CASCADE,
  backend_id TEXT,
  error_category TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gen_job_tries_job ON gen_job_tries(job_id);
`

export function ensureGenSchema(raw: DatabaseSync): void {
  raw.exec(DDL)
  const cols = raw.prepare("PRAGMA table_info('mint_attempts')").all() as unknown as { name: string }[]
  if (!cols.some((col) => col.name === 'planned')) raw.exec('ALTER TABLE mint_attempts ADD COLUMN planned INTEGER NOT NULL DEFAULT 0')
  if (!cols.some((col) => col.name === 'charged')) raw.exec('ALTER TABLE mint_attempts ADD COLUMN charged INTEGER NOT NULL DEFAULT 0')
  if (!cols.some((col) => col.name === 'charged_bound')) raw.exec('ALTER TABLE mint_attempts ADD COLUMN charged_bound INTEGER NOT NULL DEFAULT 0')
  if (!cols.some((col) => col.name === 'charged_tradable')) raw.exec('ALTER TABLE mint_attempts ADD COLUMN charged_tradable INTEGER NOT NULL DEFAULT 0')
  const fileCols = raw.prepare("PRAGMA table_info('gen_files')").all() as unknown as { name: string }[]
  if (!fileCols.some((col) => col.name === 'pet_id')) raw.exec('ALTER TABLE gen_files ADD COLUMN pet_id TEXT')
  // After the column exists: on an old DB the DDL's index would run too early.
  raw.exec('CREATE INDEX IF NOT EXISTS gen_files_pet ON gen_files(pet_id)')
  const jobCols = raw.prepare("PRAGMA table_info('gen_jobs')").all() as unknown as { name: string }[]
  const have = new Set(jobCols.map((col) => col.name))
  if (!have.has('kind')) raw.exec("ALTER TABLE gen_jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'video'")
  if (!have.has('ref_file_id')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN ref_file_id TEXT')
  if (!have.has('ref_extra_file_id')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN ref_extra_file_id TEXT')
  if (!have.has('ref_photo_file_id')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN ref_photo_file_id TEXT')
  if (!have.has('ref_from')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN ref_from INTEGER')
  if (!have.has('depends_on')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN depends_on TEXT')
  if (!have.has('audit')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN audit INTEGER NOT NULL DEFAULT 0')
  if (!have.has('check_fails')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN check_fails INTEGER NOT NULL DEFAULT 0')
  if (!have.has('retry_at')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN retry_at INTEGER')
  if (!have.has('detail_file_id')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN detail_file_id TEXT')
  if (!have.has('small_file_id')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN small_file_id TEXT')
  if (!have.has('preview_small_file_id')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN preview_small_file_id TEXT')
  if (!have.has('frame_tries')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN frame_tries INTEGER NOT NULL DEFAULT 0')
  if (!have.has('quality_tries')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN quality_tries INTEGER NOT NULL DEFAULT 0')
  if (!have.has('frame_check')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN frame_check TEXT')
  if (!have.has('audit_result')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN audit_result TEXT')
  if (!have.has('frame_thumb_file_id')) raw.exec('ALTER TABLE gen_jobs ADD COLUMN frame_thumb_file_id TEXT')
}
