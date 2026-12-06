import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureActivitySchema } from './activity/schema.js'
import { ensureConnectorsSchema } from './connectors/schema.js'
import { ensureGenSchema } from './gen/schema.js'
import { ensureMintSchema } from './mint/schema.js'
import { ensureBlindSchema } from './mint/blind-schema.js'
import { ensureModelSchema } from './models/schema.js'
import { ensureHistorySchema } from './history/schema.js'
import { ensurePageSchema } from './pages/schema.js'
import { ensureCobuildSchema } from './cobuild/schema.js'
import { ensureAnalyticsSchema } from './analytics/schema.js'
import { ensureWechatSchema } from './wechat/schema.js'

import type { StepStatus, TaskStatus } from '@cellar/shared'

import type { Quota } from './config.js'

export interface TaskListRow extends TaskRow {
  message_count: number
  deliverable_count: number
  owner_username: string | null
  project_name: string | null
  read_at: number | null
  last_assistant_at: number | null
}

/** Sidebar row: one chat/task plus what the unread dot needs. */
export interface ChatRow {
  id: string
  kind: 'side' | 'task'
  title: string
  status: TaskStatus
  updated_at: number
  read_at: number | null
  last_at: number | null
}

export interface UserRow {
  id: string
  username: string
  display_name: string
  /** Synthesized `<username>@atelier.local`; Better Auth signs in by username. */
  email: string
  email_verified: number
  image: string | null
  /** Better Auth's username plugin keeps the typed casing here. */
  display_username: string
  password_hash: string
  role: 'admin' | 'member'
  disabled: number
  /** 1 for browser-owned guest accounts. */
  is_anonymous: number
  quota: string
  notify_webhook: string | null
  pref_name: string
  pref_occupation: string
  pref_reply: string
  pref_timezone: string
  memory_enabled: number
  /** One line on the public card. */
  card_intro: string
  /** Official/system account kind; null for people. */
  system_kind: string | null
  /** Who may press "找本人聊" in a DM: all friends, starred only, or nobody. */
  human_button: 'all' | 'starred' | 'off'
  created_at: number
  /** Better Auth timestamps (ISO 8601); created_at stays epoch ms for app queries. */
  created_at_iso: string | null
  updated_at_iso: string | null
}

export interface TaskRow {
  id: string
  user_id: string
  project_id: string | null
  kind: 'main' | 'side' | 'task' | 'friend' | 'group' | 'cobuild'
  parent_id: string | null
  /** 0 for main/side chats, 1 for task cards; cards cannot nest. */
  depth: number
  /** Round id that dispatched the card; cards of one round share it. */
  batch_id: string | null
  agent_check: number
  /** Tool whitelist name; null means every tool. */
  toolset: string | null
  /** open/lead/review/report for cobuild tasks. */
  cobuild_role: string | null
  /** The claim this side chat has open, if any. */
  cobuild_claim_id: string | null
  /** Frozen official model choice JSON for this run. */
  model_snapshot: string | null
  reported_at: number | null
  title: string
  prompt: string
  status: TaskStatus
  pinned: number
  archived: number
  /** `shutdown` when a deploy interrupted it; cleared on the next start. */
  interrupted_by: string | null
  /** 1 once the server auto-resumed this task after a restart. */
  auto_resumed: number
  /** Cross-chat one-liner and the status it was written for. */
  progress_text: string
  progress_at: number | null
  progress_status: string
  queue_position: number | null
  error_category: string | null
  model_source: 'platform' | 'own'
  error_message: string | null
  created_at: number
  updated_at: number
  finished_at: number | null
  deleted_at: number | null
}

export interface ProjectRow {
  id: string
  owner_id: string
  name: string
  description: string
  requirements: string
  icon: string
  color: string
  created_at: number
  updated_at: number
}

export interface ProjectMemberRow {
  project_id: string
  user_id: string
  access: 'edit' | 'read'
  created_at: number
}

export interface ProjectMemberView extends ProjectMemberRow {
  username: string
  display_name: string
}

export interface PageRow {
  id: string
  owner_id: string
  task_id: string | null
  title: string
  current_version: number
  created_at: number
  updated_at: number
  deleted_at: number | null
}

export interface PageVersionRow {
  page_id: string
  version: number
  created_at: number
  bytes: number
  manifest_json: string | null
}

export interface PageShareRow {
  token: string
  page_id: string
  created_by: string | null
  created_at: number
  revoked_at: number | null
}

export interface MessageRow {
  id: string
  task_id: string
  role: 'user' | 'assistant'
  text: string
  attachments: string
  round_id: string | null
  created_at: number
  seq: number
  /** Who typed a user message; DMs use it to tell the two sides apart. */
  sender_id: string | null
  /** Client retry key; a repeated send maps to the same row. */
  client_id: string | null
}

export interface StepRow {
  id: string
  task_id: string
  ord: number
  title: string
  status: StepStatus
  detail: string | null
  started_at: number | null
  finished_at: number | null
}

export interface DeliverableRow {
  id: string
  task_id: string
  path: string
  name: string
  size: number
  mime: string
  created_at: number
}


export interface ScheduleRow {
  id: string
  user_id: string
  title: string
  prompt: string
  attachments: string
  cron: string
  timezone: string
  status: 'active' | 'paused'
  next_run_at: number | null
  last_run_at: number | null
  source_task_id: string | null
  project_id: string | null
  created_at: number
  updated_at: number
}

export interface ScheduleRunRow {
  id: string
  schedule_id: string
  task_id: string | null
  scheduled_for: number
  status: 'created' | 'error' | 'skipped'
  trigger: 'schedule' | 'manual'
  error: string | null
  created_at: number
}

export interface NotificationRow {
  id: string
  user_id: string
  kind: string
  title: string
  body: string
  task_id: string | null
  dm_id: string | null
  group_id: string | null
  schedule_id: string | null
  dedupe_key: string | null
  read_at: number | null
  created_at: number
}

export interface ContactRow {
  user_id: string
  /** A Zing user id while `kind` is local; external agents come later. */
  friend_id: string
  kind: 'local' | 'external'
  /** External agent address; unused for local contacts. */
  address: string | null
  status: 'pending_out' | 'pending_in' | 'accepted' | 'blocked'
  starred: number
  created_at: number
  updated_at: number
}

export interface DmRow {
  id: string
  /** Conversation rows live in `messages` under this task. */
  task_id: string
  created_at: number
}

/** Per-person DM state: the intro banner and who is answering by hand. */
export interface DmMemberRow {
  dm_id: string
  user_id: string
  peer_id: string
  intro_seen: number
  takeover_until: number
  human_asked: number
}

export interface GroupRow {
  id: string
  /** Messages live in `messages` under this task. */
  task_id: string
  name: string
  owner_id: string
  /** 1 while every Agent stays quiet. */
  muted: number
  created_at: number
}

export interface GroupMemberRow {
  group_id: string
  user_id: string
  role: 'owner' | 'member'
  /** 0 while the invite is still waiting for the person to tap 加入. */
  joined: number
  joined_at: number | null
  created_at: number
}

export interface GroupCodeRow {
  code: string
  group_id: string | null
  started_at: number
  expires_at: number
}

export interface GroupCodeWaiterRow {
  code: string
  user_id: string
  created_at: number
}

export interface TemplateRow {
  id: string
  owner_id: string | null
  title: string
  description: string
  prompt: string
  slot: string | null
  icon: string | null
  builtin: number
  public: number
  uses: number
  created_at: number
}

export interface AgentRow {
  user_id: string
  name: string
  persona: string
  active_pet_id: string | null
  check_enabled: number
  check_per_day: number
  check_window: string
  check_list: string
  check_last_at: number | null
  created_at: number
  updated_at: number
}

export interface UsageRulesRow {
  user_id: string
  text: string
  updated_at: number
}

export interface UsageChangeRow {
  id: string
  user_id: string
  before_text: string
  after_text: string
  user_agent: string
  created_at: number
}

export interface UsageGrantRow {
  id: string
  user_id: string
  scope: string
  period: string
  points: number
  expires_at: number
  created_at: number
}

export interface RoundRow {
  id: string
  task_id: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  summary: string | null
  started_at: number
  finished_at: number | null
  /** Set when someone else's Agent answers on another owner's task. */
  agent_user_id: string | null
  /** A row the round points back to: the side chat of a main-chat notice. */
  ref_task_id: string | null
  /** 1 once the user sent this reply to the main chat. */
  sent_to_main: number
}

export interface BubbleRow {
  id: string
  round_id: string
  task_id: string
  type: 'text' | 'deliverable' | 'page' | 'file' | 'ask'
  text: string | null
  deliverable_id: string | null
  page_id: string | null
  file_path: string | null
  question_id: string | null
  created_at: number
}

export interface MemoryRow {
  id: string
  user_id: string
  text: string
  source_task_id: string | null
  origin: 'user_said' | 'auto'
  scope: 'about_me' | 'agent'
  created_at: number
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  display_username TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')) DEFAULT 'member',
  disabled INTEGER NOT NULL DEFAULT 0,
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  quota TEXT NOT NULL DEFAULT '{"maxConcurrentTasks":10,"maxStorageBytes":21474836480,"maxCpu":4,"maxMemoryMb":4096}',
  pref_name TEXT NOT NULL DEFAULT '',
  pref_occupation TEXT NOT NULL DEFAULT '',
  pref_reply TEXT NOT NULL DEFAULT '',
  pref_timezone TEXT NOT NULL DEFAULT '',
  memory_enabled INTEGER NOT NULL DEFAULT 1,
  card_intro TEXT NOT NULL DEFAULT '',
  human_button TEXT NOT NULL DEFAULT 'all' CHECK (human_button IN ('all', 'starred', 'off')),
  created_at INTEGER NOT NULL DEFAULT 0,
  created_at_iso TEXT,
  updated_at_iso TEXT
);

-- Better Auth inserts only its own columns; app code wants an epoch for ordering.
CREATE TRIGGER IF NOT EXISTS users_fill_created AFTER INSERT ON users
WHEN NEW.created_at = 0
BEGIN
  UPDATE users SET created_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 WHERE id = NEW.id;
END;

-- Better Auth storage. Timestamps are ISO strings (its SQLite adapter contract).
CREATE TABLE IF NOT EXISTS ba_session (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT,
  updated_at TEXT,
  ip_address TEXT,
  user_agent TEXT,
  impersonated_by TEXT
);
CREATE INDEX IF NOT EXISTS ba_session_user ON ba_session(user_id);
CREATE INDEX IF NOT EXISTS ba_session_expiry ON ba_session(expires_at);

CREATE TABLE IF NOT EXISTS ba_account (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_token TEXT,
  refresh_token TEXT,
  id_token TEXT,
  access_token_expires_at TEXT,
  refresh_token_expires_at TEXT,
  scope TEXT,
  password TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS ba_account_user ON ba_account(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS ba_account_provider ON ba_account(provider_id, account_id);

CREATE TABLE IF NOT EXISTS ba_verification (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS ba_verification_identifier ON ba_verification(identifier);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL,
  queue_position INTEGER,
  error_category TEXT,
  error_message TEXT,
  interrupted_by TEXT,
  auto_resumed INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS tasks_user_created ON tasks(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status);
-- The allowed set lives in @cellar/shared; the database keeps unknown values out.
CREATE TRIGGER IF NOT EXISTS tasks_status_known_insert BEFORE INSERT ON tasks
WHEN NEW.status NOT IN ('queued', 'running', 'waiting_user', 'interrupted', 'done', 'failed', 'cancelled')
BEGIN SELECT RAISE(ABORT, 'unknown task status'); END;
CREATE TRIGGER IF NOT EXISTS tasks_status_known_update BEFORE UPDATE OF status ON tasks
WHEN NEW.status NOT IN ('queued', 'running', 'waiting_user', 'interrupted', 'done', 'failed', 'cancelled')
BEGIN SELECT RAISE(ABORT, 'unknown task status'); END;

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  text TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  client_id TEXT
);
CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id, seq);

CREATE TABLE IF NOT EXISTS steps (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS steps_task ON steps(task_id, ord);

CREATE TABLE IF NOT EXISTS deliverables (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS deliverables_task ON deliverables(task_id, created_at);

CREATE TABLE IF NOT EXISTS shares (
  token TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  creator_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS shares_task ON shares(task_id);

CREATE TABLE IF NOT EXISTS task_reads (
  user_id TEXT NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, task_id)
);


CREATE TABLE IF NOT EXISTS reset_tokens (
 token TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL,
 expires_at INTEGER NOT NULL,
 used_at INTEGER
);
CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]',
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  next_run_at INTEGER,
  last_run_at INTEGER,
  source_task_id TEXT,
  project_id TEXT,
  paused_by_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS schedules_due ON schedules(status, next_run_at);

CREATE TABLE IF NOT EXISTS schedule_runs (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  scheduled_for INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  trigger TEXT NOT NULL DEFAULT 'schedule',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS schedule_runs_sched ON schedule_runs(schedule_id, created_at DESC);
CREATE TRIGGER IF NOT EXISTS schedule_runs_status_known BEFORE INSERT ON schedule_runs
WHEN NEW.status NOT IN ('created', 'error', 'skipped')
BEGIN SELECT RAISE(ABORT, 'unknown schedule run status'); END;

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  task_id TEXT,
  dm_id TEXT,
  group_id TEXT,
  schedule_id TEXT,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, read_at, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_kind ON notifications(user_id, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  source_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS memories_user ON memories(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  prompt TEXT NOT NULL,
  slot TEXT,
  icon TEXT,
  builtin INTEGER NOT NULL DEFAULT 0,
  public INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS templates_public ON templates(public, created_at DESC);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  requirements TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT 'folder',
  color TEXT NOT NULL DEFAULT 'seal',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id);

CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  current_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS pages_owner ON pages(owner_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS pages_task ON pages(task_id);
CREATE TABLE IF NOT EXISTS page_versions (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  manifest_json TEXT,
  PRIMARY KEY (page_id, version)
);
CREATE TABLE IF NOT EXISTS page_shares (
  token TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS page_shares_page ON page_shares(page_id);

CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access TEXT NOT NULL CHECK (access IN ('edit', 'read')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS project_members_user ON project_members(user_id);

CREATE TABLE IF NOT EXISTS agents (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  persona TEXT NOT NULL DEFAULT '',
  active_pet_id TEXT REFERENCES pets(id) ON DELETE SET NULL,
  check_enabled INTEGER NOT NULL DEFAULT 1,
  check_per_day INTEGER NOT NULL DEFAULT 2,
  check_window TEXT NOT NULL DEFAULT '08:00-22:00',
  check_list TEXT NOT NULL DEFAULT '看看我的任务和定时任务有没有失败或在等我；我说过要做的事有没有到期',
  check_last_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_rules (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  period TEXT NOT NULL,
  points INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_grants_user ON usage_grants(user_id, expires_at);

CREATE TABLE IF NOT EXISTS task_batch_reports (
  batch_id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_alerts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  period TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key, period, window_start)
);

CREATE TABLE IF NOT EXISTS usage_changes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  before_text TEXT NOT NULL,
  after_text TEXT NOT NULL,
  user_agent TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_changes_user ON usage_changes(user_id, created_at);
CREATE TRIGGER IF NOT EXISTS usage_changes_no_update BEFORE UPDATE ON usage_changes
BEGIN SELECT RAISE(ABORT, 'usage_changes is append-only'); END;
CREATE TRIGGER IF NOT EXISTS usage_changes_no_delete BEFORE DELETE ON usage_changes
BEGIN SELECT RAISE(ABORT, 'usage_changes is append-only'); END;

-- One row per direction so each side owns their request/star/block state.
CREATE TABLE IF NOT EXISTS contacts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  /** Local = another Zing user; external agent addresses come later. */
  kind TEXT NOT NULL DEFAULT 'local' CHECK (kind IN ('local', 'external')),
  address TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending_out', 'pending_in', 'accepted', 'blocked')),
  starred INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, friend_id)
);
CREATE INDEX IF NOT EXISTS contacts_incoming ON contacts(friend_id, status);

CREATE TABLE IF NOT EXISTS dms (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dm_members (
  dm_id TEXT NOT NULL REFERENCES dms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  intro_seen INTEGER NOT NULL DEFAULT 0,
  takeover_until INTEGER NOT NULL DEFAULT 0,
  human_asked INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (dm_id, user_id)
);
CREATE INDEX IF NOT EXISTS dm_members_user ON dm_members(user_id);

CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  muted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  joined INTEGER NOT NULL DEFAULT 1,
  joined_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS group_members_user ON group_members(user_id);
/** One four-digit waiting room; group_id appears when the first person enters. */
CREATE TABLE IF NOT EXISTS group_codes (
  code TEXT PRIMARY KEY,
  group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  started_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS group_codes_expiry ON group_codes(expires_at);

CREATE TABLE IF NOT EXISTS group_code_waiters (
  code TEXT NOT NULL REFERENCES group_codes(code) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (code, user_id)
);
CREATE INDEX IF NOT EXISTS group_code_waiters_user ON group_code_waiters(user_id, created_at);

CREATE TABLE IF NOT EXISTS rounds (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed', 'cancelled')),
  summary TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  /** Whose Agent answered this round in a DM or group. */
  agent_user_id TEXT,
  /** The chat a server notice points back to (a side chat, for main-chat notices). */
  ref_task_id TEXT,
  /** Set once the user sent this round's reply to the main chat. */
  sent_to_main INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS rounds_task ON rounds(task_id, started_at DESC);

CREATE TABLE IF NOT EXISTS bubbles (
  id TEXT PRIMARY KEY,
  round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('text', 'deliverable', 'page', 'file', 'ask')),
  text TEXT,
  deliverable_id TEXT,
  page_id TEXT,
  file_path TEXT,
  question_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bubbles_round ON bubbles(round_id, created_at);

CREATE TABLE IF NOT EXISTS display_rules (
  id TEXT PRIMARY KEY,
  pet_id TEXT REFERENCES pets(id) ON DELETE CASCADE,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('event', 'time', 'idle_for')),
  trigger_key TEXT NOT NULL,
  clip TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS conversation_summaries (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  covered_from INTEGER NOT NULL,
  covered_to INTEGER NOT NULL,
  data_version INTEGER NOT NULL,
  invalid INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS summaries_task ON conversation_summaries(task_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_data_versions (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_usage (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'self',
  purpose TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('platform', 'own')),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated INTEGER NOT NULL DEFAULT 0,
  task_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS model_usage_user ON model_usage(user_id, scope, created_at);

CREATE TABLE IF NOT EXISTS model_limits (
  user_id TEXT NOT NULL,
  provider_id TEXT NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  context_window INTEGER NOT NULL DEFAULT 32768,
  max_output INTEGER NOT NULL DEFAULT 4096,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider_id, model)
);

CREATE TABLE IF NOT EXISTS message_image_descriptions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, path)
);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

/** Thin synchronous access layer. Every statement is prepared once. */
export class Db {
  readonly #db: DatabaseSync
  /** Statements prepared so far; the perf bench reads it through /metrics. */
  readonly stats = { statements: 0 }
  /** Set by the app so change hints can follow writes without every caller remembering. */
  onNotification?: (row: NotificationRow) => void
  onTaskStatus?: (taskId: string, status: TaskStatus) => void
  onNotificationsRead?: (userId: string) => void

  constructor(file: string) {
    mkdirSync(path.dirname(file), { recursive: true })
    this.#db = new DatabaseSync(file)
    const prepare = this.#db.prepare.bind(this.#db)
    this.#db.prepare = ((source: string) => {
      this.stats.statements += 1
      return prepare(source)
    }) as DatabaseSync['prepare']
    this.#db.exec(SCHEMA)
    ensureMintSchema(this.#db)
    ensureBlindSchema(this.#db)
    ensureGenSchema(this.#db)
    ensureActivitySchema(this.#db)
    ensureConnectorsSchema(this.#db)
    ensureModelSchema(this.#db)
    ensurePageSchema(this.#db)
    ensureWechatSchema(this.#db)
    ensureHistorySchema(this.#db)
    ensureCobuildSchema(this.#db)
    ensureAnalyticsSchema(this.#db)
    // Chat and tasks now share one pipeline; the separate quick-ask list is gone.
    this.#db.exec('DROP TABLE IF EXISTS quick_asks')
    // Better Auth's ba_session replaced the old HMAC session table.
    this.#db.exec('DROP TABLE IF EXISTS sessions')
    // 12-03: the per-user concurrency limit went from 2 to 10. Bump stored
    // quotas once so later admin edits win.
    const bumped = this.#db.prepare("SELECT value FROM meta WHERE key = 'concurrency_v10'").get()
    if (!bumped) {
      this.#db.exec("UPDATE users SET quota = json_set(quota, '$.maxConcurrentTasks', 10) WHERE json_extract(quota, '$.maxConcurrentTasks') < 10")
      this.#db.exec("INSERT INTO meta (key, value) VALUES ('concurrency_v10', '1')")
    }
    const cols = this.#db.prepare('PRAGMA table_info(users)').all() as unknown as { name: string }[]
    if (!cols.some((col) => col.name === 'notify_webhook')) this.#db.exec('ALTER TABLE users ADD COLUMN notify_webhook TEXT')
    for (const [name, ddl] of [
      ['pref_name', "ALTER TABLE users ADD COLUMN pref_name TEXT NOT NULL DEFAULT ''"],
      ['pref_occupation', "ALTER TABLE users ADD COLUMN pref_occupation TEXT NOT NULL DEFAULT ''"],
      ['pref_reply', "ALTER TABLE users ADD COLUMN pref_reply TEXT NOT NULL DEFAULT ''"],
      ['memory_enabled', 'ALTER TABLE users ADD COLUMN memory_enabled INTEGER NOT NULL DEFAULT 1'],
      ['pref_timezone', "ALTER TABLE users ADD COLUMN pref_timezone TEXT NOT NULL DEFAULT ''"],
      ['email', 'ALTER TABLE users ADD COLUMN email TEXT'],
      ['email_verified', 'ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0'],
      ['image', 'ALTER TABLE users ADD COLUMN image TEXT'],
      ['display_username', "ALTER TABLE users ADD COLUMN display_username TEXT NOT NULL DEFAULT ''"],
      ['is_anonymous', 'ALTER TABLE users ADD COLUMN is_anonymous INTEGER NOT NULL DEFAULT 0'],
      ['created_at_iso', 'ALTER TABLE users ADD COLUMN created_at_iso TEXT'],
      ['updated_at_iso', 'ALTER TABLE users ADD COLUMN updated_at_iso TEXT'],
      ['card_intro', "ALTER TABLE users ADD COLUMN card_intro TEXT NOT NULL DEFAULT ''"],
      ['human_button', "ALTER TABLE users ADD COLUMN human_button TEXT NOT NULL DEFAULT 'all' CHECK (human_button IN ('all', 'starred', 'off'))"],
    ] as const) {
      if (!cols.some((col) => col.name === name)) this.#db.exec(ddl)
    }
    // Better Auth needs a unique email even though people sign in by username.
    this.#db.exec("UPDATE users SET display_username = username WHERE display_username = ''")
    this.#db.exec("UPDATE users SET email = username || '@atelier.local' WHERE email IS NULL OR email = ''")
    this.#db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email)')
    const taskCols = this.#db.prepare('PRAGMA table_info(tasks)').all() as unknown as { name: string }[]
    if (!taskCols.some((col) => col.name === 'project_id')) {
      this.#db.exec('ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL')
    }
    if (!taskCols.some((col) => col.name === 'interrupted_by')) this.#db.exec('ALTER TABLE tasks ADD COLUMN interrupted_by TEXT')
    const shareCols = this.#db.prepare("PRAGMA table_info('shares')").all() as { name: string }[]
    if (!shareCols.some((col) => col.name === 'creator_id')) this.#db.exec('ALTER TABLE shares ADD COLUMN creator_id TEXT')
    if (!taskCols.some((col) => col.name === 'auto_resumed')) this.#db.exec('ALTER TABLE tasks ADD COLUMN auto_resumed INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'pinned')) this.#db.exec('ALTER TABLE tasks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'archived')) this.#db.exec('ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'kind')) {
      this.#db.exec("ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'side'")
      this.#db.exec("UPDATE tasks SET kind = 'side'")
    }
    if (!taskCols.some((col) => col.name === 'parent_id')) this.#db.exec('ALTER TABLE tasks ADD COLUMN parent_id TEXT REFERENCES tasks(id) ON DELETE CASCADE')
    if (!taskCols.some((col) => col.name === 'agent_check')) this.#db.exec('ALTER TABLE tasks ADD COLUMN agent_check INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'reported_at')) this.#db.exec('ALTER TABLE tasks ADD COLUMN reported_at INTEGER')
    if (!taskCols.some((col) => col.name === 'depth')) this.#db.exec('ALTER TABLE tasks ADD COLUMN depth INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'batch_id')) this.#db.exec('ALTER TABLE tasks ADD COLUMN batch_id TEXT')
    this.#db.exec("CREATE UNIQUE INDEX IF NOT EXISTS tasks_one_main ON tasks(user_id) WHERE kind = 'main' AND deleted_at IS NULL")
    this.#db.exec('CREATE INDEX IF NOT EXISTS tasks_kind ON tasks(user_id, kind, updated_at DESC)')
    this.#db.exec('CREATE INDEX IF NOT EXISTS tasks_batch ON tasks(batch_id)')
    const messageCols = this.#db.prepare('PRAGMA table_info(messages)').all() as unknown as { name: string }[]
    if (!messageCols.some((col) => col.name === 'round_id')) this.#db.exec('ALTER TABLE messages ADD COLUMN round_id TEXT REFERENCES rounds(id) ON DELETE SET NULL')
    if (!messageCols.some((col) => col.name === 'sender_id')) this.#db.exec('ALTER TABLE messages ADD COLUMN sender_id TEXT')
    if (!messageCols.some((col) => col.name === 'client_id')) this.#db.exec('ALTER TABLE messages ADD COLUMN client_id TEXT')
    this.#db.exec('CREATE UNIQUE INDEX IF NOT EXISTS messages_client ON messages(task_id, client_id) WHERE client_id IS NOT NULL')
    const memoryCols = this.#db.prepare('PRAGMA table_info(memories)').all() as unknown as { name: string }[]
    if (!memoryCols.some((col) => col.name === 'origin')) this.#db.exec("ALTER TABLE memories ADD COLUMN origin TEXT NOT NULL DEFAULT 'user_said'")
    if (!memoryCols.some((col) => col.name === 'scope')) this.#db.exec("ALTER TABLE memories ADD COLUMN scope TEXT NOT NULL DEFAULT 'about_me'")
    const usageCols = this.#db.prepare('PRAGMA table_info(model_usage)').all() as unknown as { name: string }[]
    if (!usageCols.some((col) => col.name === 'estimated')) this.#db.exec('ALTER TABLE model_usage ADD COLUMN estimated INTEGER NOT NULL DEFAULT 0')
    const notificationCols = this.#db.prepare('PRAGMA table_info(notifications)').all() as unknown as { name: string }[]
    if (!notificationCols.some((col) => col.name === 'dedupe_key')) this.#db.exec('ALTER TABLE notifications ADD COLUMN dedupe_key TEXT')
    if (!notificationCols.some((col) => col.name === 'dm_id')) this.#db.exec('ALTER TABLE notifications ADD COLUMN dm_id TEXT')
    if (!notificationCols.some((col) => col.name === 'group_id')) this.#db.exec('ALTER TABLE notifications ADD COLUMN group_id TEXT')
    const dmCols = this.#db.prepare('PRAGMA table_info(dm_members)').all() as unknown as { name: string }[]
    if (!dmCols.some((col) => col.name === 'human_asked')) this.#db.exec('ALTER TABLE dm_members ADD COLUMN human_asked INTEGER NOT NULL DEFAULT 0')
    const roundCols = this.#db.prepare('PRAGMA table_info(rounds)').all() as unknown as { name: string }[]
    if (!roundCols.some((col) => col.name === 'agent_user_id')) this.#db.exec('ALTER TABLE rounds ADD COLUMN agent_user_id TEXT')
    if ((this.#db.prepare('SELECT COUNT(*) AS n FROM display_rules').get() as { n: number }).n === 0) {
      const rule = this.#db.prepare('INSERT INTO display_rules (id, pet_id, trigger_kind, trigger_key, clip, priority, enabled) VALUES (?, NULL, ?, ?, ?, ?, 1)')
      for (const [kind, key, clip, priority] of [
        ['event', 'idle', 'idle', 10],
        ['event', 'listening', 'idle', 10],
        ['event', 'waiting', 'idle', 10],
        ['event', 'unavailable', 'idle', 10],
        ['event', 'unknown', 'idle', 10],
        ['event', 'thinking', 'working', 20],
        ['event', 'working', 'working', 20],
        ['event', 'speaking', 'working', 20],
        ['event', 'sleeping', 'signature', 30],
        ['idle_for', '600', 'signature', 5],
      ] as const) rule.run(crypto.randomUUID(), kind, key, clip, priority)
    }
    if (!roundCols.some((col) => col.name === 'ref_task_id')) this.#db.exec('ALTER TABLE rounds ADD COLUMN ref_task_id TEXT')
    if (!roundCols.some((col) => col.name === 'sent_to_main')) this.#db.exec('ALTER TABLE rounds ADD COLUMN sent_to_main INTEGER NOT NULL DEFAULT 0')
    // Every user has exactly one Agent and one main chat; old tasks become side chats.
    this.#db.exec(`INSERT INTO agents (user_id, name, persona, active_pet_id, created_at, updated_at)
      SELECT u.id,
        COALESCE((SELECT p.name FROM pets p WHERE p.owner_id = u.id AND p.status = 'active' ORDER BY p.created_at, p.rowid LIMIT 1), '噜噜'),
        '',
        (SELECT p.id FROM pets p WHERE p.owner_id = u.id AND p.status = 'active' ORDER BY p.created_at, p.rowid LIMIT 1),
        CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
      FROM users u WHERE NOT EXISTS (SELECT 1 FROM agents a WHERE a.user_id = u.id)`)
    this.#db.exec(`INSERT INTO tasks (id, user_id, kind, title, prompt, status, created_at, updated_at)
      SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))),2) || '-' || substr('89ab',abs(random()) % 4 + 1,1) || substr(lower(hex(randomblob(2))),2) || '-' || lower(hex(randomblob(6))),
        u.id, 'main', '', '', 'done', CAST(strftime('%s','now') AS INTEGER) * 1000, CAST(strftime('%s','now') AS INTEGER) * 1000
      FROM users u WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.user_id = u.id AND t.kind = 'main' AND t.deleted_at IS NULL)`)
    this.#db.exec('CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id, created_at DESC)')
    this.#db.exec("CREATE INDEX IF NOT EXISTS tasks_user_pinned ON tasks(user_id, pinned DESC, created_at DESC) WHERE deleted_at IS NULL AND kind NOT IN ('main', 'friend', 'group')")
    this.#db.exec('DROP INDEX IF EXISTS tasks_user_list')
    this.#db.exec('CREATE INDEX IF NOT EXISTS notifications_user_time ON notifications(user_id, created_at DESC)')
    // Links minted before creators were recorded cannot be checked for authority.
    this.#db.exec('DELETE FROM shares WHERE creator_id IS NULL')
    const runCols = this.#db.prepare('PRAGMA table_info(schedule_runs)').all() as unknown as { name: string }[]
    if (!runCols.some((col) => col.name === 'trigger')) {
      this.#db.exec("ALTER TABLE schedule_runs ADD COLUMN trigger TEXT NOT NULL DEFAULT 'schedule'")
    }
    const scheduleCols = this.#db.prepare('PRAGMA table_info(schedules)').all() as unknown as { name: string }[]
    if (!scheduleCols.some((col) => col.name === 'paused_by_admin')) this.#db.exec('ALTER TABLE schedules ADD COLUMN paused_by_admin INTEGER NOT NULL DEFAULT 0')
    // Guest rows can no longer sign in; their live schedules would only burn quota.
    this.#db.exec("UPDATE schedules SET status = 'paused', next_run_at = NULL WHERE status = 'active' AND user_id IN (SELECT id FROM users WHERE is_anonymous = 1)")
    // Accounts created through Better Auth kept the epoch column at 0.
    this.#db.exec("UPDATE users SET created_at = CAST(strftime('%s', created_at_iso) AS INTEGER) * 1000 WHERE created_at = 0 AND created_at_iso IS NOT NULL")
    // Expired links are dead anyway; live ones must survive a deploy.
    this.#db.prepare('DELETE FROM reset_tokens WHERE expires_at <= ?').run(Date.now())
  }

  get open(): boolean {
    return this.#db.isOpen
  }

  close(): void {
    this.#db.close()
  }

  // users ---------------------------------------------------------------

  /** Better Auth's Kysely adapter writes through this same connection. */
  get raw(): DatabaseSync {
    return this.#db
  }

  createUser(input: {
    id: string
    username: string
    displayName: string
    passwordHash: string
    role: 'admin' | 'member'
    quota: Quota
    email?: string
    anonymous?: boolean
  }): void {
    const now = new Date().toISOString()
    this.#db
      .prepare(
        `INSERT INTO users (id, username, display_name, email, display_username, password_hash, role, disabled, is_anonymous, quota, created_at, created_at_iso, updated_at_iso)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.username,
        input.displayName,
        input.email ?? `${input.username}@atelier.local`,
        input.username,
        input.passwordHash,
        input.role,
        input.anonymous ? 1 : 0,
        JSON.stringify(input.quota),
        Date.now(),
        now,
        now,
      )
    if (input.passwordHash !== '') this.createCredentialAccount(input.id, input.passwordHash)
  }

  userByUsername(username: string): UserRow | undefined {
    return this.#db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow | undefined
  }

  user(id: string): UserRow | undefined {
    return this.#db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined
  }

  listUsers(): UserRow[] {
    return this.#db.prepare('SELECT * FROM users ORDER BY created_at DESC').all() as unknown as UserRow[]
  }

  updateUser(id: string, change: { displayName?: string; role?: 'admin' | 'member'; disabled?: boolean; quota?: Quota }): void {
    const user = this.user(id)
    if (!user) return
    this.#db
      .prepare('UPDATE users SET display_name = ?, display_username = ?, role = ?, disabled = ?, quota = ?, updated_at_iso = ? WHERE id = ?')
      .run(
        change.displayName ?? user.display_name,
        change.displayName ?? user.display_username,
        change.role ?? user.role,
        change.disabled === undefined ? user.disabled : change.disabled ? 1 : 0,
        change.quota ? JSON.stringify(change.quota) : user.quota,
        new Date().toISOString(),
        id,
      )
  }

  setPassword(id: string, passwordHash: string): void {
    this.#db.prepare('UPDATE users SET password_hash = ?, updated_at_iso = ? WHERE id = ?').run(passwordHash, new Date().toISOString(), id)
    const account = this.credentialAccount(id)
    if (account) {
      this.#db.prepare('UPDATE ba_account SET password = ?, updated_at = ? WHERE id = ?').run(passwordHash, new Date().toISOString(), account.id)
    } else {
      this.createCredentialAccount(id, passwordHash)
    }
  }

  credentialAccount(userId: string): { id: string } | undefined {
    return this.#db
      .prepare("SELECT id FROM ba_account WHERE user_id = ? AND provider_id = 'credential' LIMIT 1")
      .get(userId) as { id: string } | undefined
  }


  credentialPassword(userId: string): string | undefined {
    const row = this.#db
      .prepare("SELECT password FROM ba_account WHERE user_id = ? AND provider_id = 'credential' LIMIT 1")
      .get(userId) as { password: string | null } | undefined
    return row?.password ?? undefined
  }
  createCredentialAccount(userId: string, passwordHash: string): void {
    const now = new Date().toISOString()
    this.#db
      .prepare(
        `INSERT INTO ba_account (id, account_id, provider_id, user_id, password, created_at, updated_at)
         VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
      )
      .run(crypto.randomUUID(), userId, userId, passwordHash, now, now)
  }

  adminCount(): number {
    const row = this.#db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0").get() as { n: number }
    return row.n
  }

  /** Guests whose sessions all died before `cutoffIso`; nobody can log back in. */
  staleGuests(cutoffIso: string): string[] {
    const rows = this.#db
      .prepare(
        `SELECT u.id FROM users u
         WHERE u.is_anonymous = 1
           AND NOT EXISTS (SELECT 1 FROM ba_session s WHERE s.user_id = u.id AND s.expires_at > ?)
         ORDER BY u.created_at`,
      )
      .all(cutoffIso) as unknown as { id: string }[]
    return rows.map((row) => row.id)
  }

  deleteUser(id: string): void {
    this.#db.prepare('DELETE FROM users WHERE id = ?').run(id)
  }

  // sessions ------------------------------------------------------------

  /** Better Auth session row (the one cookies and tickets point at). */
  authSession(id: string): { id: string; user_id: string; expires_at: string } | undefined {
    return this.#db.prepare('SELECT id, user_id, expires_at FROM ba_session WHERE id = ?').get(id) as
      | { id: string; user_id: string; expires_at: string }
      | undefined
  }

  deleteUserSessions(userId: string, keepSessionId?: string): void {
    if (keepSessionId === undefined) {
      this.#db.prepare('DELETE FROM ba_session WHERE user_id = ?').run(userId)
      return
    }
    this.#db.prepare('DELETE FROM ba_session WHERE user_id = ? AND id != ?').run(userId, keepSessionId)
  }

  /** Earliest session expiry, or null. */
  nextSessionExpiry(): number | null {
    const iso = (this.#db.prepare('SELECT MIN(expires_at) AS at FROM ba_session').get() as { at: string | null }).at
    const text = iso === null ? null : Date.parse(iso)
    return text !== null && Number.isFinite(text) ? text : null
  }

  pruneSessions(now = Date.now()): void {
    this.#db.prepare('DELETE FROM ba_session WHERE expires_at < ?').run(new Date(now).toISOString())
  }

  // projects ------------------------------------------------------------

  createProject(input: {
    id: string
    ownerId: string
    name: string
    description: string
    requirements: string
    icon: string
    color: string
  }): ProjectRow {
    const now = Date.now()
    this.#db.exec('BEGIN')
    try {
      this.#db
        .prepare(
          'INSERT INTO projects (id, owner_id, name, description, requirements, icon, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(input.id, input.ownerId, input.name, input.description, input.requirements, input.icon, input.color, now, now)
      this.#db
        .prepare('INSERT INTO project_members (project_id, user_id, access, created_at) VALUES (?, ?, ?, ?)')
        .run(input.id, input.ownerId, 'edit', now)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
    return this.project(input.id)!
  }

  // pages -----------------------------------------------------------------

  page(id: string): PageRow | undefined {
    return this.#db.prepare('SELECT * FROM pages WHERE id = ?').get(id) as PageRow | undefined
  }

  pageByTask(taskId: string): PageRow | undefined {
    return this.#db.prepare('SELECT * FROM pages WHERE task_id = ? AND deleted_at IS NULL').get(taskId) as PageRow | undefined
  }

  /** Owner list with the counts the cards show, one statement. */
  pagesOwnedWithCounts(userId: string): (PageRow & { version_count: number; share_token: string | null })[] {
    return this.#db
      .prepare(`SELECT p.*,
          (SELECT COUNT(*) FROM page_versions v WHERE v.page_id = p.id) AS version_count,
          (SELECT token FROM page_shares sh WHERE sh.page_id = p.id AND sh.revoked_at IS NULL ORDER BY sh.created_at DESC LIMIT 1) AS share_token
        FROM pages p WHERE p.owner_id = ? AND p.deleted_at IS NULL ORDER BY p.updated_at DESC`)
      .all(userId) as unknown as (PageRow & { version_count: number; share_token: string | null })[]
  }

  pagesOwned(userId: string): PageRow[] {
    return this.#db
      .prepare('SELECT * FROM pages WHERE owner_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC')
      .all(userId) as unknown as PageRow[]
  }

  insertPage(row: PageRow): void {
    this.#db
      .prepare('INSERT INTO pages (id, owner_id, task_id, title, current_version, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.owner_id, row.task_id, row.title, row.current_version, row.created_at, row.updated_at, row.deleted_at)
  }

  updatePage(id: string, change: { title?: string; currentVersion?: number }): void {
    const page = this.page(id)
    if (!page) return
    this.#db
      .prepare('UPDATE pages SET title = ?, current_version = ?, updated_at = ? WHERE id = ?')
      .run(change.title ?? page.title, change.currentVersion ?? page.current_version, Date.now(), id)
  }

  setPageDeleted(id: string, at: number | null): void {
    this.#db.prepare('UPDATE pages SET deleted_at = ? WHERE id = ?').run(at, id)
    if (at !== null) this.#db.prepare('DELETE FROM history_docs WHERE id IN (SELECT \'b:\' || id FROM bubbles WHERE page_id = ?)').run(id)
    if (at !== null) this.#db.prepare('UPDATE page_shares SET revoked_at = ? WHERE page_id = ? AND revoked_at IS NULL').run(at, id)
  }

  deletePagePermanently(id: string): void {
    this.#db.prepare('DELETE FROM pages WHERE id = ?').run(id)
  }

  pageVersions(pageId: string): PageVersionRow[] {
    return this.#db
      .prepare('SELECT * FROM page_versions WHERE page_id = ? ORDER BY version DESC')
      .all(pageId) as unknown as PageVersionRow[]
  }

  pageVersion(pageId: string, version: number): PageVersionRow | undefined {
    return this.#db.prepare('SELECT * FROM page_versions WHERE page_id = ? AND version = ?').get(pageId, version) as PageVersionRow | undefined
  }

  insertPageVersion(row: PageVersionRow): void {
    this.#db
      .prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, manifest_json) VALUES (?, ?, ?, ?, ?)')
      .run(row.page_id, row.version, row.created_at, row.bytes, row.manifest_json)
  }

  /** Version row and current pointer move together; no await inside. */
  appendPageVersion(row: PageVersionRow, currentVersion: number): void {
    this.#db.exec('BEGIN')
    try {
      this.insertPageVersion(row)
      this.updatePage(row.page_id, { currentVersion })
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  pageShare(token: string): PageShareRow | undefined {
    return this.#db.prepare('SELECT * FROM page_shares WHERE token = ?').get(token) as PageShareRow | undefined
  }

  activeShare(pageId: string): PageShareRow | undefined {
    return this.#db
      .prepare('SELECT * FROM page_shares WHERE page_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1')
      .get(pageId) as PageShareRow | undefined
  }

  sharesFor(pageId: string): PageShareRow[] {
    return this.#db.prepare('SELECT * FROM page_shares WHERE page_id = ? ORDER BY created_at DESC').all(pageId) as unknown as PageShareRow[]
  }

  /** Records a share link. */
  insertPageShare(row: PageShareRow): void {
    this.#db
      .prepare('INSERT INTO page_shares (token, page_id, created_by, created_at, revoked_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.token, row.page_id, row.created_by, row.created_at, row.revoked_at)
  }

  revokePageShare(token: string, at: number): void {
    this.#db.prepare('UPDATE page_shares SET revoked_at = ? WHERE token = ? AND revoked_at IS NULL').run(at, token)
  }

  /** Pages soft-deleted longer than `before`; returns their ids. */
  expiredPages(before: number): string[] {
    return (this.#db.prepare('SELECT id FROM pages WHERE deleted_at IS NOT NULL AND deleted_at < ?').all(before) as unknown as { id: string }[]).map((row) => row.id)
  }

  project(id: string): ProjectRow | undefined {
    return this.#db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined
  }

  allProjects(): ProjectRow[] {
    return this.#db.prepare('SELECT * FROM projects ORDER BY created_at DESC').all() as unknown as ProjectRow[]
  }

  projectsOwned(userId: string): ProjectRow[] {
    return this.#db.prepare('SELECT * FROM projects WHERE owner_id = ?').all(userId) as unknown as ProjectRow[]
  }

  projectsFor(userId: string): (ProjectRow & { access: 'edit' | 'read' })[] {
    return this.#db
      .prepare(
        `SELECT p.*, m.access AS access FROM projects p
         JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
         WHERE p.owner_id = ? OR m.user_id IS NOT NULL
         ORDER BY p.created_at DESC`,
      )
      .all(userId, userId) as unknown as (ProjectRow & { access: 'edit' | 'read' })[]
  }

  updateProject(id: string, change: { name?: string; description?: string; requirements?: string; icon?: string; color?: string }): void {
    const project = this.project(id)
    if (!project) return
    this.#db
      .prepare('UPDATE projects SET name = ?, description = ?, requirements = ?, icon = ?, color = ?, updated_at = ? WHERE id = ?')
      .run(
        change.name ?? project.name,
        change.description ?? project.description,
        change.requirements ?? project.requirements,
        change.icon ?? project.icon,
        change.color ?? project.color,
        Date.now(),
        id,
      )
  }

  deleteProject(id: string): void {
    this.#db.prepare('DELETE FROM projects WHERE id = ?').run(id)
  }

  projectMember(projectId: string, userId: string): ProjectMemberRow | undefined {
    return this.#db
      .prepare('SELECT * FROM project_members WHERE project_id = ? AND user_id = ?')
      .get(projectId, userId) as ProjectMemberRow | undefined
  }

  projectMembers(projectId: string): ProjectMemberView[] {
    return this.#db
      .prepare(
        `SELECT m.*, u.username AS username, u.display_name AS display_name FROM project_members m
         JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.created_at`,
      )
      .all(projectId) as unknown as ProjectMemberView[]
  }

  addProjectMember(projectId: string, userId: string, access: 'edit' | 'read'): void {
    this.#db
      .prepare('INSERT INTO project_members (project_id, user_id, access, created_at) VALUES (?, ?, ?, ?)')
      .run(projectId, userId, access, Date.now())
  }

  setProjectMemberAccess(projectId: string, userId: string, access: 'edit' | 'read'): void {
    this.#db.prepare('UPDATE project_members SET access = ? WHERE project_id = ? AND user_id = ?').run(access, projectId, userId)
  }

  removeProjectMember(projectId: string, userId: string): void {
    this.#db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(projectId, userId)
  }

  /** `owner` also edits; `read` cannot change project content. */
  projectRole(projectId: string, userId: string): 'owner' | 'edit' | 'read' | null {
    const project = this.project(projectId)
    if (!project) return null
    if (project.owner_id === userId) return 'owner'
    return this.projectMember(projectId, userId)?.access ?? null
  }

  /** Live task count of each project, one statement. */
  projectTaskCounts(projectIds: string[]): Map<string, number> {
    const out = new Map<string, number>()
    if (projectIds.length === 0) return out
    const marks = projectIds.map(() => '?').join(', ')
    const rows = this.#db
      .prepare(`SELECT project_id, COUNT(*) AS n FROM tasks WHERE project_id IN (${marks}) AND deleted_at IS NULL GROUP BY project_id`)
      .all(...projectIds) as unknown as { project_id: string; n: number }[]
    for (const row of rows) out.set(row.project_id, row.n)
    return out
  }

  tasksByProject(projectId: string, options: { status?: TaskStatus; limit: number }): TaskRow[] {
    const args: (string | number)[] = [projectId]
    let sql = 'SELECT * FROM tasks WHERE project_id = ? AND deleted_at IS NULL'
    if (options.status) {
      sql += ' AND status = ?'
      args.push(options.status)
    }
    sql += ' ORDER BY created_at DESC LIMIT ?'
    args.push(options.limit)
    return this.#db.prepare(sql).all(...args) as unknown as TaskRow[]
  }

  // context data --------------------------------------------------------

  dataVersion(userId: string): number {
    const row = this.#db.prepare('SELECT version FROM user_data_versions WHERE user_id = ?').get(userId) as { version: number } | undefined
    return row?.version ?? 0
  }

  bumpDataVersion(userId: string): number {
    this.#db
      .prepare("INSERT INTO user_data_versions (user_id, version, updated_at) VALUES (?, 1, ?) ON CONFLICT(user_id) DO UPDATE SET version = version + 1, updated_at = excluded.updated_at")
      .run(userId, Date.now())
    return this.dataVersion(userId)
  }

  activeSummary(taskId: string): { id: string; text: string; covered_from: number; covered_to: number; data_version: number } | undefined {
    return this.#db.prepare('SELECT id, text, covered_from, covered_to, data_version FROM conversation_summaries WHERE task_id = ? AND invalid = 0 ORDER BY created_at DESC LIMIT 1').get(taskId) as never
  }

  saveSummary(input: { id: string; taskId: string; userId: string; text: string; from: number; to: number; dataVersion: number }): void {
    this.#db.exec('BEGIN')
    try {
      this.#db.prepare('UPDATE conversation_summaries SET invalid = 1 WHERE task_id = ?').run(input.taskId)
      this.#db
        .prepare('INSERT INTO conversation_summaries (id, task_id, user_id, text, covered_from, covered_to, data_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.id, input.taskId, input.userId, input.text, input.from, input.to, input.dataVersion, Date.now())
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  invalidateUserSummaries(userId: string): void {
    this.#db.prepare('UPDATE conversation_summaries SET invalid = 1 WHERE user_id = ?').run(userId)
    this.bumpDataVersion(userId)
  }

  addUsage(input: { id: string; userId: string; scope: string; purpose: string; source: 'platform' | 'own'; inputTokens: number; cachedInputTokens: number; outputTokens: number; estimated?: boolean; taskId?: string }): void {
    this.#db
      .prepare('INSERT INTO model_usage (id, user_id, scope, purpose, source, input_tokens, cached_input_tokens, output_tokens, estimated, task_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.userId, input.scope, input.purpose, input.source, input.inputTokens, input.cachedInputTokens, input.outputTokens, input.estimated ? 1 : 0, input.taskId ?? null, Date.now())
  }

  usageSum(userId: string, scope: string, since: number, until: number, purpose?: string): { input: number; cachedInput: number; output: number } {
    const row = this.#db
      .prepare(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(output_tokens),0) AS output
        FROM model_usage WHERE user_id = ? AND scope = ? AND created_at >= ? AND created_at < ?${purpose ? ' AND purpose = ?' : ''}`)
      .get(userId, scope, since, until, ...(purpose ? [purpose] : [])) as { input: number; cached: number; output: number }
    return { input: row.input, cachedInput: row.cached, output: row.output }
  }

  usageHasEstimated(userId: string, scope: string | null, since: number, until: number): boolean {
    const row = scope === null
      ? this.#db.prepare('SELECT 1 AS n FROM model_usage WHERE user_id = ? AND estimated = 1 AND created_at >= ? AND created_at < ? LIMIT 1').get(userId, since, until)
      : this.#db.prepare('SELECT 1 AS n FROM model_usage WHERE user_id = ? AND estimated = 1 AND (scope = ? OR scope LIKE ?) AND created_at >= ? AND created_at < ? LIMIT 1').get(userId, scope, `${scope}:%`, since, until)
    return row !== undefined
  }

  usageSumKind(userId: string, kind: 'friend' | 'group', since: number, until: number): { input: number; cachedInput: number; output: number } {
    const row = this.#db
      .prepare(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(output_tokens),0) AS output
        FROM model_usage WHERE user_id = ? AND scope LIKE ? AND created_at >= ? AND created_at < ?`)
      .get(userId, `${kind}:%`, since, until) as { input: number; cached: number; output: number }
    return { input: row.input, cachedInput: row.cached, output: row.output }
  }

  imageDescription(messageId: string, path: string): string | undefined {
    return (this.#db.prepare('SELECT description FROM message_image_descriptions WHERE message_id = ? AND path = ?').get(messageId, path) as { description: string } | undefined)?.description
  }

  setImageDescription(messageId: string, path: string, description: string): void {
    this.#db
      .prepare('INSERT INTO message_image_descriptions (message_id, path, description, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(message_id, path) DO UPDATE SET description = excluded.description')
      .run(messageId, path, description, Date.now())
  }

  modelLimits(userId: string, providerId: string, model: string): { context_window: number; max_output: number } | undefined {
    return this.#db.prepare('SELECT context_window, max_output FROM model_limits WHERE user_id = ? AND provider_id = ? AND model = ?').get(userId, providerId, model) as never
  }

  // agent ---------------------------------------------------------------

  agent(userId: string): AgentRow | undefined {
    return this.#db.prepare('SELECT * FROM agents WHERE user_id = ?').get(userId) as AgentRow | undefined
  }

  /** The one Agent every user has, created on first touch. */
  ensureAgent(userId: string): AgentRow {
    const existing = this.agent(userId)
    if (existing) return existing
    const pet = this.#db
      .prepare("SELECT id, name FROM pets WHERE owner_id = ? AND status = 'active' ORDER BY created_at, rowid LIMIT 1")
      .get(userId) as { id: string; name: string } | undefined
    const now = Date.now()
    this.#db
      .prepare('INSERT INTO agents (user_id, name, persona, active_pet_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, pet?.name ?? '噜噜', '', pet?.id ?? null, now, now)
    return this.agent(userId)!
  }

  updateAgent(userId: string, patch: { name?: string; persona?: string; activePetId?: string | null }): AgentRow {
    const current = this.ensureAgent(userId)
    this.#db
      .prepare('UPDATE agents SET name = ?, persona = ?, active_pet_id = ?, updated_at = ? WHERE user_id = ?')
      .run(patch.name ?? current.name, patch.persona ?? current.persona, patch.activePetId === undefined ? current.active_pet_id : patch.activePetId, Date.now(), userId)
    return this.agent(userId)!
  }

  usageRules(userId: string): UsageRulesRow | undefined {
    return this.#db.prepare('SELECT * FROM usage_rules WHERE user_id = ?').get(userId) as UsageRulesRow | undefined
  }

  saveUsageRules(userId: string, text: string): void {
    this.#db
      .prepare('INSERT INTO usage_rules (user_id, text, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET text = excluded.text, updated_at = excluded.updated_at')
      .run(userId, text, Date.now())
  }

  claimBatchReport(batchId: string, parentId: string): boolean {
    const result = this.#db.prepare('INSERT OR IGNORE INTO task_batch_reports (batch_id, parent_id, created_at) VALUES (?, ?, ?)').run(batchId, parentId, Date.now())
    return result.changes > 0
  }

  markUsageAlert(userId: string, key: string, period: string, windowStart: number): boolean {
    const result = this.#db
      .prepare('INSERT OR IGNORE INTO usage_alerts (user_id, key, period, window_start, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, key, period, windowStart, Date.now())
    return result.changes > 0
  }

  usageChanges(userId: string, limit = 100): UsageChangeRow[] {
    return this.#db.prepare('SELECT * FROM usage_changes WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, limit) as unknown as UsageChangeRow[]
  }

  addUsageChange(input: { id: string; userId: string; before: string; after: string; userAgent: string }): void {
    this.#db
      .prepare('INSERT INTO usage_changes (id, user_id, before_text, after_text, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(input.id, input.userId, input.before, input.after, input.userAgent, Date.now())
  }

  addUsageGrant(input: { id: string; userId: string; scope: string; period: string; points: number; expiresAt: number }): void {
    this.#db
      .prepare('INSERT INTO usage_grants (id, user_id, scope, period, points, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.userId, input.scope, input.period, input.points, input.expiresAt, Date.now())
  }

  usageGrants(userId: string, now = Date.now()): UsageGrantRow[] {
    return this.#db.prepare('SELECT * FROM usage_grants WHERE user_id = ? AND expires_at > ? ORDER BY expires_at').all(userId, now) as unknown as UsageGrantRow[]
  }

  /** Every scope, for the account-wide limit. */
  usageSumAll(userId: string, since: number, until: number): { input: number; cachedInput: number; output: number } {
    const row = this.#db
      .prepare(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(output_tokens),0) AS output
        FROM model_usage WHERE user_id = ? AND created_at >= ? AND created_at < ?`)
      .get(userId, since, until) as { input: number; cached: number; output: number }
    return { input: row.input, cachedInput: row.cached, output: row.output }
  }

  /** Token sums across every row whose scope matches a LIKE pattern. */
  usageSumLike(scope: string): { input: number; cachedInput: number; output: number } {
    const row = this.#db
      .prepare(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(output_tokens),0) AS output
        FROM model_usage WHERE scope LIKE ?`)
      .get(scope) as { input: number; cached: number; output: number }
    return { input: row.input, cachedInput: row.cached, output: row.output }
  }

  mainTask(userId: string): TaskRow | undefined {
    return this.#db.prepare("SELECT * FROM tasks WHERE user_id = ? AND kind = 'main' AND deleted_at IS NULL").get(userId) as TaskRow | undefined
  }

  ensureMainTask(userId: string): TaskRow {
    const existing = this.mainTask(userId)
    if (existing) return existing
    const id = crypto.randomUUID()
    const now = Date.now()
    this.#db
      .prepare("INSERT INTO tasks (id, user_id, kind, title, prompt, status, created_at, updated_at) VALUES (?, ?, 'main', '', '', 'done', ?, ?)")
      .run(id, userId, now, now)
    return this.task(id)!
  }

  /** Side chats updated since `since`, newest first, for the main chat's directory. */
  recentSideChats(userId: string, since: number, limit: number): TaskRow[] {
    return this.#db
      .prepare("SELECT * FROM tasks WHERE user_id = ? AND kind = 'side' AND deleted_at IS NULL AND updated_at >= ? ORDER BY updated_at DESC, rowid DESC LIMIT ?")
      .all(userId, since, limit) as unknown as TaskRow[]
  }

  sideTasks(userId: string): TaskRow[] {
    return this.#db.prepare("SELECT * FROM tasks WHERE user_id = ? AND kind = 'side' AND deleted_at IS NULL ORDER BY updated_at DESC").all(userId) as unknown as TaskRow[]
  }

  taskCards(userId: string): TaskRow[] {
    return this.#db.prepare("SELECT * FROM tasks WHERE user_id = ? AND kind = 'task' AND deleted_at IS NULL ORDER BY updated_at DESC").all(userId) as unknown as TaskRow[]
  }

  /** Every sidebar row of one user in one statement. */
  chatRows(userId: string, kind: 'side' | 'task', limit: number): ChatRow[] {
    return this.#db
      .prepare(`SELECT t.id, t.kind, t.title, t.status, t.updated_at,
          (SELECT read_at FROM task_reads WHERE user_id = t.user_id AND task_id = t.id) AS read_at,
          (SELECT MAX(created_at) FROM messages WHERE task_id = t.id) AS last_at
        FROM tasks t WHERE t.user_id = ? AND t.kind = ? AND t.deleted_at IS NULL
        ORDER BY t.updated_at DESC LIMIT ?`)
      .all(userId, kind, limit) as unknown as ChatRow[]
  }

  chatCount(userId: string, kind: 'side' | 'task'): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE user_id = ? AND kind = ? AND deleted_at IS NULL').get(userId, kind) as { n: number }
    return row.n
  }

  allChatRows(userId: string, kind: 'side' | 'task', page: { limit?: number; offset?: number } = {}): ChatRow[] {
    return this.#db
      .prepare(`SELECT t.id, t.kind, t.title, t.status, t.updated_at,
          (SELECT read_at FROM task_reads WHERE user_id = t.user_id AND task_id = t.id) AS read_at,
          (SELECT MAX(created_at) FROM messages WHERE task_id = t.id) AS last_at
        FROM tasks t WHERE t.user_id = ? AND t.kind = ? AND t.deleted_at IS NULL
        ORDER BY t.updated_at DESC LIMIT ? OFFSET ?`)
      .all(userId, kind, page.limit ?? -1, page.offset ?? 0) as unknown as ChatRow[]
  }

  chatRow(taskId: string): ChatRow | undefined {
    return this.#db
      .prepare(`SELECT t.id, t.kind, t.title, t.status, t.updated_at,
          (SELECT read_at FROM task_reads WHERE user_id = t.user_id AND task_id = t.id) AS read_at,
          (SELECT MAX(created_at) FROM messages WHERE task_id = t.id) AS last_at
        FROM tasks t WHERE t.id = ?`)
      .get(taskId) as unknown as ChatRow | undefined
  }

  // rounds --------------------------------------------------------------

  createRound(id: string, taskId: string, agentUserId?: string): RoundRow {
    const now = Date.now()
    this.#db.prepare("INSERT INTO rounds (id, task_id, status, started_at, agent_user_id) VALUES (?, ?, 'running', ?, ?)").run(id, taskId, now, agentUserId ?? null)
    return this.#db.prepare('SELECT * FROM rounds WHERE id = ?').get(id) as unknown as RoundRow
  }

  /** A round that only records a server notice and links back to another chat. */
  createNoticeRound(id: string, mainTaskId: string, refTaskId: string): RoundRow {
    this.#db.prepare("INSERT INTO rounds (id, task_id, status, started_at, ref_task_id) VALUES (?, ?, 'running', ?, ?)").run(id, mainTaskId, Date.now(), refTaskId)
    return this.#db.prepare('SELECT * FROM rounds WHERE id = ?').get(id) as unknown as RoundRow
  }

  /** True exactly once: the first caller may post this round to the main chat. */
  claimRoundToMain(roundId: string): boolean {
    return this.#db.prepare('UPDATE rounds SET sent_to_main = 1 WHERE id = ? AND sent_to_main = 0').run(roundId).changes > 0
  }

  finishRound(id: string, status: 'done' | 'failed' | 'cancelled', summary?: { tools: number; durationMs: number; ok: boolean; error?: string }): void {
    this.#db.prepare('UPDATE rounds SET status = ?, summary = ?, finished_at = ? WHERE id = ?').run(status, summary ? JSON.stringify(summary) : null, Date.now(), id)
  }

  round(id: string): RoundRow | undefined {
    return this.#db.prepare('SELECT * FROM rounds WHERE id = ?').get(id) as RoundRow | undefined
  }

  latestRunningRound(taskId: string): RoundRow | undefined {
    return this.#db.prepare("SELECT * FROM rounds WHERE task_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1").get(taskId) as RoundRow | undefined
  }

  /** Oldest round still running: where a fresh client must start replaying. */
  earliestRunningRound(taskId: string): RoundRow | undefined {
    return this.#db.prepare("SELECT * FROM rounds WHERE task_id = ? AND status = 'running' ORDER BY started_at ASC LIMIT 1").get(taskId) as RoundRow | undefined
  }

  /** Newest running round this user's Agent answers, even on someone else's task. */
  latestAgentRound(userId: string): (RoundRow & { task_id: string }) | undefined {
    return this.#db
      .prepare("SELECT * FROM rounds WHERE agent_user_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1")
      .get(userId) as unknown as (RoundRow & { task_id: string }) | undefined
  }

  /** One task's rounds, newest first. */
  rounds(taskId: string): RoundRow[] {
    return this.#db.prepare('SELECT * FROM rounds WHERE task_id = ? ORDER BY started_at DESC').all(taskId) as unknown as RoundRow[]
  }

  /** One page of a task's rounds, newest first; the LIMIT stays in SQL. */
  roundsPage(taskId: string, limit: number, before?: number): RoundRow[] {
    return before === undefined
      ? this.#db.prepare('SELECT * FROM rounds WHERE task_id = ? ORDER BY started_at DESC LIMIT ?').all(taskId, limit) as unknown as RoundRow[]
      : this.#db.prepare('SELECT * FROM rounds WHERE task_id = ? AND started_at < ? ORDER BY started_at DESC LIMIT ?').all(taskId, before, limit) as unknown as RoundRow[]
  }

  addBubble(input: { id: string; roundId: string; taskId: string; type: BubbleRow['type']; text?: string; deliverableId?: string; pageId?: string; filePath?: string; questionId?: string }): BubbleRow {
    const now = Date.now()
    this.#db
      .prepare('INSERT INTO bubbles (id, round_id, task_id, type, text, deliverable_id, page_id, file_path, question_id, created_at, indexed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.roundId, input.taskId, input.type, input.text ?? null, input.deliverableId ?? null, input.pageId ?? null, input.filePath ?? null, input.questionId ?? null, now, input.type === 'text' ? 0 : 1)
    return this.#db.prepare('SELECT * FROM bubbles WHERE id = ?').get(input.id) as unknown as BubbleRow
  }

  updateBubble(id: string, text: string): void {
    this.#db.prepare('UPDATE bubbles SET text = ? WHERE id = ?').run(text, id)
  }

  /** Writes the search doc once, after the streamed text is complete. */
  indexBubble(id: string): void {
    this.#db.prepare('UPDATE bubbles SET text = text, indexed = 1 WHERE id = ?').run(id)
  }

  bubbles(roundId: string): BubbleRow[] {
    return this.#db.prepare('SELECT * FROM bubbles WHERE round_id = ? ORDER BY created_at, rowid').all(roundId) as unknown as BubbleRow[]
  }

  bubblesFor(roundIds: string[]): BubbleRow[] {
    if (roundIds.length === 0) return []
    const marks = roundIds.map(() => '?').join(', ')
    return this.#db.prepare(`SELECT * FROM bubbles WHERE round_id IN (${marks}) ORDER BY created_at, rowid`).all(...roundIds) as unknown as BubbleRow[]
  }

  // agent state ---------------------------------------------------------

  displayRules(kind: 'event' | 'time' | 'idle_for', key: string): { clip: string; priority: number }[] {
    return this.#db
      .prepare('SELECT clip, priority FROM display_rules WHERE enabled = 1 AND trigger_kind = ? AND trigger_key = ? ORDER BY priority DESC')
      .all(kind, key) as unknown as { clip: string; priority: number }[]
  }

  // tasks ---------------------------------------------------------------

  createTask(input: { id: string; userId: string; projectId?: string | null; kind?: TaskRow['kind']; parentId?: string | null; depth?: number; batchId?: string | null; agentCheck?: boolean; cobuildClaimId?: string | null; toolset?: string | null; cobuildRole?: string | null; modelSnapshot?: string | null; title: string; prompt: string; status: TaskStatus }): void {
    const now = Date.now()
    this.#db
      .prepare('INSERT INTO tasks (id, user_id, project_id, kind, parent_id, depth, batch_id, agent_check, cobuild_claim_id, toolset, cobuild_role, model_snapshot, title, prompt, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.userId, input.projectId ?? null, input.kind ?? 'side', input.parentId ?? null, input.depth ?? 0, input.batchId ?? null, input.agentCheck ? 1 : 0, input.cobuildClaimId ?? null, input.toolset ?? null, input.cobuildRole ?? null, input.modelSnapshot ?? null, input.title, input.prompt, input.status, now, now)
  }

  /** Task cards of one round. */
  batchCards(parentId: string, batchId: string): TaskRow[] {
    return this.#db.prepare('SELECT * FROM tasks WHERE parent_id = ? AND batch_id = ? AND deleted_at IS NULL').all(parentId, batchId) as unknown as TaskRow[]
  }

  /** Cards that still occupy one of the account's running slots. */
  activeCardCount(userId: string): number {
    const row = this.#db
      .prepare("SELECT COUNT(*) AS n FROM tasks WHERE user_id = ? AND kind = 'task' AND status IN ('running', 'waiting_user') AND deleted_at IS NULL")
      .get(userId) as { n: number }
    return row.n
  }

  task(id: string): TaskRow | undefined {
    if (!this.open) return undefined
    return this.#db.prepare('SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL').get(id) as TaskRow | undefined
  }

  /**
   * Card list. Everything the row shows comes back from one statement; the
   * project half is a UNION instead of an OR so both branches stay indexed.
   */
  tasksByUser(userId: string, options: { status?: TaskStatus; limit: number; before?: number; q?: string }): TaskListRow[] {
    const extra = `(SELECT COUNT(*) FROM messages WHERE task_id = t.id) AS message_count,
      (SELECT COUNT(*) FROM deliverables WHERE task_id = t.id) AS deliverable_count,
      (SELECT username FROM users WHERE id = t.user_id) AS owner_username,
      (SELECT name FROM projects WHERE id = t.project_id) AS project_name,
      (SELECT read_at FROM task_reads WHERE user_id = ? AND task_id = t.id) AS read_at,
      (SELECT MAX(created_at) FROM messages WHERE task_id = t.id AND role = 'assistant') AS last_assistant_at`
    const filter = (alias: string): { sql: string; args: (string | number)[] } => {
      let sql = ''
      const args: (string | number)[] = []
      if (options.status) {
        sql += ` AND ${alias}.status = ?`
        args.push(options.status)
      }
      if (options.before !== undefined) {
        sql += ` AND ${alias}.created_at < ?`
        args.push(options.before)
      }
      if (options.q) {
        sql += ` AND (${this.taskSearchClause()})`
        args.push(...this.taskSearchArgs(options.q))
      }
      return { sql, args }
    }
    const ownFilter = filter('t')
    const own = `SELECT t.*, ${extra} FROM tasks t
      WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.kind NOT IN ('main', 'friend', 'group')${ownFilter.sql}`
    const ownArgs = [userId, userId, ...ownFilter.args]
    const sharedFilter = filter('t')
    const shared = `SELECT t.*, ${extra} FROM tasks t
      JOIN project_members m ON m.project_id = t.project_id AND m.user_id = ?
      WHERE t.deleted_at IS NULL AND t.kind NOT IN ('main', 'friend', 'group')${sharedFilter.sql}`
    const sharedArgs = [userId, userId, ...sharedFilter.args]
    // Each branch keeps its own LIMIT; the outer sort only merges two pages.
    const sql = `SELECT * FROM (
      SELECT * FROM (${own} ORDER BY t.pinned DESC, t.created_at DESC LIMIT ?)
      UNION
      SELECT * FROM (${shared} ORDER BY t.pinned DESC, t.created_at DESC LIMIT ?)
    ) ORDER BY pinned DESC, created_at DESC LIMIT ?`
    return this.#db.prepare(sql).all(...ownArgs, options.limit, ...sharedArgs, options.limit, options.limit) as unknown as TaskListRow[]
  }


  allTasks(options: { status?: TaskStatus; limit: number; viewerId: string; userId?: string; q?: string }): TaskListRow[] {
    // The shared search clause is written against alias `t`; keep it here too.
    const args: (string | number)[] = [options.viewerId]
    const extra = `(SELECT COUNT(*) FROM messages WHERE task_id = t.id) AS message_count,
      (SELECT COUNT(*) FROM deliverables WHERE task_id = t.id) AS deliverable_count,
      (SELECT username FROM users WHERE id = t.user_id) AS owner_username,
      (SELECT name FROM projects WHERE id = t.project_id) AS project_name,
      (SELECT read_at FROM task_reads WHERE user_id = ? AND task_id = t.id) AS read_at,
      (SELECT MAX(created_at) FROM messages WHERE task_id = t.id AND role = 'assistant') AS last_assistant_at`
    let sql = `SELECT t.*, ${extra} FROM tasks t WHERE t.deleted_at IS NULL`
    if (options.status) {
      sql += ' AND t.status = ?'
      args.push(options.status)
    }
    if (options.userId) {
      sql += ' AND t.user_id = ?'
      args.push(options.userId)
    }
    if (options.q) {
      sql += ` AND (${this.taskSearchClause()})`
      args.push(...this.taskSearchArgs(options.q))
    }
    sql += ' ORDER BY t.pinned DESC, t.created_at DESC LIMIT ?'
    args.push(options.limit)
    return this.#db.prepare(sql).all(...args) as unknown as TaskListRow[]
  }

  /** Title, request text, conversation and delivered file names all match a search. */
  private taskSearchClause(): string {
    return `t.title LIKE ? ESCAPE '\\' OR t.prompt LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM messages msg WHERE msg.task_id = t.id AND msg.text LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM deliverables d WHERE d.task_id = t.id AND d.name LIKE ? ESCAPE '\\')`
  }

  private taskSearchArgs(q: string): string[] {
    const pattern = `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
    return [pattern, pattern, pattern, pattern]
  }

  /** One user's live tasks with their conversation and deliverables, oldest first. */
  exportTasks(userId: string): (TaskRow & { messages: MessageRow[]; deliverables: DeliverableRow[] })[] {
    const rows = this.#db.prepare('SELECT * FROM tasks WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at').all(userId) as unknown as TaskRow[]
    return rows.map((row) => ({ ...row, messages: this.messages(row.id), deliverables: this.deliverables(row.id) }))
  }

  queuedTasks(): TaskRow[] {
    return this.#db.prepare("SELECT * FROM tasks WHERE status = 'queued' AND deleted_at IS NULL ORDER BY created_at").all() as unknown as TaskRow[]
  }

  setTaskModelSource(id: string, source: 'platform' | 'own'): void {
    this.#db.prepare('UPDATE tasks SET model_source = ? WHERE id = ?').run(source, id)
  }

  setTaskStatus(
    id: string,
    status: TaskStatus,
    extra: { queuePosition?: number | null; errorCategory?: string; errorMessage?: string; interruptedBy?: string | null } = {},
  ): void {
    const now = Date.now()
    this.#db
      .prepare('UPDATE tasks SET status = ?, queue_position = ?, error_category = ?, error_message = ?, interrupted_by = ?, updated_at = ?, finished_at = ? WHERE id = ?')
      .run(
        status,
        extra.queuePosition === undefined ? null : extra.queuePosition,
        extra.errorCategory ?? null,
        extra.errorMessage ?? null,
        extra.interruptedBy ?? null,
        now,
        ['done', 'failed', 'cancelled'].includes(status) ? now : null,
        id,
    )
    this.onTaskStatus?.(id, status)
  }

  /** Waiting tasks whose question sat unanswered past `cutoff` become paused. */
  pauseStaleWaiting(cutoff: number): TaskRow[] {
    const rows = this.#db
      .prepare("SELECT * FROM tasks WHERE status = 'waiting_user' AND updated_at < ? AND deleted_at IS NULL")
      .all(cutoff) as unknown as TaskRow[]
    for (const row of rows) {
      this.#db
        .prepare("UPDATE tasks SET status = 'interrupted', error_category = 'paused', error_message = ?, updated_at = ? WHERE id = ?")
        .run('超过 24 小时没回答，任务已暂停；可继续', Date.now(), row.id)
      row.status = 'interrupted'
    }
    return rows
  }

  setQueuePosition(id: string, position: number | null): void {
    this.#db.prepare('UPDATE tasks SET queue_position = ?, updated_at = ? WHERE id = ?').run(position, Date.now(), id)
    this.onTaskStatus?.(id, 'queued')
  }

  title(id: string, title: string): void {
    this.#db.prepare('UPDATE tasks SET title = ?, updated_at = ? WHERE id = ?').run(title, Date.now(), id)
  }

  setTaskFlag(id: string, field: 'pinned' | 'archived', value: boolean): void {
    this.#db.prepare(`UPDATE tasks SET ${field} = ?, updated_at = ? WHERE id = ?`).run(value ? 1 : 0, Date.now(), id)
  }

  markTaskRead(userId: string, taskId: string): void {
    this.#db
      .prepare('INSERT INTO task_reads (user_id, task_id, read_at) VALUES (?, ?, ?) ON CONFLICT(user_id, task_id) DO UPDATE SET read_at = excluded.read_at')
      .run(userId, taskId, Date.now())
  }

  taskReadAt(userId: string, taskId: string): number {
    const row = this.#db.prepare('SELECT read_at FROM task_reads WHERE user_id = ? AND task_id = ?').get(userId, taskId) as { read_at: number } | undefined
    return row?.read_at ?? 0
  }

  createResetToken(token: string, userId: string, expiresAt: number): void {
    this.#db.prepare('INSERT INTO reset_tokens (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(token, userId, Date.now(), expiresAt)
  }
  resetToken(token: string): { user_id: string } | undefined {
    return this.#db
      .prepare('SELECT user_id FROM reset_tokens WHERE token = ? AND used_at IS NULL AND expires_at > ?')
      .get(token, Date.now()) as { user_id: string } | undefined
  }
  useResetToken(token: string): void {
    this.#db.prepare('UPDATE reset_tokens SET used_at = ? WHERE token = ?').run(Date.now(), token)
  }
  clearResetTokens(userId?: string): void {
    if (userId === undefined) this.#db.prepare('DELETE FROM reset_tokens WHERE used_at IS NULL').run()
    else this.#db.prepare('DELETE FROM reset_tokens WHERE user_id = ? AND used_at IS NULL').run(userId)
  }


  pauseSchedulesFor(userId: string): number {
    const result = this.#db.prepare("UPDATE schedules SET status = 'paused', next_run_at = NULL, paused_by_admin = 1 WHERE user_id = ? AND status = 'active'").run(userId)
    return Number(result.changes)
  }

  /** Admin-paused schedules only; the caller reinstates them and recomputes next run. */
  resumeSchedulesFor(userId: string): ScheduleRow[] {
    const rows = this.#db
      .prepare("SELECT * FROM schedules WHERE user_id = ? AND paused_by_admin = 1 AND status = 'paused'")
      .all(userId) as unknown as ScheduleRow[]
    this.#db.prepare('UPDATE schedules SET paused_by_admin = 0 WHERE user_id = ?').run(userId)
    return rows
  }

  lastAssistantMessageAt(taskId: string): number {
    const row = this.#db.prepare("SELECT MAX(created_at) AS at FROM messages WHERE task_id = ? AND role = 'assistant'").get(taskId) as { at: number | null }
    return row.at ?? 0
  }

  lastMessageAt(taskId: string): number {
    const row = this.#db.prepare('SELECT MAX(created_at) AS at FROM messages WHERE task_id = ?').get(taskId) as { at: number | null }
    return row.at ?? 0
  }


  /** Removes the task and everything owned by it; schedules keep their prompt. */
  hardDeleteTask(id: string): void {
    const owner = this.task(id)?.user_id
    this.#db.exec('BEGIN')
    try {
      this.#db.prepare('UPDATE schedule_runs SET task_id = NULL WHERE task_id = ?').run(id)
      this.#db.prepare('UPDATE schedules SET source_task_id = NULL WHERE source_task_id = ?').run(id)
      this.#db.prepare('UPDATE memories SET source_task_id = NULL WHERE source_task_id = ?').run(id)
      this.#db.prepare('DELETE FROM notifications WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM shares WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM deliverables WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM steps WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM messages WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM history_docs WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
      if (owner) this.bumpDataVersion(owner)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /** Running tasks left behind by a crash become interrupted resumables. */
  restartInterrupted(): TaskRow[] {
    const rows = this.#db.prepare("SELECT * FROM tasks WHERE status = 'running' AND deleted_at IS NULL").all() as unknown as TaskRow[]
    this.#db
      .prepare("UPDATE tasks SET status = 'interrupted', interrupted_by = 'shutdown', error_category = 'upstream_timeout', error_message = '服务器重启，任务被中断', updated_at = ?, queue_position = NULL WHERE status = 'running' AND deleted_at IS NULL")
      .run(Date.now())
    for (const row of rows) {
      row.status = 'interrupted'
      row.interrupted_by = 'shutdown'
    }
    return rows
  }

  /** Interrupted by a restart and never auto-resumed yet. */
  autoResumeCandidates(): TaskRow[] {
    return this.#db
      .prepare("SELECT * FROM tasks WHERE status = 'interrupted' AND interrupted_by = 'shutdown' AND auto_resumed = 0 AND deleted_at IS NULL")
      .all() as unknown as TaskRow[]
  }

  markAutoResumed(id: string): void {
    this.#db.prepare('UPDATE tasks SET auto_resumed = 1, updated_at = ? WHERE id = ?').run(Date.now(), id)
  }

  scheduleRunForTask(taskId: string): ScheduleRunRow | undefined {
    return this.#db
      .prepare('SELECT * FROM schedule_runs WHERE task_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(taskId) as ScheduleRunRow | undefined
  }

  // messages ------------------------------------------------------------

  addMessage(input: {
    id: string
    taskId: string
    role: 'user' | 'assistant'
    text: string
    attachments?: string[]
    roundId?: string
    senderId?: string
    clientId?: string
    seq: number
  }): MessageRow {
    const row: MessageRow = {
      id: input.id,
      task_id: input.taskId,
      role: input.role,
      text: input.text,
      attachments: JSON.stringify(input.attachments ?? []),
      round_id: input.roundId ?? null,
      sender_id: input.senderId ?? null,
      client_id: input.clientId ?? null,
      created_at: Date.now(),
      seq: input.seq,
    }
    this.#db
      .prepare('INSERT INTO messages (id, task_id, role, text, attachments, round_id, created_at, seq, sender_id, client_id, indexed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.task_id, row.role, row.text, row.attachments, row.round_id, row.created_at, row.seq, row.sender_id, row.client_id, input.text === '' ? 0 : 1)
    return row
  }

  messages(taskId: string): MessageRow[] {
    return this.#db.prepare('SELECT * FROM messages WHERE task_id = ? ORDER BY seq').all(taskId) as unknown as MessageRow[]
  }

  /** Newest page of a task's messages, oldest first inside the page. */
  messagesPage(taskId: string, limit: number, before?: number): MessageRow[] {
    const rows = before === undefined
      ? this.#db.prepare('SELECT * FROM messages WHERE task_id = ? ORDER BY seq DESC LIMIT ?').all(taskId, limit)
      : this.#db.prepare('SELECT * FROM messages WHERE task_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(taskId, before, limit)
    return (rows as unknown as MessageRow[]).reverse()
  }

  message(id: string): MessageRow | undefined {
    return this.#db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined
  }

  messageByClient(taskId: string, clientId: string): MessageRow | undefined {
    return this.#db.prepare('SELECT * FROM messages WHERE task_id = ? AND client_id = ?').get(taskId, clientId) as MessageRow | undefined
  }

  appendMessageText(id: string, text: string): void {
    this.#db.prepare('UPDATE messages SET text = text || ? WHERE id = ?').run(text, id)
  }

  /** Writes the search doc once, after the streamed text is complete. */
  indexMessage(id: string): void {
    if (!this.open) return
    this.#db.prepare('UPDATE messages SET text = text, indexed = 1 WHERE id = ?').run(id)
  }

  setMessageText(id: string, text: string): void {
    this.#db.prepare('UPDATE messages SET text = ? WHERE id = ?').run(text, id)
  }

  userMessageCount(taskId: string): number {
    const row = this.#db.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'user'").get(taskId) as { n: number }
    return row.n
  }

  nextMessageSeq(taskId: string): number {
    const row = this.#db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM messages WHERE task_id = ?').get(taskId) as { n: number }
    return row.n + 1
  }

  // plan steps ----------------------------------------------------------

  replaceSteps(taskId: string, titles: string[]): StepRow[] {
    this.#db.prepare('DELETE FROM steps WHERE task_id = ?').run(taskId)
    const insert = this.#db.prepare('INSERT INTO steps (id, task_id, ord, title, status) VALUES (?, ?, ?, ?, ?)')
    const rows = titles.map((title, index) => {
      const row: StepRow = {
        id: crypto.randomUUID(),
        task_id: taskId,
        ord: index,
        title,
        status: 'pending',
        detail: null,
        started_at: null,
        finished_at: null,
      }
      insert.run(row.id, taskId, index, title, 'pending')
      return row
    })
    return rows
  }

  steps(taskId: string): StepRow[] {
    return this.#db.prepare('SELECT * FROM steps WHERE task_id = ? ORDER BY ord').all(taskId) as unknown as StepRow[]
  }

  updateStep(taskId: string, stepId: string, change: { status: StepStatus; detail?: string }): StepRow | undefined {
    const row = this.#db.prepare('SELECT * FROM steps WHERE task_id = ? AND id = ?').get(taskId, stepId) as StepRow | undefined
    if (!row) return undefined
    const now = Date.now()
    this.#db
      .prepare('UPDATE steps SET status = ?, detail = COALESCE(?, detail), started_at = COALESCE(started_at, ?), finished_at = ? WHERE id = ?')
      .run(
        change.status,
        change.detail ?? null,
        change.status === 'running' ? now : null,
        ['done', 'skipped'].includes(change.status) ? now : null,
        stepId,
      )
    return { ...row, status: change.status, detail: change.detail ?? row.detail }
  }

  // deliverables --------------------------------------------------------

  addDeliverable(input: { id: string; taskId: string; path: string; name: string; size: number; mime: string }): DeliverableRow {
    const row: DeliverableRow = {
      id: input.id,
      task_id: input.taskId,
      path: input.path,
      name: input.name,
      size: input.size,
      mime: input.mime,
      created_at: Date.now(),
    }
    this.#db
      .prepare('INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.task_id, row.path, row.name, row.size, row.mime, row.created_at)
    return row
  }

  deliverables(taskId: string): DeliverableRow[] {
    return this.#db.prepare('SELECT * FROM deliverables WHERE task_id = ? ORDER BY created_at').all(taskId) as unknown as DeliverableRow[]
  }

  deliverablesFor(ids: string[]): DeliverableRow[] {
    if (ids.length === 0) return []
    const marks = ids.map(() => '?').join(', ')
    return this.#db.prepare(`SELECT * FROM deliverables WHERE id IN (${marks})`).all(...ids) as unknown as DeliverableRow[]
  }

  deliverable(id: string): DeliverableRow | undefined {
    return this.#db.prepare('SELECT * FROM deliverables WHERE id = ?').get(id) as DeliverableRow | undefined
  }

  // shares --------------------------------------------------------------

  share(token: string, taskId: string, creatorId: string): void {
    this.#db.prepare('INSERT INTO shares (token, task_id, creator_id, created_at) VALUES (?, ?, ?, ?)').run(token, taskId, creatorId, Date.now())
  }

  shareByTask(taskId: string): string | undefined {
    const row = this.#db.prepare('SELECT token FROM shares WHERE task_id = ? ORDER BY created_at LIMIT 1').get(taskId) as { token: string } | undefined
    return row?.token
  }

  shareByTaskAndCreator(taskId: string, creatorId: string): string | undefined {
    const row = this.#db.prepare('SELECT token FROM shares WHERE task_id = ? AND creator_id = ? ORDER BY created_at LIMIT 1').get(taskId, creatorId) as { token: string } | undefined
    return row?.token
  }

  /** A share only counts while its creator can still write the task. */
  validShareByToken(token: string): { token: string; task_id: string } | undefined {
    return this.#db
      .prepare(
        `SELECT s.token, s.task_id FROM shares s
         JOIN tasks t ON t.id = s.task_id
         LEFT JOIN projects p ON p.id = t.project_id
         LEFT JOIN project_members m ON m.project_id = t.project_id AND m.user_id = s.creator_id
         LEFT JOIN users u ON u.id = s.creator_id
         WHERE s.token = ? AND s.creator_id IS NOT NULL AND (s.creator_id = 'ops' OR u.disabled = 0) AND t.deleted_at IS NULL
           AND (s.creator_id = t.user_id OR s.creator_id = 'ops' OR p.owner_id = s.creator_id OR m.access = 'edit')
         LIMIT 1`,
      )
      .get(token) as { token: string; task_id: string } | undefined
  }

  hasValidShare(taskId: string): boolean {
    return this.#db
      .prepare(
        `SELECT 1 FROM shares s
         JOIN tasks t ON t.id = s.task_id
         LEFT JOIN projects p ON p.id = t.project_id
         LEFT JOIN project_members m ON m.project_id = t.project_id AND m.user_id = s.creator_id
         LEFT JOIN users u ON u.id = s.creator_id
         WHERE s.task_id = ? AND s.creator_id IS NOT NULL AND (s.creator_id = 'ops' OR u.disabled = 0) AND t.deleted_at IS NULL
           AND (s.creator_id = t.user_id OR s.creator_id = 'ops' OR p.owner_id = s.creator_id OR m.access = 'edit')
         LIMIT 1`,
      )
      .get(taskId) !== undefined
  }

  deleteShare(taskId: string): void {
    this.#db.prepare('DELETE FROM shares WHERE task_id = ?').run(taskId)
  }

  deleteShareByCreator(taskId: string, creatorId: string): void {
    this.#db.prepare('DELETE FROM shares WHERE task_id = ? AND creator_id = ?').run(taskId, creatorId)
  }

  /** Membership is gone: drop shares this member created in the project. */
  deleteSharesByProjectCreator(projectId: string, creatorId: string): void {
    this.#db
      .prepare('DELETE FROM shares WHERE creator_id = ? AND task_id IN (SELECT id FROM tasks WHERE project_id = ? AND user_id <> ?)')
      .run(creatorId, projectId, creatorId)
  }


  // schedules -----------------------------------------------------------

  createSchedule(input: {
    id: string
    userId: string
    title: string
    prompt: string
    attachments: string[]
    cron: string
    timezone: string
    nextRunAt: number | null
    sourceTaskId?: string
    projectId?: string
  }): ScheduleRow {
    const now = Date.now()
    this.#db
      .prepare(
        `INSERT INTO schedules (id, user_id, title, prompt, attachments, cron, timezone, status, next_run_at, source_task_id, project_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.userId,
        input.title,
        input.prompt,
        JSON.stringify(input.attachments),
        input.cron,
        input.timezone,
        input.nextRunAt,
        input.sourceTaskId ?? null,
        input.projectId ?? null,
        now,
        now,
      )
    return this.#db.prepare('SELECT * FROM schedules WHERE id = ?').get(input.id) as unknown as ScheduleRow
  }

  schedule(id: string): ScheduleRow | undefined {
    return this.#db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) as unknown as ScheduleRow | undefined
  }

  schedulesByUser(userId: string): ScheduleRow[] {
    return this.#db.prepare('SELECT * FROM schedules WHERE user_id = ? ORDER BY created_at DESC').all(userId) as unknown as ScheduleRow[]
  }

  schedulesBySource(taskId: string): ScheduleRow[] {
    return this.#db.prepare('SELECT * FROM schedules WHERE source_task_id = ?').all(taskId) as unknown as ScheduleRow[]
  }

  activeSchedules(): ScheduleRow[] {
    return this.#db.prepare("SELECT * FROM schedules WHERE status = 'active'").all() as unknown as ScheduleRow[]
  }

  dueSchedules(now: number): ScheduleRow[] {
    return this.#db
      .prepare("SELECT * FROM schedules WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at")
      .all(now) as unknown as ScheduleRow[]
  }

  updateSchedule(id: string, change: {
    title?: string
    prompt?: string
    attachments?: string[]
    cron?: string
    timezone?: string
    status?: 'active' | 'paused'
    nextRunAt?: number | null
    lastRunAt?: number
  }): void {
    const row = this.schedule(id)
    if (!row) return
    this.#db
      .prepare(
        'UPDATE schedules SET title = ?, prompt = ?, attachments = ?, cron = ?, timezone = ?, status = ?, next_run_at = ?, last_run_at = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        change.title ?? row.title,
        change.prompt ?? row.prompt,
        change.attachments === undefined ? row.attachments : JSON.stringify(change.attachments),
        change.cron ?? row.cron,
        change.timezone ?? row.timezone,
        change.status ?? row.status,
        change.nextRunAt === undefined ? row.next_run_at : change.nextRunAt,
        change.lastRunAt ?? row.last_run_at,
        Date.now(),
        id,
      )
  }

  deleteSchedule(id: string): void {
    this.#db.prepare('DELETE FROM schedules WHERE id = ?').run(id)
  }

  activeScheduleCount(userId: string): number {
    const row = this.#db.prepare("SELECT COUNT(*) AS n FROM schedules WHERE user_id = ? AND status = 'active'").get(userId) as { n: number }
    return row.n
  }

  allSchedules(): ScheduleRow[] {
    return this.#db.prepare('SELECT * FROM schedules ORDER BY created_at DESC').all() as unknown as ScheduleRow[]
  }

  addScheduleRun(input: {
    id: string
    scheduleId: string
    scheduledFor: number
    status: 'created' | 'error' | 'skipped'
    trigger: 'schedule' | 'manual'
    taskId?: string
    error?: string
  }): void {
    this.#db
      .prepare('INSERT INTO schedule_runs (id, schedule_id, task_id, scheduled_for, status, error, trigger, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.scheduleId, input.taskId ?? null, input.scheduledFor, input.status, input.error ?? null, input.trigger, Date.now())
  }

  /** Creates only count; skipped slots did not spawn a task. */
  scheduleRunsToday(userId: string, since: number): number {
    const row = this.#db
      .prepare(
        "SELECT COUNT(*) AS n FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id WHERE s.user_id = ? AND r.trigger = 'schedule' AND r.status = 'created' AND r.created_at >= ?",
      )
      .get(userId, since) as { n: number }
    return row.n
  }

  scheduleRuns(scheduleId: string, limit: number): ScheduleRunRow[] {
    return this.#db.prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY created_at DESC LIMIT ?').all(scheduleId, limit) as unknown as ScheduleRunRow[]
  }

  // notifications -------------------------------------------------------

  addNotification(input: { id: string; userId: string; kind: string; title: string; body: string; taskId?: string; scheduleId?: string; dmId?: string; groupId?: string; dedupeKey?: string }): NotificationRow {
    const row: NotificationRow = {
      id: input.id,
      user_id: input.userId,
      kind: input.kind,
      title: input.title,
      body: input.body,
      task_id: input.taskId ?? null,
      schedule_id: input.scheduleId ?? null,
      dm_id: input.dmId ?? null,
      group_id: input.groupId ?? null,
      dedupe_key: input.dedupeKey ?? null,
      read_at: null,
      created_at: Date.now(),
    }
    // Replace by dedupe key so a repeating event stays one bell row.
    if (row.dedupe_key) this.#db.prepare('DELETE FROM notifications WHERE user_id = ? AND dedupe_key = ?').run(row.user_id, row.dedupe_key)
    this.#db
      .prepare('INSERT INTO notifications (id, user_id, kind, title, body, task_id, schedule_id, dm_id, group_id, dedupe_key, read_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.kind, row.title, row.body, row.task_id, row.schedule_id, row.dm_id, row.group_id, row.dedupe_key, row.read_at, row.created_at)
    this.onNotification?.(row)
    return row
  }

  notifications(userId: string, limit: number): NotificationRow[] {
    return this.#db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(userId, limit) as unknown as NotificationRow[]
  }

  unreadNotifications(userId: string): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(userId) as { n: number }
    return row.n
  }

  markNotificationsRead(userId: string, ids?: string[]): void {
    if (ids && ids.length > 0) {
      const stmt = this.#db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?')
      const now = Date.now()
      for (const id of ids) stmt.run(now, id, userId)
      this.onNotificationsRead?.(userId)
      return
    }
    this.#db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(Date.now(), userId)
    this.onNotificationsRead?.(userId)
  }

  // push subscriptions --------------------------------------------------

  addPushSubscription(input: { id: string; userId: string; endpoint: string; p256dh: string; auth: string }): void {
    this.#db
      .prepare(
        `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`,
      )
      .run(input.id, input.userId, input.endpoint, input.p256dh, input.auth, Date.now())
  }

  pushSubscriptions(userId: string): { endpoint: string; p256dh: string; auth: string }[] {
    return this.#db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').all(userId) as unknown as {
      endpoint: string
      p256dh: string
      auth: string
    }[]
  }

  removePushSubscription(userId: string, endpoint: string): void {
    this.#db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint)
  }

  removePushEndpoint(endpoint: string): void {
    this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint)
  }

  // templates -----------------------------------------------------------

  createTemplate(input: {
    id: string
    ownerId: string | null
    title: string
    description: string
    prompt: string
    slot?: string
    icon?: string
    builtin?: boolean
    isPublic?: boolean
  }): TemplateRow {
    this.#db
      .prepare(
        'INSERT INTO templates (id, owner_id, title, description, prompt, slot, icon, builtin, public, uses, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
      )
      .run(
        input.id,
        input.ownerId,
        input.title,
        input.description,
        input.prompt,
        input.slot ?? null,
        input.icon ?? null,
        input.builtin ? 1 : 0,
        input.isPublic === false ? 0 : 1,
        Date.now(),
      )
    return this.#db.prepare('SELECT * FROM templates WHERE id = ?').get(input.id) as unknown as TemplateRow
  }

  template(id: string): TemplateRow | undefined {
    return this.#db.prepare('SELECT * FROM templates WHERE id = ?').get(id) as unknown as TemplateRow | undefined
  }

  templatesFor(userId: string): TemplateRow[] {
    return this.#db
      .prepare(
        `SELECT * FROM templates WHERE public = 1 OR owner_id = ? ORDER BY builtin DESC, CASE id
          WHEN 'builtin-notice' THEN 0 WHEN 'builtin-email' THEN 1 WHEN 'builtin-data-charts' THEN 2 WHEN 'builtin-excel' THEN 3
          WHEN 'builtin-ppt' THEN 4 WHEN 'builtin-translate' THEN 5 WHEN 'builtin-pdf' THEN 6 ELSE 7 END,
        uses DESC, created_at DESC`,
      )
      .all(userId) as unknown as TemplateRow[]
  }

  allTemplates(): TemplateRow[] {
    return this.#db.prepare('SELECT * FROM templates ORDER BY builtin DESC, created_at DESC').all() as unknown as TemplateRow[]
  }

  updateTemplate(id: string, change: { title?: string; description?: string; prompt?: string; slot?: string | null; isPublic?: boolean }): void {
    const row = this.template(id)
    if (!row) return
    this.#db
      .prepare('UPDATE templates SET title = ?, description = ?, prompt = ?, slot = ?, public = ? WHERE id = ?')
      .run(
        change.title ?? row.title,
        change.description ?? row.description,
        change.prompt ?? row.prompt,
        change.slot === undefined ? row.slot : change.slot,
        change.isPublic === undefined ? row.public : change.isPublic ? 1 : 0,
        id,
      )
  }

  deleteTemplate(id: string): void {
    this.#db.prepare('DELETE FROM templates WHERE id = ?').run(id)
  }

  incrementTemplateUses(id: string): void {
    this.#db.prepare('UPDATE templates SET uses = uses + 1 WHERE id = ?').run(id)
  }

  // profile and memories --------------------------------------------------

  updateIdentity(userId: string, change: { username?: string; displayName?: string }): void {
    const user = this.user(userId)
    if (!user) return
    this.#db.prepare('UPDATE users SET username = ?, display_name = ? WHERE id = ?').run(change.username ?? user.username, change.displayName ?? user.display_name, userId)
  }
  updateProfile(userId: string, change: { name?: string; occupation?: string; reply?: string; timezone?: string; cardIntro?: string; humanButton?: 'all' | 'starred' | 'off' }): void {
    const user = this.user(userId)
    if (!user) return
    this.#db
      .prepare('UPDATE users SET pref_name = ?, pref_occupation = ?, pref_reply = ?, pref_timezone = ?, card_intro = ?, human_button = ? WHERE id = ?')
      .run(
        change.name ?? user.pref_name,
        change.occupation ?? user.pref_occupation,
        change.reply ?? user.pref_reply,
        change.timezone ?? user.pref_timezone,
        change.cardIntro ?? user.card_intro,
        change.humanButton ?? user.human_button,
        userId,
      )
  }

  setMemoryEnabled(userId: string, enabled: boolean): void {
    this.#db.prepare('UPDATE users SET memory_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, userId)
  }

  addMemory(input: { id: string; userId: string; text: string; sourceTaskId?: string | null; origin?: 'user_said' | 'auto'; scope?: 'about_me' | 'agent' }): MemoryRow {
    const row: MemoryRow = {
      id: input.id,
      user_id: input.userId,
      text: input.text,
      source_task_id: input.sourceTaskId ?? null,
      origin: input.origin ?? 'user_said',
      scope: input.scope ?? 'about_me',
      created_at: Date.now(),
    }
    this.#db
      .prepare('INSERT INTO memories (id, user_id, text, source_task_id, origin, scope, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.text, row.source_task_id, row.origin, row.scope, row.created_at)
    return row
  }

  memoriesByScope(userId: string, scope: 'about_me' | 'agent', limit = 200): MemoryRow[] {
    return this.#db.prepare('SELECT * FROM memories WHERE user_id = ? AND scope = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(userId, scope, limit) as unknown as MemoryRow[]
  }

  clearMemoriesByScope(userId: string, scope: 'about_me' | 'agent'): void {
    this.#db.prepare('DELETE FROM memories WHERE user_id = ? AND scope = ?').run(userId, scope)
  }

  memories(userId: string, limit = 200): MemoryRow[] {
    return this.#db.prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(userId, limit) as unknown as MemoryRow[]
  }

  memory(userId: string, id: string): MemoryRow | undefined {
    return this.#db.prepare('SELECT * FROM memories WHERE user_id = ? AND id = ?').get(userId, id) as MemoryRow | undefined
  }

  updateMemory(userId: string, id: string, text: string): MemoryRow | undefined {
    this.#db.prepare('UPDATE memories SET text = ? WHERE user_id = ? AND id = ?').run(text, userId, id)
    return this.memory(userId, id)
  }

  deleteMemory(userId: string, id: string): void {
    this.#db.prepare('DELETE FROM memories WHERE user_id = ? AND id = ?').run(userId, id)
  }

  clearMemories(userId: string): void {
    this.#db.prepare('DELETE FROM memories WHERE user_id = ?').run(userId)
  }

  /** Keep only the newest `max` rows for a user. */
  pruneMemories(userId: string, max = 100): void {
    this.#db
      .prepare(
        `DELETE FROM memories WHERE user_id = ? AND id NOT IN (
           SELECT id FROM memories WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?
         )`,
      )
      .run(userId, userId, max)
  }

  setNotifyWebhook(userId: string, url: string | null): void {
    this.#db.prepare('UPDATE users SET notify_webhook = ? WHERE id = ?').run(url, userId)
  }

  // contacts and DMs ------------------------------------------------------

  contact(userId: string, friendId: string): ContactRow | undefined {
    return this.#db.prepare('SELECT * FROM contacts WHERE user_id = ? AND friend_id = ?').get(userId, friendId) as ContactRow | undefined
  }

  contactsOf(userId: string, statuses: ContactRow['status'][]): ContactRow[] {
    const marks = statuses.map(() => '?').join(',')
    return this.#db.prepare(`SELECT * FROM contacts WHERE user_id = ? AND status IN (${marks}) ORDER BY starred DESC, updated_at DESC`).all(userId, ...statuses) as unknown as ContactRow[]
  }

  /** Someone asked to be this user's friend; the row says pending_in here. */
  incomingRequests(userId: string): ContactRow[] {
    return this.#db.prepare("SELECT * FROM contacts WHERE user_id = ? AND status = 'pending_in' ORDER BY created_at DESC").all(userId) as unknown as ContactRow[]
  }

  putContact(userId: string, friendId: string, status: ContactRow['status'], address: string | null = null): ContactRow {
    const now = Date.now()
    this.#db
      .prepare(
        `INSERT INTO contacts (user_id, friend_id, kind, address, status, starred, created_at, updated_at)
         VALUES (?, ?, 'local', ?, ?, 0, ?, ?)
         ON CONFLICT(user_id, friend_id) DO UPDATE SET status = excluded.status, address = excluded.address, updated_at = excluded.updated_at`,
      )
      .run(userId, friendId, address, status, now, now)
    return this.contact(userId, friendId)!
  }

  setContactStarred(userId: string, friendId: string, starred: boolean): void {
    this.#db.prepare('UPDATE contacts SET starred = ?, updated_at = ? WHERE user_id = ? AND friend_id = ?').run(starred ? 1 : 0, Date.now(), userId, friendId)
  }

  deleteContact(userId: string, friendId: string): void {
    this.#db.prepare('DELETE FROM contacts WHERE user_id = ? AND friend_id = ?').run(userId, friendId)
  }

  deleteContactPair(a: string, b: string): void {
    this.#db.prepare('DELETE FROM contacts WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(a, b, b, a)
  }

  blockedBy(userId: string, byId: string): boolean {
    return this.contact(byId, userId)?.status === 'blocked'
  }

  /** Acceptable search matches: live, non-guest users whose name or username matches. */
  /** Titles this user has earned in any build, newest first. */
  titlesOf(userId: string): { kind: string; buildId: string }[] {
    return this.#db.prepare('SELECT kind, build_id AS buildId FROM cobuild_titles WHERE user_id = ? ORDER BY created_at DESC').all(userId) as unknown as { kind: string; buildId: string }[]
  }

  searchUsers(me: string, query: string, limit: number): UserRow[] {
    const like = `%${query.replaceAll('%', '\\%').replaceAll('_', '\\_')}%`
    return this.#db
      .prepare(
        `SELECT * FROM users
         WHERE id != ? AND disabled = 0 AND is_anonymous = 0 AND system_kind IS NULL
           AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
         ORDER BY display_name = ? DESC, display_name, username LIMIT ?`,
      )
      .all(me, like, like, query, limit) as unknown as UserRow[]
  }

  dmById(id: string): DmRow | undefined {
    return this.#db.prepare('SELECT * FROM dms WHERE id = ?').get(id) as DmRow | undefined
  }

  dmByTask(taskId: string): DmRow | undefined {
    return this.#db.prepare('SELECT * FROM dms WHERE task_id = ?').get(taskId) as DmRow | undefined
  }

  dmBetween(a: string, b: string): DmRow | undefined {
    return this.#db
      .prepare(
        `SELECT d.* FROM dms d
         JOIN dm_members x ON x.dm_id = d.id AND x.user_id = ?
         JOIN dm_members y ON y.dm_id = d.id AND y.user_id = ?
         LIMIT 1`,
      )
      .get(a, b) as DmRow | undefined
  }

  addDm(id: string, taskId: string): DmRow {
    this.#db.prepare('INSERT INTO dms (id, task_id, created_at) VALUES (?, ?, ?)').run(id, taskId, Date.now())
    return this.dmById(id)!
  }

  addDmMember(dmId: string, userId: string, peerId: string): void {
    this.#db.prepare('INSERT INTO dm_members (dm_id, user_id, peer_id) VALUES (?, ?, ?)').run(dmId, userId, peerId)
  }

  dmMember(dmId: string, userId: string): DmMemberRow | undefined {
    return this.#db.prepare('SELECT * FROM dm_members WHERE dm_id = ? AND user_id = ?').get(dmId, userId) as DmMemberRow | undefined
  }

  dmPeer(dmId: string, userId: string): string | null {
    return this.dmMember(dmId, userId)?.peer_id ?? null
  }

  listDms(userId: string): { dm: DmRow; peer: UserRow; member: DmMemberRow }[] {
    const rows = this.#db
      .prepare(
        `SELECT d.id AS dm_id, d.task_id, d.created_at AS dm_created_at, m.*
         FROM dm_members m JOIN dms d ON d.id = m.dm_id
         WHERE m.user_id = ?`,
      )
      .all(userId) as unknown as (DmMemberRow & { dm_id: string; task_id: string; dm_created_at: number })[]
    const out: { dm: DmRow; peer: UserRow; member: DmMemberRow }[] = []
    for (const row of rows) {
      const peer = this.user(row.peer_id)
      if (!peer) continue
      out.push({
        dm: { id: row.dm_id, task_id: row.task_id, created_at: row.dm_created_at },
        peer,
        member: { dm_id: row.dm_id, user_id: row.user_id, peer_id: row.peer_id, intro_seen: row.intro_seen, takeover_until: row.takeover_until, human_asked: row.human_asked },
      })
    }
    return out
  }

  setDmTakeover(dmId: string, userId: string, until: number): void {
    this.#db.prepare('UPDATE dm_members SET takeover_until = ? WHERE dm_id = ? AND user_id = ?').run(until, dmId, userId)
  }

  setDmHumanAsked(dmId: string, userId: string, asked: boolean): void {
    this.#db.prepare('UPDATE dm_members SET human_asked = ? WHERE dm_id = ? AND user_id = ?').run(asked ? 1 : 0, dmId, userId)
  }

  markDmIntroSeen(dmId: string, userId: string): void {
    this.#db.prepare('UPDATE dm_members SET intro_seen = 1 WHERE dm_id = ? AND user_id = ?').run(dmId, userId)
  }

  // groups ---------------------------------------------------------------

  groupById(id: string): GroupRow | undefined {
    return this.#db.prepare('SELECT * FROM groups WHERE id = ?').get(id) as GroupRow | undefined
  }

  groupByTask(taskId: string): GroupRow | undefined {
    return this.#db.prepare('SELECT * FROM groups WHERE task_id = ?').get(taskId) as GroupRow | undefined
  }

  addGroup(id: string, taskId: string, name: string, ownerId: string): GroupRow {
    this.#db.prepare('INSERT INTO groups (id, task_id, name, owner_id, created_at) VALUES (?, ?, ?, ?, ?)').run(id, taskId, name, ownerId, Date.now())
    return this.groupById(id)!
  }

  groupMember(groupId: string, userId: string): GroupMemberRow | undefined {
    return this.#db.prepare('SELECT * FROM group_members WHERE group_id = ? AND user_id = ?').get(groupId, userId) as GroupMemberRow | undefined
  }

  groupMembers(groupId: string, joinedOnly = false): GroupMemberRow[] {
    const sql = joinedOnly
      ? 'SELECT * FROM group_members WHERE group_id = ? AND joined = 1 ORDER BY joined_at, created_at, rowid'
      : 'SELECT * FROM group_members WHERE group_id = ? ORDER BY joined_at, created_at, rowid'
    return this.#db.prepare(sql).all(groupId) as unknown as GroupMemberRow[]
  }

  addGroupMember(groupId: string, userId: string, role: GroupMemberRow['role'], joined: boolean, joinedAt: number | null = null): void {
    const now = Date.now()
    this.#db
      .prepare('INSERT INTO group_members (group_id, user_id, role, joined, joined_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(groupId, userId, role, joined ? 1 : 0, joinedAt, now)
  }

  markGroupJoined(groupId: string, userId: string): void {
    const now = Date.now()
    this.#db.prepare('UPDATE group_members SET joined = 1, joined_at = ? WHERE group_id = ? AND user_id = ?').run(now, groupId, userId)
  }

  removeGroupMember(groupId: string, userId: string): void {
    this.#db.prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?').run(groupId, userId)
  }

  setGroupOwner(groupId: string, ownerId: string): void {
    this.#db.prepare('UPDATE groups SET owner_id = ? WHERE id = ?').run(ownerId, groupId)
    this.#db.prepare("UPDATE group_members SET role = 'owner' WHERE group_id = ? AND user_id = ?").run(groupId, ownerId)
    this.#db.prepare("UPDATE group_members SET role = 'member' WHERE group_id = ? AND user_id != ?").run(groupId, ownerId)
  }

  groupName(groupId: string, name: string): void {
    this.#db.prepare('UPDATE groups SET name = ? WHERE id = ?').run(name, groupId)
  }

  setGroupMuted(groupId: string, muted: boolean): void {
    this.#db.prepare('UPDATE groups SET muted = ? WHERE id = ?').run(muted ? 1 : 0, groupId)
  }

  deleteGroup(groupId: string): void {
    this.#db.prepare('DELETE FROM groups WHERE id = ?').run(groupId)
  }

  listGroups(userId: string): { group: GroupRow; member: GroupMemberRow }[] {
    return this.#db
      .prepare('SELECT g.*, m.role AS member_role, m.joined AS member_joined, m.joined_at AS member_joined_at, m.created_at AS member_created_at FROM groups g JOIN group_members m ON m.group_id = g.id AND m.user_id = ?')
      .all(userId)
      .map((row) => {
        const raw = row as unknown as GroupRow & {
          member_role: GroupMemberRow['role']
          member_joined: number
          member_joined_at: number | null
          member_created_at: number
        }
        const { member_role, member_joined, member_joined_at, member_created_at, ...group } = raw
        return {
          group,
          member: { group_id: group.id, user_id: userId, role: member_role, joined: member_joined, joined_at: member_joined_at, created_at: member_created_at },
        }
      }) as { group: GroupRow; member: GroupMemberRow }[]
  }

  // face-to-face codes ----------------------------------------------------

  pruneFaceCodes(now: number): void {
    this.#db.prepare('DELETE FROM group_codes WHERE expires_at <= ?').run(now)
  }

  faceCode(code: string): GroupCodeRow | undefined {
    return this.#db.prepare('SELECT * FROM group_codes WHERE code = ?').get(code) as GroupCodeRow | undefined
  }

  startFaceCode(code: string, expiresAt: number): void {
    this.#db.prepare('INSERT INTO group_codes (code, group_id, started_at, expires_at) VALUES (?, NULL, ?, ?)').run(code, Date.now(), expiresAt)
  }

  dropFaceCode(code: string): void {
    this.#db.prepare('DELETE FROM group_codes WHERE code = ?').run(code)
  }

  setFaceCodeGroup(code: string, groupId: string): void {
    this.#db.prepare('UPDATE group_codes SET group_id = ? WHERE code = ?').run(groupId, code)
  }

  touchFaceWaiter(code: string, userId: string): void {
    this.#db
      .prepare('INSERT INTO group_code_waiters (code, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT(code, user_id) DO UPDATE SET created_at = excluded.created_at')
      .run(code, userId, Date.now())
  }

  faceWaiters(code: string): (GroupCodeWaiterRow & { user: UserRow })[] {
    const rows = this.#db
      .prepare('SELECT w.code, w.user_id, w.created_at AS waiter_at, u.* FROM group_code_waiters w JOIN users u ON u.id = w.user_id WHERE w.code = ? ORDER BY w.created_at, u.rowid')
      .all(code) as unknown as (GroupCodeWaiterRow & { waiter_at: number; user_id: string; code: string })[]
    return rows.map((row) => {
      const { waiter_at, code: waiterCode, user_id, ...user } = row
      return { code: waiterCode, user_id, created_at: waiter_at, user: user as unknown as UserRow }
    })
  }

  faceTries(userId: string, since: number): number {
    const row = this.#db
      .prepare('SELECT COUNT(DISTINCT code) AS n FROM group_code_waiters WHERE user_id = ? AND created_at > ?')
      .get(userId, since) as { n: number }
    return row.n
  }
}
