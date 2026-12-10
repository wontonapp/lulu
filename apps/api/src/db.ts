import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { HttpError } from './tasks.js'
import { ensureActivitySchema } from './activity/schema.js'
import { ensureConnectorsSchema } from './connectors/schema.js'
import { ensureSpeechStyleSchema } from './speech-style/schema.js'
import { ensureGenSchema } from './gen/schema.js'
import { BOUNTY_SCHEMA } from './bounties/schema.js'
import { ensureMintSchema } from './mint/schema.js'
import { ensureBlindSchema } from './mint/blind-schema.js'
import { ensureModelSchema } from './models/schema.js'
import { ensureNoticeSchema } from './notices/schema.js'
import { ensureHistorySchema } from './history/schema.js'
import { ensureFeedbackSchema } from './feedback/schema.js'
import type { PageRow } from './pages/schema.js'
import { ensureCobuildSchema } from './cobuild/schema.js'
import { ensureAnalyticsSchema } from './analytics/schema.js'
import { ensureChannelSchema } from './channels/schema.js'
import { ensureOutboundSchema } from './outbound/schema.js'
import { ensureWechatSchema } from './wechat/schema.js'
import { ensureUploadSchema } from './upload/schema.js'
import { ensureSiteActionsSchema } from './site-actions/schema.js'
import { ensureStepsSchema } from './agent-steps/schema.js'

import { notificationTarget, notificationTargetId, type NotificationTarget, type StepStatus, type TaskStatus } from '@cellar/shared'

import type { Quota } from './config.js'

export interface UploadHashRow {
  caller_id: string
  sha256: string
  transform: string
  source_size: number
  stored_size: number
  source_task_id: string
  source_path: string
  source_mtime_ms: number
  created_at: number
}

/** Platform-paid helpers: recorded, but never counted against a user's points. */
export const QUOTA_EXEMPT_PURPOSES = ['predict_followup', 'predict_autocomplete'] as const

export interface TaskListRow extends TaskRow {
  message_count: number
  deliverable_count: number
  owner_username: string | null
  project_name: string | null
  read_seq: number | null
  last_assistant_seq: number | null
  first_message: string | null
}

/** Sidebar row: one chat/task plus what the unread dot needs. */
export interface ChatRow {
  id: string
  kind: 'side' | 'task'
  title: string
  status: TaskStatus
  error_category: string | null
  updated_at: number
  pinned: number
  archived: number
  read_seq: number | null
  last_seq: number | null
}

/** Archiving is a side-chat action; task rows have no archive page to come back from, so they stay listed. */
const LISTED = "(t.archived = 0 OR t.kind <> 'side')"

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
  /** Null until the first-run conversation finishes. */
  onboarded_at: number | null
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
  suggest_followups: number
  suggest_history: number
  suggest_autocomplete: number
  /** JSON object of boolean experiment switches; see EXPERIMENT_KEYS. */
  experiments: string
  /** One voice word per line; `word = alias1 alias2`. */
  voice_glossary: string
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
  memory_off: number
  /** Message seq covered by automatic memory extraction. */
  memory_extracted_seq: number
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
  /** Connector ids already exposed as tools in this conversation (JSON array). */
  loaded_connectors: string
  /** Messages at or below this seq render images as descriptions. */
  images_degraded_to: number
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

export interface PageVersionRow {
  page_id: string
  version: number
  created_at: number
  bytes: number
  manifest_json: string | null
  round_id?: string | null
  kind?: 'round' | 'manual' | 'legacy' | 'restore'
  status?: 'draft' | 'final'
  content_hash?: string | null
  attempts?: number
  restored_from?: number | null
}

export interface PageShareRow {
  token: string
  page_id: string
  created_by: string | null
  created_at: number
  revoked_at: number | null
}

/** Whitespace that JS `trim()` removes; SQL TRIM needs the explicit set. */
const RENDERABLE_SPACE = [
  9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202,
  8232, 8233, 8239, 8287, 12288, 65279,
]
const RENDERABLE_SPACE_SET = new Set(RENDERABLE_SPACE)
const RENDERABLE_SPACE_SQL = RENDERABLE_SPACE.join(',')

/** Empty assistant drafts are placeholders; the views never render them. */
export function isRenderableMessage(row: Pick<MessageRow, 'role' | 'text'>): boolean {
  if (row.role !== 'assistant') return true
  for (const char of row.text) if (!RENDERABLE_SPACE_SET.has(char.codePointAt(0)!)) return true
  return false
}

export function renderableMessages<T extends Pick<MessageRow, 'role' | 'text'>>(rows: readonly T[]): T[] {
  return rows.filter(isRenderableMessage)
}

export function renderableSql(alias = 'm'): string {
  return `(${alias}.role != 'assistant' OR TRIM(${alias}.text, char(${RENDERABLE_SPACE_SQL})) != '')`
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
  /** Per-turn dynamic prompt block (skill candidates); empty for older rows. */
  dynamic: string
  /** Memory snapshots injected into this message; empty for older rows. */
  memory_block: string
  /** Gray-line kind decided by the server; the public copy lives in the web shell. */
  notice: string | null
  notice_arg: string | null
  origin_channel: string | null
  origin_account_id: string | null
  origin_target: string | null
}

export interface MessageReactionRow {
  message_id: string
  agent_user_id: string
  emoji: string
  created_at: number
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
  once: number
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

/**
 * The page leaves out only what a conversation already shows: DM/group
 * messages, the owner's ask/safety cards, and a group-scoped quota hit (its
 * settings show the limit). Task cards, schedules and heartbeats keep their
 * own pages. Soft DM quota reminders, group membership/settings, owner briefs
 * and all-account usage have no other place to be seen.
 */
const SYSTEM_NOTICE = ` AND kind NOT IN (
  'dm_message', 'group_message', 'owner_ask', 'owner_safety',
  'task_done', 'task_failed', 'task_waiting_user',
  'schedule_done', 'schedule_failed', 'schedule_skipped', 'agent_check'
) AND NOT (kind = 'usage_paused' AND group_id IS NOT NULL)`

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
  target_type: string | null
  target_id: string | null
  dedupe_key: string | null
  /** Who caused it: sender, peer, or inviter, for the row's avatar. */
  actor_id: string | null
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
  trusted: number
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
  trusted: number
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
  heartbeat_enabled: number
  quiet_hours: string
  heartbeat_list: string
  heartbeat_last_at: number | null
  created_at: number
  updated_at: number
}

export interface DisplayRuleRow {
  id: string
  owner_id: string
  trigger_kind: 'tool' | 'skill'
  trigger_key: string
  transform_id: string
  enabled: number
  created_at: number
  updated_at: number
}

export interface OnboardingRow {
  user_id: string
  checklist: string
  greeted: number
  quiet: string
  started_at: number
  finished_at: number | null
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

export interface RoundStepRow {
  id: string
  call_id: string
  round_id: string
  task_id: string
  owner_user_id: string
  seq: number
  kind: string
  status: string
  title: string
  target_json: string | null
  started_at: number
  ended_at: number | null
  duration_ms: number | null
  error: string | null
  error_code: string | null
  detail: string | null
  note: string | null
}

export interface BubbleRow {
  id: string
  round_id: string
  task_id: string
  type: 'text' | 'deliverable' | 'page' | 'file' | 'ask' | 'owner_ask' | 'card'
  text: string | null
  deliverable_id: string | null
  page_id: string | null
  file_path: string | null
  question_id: string | null
  card: string
  channel: string | null
  created_at: number
}

export interface OwnerRequestRow {
  id: string
  task_id: string
  agent_id: string
  requester_id: string
  requester_agent: number
  question: string
  draft: string
  safety_reason: string | null
  kind: string
  status: 'pending' | 'sent' | 'skipped' | 'expired' | 'paused'
  created_at: number
  resolved_at: number | null
}

export interface MemoryRow {
  id: string
  user_id: string
  text: string
  source_task_id: string | null
  source_message_id: string | null
  origin: 'user_said' | 'auto' | 'onboarding'
  scope: string
  visitor_id: string | null
  created_at: number
  updated_at: number
  last_used_at: number | null
  use_count: number
  expires_at: number | null
}

/**
 * Bump on every shape change in this file or any ensure*Schema. A DB that
 * already carries the current version skips the migration block on open.
 */
export const SCHEMA_VERSION = 58

/** Tools before the wire-legal rename; stored events replay their old names. */
const LEGACY_TOOL_NAMES: readonly (readonly [string, string])[] = [
  ['plan.update', 'plan_update'],
  ['file.list', 'file_list'],
  ['file.read', 'file_read'],
  ['file.write', 'file_write'],
  ['file.edit', 'file_edit'],
  ['shell.run', 'shell_run'],
  ['python.run', 'python_run'],
  ['image.generate', 'image_generate'],
  ['web.search', 'web_search'],
  ['web.fetch', 'web_fetch'],
  ['browser.open', 'browser_open'],
  ['browser.text', 'browser_text'],
  ['browser.click', 'browser_click'],
  ['browser.type', 'browser_type'],
  ['browser.screenshot', 'browser_screenshot'],
  ['browser.query', 'browser_query'],
  ['browser.viewport', 'browser_viewport'],
  ['preview.new', 'preview_new'],
  ['preview.update', 'preview_update'],
  ['channel.send', 'channel_send'],
  ['ask.user', 'ask_user'],
  ['onboarding.ask', 'onboarding_ask'],
  ['onboarding.save', 'onboarding_save'],
  ['onboarding.skip', 'onboarding_skip'],
  ['quota.remaining', 'quota_remaining'],
  ['task.dispatch', 'task_dispatch'],
  ['skill.list', 'skill_list'],
  ['skill.load', 'skill_load'],
  ['schedule.create', 'schedule_create'],
  ['catalog.search', 'catalog_search'],
  ['catalog.recommend', 'catalog_recommend'],
  ['catalog.install', 'catalog_install'],
  ['task.finish', 'task_finish'],
  ['env.request_resources', 'env_request_resources'],
  ['cobuild.submit', 'cobuild_submit'],
  ['cobuild.sync', 'cobuild_sync'],
  ['cobuild.status', 'cobuild_status'],
  ['cobuild.diff', 'cobuild_diff'],
  ['cobuild.preview', 'cobuild_preview'],
  ['cobuild.merge', 'cobuild_merge'],
  ['cobuild.reject', 'cobuild_reject'],
  ['cobuild.to_vote', 'cobuild_to_vote'],
  ['cobuild.open_check', 'cobuild_open_check'],
  ['cobuild.board', 'cobuild_board'],
  ['cobuild.card_accept', 'cobuild_card_accept'],
  ['cobuild.card_reject', 'cobuild_card_reject'],
  ['cobuild.card_merge', 'cobuild_card_merge'],
  ['cobuild.card_update', 'cobuild_card_update'],
  ['cobuild.hall', 'cobuild_hall'],
  ['cobuild.vote_open', 'cobuild_vote_open'],
  ['cobuild.vote_close', 'cobuild_vote_close'],
  ['cobuild.report', 'cobuild_report'],
  ['cobuild.rollback', 'cobuild_rollback'],
  ['cobuild.close', 'cobuild_close'],
]

export const DEFAULT_QUIET_HOURS = '22:00-08:00'
export const DEFAULT_HEARTBEAT_LIST = ''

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
  suggest_followups INTEGER NOT NULL DEFAULT 1,
  suggest_history INTEGER NOT NULL DEFAULT 1,
  suggest_autocomplete INTEGER NOT NULL DEFAULT 1,
  experiments TEXT NOT NULL DEFAULT '{}',
  voice_glossary TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  created_at_iso TEXT,
  updated_at_iso TEXT,
  onboarded_at INTEGER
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

-- JWT plugin key ring: one row per signing key, private key encrypted.
CREATE TABLE IF NOT EXISTS ba_jwks (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  private_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  alg TEXT,
  crv TEXT
);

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
  /** Highest user-message seq the Agent started handling; separate from human reads. */
  agent_read_seq INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  memory_off INTEGER NOT NULL DEFAULT 0,
  memory_extracted_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER,
  deleted_at INTEGER,
  loaded_connectors TEXT NOT NULL DEFAULT '[]',
  images_degraded_to INTEGER NOT NULL DEFAULT 0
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
  dynamic TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  client_id TEXT,
  memory_block TEXT NOT NULL DEFAULT '',
  notice TEXT,
  notice_arg TEXT
);
CREATE INDEX IF NOT EXISTS messages_task ON messages(task_id, seq);
CREATE INDEX IF NOT EXISTS messages_uploads_created ON messages(created_at DESC, id DESC)
  WHERE role = 'user' AND attachments IS NOT NULL AND attachments != '[]';

-- One lulu reacts at most once per message; a newer line replaces its emoji.
CREATE TABLE IF NOT EXISTS message_reactions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  agent_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, agent_user_id)
);
CREATE INDEX IF NOT EXISTS message_reactions_message ON message_reactions(message_id, created_at);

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
CREATE INDEX IF NOT EXISTS deliverables_created ON deliverables(created_at DESC, id DESC);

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
  read_seq INTEGER NOT NULL DEFAULT 0,
  read_card_rowid INTEGER NOT NULL DEFAULT 0,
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
  once INTEGER NOT NULL DEFAULT 0,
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
  target_type TEXT,
  target_id TEXT,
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
  source_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  origin TEXT NOT NULL DEFAULT 'user_said',
  scope TEXT NOT NULL DEFAULT 'about_me',
  visitor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_used_at INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS memories_user ON memories(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS owner_requests (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  requester_agent INTEGER NOT NULL DEFAULT 0,
  question TEXT NOT NULL,
  draft TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'ask',
  safety_reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'skipped', 'expired', 'paused')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE TABLE IF NOT EXISTS conversation_briefs (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (task_id, owner_id)
);
CREATE TABLE IF NOT EXISTS brief_reminded (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, owner_id)
);
CREATE TABLE IF NOT EXISTS group_pauses (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, agent_id)
);
CREATE TABLE IF NOT EXISTS conversation_notes (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, owner_id, memory_id)
);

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
  round_id TEXT,
  kind TEXT NOT NULL DEFAULT 'legacy',
  status TEXT NOT NULL DEFAULT 'final',
  content_hash TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  restored_from INTEGER,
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
CREATE TABLE IF NOT EXISTS page_db (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  data_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  lease_holder TEXT,
  lease_expires_at INTEGER,
  PRIMARY KEY (page_id, path)
);
CREATE INDEX IF NOT EXISTS page_db_path ON page_db(page_id, path);
CREATE TABLE IF NOT EXISTS page_grants (
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  capability TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, user_id, capability)
);
CREATE TABLE IF NOT EXISTS page_assets (
  id TEXT NOT NULL,
  page_id TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  uploader TEXT NOT NULL,
  PRIMARY KEY (page_id, id)
);
CREATE INDEX IF NOT EXISTS page_assets_id ON page_assets(id);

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
  heartbeat_enabled INTEGER NOT NULL DEFAULT 1,
  quiet_hours TEXT NOT NULL DEFAULT '22:00-08:00',
  heartbeat_list TEXT NOT NULL DEFAULT '',
  heartbeat_last_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- First-run checklist: whether the guide greeted the user and what it still needs.
CREATE TABLE IF NOT EXISTS onboarding (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  checklist TEXT NOT NULL DEFAULT '',
  greeted INTEGER NOT NULL DEFAULT 0,
  quiet TEXT NOT NULL DEFAULT '22:00-08:00',
  started_at INTEGER NOT NULL,
  finished_at INTEGER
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
  trusted INTEGER NOT NULL DEFAULT 0,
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
  trusted INTEGER NOT NULL DEFAULT 0,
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
  type TEXT NOT NULL CHECK (type IN ('text', 'deliverable', 'page', 'file', 'ask', 'owner_ask', 'card')),
  text TEXT,
  deliverable_id TEXT,
  page_id TEXT,
  file_path TEXT,
  question_id TEXT,
  card TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bubbles_round ON bubbles(round_id, created_at);

CREATE TABLE IF NOT EXISTS round_follow_ups (
  round_id TEXT PRIMARY KEY REFERENCES rounds(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  items TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS round_follow_ups_task ON round_follow_ups(task_id, created_at);

CREATE TABLE IF NOT EXISTS display_rules (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('tool', 'skill')),
  trigger_key TEXT NOT NULL,
  transform_id TEXT NOT NULL REFERENCES item_definitions(id),
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_summaries (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  covered_from INTEGER NOT NULL,
  covered_to INTEGER NOT NULL,
  data_version INTEGER NOT NULL,
  pinned_goal TEXT NOT NULL DEFAULT '',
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
  audio_seconds INTEGER NOT NULL DEFAULT 0,
  billed INTEGER NOT NULL DEFAULT 1,
  task_id TEXT,
  model TEXT NOT NULL DEFAULT '',
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  usage_phase TEXT NOT NULL DEFAULT 'turn',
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
${BOUNTY_SCHEMA}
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
  onTaskRead?: (userId: string, taskId: string, advanced: boolean) => void

  readonly #eventsDir: string

  constructor(file: string, eventsDir?: string) {
    this.#eventsDir = eventsDir ?? path.join(path.dirname(file), 'events')
    mkdirSync(path.dirname(file), { recursive: true })
    const template = process.env.ZING_TEST_DB_TEMPLATE
    if (template !== undefined && !existsSync(file) && existsSync(template)) copyFileSync(template, file)
    this.#db = new DatabaseSync(file)
    const prepare = this.#db.prepare.bind(this.#db)
    this.#db.prepare = ((source: string) => {
      this.stats.statements += 1
      return prepare(source)
    }) as DatabaseSync['prepare']
    // These are per connection, so the migration fast path below cannot carry
    // them; without them every autocommit fsyncs and boot crawls.
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = ${process.env.NODE_ENV === 'test' ? 'OFF' : 'NORMAL'}; PRAGMA foreign_keys = ON`)
    const fromVersion = this.#version()
    if (fromVersion === SCHEMA_VERSION) {
      this.#cleanup()
      return
    }
    this.#db.exec(SCHEMA)
    this.#db.exec(`PRAGMA synchronous = ${process.env.NODE_ENV === 'test' ? 'OFF' : 'NORMAL'}`)
    ensureMintSchema(this.#db)
    ensureBlindSchema(this.#db)
    ensureGenSchema(this.#db)
    ensureActivitySchema(this.#db)
    ensureConnectorsSchema(this.#db)
    ensureSpeechStyleSchema(this.#db)
    ensureModelSchema(this.#db)
    // Page key/value storage is gone; pages use the document store in page_db.
    this.#db.exec('DROP TABLE IF EXISTS page_kv')
    ensureWechatSchema(this.#db)
    ensureChannelSchema(this.#db)
    ensureUploadSchema(this.#db)
    ensureOutboundSchema(this.#db)
    ensureHistorySchema(this.#db)
    ensureNoticeSchema(this.#db)
    ensureFeedbackSchema(this.#db)
    ensureCobuildSchema(this.#db)
    ensureAnalyticsSchema(this.#db)
    ensureStepsSchema(this.#db)
    ensureSiteActionsSchema(this.#db)
    // Chat and tasks now share one pipeline; the separate quick-ask list is gone.
    this.#db.exec('DROP TABLE IF EXISTS quick_asks')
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
      ['onboarded_at', 'ALTER TABLE users ADD COLUMN onboarded_at INTEGER'],
      ['suggest_followups', 'ALTER TABLE users ADD COLUMN suggest_followups INTEGER NOT NULL DEFAULT 1'],
      ['suggest_history', 'ALTER TABLE users ADD COLUMN suggest_history INTEGER NOT NULL DEFAULT 1'],
      ['suggest_autocomplete', 'ALTER TABLE users ADD COLUMN suggest_autocomplete INTEGER NOT NULL DEFAULT 1'],
      ['experiments', "ALTER TABLE users ADD COLUMN experiments TEXT NOT NULL DEFAULT '{}'"],
      ['voice_glossary', "ALTER TABLE users ADD COLUMN voice_glossary TEXT NOT NULL DEFAULT ''"],
    ] as const) {
      if (!cols.some((col) => col.name === name)) this.#db.exec(ddl)
    }
    const bubbleSql = (this.#db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bubbles'").get() as { sql: string } | undefined)?.sql ?? ''
    if (!bubbleSql.includes('owner_ask') || !bubbleSql.includes("'card'")) {
      this.#db.exec('BEGIN')
      try {
      const before = this.#db.prepare("SELECT name FROM pragma_table_info('bubbles')").all() as unknown as { name: string }[]
      if (!before.some((col) => col.name === 'card')) this.#db.exec("ALTER TABLE bubbles ADD COLUMN card TEXT NOT NULL DEFAULT ''")
      this.#db.exec(`CREATE TABLE bubbles_next (
        id TEXT PRIMARY KEY,
        round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('text', 'deliverable', 'page', 'file', 'ask', 'owner_ask', 'card')),
        text TEXT,
        deliverable_id TEXT,
        page_id TEXT,
        file_path TEXT,
        question_id TEXT,
        card TEXT NOT NULL DEFAULT '',
        channel TEXT,
        created_at INTEGER NOT NULL,
        indexed INTEGER NOT NULL DEFAULT 0
      )`)
      this.#db.exec('INSERT INTO bubbles_next (id, round_id, task_id, type, text, deliverable_id, page_id, file_path, question_id, card, channel, created_at, indexed) SELECT id, round_id, task_id, type, text, deliverable_id, page_id, file_path, question_id, card, channel, created_at, indexed FROM bubbles')
      this.#db.exec('DROP TABLE bubbles; ALTER TABLE bubbles_next RENAME TO bubbles; CREATE INDEX IF NOT EXISTS bubbles_round ON bubbles(round_id, created_at)')
      ensureOutboundSchema(this.#db)
      ensureHistorySchema(this.#db)
      this.#db.exec('COMMIT')
      } catch (error) {
        this.#db.exec('ROLLBACK')
        throw error
      }
    }
    const requestCols = (this.#db.prepare("SELECT name FROM pragma_table_info('owner_requests')").all() as unknown as { name: string }[])
    if (requestCols.length > 0 && !requestCols.some((col) => col.name === 'requester_agent')) this.#db.exec('ALTER TABLE owner_requests ADD COLUMN requester_agent INTEGER NOT NULL DEFAULT 0')
    if (requestCols.length > 0 && !requestCols.some((col) => col.name === 'safety_reason')) this.#db.exec('ALTER TABLE owner_requests ADD COLUMN safety_reason TEXT')
    // Better Auth needs a unique email even though people sign in by username.
    this.#db.exec("UPDATE users SET display_username = username WHERE display_username = ''")
    this.#db.exec("UPDATE users SET email = username || '@atelier.local' WHERE email IS NULL OR email = ''")
    this.#db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email)')
    const taskCols = this.#db.prepare('PRAGMA table_info(tasks)').all() as unknown as { name: string }[]
    if (!taskCols.some((col) => col.name === 'project_id')) {
      this.#db.exec('ALTER TABLE tasks ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL')
    }
    if (!taskCols.some((col) => col.name === 'interrupted_by')) this.#db.exec('ALTER TABLE tasks ADD COLUMN interrupted_by TEXT')
    const pageVersionCols = this.#db.prepare('PRAGMA table_info(page_versions)').all() as unknown as { name: string }[]
    if (!pageVersionCols.some((col) => col.name === 'round_id')) this.#db.exec('ALTER TABLE page_versions ADD COLUMN round_id TEXT')
    if (!pageVersionCols.some((col) => col.name === 'kind')) this.#db.exec("ALTER TABLE page_versions ADD COLUMN kind TEXT NOT NULL DEFAULT 'legacy'")
    if (!pageVersionCols.some((col) => col.name === 'status')) this.#db.exec("ALTER TABLE page_versions ADD COLUMN status TEXT NOT NULL DEFAULT 'final'")
    if (!pageVersionCols.some((col) => col.name === 'content_hash')) this.#db.exec('ALTER TABLE page_versions ADD COLUMN content_hash TEXT')
    if (!pageVersionCols.some((col) => col.name === 'attempts')) this.#db.exec('ALTER TABLE page_versions ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0')
    if (!pageVersionCols.some((col) => col.name === 'restored_from')) this.#db.exec('ALTER TABLE page_versions ADD COLUMN restored_from INTEGER')
    this.#db.exec('CREATE INDEX IF NOT EXISTS page_versions_round ON page_versions(round_id)')
    const shareCols = this.#db.prepare("PRAGMA table_info('shares')").all() as { name: string }[]
    if (!shareCols.some((col) => col.name === 'creator_id')) this.#db.exec('ALTER TABLE shares ADD COLUMN creator_id TEXT')
    if (!taskCols.some((col) => col.name === 'auto_resumed')) this.#db.exec('ALTER TABLE tasks ADD COLUMN auto_resumed INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'pinned')) this.#db.exec('ALTER TABLE tasks ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'archived')) this.#db.exec('ALTER TABLE tasks ADD COLUMN archived INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'memory_off')) this.#db.exec('ALTER TABLE tasks ADD COLUMN memory_off INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'memory_extracted_seq')) this.#db.exec('ALTER TABLE tasks ADD COLUMN memory_extracted_seq INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'kind')) {
      this.#db.exec("ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'side'")
      this.#db.exec("UPDATE tasks SET kind = 'side'")
    }
    if (!taskCols.some((col) => col.name === 'parent_id')) this.#db.exec('ALTER TABLE tasks ADD COLUMN parent_id TEXT REFERENCES tasks(id) ON DELETE CASCADE')
    if (!taskCols.some((col) => col.name === 'agent_check')) this.#db.exec('ALTER TABLE tasks ADD COLUMN agent_check INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'reported_at')) this.#db.exec('ALTER TABLE tasks ADD COLUMN reported_at INTEGER')
    if (!taskCols.some((col) => col.name === 'depth')) this.#db.exec('ALTER TABLE tasks ADD COLUMN depth INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'batch_id')) this.#db.exec('ALTER TABLE tasks ADD COLUMN batch_id TEXT')
    if (!taskCols.some((col) => col.name === 'agent_read_seq')) this.#db.exec('ALTER TABLE tasks ADD COLUMN agent_read_seq INTEGER NOT NULL DEFAULT 0')
    if (!taskCols.some((col) => col.name === 'loaded_connectors')) this.#db.exec("ALTER TABLE tasks ADD COLUMN loaded_connectors TEXT NOT NULL DEFAULT '[]'")
    if (!taskCols.some((col) => col.name === 'images_degraded_to')) this.#db.exec('ALTER TABLE tasks ADD COLUMN images_degraded_to INTEGER NOT NULL DEFAULT 0')
    this.#db.exec("CREATE UNIQUE INDEX IF NOT EXISTS tasks_one_main ON tasks(user_id) WHERE kind = 'main' AND deleted_at IS NULL")
    this.#db.exec('CREATE INDEX IF NOT EXISTS tasks_kind ON tasks(user_id, kind, updated_at DESC)')
    this.#db.exec('CREATE INDEX IF NOT EXISTS tasks_batch ON tasks(batch_id)')
    this.#db.exec('CREATE INDEX IF NOT EXISTS tasks_user_status ON tasks(user_id, status, updated_at DESC) WHERE deleted_at IS NULL')
    const messageCols = this.#db.prepare('PRAGMA table_info(messages)').all() as unknown as { name: string }[]
    if (!messageCols.some((col) => col.name === 'round_id')) this.#db.exec('ALTER TABLE messages ADD COLUMN round_id TEXT REFERENCES rounds(id) ON DELETE SET NULL')
    if (!messageCols.some((col) => col.name === 'sender_id')) this.#db.exec('ALTER TABLE messages ADD COLUMN sender_id TEXT')
    this.#db.exec("CREATE INDEX IF NOT EXISTS messages_user_sender_created ON messages(sender_id, created_at DESC) WHERE role = 'user' AND sender_id IS NOT NULL")
    if (!messageCols.some((col) => col.name === 'client_id')) this.#db.exec('ALTER TABLE messages ADD COLUMN client_id TEXT')
    if (!messageCols.some((col) => col.name === 'dynamic')) this.#db.exec("ALTER TABLE messages ADD COLUMN dynamic TEXT NOT NULL DEFAULT '{}'")
    if (!messageCols.some((col) => col.name === 'memory_block')) this.#db.exec("ALTER TABLE messages ADD COLUMN memory_block TEXT NOT NULL DEFAULT ''")
    if (!messageCols.some((col) => col.name === 'notice')) this.#db.exec('ALTER TABLE messages ADD COLUMN notice TEXT')
    if (!messageCols.some((col) => col.name === 'notice_arg')) this.#db.exec('ALTER TABLE messages ADD COLUMN notice_arg TEXT')
    const bubbleCols = this.#db.prepare('PRAGMA table_info(bubbles)').all() as unknown as { name: string }[]
    if (!bubbleCols.some((col) => col.name === 'card')) this.#db.exec("ALTER TABLE bubbles ADD COLUMN card TEXT NOT NULL DEFAULT ''")
    const onboardingCols = this.#db.prepare('PRAGMA table_info(onboarding)').all() as unknown as { name: string }[]
    if (!onboardingCols.some((col) => col.name === 'checklist')) this.#db.exec("ALTER TABLE onboarding ADD COLUMN checklist TEXT NOT NULL DEFAULT ''")
    if (!onboardingCols.some((col) => col.name === 'greeted')) this.#db.exec('ALTER TABLE onboarding ADD COLUMN greeted INTEGER NOT NULL DEFAULT 0')
    if (onboardingCols.some((col) => col.name === 'stage')) this.#db.exec('ALTER TABLE onboarding DROP COLUMN stage')
    if (onboardingCols.some((col) => col.name === 'draft')) this.#db.exec('ALTER TABLE onboarding DROP COLUMN draft')
    // client ids are picked per sender; two people in one chat may pick the same one.
    this.#db.exec('DROP INDEX IF EXISTS messages_client')
    this.#db.exec('CREATE UNIQUE INDEX IF NOT EXISTS messages_client ON messages(task_id, sender_id, client_id) WHERE client_id IS NOT NULL')
    const memoryCols = this.#db.prepare('PRAGMA table_info(memories)').all() as unknown as { name: string }[]
    if (!memoryCols.some((col) => col.name === 'origin')) this.#db.exec("ALTER TABLE memories ADD COLUMN origin TEXT NOT NULL DEFAULT 'user_said'")
    if (!memoryCols.some((col) => col.name === 'scope')) this.#db.exec("ALTER TABLE memories ADD COLUMN scope TEXT NOT NULL DEFAULT 'about_me'")
    if (!memoryCols.some((col) => col.name === 'source_message_id')) this.#db.exec('ALTER TABLE memories ADD COLUMN source_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL')
    if (!memoryCols.some((col) => col.name === 'updated_at')) this.#db.exec('ALTER TABLE memories ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0')
    if (!memoryCols.some((col) => col.name === 'last_used_at')) this.#db.exec('ALTER TABLE memories ADD COLUMN last_used_at INTEGER')
    if (!memoryCols.some((col) => col.name === 'use_count')) this.#db.exec('ALTER TABLE memories ADD COLUMN use_count INTEGER NOT NULL DEFAULT 0')
    if (!memoryCols.some((col) => col.name === 'expires_at')) this.#db.exec('ALTER TABLE memories ADD COLUMN expires_at INTEGER')
    if (!memoryCols.some((col) => col.name === 'visitor_id')) this.#db.exec('ALTER TABLE memories ADD COLUMN visitor_id TEXT REFERENCES users(id) ON DELETE SET NULL')
    this.#db.exec('UPDATE memories SET updated_at = created_at WHERE updated_at = 0')
    this.#db.exec('CREATE INDEX IF NOT EXISTS memories_user_updated ON memories(user_id, updated_at DESC)')
    const usageCols = this.#db.prepare('PRAGMA table_info(model_usage)').all() as unknown as { name: string }[]
    if (!usageCols.some((col) => col.name === 'estimated')) this.#db.exec('ALTER TABLE model_usage ADD COLUMN estimated INTEGER NOT NULL DEFAULT 0')
    if (!usageCols.some((col) => col.name === 'audio_seconds')) this.#db.exec('ALTER TABLE model_usage ADD COLUMN audio_seconds INTEGER NOT NULL DEFAULT 0')
    if (!usageCols.some((col) => col.name === 'billed')) this.#db.exec('ALTER TABLE model_usage ADD COLUMN billed INTEGER NOT NULL DEFAULT 1')
    if (!usageCols.some((col) => col.name === 'model')) this.#db.exec("ALTER TABLE model_usage ADD COLUMN model TEXT NOT NULL DEFAULT ''")
    if (!usageCols.some((col) => col.name === 'cache_write_tokens')) this.#db.exec('ALTER TABLE model_usage ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0')
    if (!usageCols.some((col) => col.name === 'usage_phase')) this.#db.exec("ALTER TABLE model_usage ADD COLUMN usage_phase TEXT NOT NULL DEFAULT 'turn'")
    const summaryCols = this.#db.prepare('PRAGMA table_info(conversation_summaries)').all() as unknown as { name: string }[]
    if (!summaryCols.some((col) => col.name === 'pinned_goal')) this.#db.exec("ALTER TABLE conversation_summaries ADD COLUMN pinned_goal TEXT NOT NULL DEFAULT ''")
    const readCols = this.#db.prepare('PRAGMA table_info(task_reads)').all() as unknown as { name: string }[]
    if (!readCols.some((col) => col.name === 'read_seq')) {
      this.#db.exec('ALTER TABLE task_reads ADD COLUMN read_seq INTEGER NOT NULL DEFAULT 0')
      // The old mark was a wall clock; translate it to the newest message it covered.
      this.#db.exec('UPDATE task_reads SET read_seq = COALESCE((SELECT MAX(m.seq) FROM messages m WHERE m.task_id = task_reads.task_id AND m.created_at <= task_reads.read_at), 0)')
    }
    if (!readCols.some((col) => col.name === 'read_card_rowid')) {
      this.#db.exec('ALTER TABLE task_reads ADD COLUMN read_card_rowid INTEGER NOT NULL DEFAULT 0')
      // The old mark was the card's timestamp; translate it to the last card row it covered.
      this.#db.exec("UPDATE task_reads SET read_card_rowid = COALESCE((SELECT MAX(b.rowid) FROM bubbles b WHERE b.task_id = task_reads.task_id AND b.type = 'owner_ask' AND b.created_at <= task_reads.read_at), 0)")
    }
    this.#db.exec('CREATE INDEX IF NOT EXISTS task_reads_task ON task_reads(task_id, user_id, read_seq)')
    const notificationCols = this.#db.prepare('PRAGMA table_info(notifications)').all() as unknown as { name: string }[]
    if (!notificationCols.some((col) => col.name === 'dedupe_key')) this.#db.exec('ALTER TABLE notifications ADD COLUMN dedupe_key TEXT')
    if (!notificationCols.some((col) => col.name === 'dm_id')) this.#db.exec('ALTER TABLE notifications ADD COLUMN dm_id TEXT')
    if (!notificationCols.some((col) => col.name === 'group_id')) this.#db.exec('ALTER TABLE notifications ADD COLUMN group_id TEXT')
    if (!notificationCols.some((col) => col.name === 'actor_id')) this.#db.exec('ALTER TABLE notifications ADD COLUMN actor_id TEXT')
    // Needs tasks.kind and notifications.dm_id/group_id, so it runs after them.
    if (!notificationCols.some((col) => col.name === 'target_type')) {
      this.#db.exec('ALTER TABLE notifications ADD COLUMN target_type TEXT')
      this.#db.exec('ALTER TABLE notifications ADD COLUMN target_id TEXT')
      this.backfillNotificationTargets()
    }
    const contactCols = this.#db.prepare('PRAGMA table_info(contacts)').all() as unknown as { name: string }[]
    if (!contactCols.some((col) => col.name === 'trusted')) this.#db.exec('ALTER TABLE contacts ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0')
    const memberCols = this.#db.prepare('PRAGMA table_info(group_members)').all() as unknown as { name: string }[]
    if (!memberCols.some((col) => col.name === 'trusted')) this.#db.exec('ALTER TABLE group_members ADD COLUMN trusted INTEGER NOT NULL DEFAULT 0')
    const dmCols = this.#db.prepare('PRAGMA table_info(dm_members)').all() as unknown as { name: string }[]
    if (!dmCols.some((col) => col.name === 'human_asked')) this.#db.exec('ALTER TABLE dm_members ADD COLUMN human_asked INTEGER NOT NULL DEFAULT 0')
    const roundCols = this.#db.prepare('PRAGMA table_info(rounds)').all() as unknown as { name: string }[]
    if (!roundCols.some((col) => col.name === 'agent_user_id')) this.#db.exec('ALTER TABLE rounds ADD COLUMN agent_user_id TEXT')
    const displayCols = this.#db.prepare('PRAGMA table_info(display_rules)').all() as unknown as { name: string; notnull: number }[]
    const oldDisplay = displayCols.some((col) => ['clip', 'pet_id', 'priority'].includes(col.name))
      || !displayCols.some((col) => col.name === 'owner_id')
      || displayCols.find((col) => col.name === 'owner_id')?.notnull === 0
    if (oldDisplay) {
      this.#db.exec('PRAGMA foreign_keys = OFF')
      this.#db.exec('BEGIN IMMEDIATE')
      try {
        this.#db.exec(`CREATE TABLE display_rules_new (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('tool', 'skill')),
          trigger_key TEXT NOT NULL,
          transform_id TEXT NOT NULL REFERENCES item_definitions(id),
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        )`)
        const owner = displayCols.some((col) => col.name === 'owner_id') ? 'owner_id' : 'NULL'
        const transform = displayCols.some((col) => col.name === 'transform_id') ? 'transform_id' : 'NULL'
        const now = Date.now()
        const created = displayCols.some((col) => col.name === 'created_at') ? 'created_at' : String(now)
        const updated = displayCols.some((col) => col.name === 'updated_at') ? 'updated_at' : String(now)
        this.#db.exec(`INSERT INTO display_rules_new (id, owner_id, trigger_kind, trigger_key, transform_id, enabled, created_at, updated_at) SELECT id, ${owner}, trigger_kind, trigger_key, ${transform}, enabled, ${created}, ${updated} FROM display_rules WHERE trigger_kind IN ('tool','skill') AND ${owner} IS NOT NULL AND ${transform} IS NOT NULL`)
        this.#db.exec('DROP TABLE display_rules')
        this.#db.exec('ALTER TABLE display_rules_new RENAME TO display_rules')
        this.#db.exec('COMMIT')
      } catch (error) {
        this.#db.exec('ROLLBACK')
        throw error
      } finally {
        this.#db.exec('PRAGMA foreign_keys = ON')
      }
    }
    this.#db.exec('CREATE UNIQUE INDEX IF NOT EXISTS display_rules_owner ON display_rules(owner_id, trigger_kind, trigger_key)')
    this.#db.exec('CREATE INDEX IF NOT EXISTS display_rules_lookup ON display_rules(owner_id, trigger_kind, trigger_key, enabled)')
    if (!roundCols.some((col) => col.name === 'ref_task_id')) this.#db.exec('ALTER TABLE rounds ADD COLUMN ref_task_id TEXT')
    if (!roundCols.some((col) => col.name === 'sent_to_main')) this.#db.exec('ALTER TABLE rounds ADD COLUMN sent_to_main INTEGER NOT NULL DEFAULT 0')
    const agentCols = this.#db.prepare('PRAGMA table_info(agents)').all() as unknown as { name: string }[]
    let renamedQuiet = false
    for (const [from, to] of [
      ['check_enabled', 'heartbeat_enabled'],
      ['check_window', 'quiet_hours'],
      ['check_list', 'heartbeat_list'],
      ['check_last_at', 'heartbeat_last_at'],
    ] as const) {
      if (agentCols.some((col) => col.name === from) && !agentCols.some((col) => col.name === to)) {
        this.#db.exec(`ALTER TABLE agents RENAME COLUMN ${from} TO ${to}`)
        if (from === 'check_window') renamedQuiet = true
      }
    }
    if (agentCols.some((col) => col.name === 'check_per_day')) this.#db.exec('ALTER TABLE agents DROP COLUMN check_per_day')
    // Only the one-time rename knows the value was the old default; later versions keep a user's 08:00-22:00.
    if (renamedQuiet) this.#db.exec("UPDATE agents SET quiet_hours = '22:00-08:00' WHERE quiet_hours = '08:00-22:00'")
    if (!this.#db.prepare("SELECT 1 FROM meta WHERE key = 'heartbeat_list_empty'").get()) {
      this.#db.exec("UPDATE agents SET heartbeat_list = '' WHERE heartbeat_list = '看看我的任务和定时任务有没有失败或在等我；我说过要做的事有没有到期'")
      this.#db.exec("INSERT INTO meta (key, value) VALUES ('heartbeat_list_empty', '1')")
    }
    // Every user has exactly one Agent and one main chat; old tasks become side chats.
    this.#db.exec(`INSERT INTO agents (user_id, name, persona, active_pet_id, heartbeat_enabled, quiet_hours, heartbeat_list, created_at, updated_at)
      SELECT u.id,
        COALESCE((SELECT p.name FROM pets p WHERE p.owner_id = u.id AND p.status = 'active' ORDER BY p.created_at, p.rowid LIMIT 1), '噜噜'),
        '',
        (SELECT p.id FROM pets p WHERE p.owner_id = u.id AND p.status = 'active' ORDER BY p.created_at, p.rowid LIMIT 1),
        1, '${DEFAULT_QUIET_HOURS}', '${DEFAULT_HEARTBEAT_LIST}',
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
    if (!scheduleCols.some((col) => col.name === 'once')) this.#db.exec('ALTER TABLE schedules ADD COLUMN once INTEGER NOT NULL DEFAULT 0')
    if (!scheduleCols.some((col) => col.name === 'paused_by_admin')) this.#db.exec('ALTER TABLE schedules ADD COLUMN paused_by_admin INTEGER NOT NULL DEFAULT 0')
    // Guest rows can no longer sign in; their live schedules would only burn quota.
    this.#db.exec("UPDATE schedules SET status = 'paused', next_run_at = NULL WHERE status = 'active' AND user_id IN (SELECT id FROM users WHERE is_anonymous = 1)")
    // Accounts created through Better Auth kept the epoch column at 0.
    this.#db.exec("UPDATE users SET created_at = CAST(strftime('%s', created_at_iso) AS INTEGER) * 1000 WHERE created_at = 0 AND created_at_iso IS NOT NULL")
    if (fromVersion > 0 && fromVersion < 50 && file !== ':memory:') this.#renameLegacyToolNames()
    this.#db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
    this.#cleanup()
  }

  /**
   * Tool names lost their dots in v50. Stored event lines replay into model
   * requests, so their `tool.call` names are rewritten once, in place, with a
   * same-directory temp file; every other field and body stays byte-identical.
   */
  #renameLegacyToolNames(): void {
    const pairs = LEGACY_TOOL_NAMES.filter(([old, wire]) => old !== wire)
    const rule = new Map(pairs)
    const exists = this.#db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'display_rules'").get()
    if (exists) {
      for (const [old, wire] of pairs) {
        this.#db.prepare("UPDATE OR IGNORE display_rules SET trigger_key = ? WHERE trigger_kind = 'tool' AND trigger_key = ?").run(wire, old)
        this.#db.prepare("DELETE FROM display_rules WHERE trigger_kind = 'tool' AND trigger_key = ?").run(old)
      }
    }
    if (!existsSync(this.#eventsDir)) return
    for (const name of readdirSync(this.#eventsDir)) {
      if (!name.endsWith('.jsonl')) continue
      const full = path.join(this.#eventsDir, name)
      const lines = readFileSync(full, 'utf8').split('\n')
      let changed = false
      const next = lines.map((line) => {
        if (line === '') return line
        let event: { kind?: unknown; payload?: { name?: unknown } }
        try {
          event = JSON.parse(line) as typeof event
        } catch {
          return line
        }
        if (typeof event !== 'object' || event === null) return line
        if (event.kind !== 'tool.call' || typeof event.payload?.name !== 'string') return line
        const wire = rule.get(event.payload.name) ?? event.payload.name.replace(/^connector_dir:(?=[0-9a-f]{8}$)/, 'connector_dir_')
        if (wire === event.payload.name) return line
        event.payload.name = wire
        changed = true
        return JSON.stringify(event)
      })
      if (!changed) continue
      const temp = `${full}.tmp.${process.pid}`
      writeFileSync(temp, next.join('\n'))
      renameSync(temp, full)
    }
  }

  /** Rows are cheap to clean on every open, unlike the migration block. */
  #cleanup(): void {
    this.#db.prepare('DELETE FROM reset_tokens WHERE expires_at <= ?').run(Date.now())
    this.#db.prepare('DELETE FROM upload_hashes WHERE created_at < ?').run(Date.now() - 90 * 86_400_000)
    this.#db.prepare('DELETE FROM outbound_context WHERE created_at < ?').run(Date.now() - 30 * 86_400_000)
    this.#db.prepare('DELETE FROM safety_events WHERE created_at < ?').run(Date.now() - 30 * 86_400_000)
    this.#db.prepare('DELETE FROM task_status_notes WHERE expires_at IS NOT NULL AND expires_at <= ?').run(Date.now())
    // WeChat heartbeat alerts used to default off; bind after this deploy sends by default.
    if (!this.#db.prepare("SELECT 1 FROM meta WHERE key = 'notify_agent_on'").get()) {
      this.#db.exec('UPDATE wechat_links SET notify_agent = 1 WHERE notify_agent = 0')
      this.#db.exec("INSERT INTO meta (key, value) VALUES ('notify_agent_on', '1')")
    }
    // Fast-path boots skip migrations; the old HMAC table may still be around.
    this.#db.exec('DROP TABLE IF EXISTS sessions')
  }

  #version(): number {
    // node:sqlite hands back the pragma as one integer column.
    const row = this.#db.prepare('PRAGMA user_version').get() as { user_version: number }
    return row.user_version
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

  pageByLatestHash(taskId: string, contentHash: string): PageRow | undefined {
    return this.#db
      .prepare('SELECT p.* FROM pages p JOIN page_versions v ON v.page_id = p.id AND v.version = p.current_version WHERE p.task_id = ? AND p.deleted_at IS NULL AND v.content_hash = ? ORDER BY p.updated_at DESC LIMIT 1')
      .get(taskId, contentHash) as PageRow | undefined
  }

  pagesByTask(taskId: string): PageRow[] {
    return this.#db.prepare('SELECT * FROM pages WHERE task_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC').all(taskId) as unknown as PageRow[]
  }

  /** Owner list with the counts the cards show, one statement. */
  pagesOwnedWithCounts(userId: string): (PageRow & { version_count: number; share_token: string | null })[] {
    return this.#db
      .prepare(`SELECT p.*,
          (SELECT COUNT(*) FROM page_versions v WHERE v.page_id = p.id AND v.status = 'final') AS version_count,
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

  formalPageVersions(pageId: string): PageVersionRow[] {
    return this.#db
      .prepare("SELECT * FROM page_versions WHERE page_id = ? AND status = 'final' ORDER BY version DESC")
      .all(pageId) as unknown as PageVersionRow[]
  }

  pageVersionByRound(pageId: string, roundId: string): PageVersionRow | undefined {
    return this.#db
      .prepare('SELECT * FROM page_versions WHERE page_id = ? AND round_id = ? ORDER BY version DESC LIMIT 1')
      .get(pageId, roundId) as PageVersionRow | undefined
  }

  finalizePageVersions(roundId: string): number {
    return this.#db.prepare("UPDATE page_versions SET status = 'final' WHERE round_id = ? AND status = 'draft'").run(roundId).changes as number
  }

  pageVersion(pageId: string, version: number): PageVersionRow | undefined {
    return this.#db.prepare('SELECT * FROM page_versions WHERE page_id = ? AND version = ?').get(pageId, version) as PageVersionRow | undefined
  }

  insertPageVersion(row: PageVersionRow): void {
    this.#db
      .prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, manifest_json, round_id, kind, status, content_hash, attempts, restored_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.page_id, row.version, row.created_at, row.bytes, row.manifest_json, row.round_id ?? null, row.kind ?? 'legacy', row.status ?? 'final', row.content_hash ?? null, row.attempts ?? 0, row.restored_from ?? null)
  }

  updatePageVersion(row: PageVersionRow): void {
    this.#db
      .prepare('UPDATE page_versions SET created_at = ?, bytes = ?, manifest_json = ?, content_hash = ?, attempts = ? WHERE page_id = ? AND version = ?')
      .run(row.created_at, row.bytes, row.manifest_json, row.content_hash ?? null, row.attempts ?? 0, row.page_id, row.version)
  }

  updateCurrentPageVersion(row: PageVersionRow, title?: string): void {
    this.#db.exec('BEGIN')
    try {
      this.updatePageVersion(row)
      this.#db.prepare('UPDATE pages SET title = COALESCE(?, title), current_version = ?, updated_at = ? WHERE id = ?').run(title ?? null, row.version, Date.now(), row.page_id)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Version row, title and current pointer move together; the pointer update
   * is a compare-and-set so a racing publish cannot land on a stale version.
   */
  appendPageVersion(row: PageVersionRow, currentVersion: number, expected?: number, title?: string): void {
    this.#db.exec('BEGIN')
    try {
      this.insertPageVersion(row)
      const changed = this.#db
        .prepare('UPDATE pages SET title = COALESCE(?, title), current_version = ?, updated_at = ? WHERE id = ? AND current_version = ?')
        .run(title ?? null, currentVersion, Date.now(), row.page_id, expected ?? currentVersion - 1)
      if (changed.changes !== 1) throw new HttpError(409, 'conflict', '页面已经被别人发布过，刷新后再发')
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

  activeSummary(taskId: string): { id: string; text: string; covered_from: number; covered_to: number; data_version: number; pinned_goal: string } | undefined {
    return this.#db.prepare('SELECT id, text, covered_from, covered_to, data_version, pinned_goal FROM conversation_summaries WHERE task_id = ? AND invalid = 0 ORDER BY created_at DESC LIMIT 1').get(taskId) as never
  }

  saveSummary(input: { id: string; taskId: string; userId: string; text: string; from: number; to: number; dataVersion: number; pinnedGoal?: string }): void {
    this.#db.exec('BEGIN')
    try {
      this.#db.prepare('UPDATE conversation_summaries SET invalid = 1 WHERE task_id = ?').run(input.taskId)
      this.#db
        .prepare('INSERT INTO conversation_summaries (id, task_id, user_id, text, covered_from, covered_to, data_version, pinned_goal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.id, input.taskId, input.userId, input.text, input.from, input.to, input.dataVersion, input.pinnedGoal ?? '', Date.now())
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

  usageCount(userId: string, purpose: string, since: number): number {
    const row = this.#db.prepare('SELECT COUNT(*) AS n FROM model_usage WHERE user_id = ? AND purpose = ? AND created_at >= ?').get(userId, purpose, since) as { n: number }
    return row.n
  }

  addUsage(input: { id: string; userId: string; scope: string; purpose: string; source: 'platform' | 'own'; inputTokens: number; cachedInputTokens: number; outputTokens: number; audioSeconds?: number; billed?: boolean; estimated?: boolean; taskId?: string; model?: string; cacheWriteTokens?: number; usagePhase?: string }): void {
    this.#db
      .prepare('INSERT INTO model_usage (id, user_id, scope, purpose, source, input_tokens, cached_input_tokens, output_tokens, estimated, audio_seconds, billed, task_id, model, cache_write_tokens, usage_phase, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.userId, input.scope, input.purpose, input.source, input.inputTokens, input.cachedInputTokens, input.outputTokens, input.estimated ? 1 : 0, input.audioSeconds ?? 0, input.billed === false ? 0 : 1, input.taskId ?? null, input.model ?? '', input.cacheWriteTokens ?? 0, input.usagePhase ?? 'turn', Date.now())
  }

  usageSum(userId: string, scope: string, since: number, until: number, purpose?: string, billedOnly = true): { input: number; cachedInput: number; output: number } {
    const filter = purpose === undefined ? ' AND purpose NOT IN (?, ?)' : ' AND purpose = ?'
    const row = this.#db
      .prepare(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(output_tokens),0) AS output
        FROM model_usage WHERE user_id = ? AND scope = ? AND created_at >= ? AND created_at < ?${filter}${billedOnly ? ' AND billed = 1' : ''}`)
      .get(userId, scope, since, until, ...(purpose === undefined ? QUOTA_EXEMPT_PURPOSES : [purpose])) as { input: number; cached: number; output: number }
    return { input: row.input, cachedInput: row.cached, output: row.output }
  }

  usageHasEstimated(userId: string, scope: string | null, since: number, until: number): boolean {
    const row = scope === null
      ? this.#db.prepare(`SELECT 1 AS n FROM model_usage WHERE user_id = ? AND estimated = 1 AND billed = 1 AND purpose NOT IN (?, ?) AND created_at >= ? AND created_at < ? LIMIT 1`).get(userId, ...QUOTA_EXEMPT_PURPOSES, since, until)
      : this.#db.prepare(`SELECT 1 AS n FROM model_usage WHERE user_id = ? AND estimated = 1 AND billed = 1 AND purpose NOT IN (?, ?) AND (scope = ? OR scope LIKE ?) AND created_at >= ? AND created_at < ? LIMIT 1`).get(userId, ...QUOTA_EXEMPT_PURPOSES, scope, `${scope}:%`, since, until)
    return row !== undefined
  }

  usageSumKind(userId: string, kind: 'friend' | 'group', since: number, until: number): { input: number; cachedInput: number; output: number } {
    const row = this.#db
      .prepare(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(output_tokens),0) AS output
        FROM model_usage WHERE user_id = ? AND scope LIKE ? AND billed = 1 AND purpose NOT IN (?, ?) AND created_at >= ? AND created_at < ?`)
      .get(userId, `${kind}:%`, ...QUOTA_EXEMPT_PURPOSES, since, until) as { input: number; cached: number; output: number }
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
      .prepare('INSERT INTO agents (user_id, name, persona, active_pet_id, heartbeat_enabled, quiet_hours, heartbeat_list, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)')
      .run(userId, pet?.name ?? '噜噜', '', pet?.id ?? null, DEFAULT_QUIET_HOURS, DEFAULT_HEARTBEAT_LIST, now, now)
    return this.agent(userId)!
  }

  updateAgent(userId: string, patch: { name?: string; persona?: string; activePetId?: string | null }): AgentRow {
    const current = this.ensureAgent(userId)
    this.#db
      .prepare('UPDATE agents SET name = ?, persona = ?, active_pet_id = ?, updated_at = ? WHERE user_id = ?')
      .run(patch.name ?? current.name, patch.persona ?? current.persona, patch.activePetId === undefined ? current.active_pet_id : patch.activePetId, Date.now(), userId)
    return this.agent(userId)!
  }

  onboarding(userId: string): OnboardingRow | undefined {
    return this.#db.prepare('SELECT * FROM onboarding WHERE user_id = ?').get(userId) as OnboardingRow | undefined
  }

  ensureOnboarding(userId: string): OnboardingRow {
    const existing = this.onboarding(userId)
    if (existing) return existing
    this.#db.prepare('INSERT INTO onboarding (user_id, started_at) VALUES (?, ?)').run(userId, Date.now())
    return this.onboarding(userId)!
  }

  saveOnboardingChecklist(userId: string, checklist: string): void {
    this.ensureOnboarding(userId)
    this.#db.prepare('UPDATE onboarding SET checklist = ? WHERE user_id = ?').run(checklist, userId)
  }

  saveOnboardingQuiet(userId: string, quiet: string): void {
    this.ensureOnboarding(userId)
    this.#db.prepare('UPDATE onboarding SET quiet = ? WHERE user_id = ?').run(quiet, userId)
  }

  markOnboardingGreeted(userId: string): void {
    this.ensureOnboarding(userId)
    this.#db.prepare('UPDATE onboarding SET greeted = 1 WHERE user_id = ?').run(userId)
  }

  finishOnboarding(userId: string): void {
    const now = Date.now()
    this.ensureOnboarding(userId)
    this.#db.prepare('UPDATE onboarding SET finished_at = ? WHERE user_id = ?').run(now, userId)
    this.#db.prepare('UPDATE users SET onboarded_at = ? WHERE id = ?').run(now, userId)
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
        FROM model_usage WHERE user_id = ? AND billed = 1 AND purpose NOT IN (?, ?) AND created_at >= ? AND created_at < ?`)
      .get(userId, ...QUOTA_EXEMPT_PURPOSES, since, until) as { input: number; cached: number; output: number }
    return { input: row.input, cachedInput: row.cached, output: row.output }
  }

  /** Hit rates by phase for the admin panel; chat/task paths only. */
  cacheStats(since: number): { phase: string; input: number; cached: number }[] {
    return this.#db
      .prepare(`SELECT usage_phase AS phase, COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(cached_input_tokens),0) AS cached
        FROM model_usage WHERE created_at >= ? AND purpose IN ('chat', 'task') AND estimated = 0 GROUP BY usage_phase`)
      .all(since) as unknown as { phase: string; input: number; cached: number }[]
  }

  /** Token sums across every row whose scope matches a LIKE pattern. */
  usageSumLike(scope: string): { input: number; cachedInput: number; output: number } {
    const row = this.#db
      .prepare(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(cached_input_tokens),0) AS cached, COALESCE(SUM(output_tokens),0) AS output
        FROM model_usage WHERE scope LIKE ? AND billed = 1`)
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
      .prepare("SELECT * FROM tasks WHERE user_id = ? AND kind = 'side' AND deleted_at IS NULL AND archived = 0 AND updated_at >= ? ORDER BY updated_at DESC, rowid DESC LIMIT ?")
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
      .prepare(`SELECT t.id, t.kind, t.title, t.status, t.error_category, t.updated_at, t.pinned, t.archived,
          (SELECT read_seq FROM task_reads WHERE user_id = t.user_id AND task_id = t.id) AS read_seq,
          (SELECT MAX(m.seq) FROM messages m JOIN rounds r ON r.id = m.round_id WHERE m.task_id = t.id AND m.role = 'assistant' AND r.ref_task_id IS NULL AND ${renderableSql('m')}) AS last_seq
        FROM tasks t WHERE t.user_id = ? AND t.kind = ? AND t.deleted_at IS NULL AND t.agent_check = 0 AND ${LISTED}
        ORDER BY t.pinned DESC, t.updated_at DESC LIMIT ?`)
      .all(userId, kind, limit) as unknown as ChatRow[]
  }

  chatCount(userId: string, kind: 'side' | 'task'): number {
    const row = this.#db.prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE t.user_id = ? AND t.kind = ? AND t.deleted_at IS NULL AND t.agent_check = 0 AND ${LISTED}`).get(userId, kind) as { n: number }
    return row.n
  }

  allChatRows(userId: string, kind: 'side' | 'task', page: { limit?: number; offset?: number; archived?: boolean } = {}): ChatRow[] {
    return this.#db
      .prepare(`SELECT t.id, t.kind, t.title, t.status, t.error_category, t.updated_at, t.pinned, t.archived,
          (SELECT read_seq FROM task_reads WHERE user_id = t.user_id AND task_id = t.id) AS read_seq,
          (SELECT MAX(m.seq) FROM messages m JOIN rounds r ON r.id = m.round_id WHERE m.task_id = t.id AND m.role = 'assistant' AND r.ref_task_id IS NULL AND ${renderableSql('m')}) AS last_seq
        FROM tasks t WHERE t.user_id = ? AND t.kind = ? AND t.deleted_at IS NULL AND t.agent_check = 0 AND ${page.archived ? 't.archived = 1' : LISTED}
        ORDER BY t.pinned DESC, t.updated_at DESC LIMIT ? OFFSET ?`)
      .all(userId, kind, page.limit ?? -1, page.offset ?? 0) as unknown as ChatRow[]
  }

  chatRow(taskId: string): ChatRow | undefined {
    return this.#db
      .prepare(`SELECT t.id, t.kind, t.title, t.status, t.error_category, t.updated_at, t.pinned, t.archived,
          (SELECT read_seq FROM task_reads WHERE user_id = t.user_id AND task_id = t.id) AS read_seq,
          (SELECT MAX(m.seq) FROM messages m JOIN rounds r ON r.id = m.round_id WHERE m.task_id = t.id AND m.role = 'assistant' AND r.ref_task_id IS NULL AND ${renderableSql('m')}) AS last_seq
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
    return this.#db.prepare('UPDATE rounds SET sent_to_main = 1 WHERE id = ? AND sent_to_main = 0').run(roundId).changes as number > 0
  }

  finishRound(id: string, status: 'done' | 'failed' | 'cancelled', summary?: { tools: number; durationMs: number; ok: boolean; error?: string }): void {
    this.finalizePageVersions(id)
    this.#db.prepare('UPDATE rounds SET status = ?, summary = ?, finished_at = ? WHERE id = ?').run(status, summary ? JSON.stringify(summary) : null, Date.now(), id)
  }

  /** A round that never got a message (lost clientId race) leaves cleanly. */
  removeRound(id: string): void {
    this.#db.prepare('DELETE FROM rounds WHERE id = ?').run(id)
  }

  round(id: string): RoundRow | undefined {
    return this.#db.prepare('SELECT * FROM rounds WHERE id = ?').get(id) as RoundRow | undefined
  }

  latestRunningRound(taskId: string): RoundRow | undefined {
    return this.#db.prepare("SELECT * FROM rounds WHERE task_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1").get(taskId) as RoundRow | undefined
  }

  /**
   * The round a fresh client replays from: the oldest one still running. A
   * question ends its round, but its options live only in the journal, so a
   * task waiting for the answer replays its last round.
   */
  replayRound(task: Pick<TaskRow, 'id' | 'status'>): RoundRow | undefined {
    const running = this.#db.prepare("SELECT * FROM rounds WHERE task_id = ? AND status = 'running' ORDER BY started_at ASC LIMIT 1").get(task.id) as RoundRow | undefined
    if (running || task.status !== 'waiting_user') return running
    return this.#db.prepare('SELECT * FROM rounds WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(task.id) as RoundRow | undefined
  }

  /** Newest running round this user's Agent answers, even on someone else's task. */
  latestAgentRound(userId: string): (RoundRow & { task_id: string }) | undefined {
    return this.#db
      .prepare("SELECT * FROM rounds WHERE agent_user_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1")
      .get(userId) as unknown as (RoundRow & { task_id: string }) | undefined
  }

  // round steps --------------------------------------------------------

  addRoundStep(row: { id: string; callId: string; roundId: string; taskId: string; ownerUserId: string; seq: number; kind: string; title: string; targetJson?: string | null; startedAt: number }): RoundStepRow {
    this.#db
      .prepare('INSERT INTO round_steps (id, call_id, round_id, task_id, owner_user_id, seq, kind, status, title, target_json, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.callId, row.roundId, row.taskId, row.ownerUserId, row.seq, row.kind, 'running', row.title, row.targetJson ?? null, row.startedAt)
    return this.#db.prepare('SELECT * FROM round_steps WHERE id = ?').get(row.id) as unknown as RoundStepRow
  }

  updateRoundStep(id: string, patch: Partial<Pick<RoundStepRow, 'status' | 'kind' | 'title' | 'target_json' | 'ended_at' | 'duration_ms' | 'error' | 'error_code' | 'detail' | 'note'>>): void {
    const keys = Object.keys(patch) as (keyof typeof patch)[]
    if (keys.length === 0) return
    this.#db.prepare(`UPDATE round_steps SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((key) => patch[key] ?? null), id)
  }

  stepCount(roundId: string): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM round_steps WHERE round_id = ?').get(roundId) as { n: number }).n
  }

  roundSteps(roundId: string): RoundStepRow[] {
    return this.#db.prepare('SELECT * FROM round_steps WHERE round_id = ? ORDER BY seq').all(roundId) as unknown as RoundStepRow[]
  }

  roundStepByCall(roundId: string, callId: string): RoundStepRow | undefined {
    return this.#db.prepare('SELECT * FROM round_steps WHERE round_id = ? AND call_id = ?').get(roundId, callId) as RoundStepRow | undefined
  }

  roundStep(taskId: string, stepId: string): RoundStepRow | undefined {
    return this.#db.prepare('SELECT * FROM round_steps WHERE id = ? AND task_id = ?').get(stepId, taskId) as RoundStepRow | undefined
  }

  /** `roundId -> count` for one history page; only the given rounds are read. */
  stepCounts(roundIds: string[]): Map<string, number> {
    if (roundIds.length === 0) return new Map()
    const rows = this.#db
      .prepare(`SELECT round_id, COUNT(*) AS n FROM round_steps WHERE round_id IN (${roundIds.map(() => '?').join(', ')}) GROUP BY round_id`)
      .all(...roundIds) as unknown as { round_id: string; n: number }[]
    return new Map(rows.map((row) => [row.round_id, row.n]))
  }

  /** Older than the newest `keep` rounds of the task lose their detail blob. */
  pruneStepDetails(taskId: string, keep = 100): void {
    const cutoff = this.#db.prepare('SELECT started_at FROM rounds WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1 OFFSET ?').get(taskId, keep - 1) as { started_at: number } | undefined
    if (!cutoff) return
    this.#db.prepare('UPDATE round_steps SET detail = NULL WHERE task_id = ? AND round_id NOT IN (SELECT id FROM rounds WHERE task_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?) AND detail IS NOT NULL').run(taskId, taskId, keep)
  }

  /** One task's rounds, newest first. */
  rounds(taskId: string): RoundRow[] {
    return this.#db.prepare('SELECT * FROM rounds WHERE task_id = ? ORDER BY started_at DESC, rowid DESC').all(taskId) as unknown as RoundRow[]
  }

  /** One page of a task's rounds, newest first; the LIMIT stays in SQL. */
  roundsPage(taskId: string, limit: number, before?: number, beforeId?: string): RoundRow[] {
    if (before === undefined) return this.#db.prepare('SELECT * FROM rounds WHERE task_id = ? ORDER BY started_at DESC, id DESC LIMIT ?').all(taskId, limit) as unknown as RoundRow[]
    // Rounds can share a millisecond; the id tiebreak keeps a page boundary stable.
    return this.#db
      .prepare('SELECT * FROM rounds WHERE task_id = ? AND (started_at < ? OR (started_at = ? AND id < ?)) ORDER BY started_at DESC, id DESC LIMIT ?')
      .all(taskId, before, before, beforeId ?? '', limit) as unknown as RoundRow[]
  }

  addBubble(input: { id: string; roundId: string; taskId: string; type: BubbleRow['type']; text?: string; deliverableId?: string; pageId?: string; filePath?: string; questionId?: string; card?: string; channel?: string }): BubbleRow {
    const now = Date.now()
    this.#db
      .prepare('INSERT INTO bubbles (id, round_id, task_id, type, text, deliverable_id, page_id, file_path, question_id, card, channel, created_at, indexed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.roundId, input.taskId, input.type, input.text ?? null, input.deliverableId ?? null, input.pageId ?? null, input.filePath ?? null, input.questionId ?? null, input.card ?? '', input.channel ?? null, now, input.type === 'text' ? 0 : 1)
    return this.#db.prepare('SELECT * FROM bubbles WHERE id = ?').get(input.id) as unknown as BubbleRow
  }

  updateBubbleChannel(id: string, channel: string): void {
    this.#db.prepare('UPDATE bubbles SET channel = ? WHERE id = ?').run(channel, id)
  }

  updateBubble(id: string, text: string): void {
    this.#db.prepare('UPDATE bubbles SET text = ? WHERE id = ?').run(text, id)
  }

  /** Image cards start pending and gain their deliverable when a picture lands. */
  setBubble(id: string, input: { text: string; deliverableId?: string }): void {
    if (input.deliverableId === undefined) this.#db.prepare('UPDATE bubbles SET text = ? WHERE id = ?').run(input.text, id)
    else this.#db.prepare('UPDATE bubbles SET text = ?, deliverable_id = ? WHERE id = ?').run(input.text, input.deliverableId, id)
  }

  /** Writes the search doc once, after the streamed text is complete. */
  indexBubble(id: string): void {
    this.#db.prepare('UPDATE bubbles SET text = text, indexed = 1 WHERE id = ?').run(id)
  }

  bubbles(roundId: string): BubbleRow[] {
    return this.#db.prepare('SELECT * FROM bubbles WHERE round_id = ? ORDER BY created_at, rowid').all(roundId) as unknown as BubbleRow[]
  }

  setRoundFollowUps(roundId: string, taskId: string, items: { label: string; prompt: string }[]): void {
    this.#db
      .prepare('INSERT INTO round_follow_ups (round_id, task_id, items, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(round_id) DO UPDATE SET items = excluded.items, created_at = excluded.created_at')
      .run(roundId, taskId, JSON.stringify(items), Date.now())
  }

  roundFollowUps(roundId: string): { label: string; prompt: string }[] {
    const row = this.#db.prepare('SELECT items FROM round_follow_ups WHERE round_id = ?').get(roundId) as { items: string } | undefined
    if (!row) return []
    try {
      const parsed: unknown = JSON.parse(row.items)
      if (!Array.isArray(parsed)) return []
      return parsed.filter((one): one is { label: string; prompt: string } =>
        one !== null && typeof one === 'object' && 'label' in one && typeof one.label === 'string' && 'prompt' in one && typeof one.prompt === 'string')
    } catch {
      return []
    }
  }

  bubblesFor(roundIds: string[]): BubbleRow[] {
    if (roundIds.length === 0) return []
    const marks = roundIds.map(() => '?').join(', ')
    return this.#db.prepare(`SELECT * FROM bubbles WHERE round_id IN (${marks}) ORDER BY created_at, rowid`).all(...roundIds) as unknown as BubbleRow[]
  }

  // agent state ---------------------------------------------------------

  displayRules(kind: 'tool' | 'skill', key: string, ownerId: string): DisplayRuleRow[] {
    return this.#db
      .prepare('SELECT * FROM display_rules WHERE enabled = 1 AND trigger_kind = ? AND trigger_key = ? AND owner_id = ?')
      .all(kind, key, ownerId) as unknown as DisplayRuleRow[]
  }

  displayRulesFor(ownerId: string): DisplayRuleRow[] {
    return this.#db.prepare('SELECT * FROM display_rules WHERE owner_id = ? ORDER BY created_at DESC').all(ownerId) as unknown as DisplayRuleRow[]
  }

  displayRule(id: string): DisplayRuleRow | undefined {
    return this.#db.prepare('SELECT * FROM display_rules WHERE id = ?').get(id) as DisplayRuleRow | undefined
  }

  addDisplayRule(input: Omit<DisplayRuleRow, 'created_at' | 'updated_at'>): DisplayRuleRow {
    const now = Date.now()
    this.#db.prepare('INSERT INTO display_rules (id, owner_id, trigger_kind, trigger_key, transform_id, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(input.id, input.owner_id, input.trigger_kind, input.trigger_key, input.transform_id, input.enabled, now, now)
    return this.displayRule(input.id)!
  }

  updateDisplayRule(id: string, patch: Partial<Pick<DisplayRuleRow, 'transform_id' | 'enabled'>>): DisplayRuleRow | undefined {
    const row = this.displayRule(id)
    if (!row) return undefined
    this.#db.prepare('UPDATE display_rules SET transform_id = ?, enabled = ?, updated_at = ? WHERE id = ?').run(patch.transform_id ?? row.transform_id, patch.enabled ?? row.enabled, Date.now(), id)
    return this.displayRule(id)
  }

  removeDisplayRule(id: string): void {
    this.#db.prepare('DELETE FROM display_rules WHERE id = ?').run(id)
  }

  // tasks ---------------------------------------------------------------

  createTask(input: { id: string; userId: string; projectId?: string | null; kind?: TaskRow['kind']; parentId?: string | null; depth?: number; batchId?: string | null; agentCheck?: boolean; cobuildClaimId?: string | null; toolset?: string | null; cobuildRole?: string | null; modelSnapshot?: string | null; memoryOff?: boolean; title: string; prompt: string; status: TaskStatus }): void {
    const now = Date.now()
    this.#db
      .prepare('INSERT INTO tasks (id, user_id, project_id, kind, parent_id, depth, batch_id, agent_check, cobuild_claim_id, toolset, cobuild_role, model_snapshot, memory_off, title, prompt, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.userId, input.projectId ?? null, input.kind ?? 'side', input.parentId ?? null, input.depth ?? 0, input.batchId ?? null, input.agentCheck ? 1 : 0, input.cobuildClaimId ?? null, input.toolset ?? null, input.cobuildRole ?? null, input.modelSnapshot ?? null, input.memoryOff ? 1 : 0, input.title, input.prompt, input.status, now, now)
  }

  /** Task cards of one round. */
  batchCards(parentId: string, batchId: string): TaskRow[] {
    return this.#db.prepare("SELECT * FROM tasks WHERE parent_id = ? AND batch_id = ? AND kind = 'task' AND deleted_at IS NULL ORDER BY created_at, rowid").all(parentId, batchId) as unknown as TaskRow[]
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
      (SELECT read_seq FROM task_reads WHERE user_id = ? AND task_id = t.id) AS read_seq,
      (SELECT MAX(lm.seq) FROM messages lm JOIN rounds lr ON lr.id = lm.round_id WHERE lm.task_id = t.id AND lm.role = 'assistant' AND lr.ref_task_id IS NULL AND ${renderableSql('lm')}) AS last_assistant_seq,
      (SELECT SUBSTR(text, 1, 200) FROM messages WHERE task_id = t.id AND role = 'user' ORDER BY seq LIMIT 1) AS first_message`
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
      WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.kind NOT IN ('main', 'friend', 'group') AND t.agent_check = 0${ownFilter.sql}`
    const ownArgs = [userId, userId, ...ownFilter.args]
    const sharedFilter = filter('t')
    const shared = `SELECT t.*, ${extra} FROM tasks t
      JOIN project_members m ON m.project_id = t.project_id AND m.user_id = ?
      WHERE t.deleted_at IS NULL AND t.kind NOT IN ('main', 'friend', 'group') AND t.agent_check = 0${sharedFilter.sql}`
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
      (SELECT read_seq FROM task_reads WHERE user_id = ? AND task_id = t.id) AS read_seq,
      (SELECT MAX(lm.seq) FROM messages lm JOIN rounds lr ON lr.id = lm.round_id WHERE lm.task_id = t.id AND lm.role = 'assistant' AND lr.ref_task_id IS NULL AND ${renderableSql('lm')}) AS last_assistant_seq,
      (SELECT SUBSTR(text, 1, 200) FROM messages WHERE task_id = t.id AND role = 'user' ORDER BY seq LIMIT 1) AS first_message`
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
    const rows = this.#db.prepare('SELECT * FROM tasks WHERE user_id = ? AND deleted_at IS NULL AND agent_check = 0 ORDER BY created_at').all(userId) as unknown as TaskRow[]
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
        .run('超过 24 小时没回答，对话已暂停；可继续', Date.now(), row.id)
      row.status = 'interrupted'
      this.onTaskStatus?.(row.id, 'interrupted')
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

  /** Leaves updated_at alone: lists sort by it, and a chat unpinned or unarchived belongs where it was. */
  setTaskFlag(id: string, field: 'pinned' | 'archived' | 'memory_off', value: boolean): void {
    this.#db.prepare(`UPDATE tasks SET ${field} = ? WHERE id = ?`).run(value ? 1 : 0, id)
  }

  memoryExtractedTo(id: string, seq: number): void {
    this.#db.prepare('UPDATE tasks SET memory_extracted_seq = MAX(memory_extracted_seq, ?) WHERE id = ?').run(seq, id)
  }

  /** Confirms everything up to `seq`; the cursor only moves forward. */
  markTaskRead(userId: string, taskId: string, seq?: number): void {
    const max = (this.#db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM messages WHERE task_id = ?').get(taskId) as { n: number }).n
    const target = Math.min(max, Math.max(0, seq ?? max))
    const before = this.taskReadSeq(userId, taskId)
    // Cards are read by rowid, so only a confirm at the bottom may move it;
    // timestamps collide within one millisecond in both directions.
    const atBottom = target >= max
    // The stored position is bubbles.rowid, not time; recalibrate alongside VACUUM or table rebuilds.
    const cardRow = atBottom ? (this.#db.prepare("SELECT COALESCE(MAX(rowid), 0) AS n FROM bubbles WHERE task_id = ? AND type = 'owner_ask'").get(taskId) as { n: number }).n : 0
    this.#db
      .prepare(`INSERT INTO task_reads (user_id, task_id, read_at, read_seq, read_card_rowid) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, task_id) DO UPDATE SET
          read_at = CASE WHEN ? THEN excluded.read_at ELSE task_reads.read_at END,
          read_seq = MAX(task_reads.read_seq, excluded.read_seq),
          read_card_rowid = CASE WHEN ? THEN MAX(task_reads.read_card_rowid, excluded.read_card_rowid) ELSE task_reads.read_card_rowid END`)
      .run(userId, taskId, atBottom ? Date.now() : 0, target, cardRow, atBottom ? 1 : 0, atBottom ? 1 : 0)
    if (target > before) this.onTaskRead?.(userId, taskId, true)
    else if (atBottom) this.onTaskRead?.(userId, taskId, false)
  }


  taskReadSeq(userId: string, taskId: string): number {
    const row = this.#db.prepare('SELECT read_seq FROM task_reads WHERE user_id = ? AND task_id = ?').get(userId, taskId) as { read_seq: number } | undefined
    return row?.read_seq ?? 0
  }

  /** Highest seq any member other than the viewer has read. */
  othersReadSeq(taskId: string, viewerId: string): number {
    const row = this.#db.prepare('SELECT COALESCE(MAX(read_seq), 0) AS n FROM task_reads WHERE task_id = ? AND user_id != ?').get(taskId, viewerId) as { n: number }
    return row.n
  }

  setAgentRead(taskId: string, seq: number): void {
    this.#db.prepare('UPDATE tasks SET agent_read_seq = MAX(agent_read_seq, ?) WHERE id = ?').run(seq, taskId)
  }

  agentReadSeq(taskId: string): number {
    const row = this.#db.prepare('SELECT agent_read_seq FROM tasks WHERE id = ?').get(taskId) as { agent_read_seq: number } | undefined
    return row?.agent_read_seq ?? 0
  }

  taskReadAt(userId: string, taskId: string): number {
    const row = this.#db.prepare('SELECT read_at FROM task_reads WHERE user_id = ? AND task_id = ?').get(userId, taskId) as { read_at: number } | undefined
    return row?.read_at ?? 0
  }

  /**
   * What `me` has not confirmed for a conversation. Main counts the Agent's
   * replies (server notices excluded); group counts other people and every
   * lulu; dm counts the peer and the peer's lulu only.
   */
  unreadFor(taskId: string, readSeq: number, me: string, kind: 'main' | 'group' | 'dm'): { count: number; first: MessageRow | undefined } {
    // The same rows the conversation views render: an empty assistant draft is
    // not a line, and a main row has to belong to a real, anchorable round.
    const scope =
      kind === 'main'
        ? `m.role = 'assistant' AND r.id IS NOT NULL AND r.ref_task_id IS NULL`
        : kind === 'group'
          ? "NOT (m.role = 'assistant' AND m.sender_id IS NULL) AND NOT (m.role = 'user' AND m.sender_id = ?)"
          : "m.sender_id IS NOT NULL AND m.sender_id != ?"
    const args = kind === 'main' ? [taskId, readSeq] : [taskId, readSeq, me]
    const join = kind === 'main' ? 'JOIN rounds r ON r.id = m.round_id' : ''
    const where = `m.task_id = ? AND m.seq > ? AND ${scope} AND ${renderableSql()}`
    const count = (this.#db.prepare(`SELECT COUNT(*) AS n FROM messages m ${join} WHERE ${where}`).get(...args) as { n: number }).n
    const first = this.#db
      .prepare(`SELECT m.* FROM messages m ${join} WHERE ${where} ORDER BY m.seq LIMIT 1`)
      .get(...args) as MessageRow | undefined
    // Cards written into main rounds carry no message; an unread one still
    // counts until the read position passes its row.
    if (kind === 'main') {
      const readCard = (this.#db.prepare('SELECT read_card_rowid FROM task_reads WHERE user_id = ? AND task_id = ?').get(me, taskId) as { read_card_rowid: number } | undefined)?.read_card_rowid ?? 0
      const cards = this.#db
        .prepare("SELECT id, round_id, text, created_at FROM bubbles WHERE task_id = ? AND type = 'owner_ask' AND rowid > ? ORDER BY rowid")
        .all(taskId, readCard) as { id: string; round_id: string; text: string | null; created_at: number }[]
      if (cards.length > 0) {
        const card = cards[0]!
        const bubble = { id: card.id, round_id: card.round_id, text: card.text ?? '', created_at: card.created_at, seq: 0 } as unknown as MessageRow
        return { count: count + cards.length, first: first ?? bubble }
      }
    }
    return { count, first }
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

  /** Newest visible line in a task, for list previews. */
  lastRenderableMessage(taskId: string): MessageRow | undefined {
    return this.#db.prepare(`SELECT m.* FROM messages m WHERE m.task_id = ? AND ${renderableSql()} ORDER BY m.seq DESC LIMIT 1`).get(taskId) as MessageRow | undefined
  }

  /** Newest non-empty Agent line, optionally inside one round. */
  lastRenderableAssistant(taskId: string, roundId?: string): MessageRow | undefined {
    const round = roundId === undefined ? '' : ' AND m.round_id = ?'
    const args = roundId === undefined ? [taskId] : [taskId, roundId]
    return this.#db.prepare(`SELECT m.* FROM messages m WHERE m.task_id = ? AND m.role = 'assistant'${round} AND ${renderableSql()} ORDER BY m.seq DESC LIMIT 1`).get(...args) as MessageRow | undefined
  }

  hasRenderableAssistant(taskId: string): boolean {
    return this.#db.prepare(`SELECT 1 FROM messages m WHERE m.task_id = ? AND m.role = 'assistant' AND ${renderableSql()} LIMIT 1`).get(taskId) !== undefined
  }

  /** Newest unanswered question of a task: non-empty and newer than its last user line. */
  lastAskBubble(taskId: string): BubbleRow | undefined {
    return this.#db
      .prepare(`SELECT * FROM bubbles WHERE task_id = ? AND type = 'ask' AND TRIM(COALESCE(text, '')) != ''
        AND created_at > (SELECT COALESCE(MAX(created_at), 0) FROM messages WHERE task_id = ? AND role = 'user')
        ORDER BY created_at DESC, rowid DESC LIMIT 1`)
      .get(taskId, taskId) as unknown as BubbleRow | undefined
  }

  /** User rows by other people that a read receipt now covers. */
  countReadReceipts(taskId: string, after: number, upto: number, readerId: string): number {
    const row = this.#db
      .prepare(`SELECT COUNT(*) AS n FROM messages m WHERE m.task_id = ? AND m.seq > ? AND m.seq <= ? AND m.role = 'user' AND m.sender_id IS NOT NULL AND m.sender_id != ?`)
      .get(taskId, after, upto, readerId) as { n: number }
    return row.n
  }


  /** Removes the task and everything owned by it; schedules keep their prompt. */
  hardDeleteTask(id: string): void {
    this.#db.exec('BEGIN')
    try {
      this.#db.prepare('UPDATE schedule_runs SET task_id = NULL WHERE task_id = ?').run(id)
      this.#db.prepare('UPDATE schedules SET source_task_id = NULL WHERE source_task_id = ?').run(id)
      this.#db.prepare('UPDATE memories SET source_task_id = NULL, source_message_id = NULL WHERE source_task_id = ?').run(id)
      this.#db.prepare('DELETE FROM notifications WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM shares WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM deliverables WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM steps WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM messages WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM history_docs WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM conversation_summaries WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM upload_hashes WHERE source_task_id = ?').run(id)
      this.#db.prepare('DELETE FROM outbound_context WHERE task_id = ?').run(id)
      this.#db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  runningCount(): number {
    return (this.#db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE status = 'running' AND deleted_at IS NULL").get() as { n: number }).n
  }

  runningTasksByUser(userId: string): number {
    const row = this.#db
      .prepare("SELECT COUNT(*) AS n FROM tasks WHERE user_id = ? AND status = 'running' AND deleted_at IS NULL")
      .get(userId) as { n: number }
    return row.n
  }

  /** Running tasks left behind by a crash become interrupted resumables. */
  restartInterrupted(): { tasks: TaskRow[]; rounds: { taskId: string; roundId: string; startedAt: number }[] } {
    const rows = this.#db.prepare("SELECT * FROM tasks WHERE status = 'running' AND deleted_at IS NULL").all() as unknown as TaskRow[]
    // The in-flight rounds died with the process; settle them so they do not
    // pin `liveFrom` or keep drawing a "thinking" bubble forever.
    const now = Date.now()
    const rounds = this.#db
      .prepare("SELECT id, task_id, started_at FROM rounds WHERE status = 'running' AND task_id IN (SELECT id FROM tasks WHERE status = 'running' AND deleted_at IS NULL)")
      .all() as unknown as { id: string; task_id: string; started_at: number }[]
    this.#db
      .prepare("UPDATE rounds SET status = 'failed', finished_at = ?, summary = ? WHERE status = 'running' AND task_id IN (SELECT id FROM tasks WHERE status = 'running' AND deleted_at IS NULL)")
      .run(now, JSON.stringify({ tools: 0, durationMs: 0, ok: false, error: '服务器重启，这一轮被打断', category: 'transport_unavailable' }))
    this.#db
      .prepare("UPDATE round_steps SET status = 'unknown', ended_at = ?, duration_ms = MAX(0, ? - started_at) WHERE status = 'running' AND task_id IN (SELECT id FROM tasks WHERE status = 'running' AND deleted_at IS NULL)")
      .run(now, now)
    this.#db
      .prepare("UPDATE tasks SET status = 'interrupted', interrupted_by = 'shutdown', error_category = 'upstream_timeout', error_message = '服务器重启，任务被中断', updated_at = ?, queue_position = NULL WHERE status = 'running' AND deleted_at IS NULL")
      .run(Date.now())
    for (const row of rows) {
      row.status = 'interrupted'
      row.interrupted_by = 'shutdown'
    }
    return { tasks: rows, rounds: rounds.map((round) => ({ taskId: round.task_id, roundId: round.id, startedAt: round.started_at })) }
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
    dynamic?: string
    memoryBlock?: string
    notice?: string
    noticeArg?: string
    origin?: { channel: string; accountId: string; target: string }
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
      dynamic: input.dynamic ?? '{}',
      memory_block: input.memoryBlock ?? '',
      notice: input.notice ?? null,
      notice_arg: input.noticeArg ?? null,
      created_at: Date.now(),
      origin_channel: input.origin?.channel ?? null,
      origin_account_id: input.origin?.accountId ?? null,
      origin_target: input.origin?.target ?? null,
      seq: input.seq,
    }
    this.#db
      .prepare('INSERT INTO messages (id, task_id, role, text, attachments, round_id, created_at, seq, sender_id, client_id, dynamic, memory_block, notice, notice_arg, origin_channel, origin_account_id, origin_target, indexed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.task_id, row.role, row.text, row.attachments, row.round_id, row.created_at, row.seq, row.sender_id, row.client_id, row.dynamic, row.memory_block, row.notice, row.notice_arg, row.origin_channel, row.origin_account_id, row.origin_target, input.text === '' ? 0 : 1)
    return row
  }

  messages(taskId: string): MessageRow[] {
    return this.#db.prepare('SELECT * FROM messages WHERE task_id = ? ORDER BY seq').all(taskId) as unknown as MessageRow[]
  }

  /** Newest page of a task's messages, oldest first inside the page. */
  messagesPage(taskId: string, limit: number, before?: number): MessageRow[] {
    const where = `m.task_id = ? AND ${renderableSql()}`
    const rows = before === undefined
      ? this.#db.prepare(`SELECT m.* FROM messages m WHERE ${where} ORDER BY m.seq DESC LIMIT ?`).all(taskId, limit)
      : this.#db.prepare(`SELECT m.* FROM messages m WHERE ${where} AND m.seq < ? ORDER BY m.seq DESC LIMIT ?`).all(taskId, before, limit)
    return (rows as unknown as MessageRow[]).reverse()
  }

  message(id: string): MessageRow | undefined {
    return this.#db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow | undefined
  }

  setTaskImagesDegradedTo(id: string, seq: number): void {
    this.#db.prepare('UPDATE tasks SET images_degraded_to = ? WHERE id = ? AND images_degraded_to < ?').run(seq, id, seq)
  }

  setTaskLoadedConnectors(id: string, ids: string[]): void {
    this.#db.prepare('UPDATE tasks SET loaded_connectors = ? WHERE id = ?').run(JSON.stringify(ids), id)
  }

  messageByClient(taskId: string, senderId: string, clientId: string): MessageRow | undefined {
    return this.#db.prepare('SELECT * FROM messages WHERE task_id = ? AND sender_id = ? AND client_id = ?').get(taskId, senderId, clientId) as MessageRow | undefined
  }

  appendMessageText(id: string, text: string): void {
    this.#db.prepare('UPDATE messages SET text = text || ? WHERE id = ?').run(text, id)
  }

  setMessageDynamic(id: string, dynamic: string): void {
    this.#db.prepare('UPDATE messages SET dynamic = ? WHERE id = ?').run(dynamic, id)
  }

  setMemoryBlock(id: string, block: string): void {
    this.#db.prepare('UPDATE messages SET memory_block = ? WHERE id = ?').run(block, id)
  }

  /** Writes the search doc once, after the streamed text is complete. */
  indexMessage(id: string): void {
    if (!this.open) return
    this.#db.prepare('UPDATE messages SET text = text, indexed = 1 WHERE id = ?').run(id)
  }

  setMessageText(id: string, text: string): void {
    this.#db.prepare('UPDATE messages SET text = ? WHERE id = ?').run(text, id)
  }

  removeMessage(id: string): void {
    this.#db.prepare('DELETE FROM messages WHERE id = ?').run(id)
  }

  removeBubble(id: string): void {
    this.#db.prepare('DELETE FROM bubbles WHERE id = ?').run(id)
  }

  /** The lulu's one reaction to a message; a new one replaces the old emoji. */
  react(messageId: string, agentUserId: string, emoji: string): void {
    this.#db
      .prepare('INSERT INTO message_reactions (message_id, agent_user_id, emoji, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (message_id, agent_user_id) DO UPDATE SET emoji = excluded.emoji, created_at = excluded.created_at')
      .run(messageId, agentUserId, emoji, Date.now())
  }

  reactionsFor(messageIds: readonly string[]): MessageReactionRow[] {
    if (messageIds.length === 0) return []
    const marks = messageIds.map(() => '?').join(',')
    return this.#db.prepare(`SELECT * FROM message_reactions WHERE message_id IN (${marks}) ORDER BY created_at`).all(...messageIds) as unknown as MessageReactionRow[]
  }

  /** The sentence this round answers; a reaction always lands on a person's line. */
  reactionTarget(taskId: string, roundId: string): { id: string } | undefined {
    return this.#db.prepare("SELECT id FROM messages WHERE task_id = ? AND round_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1").get(taskId, roundId) as
      | { id: string }
      | undefined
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

  /** Instant-upload rows for one caller and content key, newest first. */
  uploadHashes(callerId: string, sha256: string, transform: string): UploadHashRow[] {
    return this.#db
      .prepare('SELECT * FROM upload_hashes WHERE caller_id = ? AND sha256 = ? AND transform = ? ORDER BY created_at DESC LIMIT 8')
      .all(callerId, sha256, transform) as unknown as UploadHashRow[]
  }

  uploadHashByPath(taskId: string, path: string): UploadHashRow | undefined {
    return this.#db
      .prepare('SELECT * FROM upload_hashes WHERE source_task_id = ? AND source_path = ? ORDER BY created_at DESC LIMIT 1')
      .get(taskId, path) as UploadHashRow | undefined
  }

  recordUploadHash(row: UploadHashRow): void {
    this.#db
      .prepare('INSERT OR REPLACE INTO upload_hashes (caller_id, sha256, transform, source_size, stored_size, source_task_id, source_path, source_mtime_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.caller_id, row.sha256, row.transform, row.source_size, row.stored_size, row.source_task_id, row.source_path, row.source_mtime_ms, row.created_at)
  }

  /** A write, rename or delete makes every indexed path under it stale. */
  dropUploadHashes(taskId: string, path?: string): void {
    if (path === undefined || path === '') {
      this.#db.prepare('DELETE FROM upload_hashes WHERE source_task_id = ?').run(taskId)
      return
    }
    const like = `${path.replace(/[\\%_]/g, '\\$&')}/%`
    this.#db.prepare("DELETE FROM upload_hashes WHERE source_task_id = ? AND (source_path = ? OR source_path LIKE ? ESCAPE '\\')").run(taskId, path, like)
  }

  renameUploadHashes(taskId: string, from: string, to: string): void {
    this.dropUploadHashes(taskId, to)
    this.#db.prepare('UPDATE upload_hashes SET source_path = ? WHERE source_task_id = ? AND source_path = ?').run(to, taskId, from)
    const like = `${from.replace(/[\\%_]/g, '\\$&')}/%`
    this.#db.prepare("UPDATE upload_hashes SET source_path = ? || substr(source_path, ?) WHERE source_task_id = ? AND source_path LIKE ? ESCAPE '\\'").run(to, from.length + 1, taskId, like)
  }

  dailyUploadBytes(userId: string, day: string): number {
    const row = this.#db.prepare('SELECT bytes FROM upload_daily WHERE user_id = ? AND day = ?').get(userId, day) as { bytes: number } | undefined
    return row?.bytes ?? 0
  }

  addDailyUploadBytes(userId: string, day: string, bytes: number): void {
    this.#db
      .prepare('INSERT INTO upload_daily (user_id, day, bytes) VALUES (?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET bytes = bytes + excluded.bytes')
      .run(userId, day, bytes)
  }

  /** Uploads and deliverables in one keyset page, newest first. */
  fileFeed(userId: string, beforeAt: number, beforeKind: string, beforeId: string, limit: number): { kind: 'upload' | 'deliverable'; id: string; sourceId: string; taskId: string; ownerId: string; title: string; at: number; rel?: string; path?: string; name?: string; size?: number }[] {
    return this.#db
      .prepare(`SELECT * FROM (
        SELECT 'upload' AS kind, m.id || ':' || j.value AS id, m.id AS sourceId,
          m.task_id AS taskId, t.user_id AS ownerId, t.title, m.created_at AS at,
          j.value AS rel, NULL AS path, NULL AS name, NULL AS size
        FROM messages m JOIN tasks t ON t.id = m.task_id
        JOIN json_each(CASE WHEN json_valid(m.attachments) AND json_type(m.attachments) = 'array' THEN m.attachments ELSE '[]' END) j
        WHERE (m.sender_id = ? OR (m.sender_id IS NULL AND t.user_id = ?))
          AND m.role = 'user' AND m.attachments IS NOT NULL AND m.attachments != '[]' AND j.type = 'text'
          AND m.created_at <= ?
          AND t.deleted_at IS NULL
          AND (m.created_at < ? OR (m.created_at = ? AND ('upload' < ? OR ('upload' = ? AND (m.id || ':' || j.value) < ?))))
          AND (
            (t.kind NOT IN ('group', 'friend') AND (t.user_id = ? OR EXISTS (
              SELECT 1 FROM project_members pm WHERE pm.project_id = t.project_id AND pm.user_id = ?)))
            OR (t.kind = 'group' AND EXISTS (
              SELECT 1 FROM groups g JOIN group_members gm ON gm.group_id = g.id WHERE g.task_id = t.id AND gm.user_id = ? AND gm.joined = 1))
            OR (t.kind = 'friend' AND EXISTS (
              SELECT 1 FROM dms d JOIN dm_members dm ON dm.dm_id = d.id WHERE d.task_id = t.id AND dm.user_id = ?))
          )
        UNION ALL
        SELECT 'deliverable' AS kind, d.id AS id, d.id AS sourceId,
          d.task_id AS taskId, t.user_id AS ownerId, t.title, d.created_at AS at,
          NULL AS rel, d.path AS path, d.name AS name, d.size AS size
        FROM deliverables d JOIN tasks t ON t.id = d.task_id
        WHERE t.deleted_at IS NULL
          AND (d.created_at < ? OR (d.created_at = ? AND ('deliverable' < ? OR ('deliverable' = ? AND d.id < ?))))
          AND (
            (t.kind NOT IN ('group', 'friend') AND (t.user_id = ? OR EXISTS (
              SELECT 1 FROM project_members pm WHERE pm.project_id = t.project_id AND pm.user_id = ?)))
            OR (t.kind = 'group' AND EXISTS (
              SELECT 1 FROM groups g JOIN group_members gm ON gm.group_id = g.id WHERE g.task_id = t.id AND gm.user_id = ? AND gm.joined = 1))
            OR (t.kind = 'friend' AND EXISTS (
              SELECT 1 FROM dms d JOIN dm_members dm ON dm.dm_id = d.id WHERE d.task_id = t.id AND dm.user_id = ?))
          )
      ) ORDER BY at DESC, kind DESC, id DESC LIMIT ?`)
      .all(
        userId, userId, beforeAt, beforeAt, beforeAt, beforeKind, beforeKind, beforeId,
        userId, userId, userId, userId,
        beforeAt, beforeAt, beforeKind, beforeKind, beforeId,
        userId, userId, userId, userId,
        limit,
      ) as unknown as { kind: 'upload' | 'deliverable'; id: string; sourceId: string; taskId: string; ownerId: string; title: string; at: number; rel?: string; path?: string; name?: string; size?: number }[]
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
    once?: boolean
    sourceTaskId?: string
    projectId?: string
  }): ScheduleRow {
    const now = Date.now()
    this.#db
      .prepare(
        `INSERT INTO schedules (id, user_id, title, prompt, attachments, cron, timezone, status, once, next_run_at, source_task_id, project_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.id,
        input.userId,
        input.title,
        input.prompt,
        JSON.stringify(input.attachments),
        input.cron,
        input.timezone,
        input.once === true ? 1 : 0,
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
    once?: boolean
  }): void {
    const row = this.schedule(id)
    if (!row) return
    this.#db
      .prepare(
        'UPDATE schedules SET title = ?, prompt = ?, attachments = ?, cron = ?, timezone = ?, status = ?, once = ?, next_run_at = ?, last_run_at = ?, updated_at = ? WHERE id = ?',
      )
      .run(
        change.title ?? row.title,
        change.prompt ?? row.prompt,
        change.attachments === undefined ? row.attachments : JSON.stringify(change.attachments),
        change.cron ?? row.cron,
        change.timezone ?? row.timezone,
        change.status ?? row.status,
        change.once === undefined ? row.once : change.once ? 1 : 0,
        change.nextRunAt === undefined ? row.next_run_at : change.nextRunAt,
        change.lastRunAt ?? row.last_run_at,
        Date.now(),
        id,
      )
  }

  /** Atomically takes one due slot; false when another tick already took it. */
  claimScheduleSlot(id: string, dueAt: number, now: number): boolean {
    const change = this.#db
      .prepare("UPDATE schedules SET next_run_at = NULL, last_run_at = ?, updated_at = ? WHERE id = ? AND status = 'active' AND next_run_at = ?")
      .run(now, now, id, dueAt).changes
    return change === 1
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

  addNotification(input: { id: string; userId: string; kind: string; title: string; body: string; target: NotificationTarget; taskId?: string; scheduleId?: string; dmId?: string; groupId?: string; dedupeKey?: string; actorId?: string }): NotificationRow {
    const row: NotificationRow = {
      id: input.id,
      user_id: input.userId,
      kind: input.kind,
      title: input.title,
      body: input.body,
      task_id: input.taskId ?? null,
      schedule_id: input.scheduleId ?? null,
      target_type: input.target.type,
      target_id: notificationTargetId(input.target),
      dm_id: input.dmId ?? null,
      group_id: input.groupId ?? null,
      dedupe_key: input.dedupeKey ?? null,
      actor_id: input.actorId ?? null,
      read_at: null,
      created_at: Date.now(),
    }
    // Replace by dedupe key so a repeating event stays one bell row.
    if (row.dedupe_key) this.#db.prepare('DELETE FROM notifications WHERE user_id = ? AND dedupe_key = ?').run(row.user_id, row.dedupe_key)
    this.#db
      .prepare('INSERT INTO notifications (id, user_id, kind, title, body, task_id, schedule_id, dm_id, group_id, target_type, target_id, dedupe_key, actor_id, read_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.kind, row.title, row.body, row.task_id, row.schedule_id, row.dm_id, row.group_id, row.target_type, row.target_id, row.dedupe_key, row.actor_id, row.read_at, row.created_at)
    this.onNotification?.(row)
    return row
  }

  /** Old rows: infer what the stored columns can prove; the rest stays on the list. */
  backfillNotificationTargets(): void {
    this.#db.exec(`
      UPDATE notifications SET
        target_type = CASE
          WHEN kind IN ('dm_message','dm_ask_human') THEN CASE WHEN dm_id IS NULL OR task_id IS NULL THEN 'none' ELSE 'dm' END
          WHEN kind IN ('dm_quota','dm_quota_remind') THEN 'quota'
          WHEN kind = 'group_message' THEN CASE WHEN group_id IS NULL THEN 'none' ELSE 'group' END
          WHEN kind IN ('group_invite','group_join','group_leave','group_owner','group_rename','group_mute') THEN CASE WHEN group_id IS NULL THEN 'none' ELSE 'group' END
          WHEN kind = 'group_removed' THEN 'messages'
          WHEN kind = 'owner_brief' THEN CASE WHEN group_id IS NULL THEN 'none' ELSE 'group_settings' END
          WHEN kind IN ('owner_ask','owner_safety','agent_check') THEN 'main'
          WHEN kind IN ('usage_paused','usage_reminder') THEN CASE WHEN group_id IS NULL THEN 'quota' ELSE 'group_settings' END
          WHEN kind = 'mint_trade' THEN 'transfers'
          WHEN kind = 'mint_bounty' THEN 'bounties'
          WHEN kind LIKE 'bounty_%' THEN 'bounty'
          WHEN kind = 'potion_failed' THEN 'potions'
          WHEN kind IN ('friend_request','friend_accepted') THEN 'contacts'
          WHEN kind IN ('schedule_done','schedule_failed') THEN CASE WHEN task_id IS NULL THEN 'none' ELSE 'task' END
          WHEN kind = 'schedule_skipped' THEN CASE WHEN schedule_id IS NULL THEN 'none' ELSE 'schedule' END
          WHEN kind IN ('task_done','task_failed','task_waiting_user') THEN COALESCE((SELECT CASE t.kind WHEN 'main' THEN 'main' WHEN 'side' THEN 'side' ELSE 'task' END FROM tasks t WHERE t.id = task_id), 'none')
          ELSE 'none' END,
        target_id = CASE
          WHEN kind IN ('dm_message','dm_ask_human') THEN task_id
          WHEN kind IN ('group_message','group_invite','group_join','group_leave','group_owner','group_rename','group_mute','owner_brief','usage_paused','usage_reminder') THEN group_id
          WHEN kind IN ('task_done','task_failed','task_waiting_user','schedule_done','schedule_failed') THEN task_id
          WHEN kind = 'schedule_skipped' THEN schedule_id
          ELSE NULL END
      WHERE target_type IS NULL
    `)
  }

  markOwnerBriefRead(userId: string, taskId: string): void {
    this.#db.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND task_id = ? AND kind = 'owner_brief' AND read_at IS NULL").run(Date.now(), userId, taskId)
  }

  /** Accepting or declining clears the matching request rows. */
  markKindFromRead(userId: string, kind: string, actorId: string): void {
    this.#db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND kind = ? AND actor_id = ? AND read_at IS NULL').run(Date.now(), userId, kind, actorId)
    this.onNotificationsRead?.(userId)
  }

  /** `system` leaves out what a conversation already counts as its own unread. */
  notifications(userId: string, limit: number, system = false): NotificationRow[] {
    return this.#db.prepare(`SELECT * FROM notifications WHERE user_id = ?${system ? SYSTEM_NOTICE : ''} ORDER BY created_at DESC LIMIT ?`).all(userId, limit) as unknown as NotificationRow[]
  }

  unreadNotifications(userId: string, system = false): number {
    const row = this.#db.prepare(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL${system ? SYSTEM_NOTICE : ''}`).get(userId) as { n: number }
    return row.n
  }

  markNotificationsRead(userId: string, ids?: string[], system = false): void {
    if (ids && ids.length > 0) {
      const stmt = this.#db.prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?')
      const now = Date.now()
      for (const id of ids) stmt.run(now, id, userId)
      this.onNotificationsRead?.(userId)
      return
    }
    this.#db.prepare(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL${system ? SYSTEM_NOTICE : ''}`).run(Date.now(), userId)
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

  conversationBrief(taskId: string, ownerId: string): string {
    return (this.#db.prepare('SELECT text FROM conversation_briefs WHERE task_id = ? AND owner_id = ?').get(taskId, ownerId) as { text: string } | undefined)?.text ?? ''
  }

  setConversationBrief(taskId: string, ownerId: string, text: string): void {
    this.#db.prepare('INSERT INTO conversation_briefs (task_id, owner_id, text) VALUES (?, ?, ?) ON CONFLICT(task_id, owner_id) DO UPDATE SET text = excluded.text').run(taskId, ownerId, text)
  }

  markBriefReminded(taskId: string, ownerId: string): boolean {
    return this.#db.prepare('INSERT OR IGNORE INTO brief_reminded (task_id, owner_id) VALUES (?, ?)').run(taskId, ownerId).changes === 1
  }

  groupPaused(taskId: string, agentId: string): boolean {
    return Boolean(this.#db.prepare('SELECT 1 FROM group_pauses WHERE task_id = ? AND agent_id = ?').get(taskId, agentId))
  }

  pauseGroup(taskId: string, agentId: string, reason: string): void {
    this.#db.prepare('INSERT OR REPLACE INTO group_pauses (task_id, agent_id, reason, created_at) VALUES (?, ?, ?, ?)').run(taskId, agentId, reason, Date.now())
  }

  resumeGroup(taskId: string, agentId: string): void {
    this.#db.prepare('DELETE FROM group_pauses WHERE task_id = ? AND agent_id = ?').run(taskId, agentId)
  }

  clearEntryDeclines(taskId: string, agentId: string): void {
    this.#db.prepare('DELETE FROM meta WHERE key LIKE ?').run(`safety-declined:${taskId}:${agentId}:%`)
  }

  conversationNotes(taskId: string, ownerId: string): MemoryRow[] {
    return this.#db.prepare('SELECT m.* FROM conversation_notes n JOIN memories m ON m.id = n.memory_id WHERE n.task_id = ? AND n.owner_id = ? ORDER BY n.created_at, m.id').all(taskId, ownerId) as unknown as MemoryRow[]
  }

  pinNote(taskId: string, ownerId: string, memoryId: string): void {
    this.#db.prepare('INSERT OR IGNORE INTO conversation_notes (task_id, owner_id, memory_id, created_at) VALUES (?, ?, ?, ?)').run(taskId, ownerId, memoryId, Date.now())
  }

  unpinNote(taskId: string, ownerId: string, memoryId: string): void {
    this.#db.prepare('DELETE FROM conversation_notes WHERE task_id = ? AND owner_id = ? AND memory_id = ?').run(taskId, ownerId, memoryId)
  }

  addOwnerRequest(input: { id: string; taskId: string; agentId: string; requesterId: string; requesterAgent?: boolean; question: string; draft: string; kind?: string; status?: string; safetyReason?: string | null }): OwnerRequestRow {
    this.#db.prepare('INSERT INTO owner_requests (id, task_id, agent_id, requester_id, requester_agent, question, draft, kind, safety_reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.taskId, input.agentId, input.requesterId, input.requesterAgent ? 1 : 0, input.question, input.draft, input.kind ?? 'ask', input.safetyReason ?? null, input.status ?? 'pending', Date.now())
    return this.ownerRequest(input.id)!
  }

  setOwnerRequestReason(id: string, reason: string | undefined): void {
    this.#db.prepare('UPDATE owner_requests SET safety_reason = ? WHERE id = ?').run(reason?.trim() ? reason.trim().slice(0, 300) : null, id)
  }

  ownerRequest(id: string): OwnerRequestRow | undefined {
    return this.#db.prepare('SELECT * FROM owner_requests WHERE id = ?').get(id) as unknown as OwnerRequestRow | undefined
  }

  expireOwnerRequests(agentId: string): void {
    this.#db.prepare("UPDATE owner_requests SET status = 'expired' WHERE agent_id = ? AND status = 'pending' AND created_at < ?").run(agentId, Date.now() - 24 * 3_600_000)
  }

  ownerRequestsFor(taskId: string): OwnerRequestRow[] {
    return this.#db.prepare('SELECT * FROM owner_requests WHERE task_id = ? ORDER BY created_at DESC').all(taskId) as unknown as OwnerRequestRow[]
  }

  setOwnerRequest(id: string, status: 'sent' | 'skipped' | 'expired' | 'paused'): void {
    this.#db.prepare('UPDATE owner_requests SET status = ?, resolved_at = ? WHERE id = ?').run(status, Date.now(), id)
  }

  // profile and memories --------------------------------------------------

  updateIdentity(userId: string, change: { username?: string; displayName?: string }): void {
    const user = this.user(userId)
    if (!user) return
    this.#db.prepare('UPDATE users SET username = ?, display_name = ? WHERE id = ?').run(change.username ?? user.username, change.displayName ?? user.display_name, userId)
  }
  updateProfile(userId: string, change: { name?: string; occupation?: string; reply?: string; timezone?: string; cardIntro?: string; humanButton?: 'all' | 'starred' | 'off'; suggestFollowups?: boolean; suggestHistory?: boolean; suggestAutocomplete?: boolean; voiceGlossary?: string; experiments?: string }): void {
    const user = this.user(userId)
    if (!user) return
    this.#db
      .prepare('UPDATE users SET pref_name = ?, pref_occupation = ?, pref_reply = ?, pref_timezone = ?, card_intro = ?, human_button = ?, suggest_followups = ?, suggest_history = ?, suggest_autocomplete = ?, voice_glossary = ?, experiments = ? WHERE id = ?')
      .run(
        change.name ?? user.pref_name,
        change.occupation ?? user.pref_occupation,
        change.reply ?? user.pref_reply,
        change.timezone ?? user.pref_timezone,
        change.cardIntro ?? user.card_intro,
                change.humanButton ?? user.human_button,
        change.suggestFollowups === undefined ? user.suggest_followups : change.suggestFollowups ? 1 : 0,
        change.suggestHistory === undefined ? user.suggest_history : change.suggestHistory ? 1 : 0,
        change.suggestAutocomplete === undefined ? user.suggest_autocomplete : change.suggestAutocomplete ? 1 : 0,
        change.voiceGlossary ?? user.voice_glossary,
        change.experiments ?? user.experiments,
        userId,
      )
  }

  setMemoryEnabled(userId: string, enabled: boolean): void {
    this.#db.prepare('UPDATE users SET memory_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, userId)
  }

  addMemory(input: { id: string; userId: string; text: string; sourceTaskId?: string | null; sourceMessageId?: string | null; origin?: 'user_said' | 'auto' | 'onboarding'; scope?: string; expiresAt?: number | null; visitorId?: string | null }): MemoryRow {
    const now = Date.now()
    const row: MemoryRow = {
      id: input.id,
      user_id: input.userId,
      text: input.text,
      source_task_id: input.sourceTaskId ?? null,
      source_message_id: input.sourceMessageId ?? null,
      origin: input.origin ?? 'user_said',
      scope: input.scope ?? 'about_me',
      visitor_id: input.visitorId ?? null,
      created_at: now,
      updated_at: now,
      last_used_at: null,
      use_count: 0,
      expires_at: input.expiresAt ?? null,
    }
    this.#db
      .prepare('INSERT INTO memories (id, user_id, text, source_task_id, source_message_id, origin, scope, visitor_id, created_at, updated_at, last_used_at, use_count, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.user_id, row.text, row.source_task_id, row.source_message_id, row.origin, row.scope, row.visitor_id, row.created_at, row.updated_at, row.last_used_at, row.use_count, row.expires_at)
    return row
  }

  memoriesByScope(userId: string, scope: string, limit = 200): MemoryRow[] {
    return this.#db
      .prepare('SELECT * FROM memories WHERE user_id = ? AND scope = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY updated_at DESC, id DESC LIMIT ?')
      .all(userId, scope, Date.now(), limit) as unknown as MemoryRow[]
  }

  clearMemoriesByScope(userId: string, scope: 'about_me' | 'agent' | 'heard'): void {
    this.#db.prepare('DELETE FROM memories WHERE user_id = ? AND scope = ?').run(userId, scope)
  }

  memories(userId: string, limit = 200): MemoryRow[] {
    return this.#db
      .prepare('SELECT * FROM memories WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY updated_at DESC, id DESC LIMIT ?')
      .all(userId, Date.now(), limit) as unknown as MemoryRow[]
  }

  memory(userId: string, id: string): MemoryRow | undefined {
    return this.#db.prepare('SELECT * FROM memories WHERE user_id = ? AND id = ?').get(userId, id) as MemoryRow | undefined
  }

  /** Newest user-commanded facts; output stays oldest-first for a stable block. */
  residentMemories(userId: string, limit = 12): MemoryRow[] {
    const rows = this.#db
      .prepare("SELECT * FROM memories WHERE user_id = ? AND scope = 'about_me' AND origin = 'user_said' AND (expires_at IS NULL OR expires_at > ?) ORDER BY updated_at DESC, id DESC LIMIT ?")
      .all(userId, Date.now(), limit) as unknown as MemoryRow[]
    return rows.sort((left, right) => left.created_at - right.created_at || left.id.localeCompare(right.id))
  }

  /** Rows matching any escaped LIKE term, best match first. */
  searchMemories(userId: string, terms: string[], limit = 5): (MemoryRow & { hits: number })[] {
    if (terms.length === 0) return []
    const pattern = (term: string): string => `%${term.replace(/[\\%_]/g, (one) => `\\${one}`)}%`
    const score = terms.map((term) => `CASE WHEN text LIKE ? ESCAPE '\\' THEN ${Math.min(term.length, 3)} ELSE 0 END`).join(' + ')
    const where = terms.map(() => "text LIKE ? ESCAPE '\\'").join(' OR ')
    const args: (string | number)[] = [...terms.map(pattern), userId, ...terms.map(pattern), Date.now(), limit]
    return this.#db
      .prepare(`SELECT *, (${score}) AS hits FROM memories WHERE user_id = ? AND (${where}) AND (expires_at IS NULL OR expires_at > ?) ORDER BY hits DESC, origin = 'user_said' DESC, use_count DESC, updated_at DESC, id DESC LIMIT ?`)
      .all(...args) as unknown as (MemoryRow & { hits: number })[]
  }

  bumpMemoryUse(ids: string[]): void {
    if (ids.length === 0) return
    const marks = ids.map(() => '?').join(', ')
    this.#db.prepare(`UPDATE memories SET last_used_at = ?, use_count = use_count + 1 WHERE id IN (${marks})`).run(Date.now(), ...ids)
  }

  refreshMemory(userId: string, id: string, text: string, sourceTaskId: string | null, sourceMessageId: string | null, expiresAt: number | null): void {
    this.#db
      .prepare('UPDATE memories SET text = ?, updated_at = ?, source_task_id = ?, source_message_id = ?, expires_at = ? WHERE user_id = ? AND id = ?')
      .run(text, Date.now(), sourceTaskId, sourceMessageId, expiresAt, userId, id)
  }

  updateMemory(userId: string, id: string, text: string): MemoryRow | undefined {
    this.#db.prepare('UPDATE memories SET text = ?, updated_at = ? WHERE user_id = ? AND id = ?').run(text, Date.now(), userId, id)
    return this.memory(userId, id)
  }

  deleteMemory(userId: string, id: string): void {
    this.#db.prepare('DELETE FROM memories WHERE user_id = ? AND id = ?').run(userId, id)
  }

  clearMemories(userId: string): void {
    this.#db.prepare('DELETE FROM memories WHERE user_id = ?').run(userId)
  }

  /** Every id, including expired rows still inside the cleanup grace. */
  memoryIds(userId: string, scope?: 'about_me' | 'agent' | 'heard'): string[] {
    const rows = scope
      ? this.#db.prepare('SELECT id FROM memories WHERE user_id = ? AND scope = ?').all(userId, scope)
      : this.#db.prepare('SELECT id FROM memories WHERE user_id = ?').all(userId)
    return (rows as unknown as { id: string }[]).map((row) => row.id)
  }

  /**
   * Removes deleted or edited memories from every stored dynamic block: the
   * row is gone, so history must stop rendering the old text. `null` clears
   * all memory from the blocks.
   */
  stripDynamicMemory(userId: string, ids: string[] | null): void {
    const rows = this.#db
      .prepare("SELECT m.id, m.dynamic FROM messages m JOIN tasks t ON t.id = m.task_id WHERE t.user_id = ? AND m.dynamic LIKE '%memory%'")
      .all(userId) as unknown as { id: string; dynamic: string }[]
    const drop = ids === null ? null : new Set(ids)
    const update = this.#db.prepare('UPDATE messages SET dynamic = ? WHERE id = ?')
    for (const row of rows) {
      let block: Record<string, unknown>
      try {
        block = JSON.parse(row.dynamic) as Record<string, unknown>
      } catch {
        continue
      }
      const memory = block.memory as { residentHash?: string; resident?: { id: string }[]; relatedHash?: string; related?: { id: string }[] } | undefined
      if (!memory) continue
      if (drop === null) {
        delete block.memory
      } else {
        for (const key of ['resident', 'related'] as const) {
          const list = memory[key]
          if (!list) continue
          const kept = list.filter((item) => !drop.has(item.id))
          if (kept.length === 0) delete memory[key]
          else memory[key] = kept
        }
        delete memory.residentHash
        delete memory.relatedHash
        if (!memory.resident && !memory.related) delete block.memory
      }
      update.run(JSON.stringify(block), row.id)
    }
  }

  /** Drop rows expired for over a week, then keep the newest 5000 by update time. */
  pruneMemories(userId: string, max = 5_000): void {
    const now = Date.now()
    this.#db.prepare('DELETE FROM memories WHERE user_id = ? AND expires_at IS NOT NULL AND expires_at < ?').run(userId, now - 7 * 86_400_000)
    this.#db
      .prepare(
        `DELETE FROM memories WHERE user_id = ? AND id NOT IN (
           SELECT id FROM memories WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT ?
         )`,
      )
      .run(userId, userId, max)
  }

  countMemories(userId: string, scope: 'about_me' | 'agent' | 'heard'): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM memories WHERE user_id = ? AND scope = ? AND (expires_at IS NULL OR expires_at > ?)').get(userId, scope, Date.now()) as { n: number }).n
  }

  memoryPage(userId: string, scope: 'about_me' | 'agent' | 'heard', options: { q?: string; before?: { updatedAt: number; id: string }; limit: number }): { rows: (MemoryRow & { task_kind: string | null; task_title: string | null; task_deleted: number | null; group_id: string | null; source_text: string | null })[]; next: { updatedAt: number; id: string } | null } {
    const args: (string | number)[] = [userId, scope, Date.now()]
    let where = 'm.user_id = ? AND m.scope = ? AND (m.expires_at IS NULL OR m.expires_at > ?)'
    if (options.q !== undefined && options.q !== '') {
      where += " AND m.text LIKE ? ESCAPE '\\'"
      args.push(`%${options.q.replace(/[\\%_]/g, (one) => `\\${one}`)}%`)
    }
    if (options.before !== undefined) {
      where += ' AND (m.updated_at < ? OR (m.updated_at = ? AND m.id < ?))'
      args.push(options.before.updatedAt, options.before.updatedAt, options.before.id)
    }
    args.push(options.limit + 1)
    const rows = this.#db
      .prepare(`SELECT m.*, t.kind AS task_kind, t.title AS task_title, t.deleted_at AS task_deleted,
          (SELECT g.id FROM groups g WHERE g.task_id = m.source_task_id) AS group_id,
          (SELECT text FROM messages msg WHERE msg.id = m.source_message_id) AS source_text
        FROM memories m LEFT JOIN tasks t ON t.id = m.source_task_id
        WHERE ${where}
        ORDER BY m.updated_at DESC, m.id DESC LIMIT ?`)
      .all(...args) as unknown as (MemoryRow & { task_kind: string | null; task_title: string | null; task_deleted: number | null; group_id: string | null; source_text: string | null })[]
    const more = rows.length > options.limit
    const page = more ? rows.slice(0, options.limit) : rows
    const last = page.at(-1)
    return { rows: page, next: more && last ? { updatedAt: last.updated_at, id: last.id } : null }
  }

  /** Remove memory ids from every dynamic block of a user; hashes die with them. */
  stripMemoryFromBlocks(userId: string, ids: string[]): void {
    if (ids.length === 0) return
    type Snap = { memory?: { residentHash?: string; resident?: { id: string; text: string }[]; related?: { id: string; text: string }[] } }
    const wanted = new Set(ids)
    const rows = this.#db
      .prepare("SELECT m.id, m.memory_block FROM messages m JOIN tasks t ON t.id = m.task_id WHERE t.user_id = ? AND m.memory_block != ''")
      .all(userId) as unknown as { id: string; memory_block: string }[]
    const changed = new Map<string, Snap>()
    let removedAnyResident = false
    for (const row of rows) {
      let parsed: Snap | null = null
      try {
        parsed = JSON.parse(row.memory_block) as Snap
      } catch {
        continue
      }
      const memory = parsed?.memory
      if (!memory) continue
      const before = (memory.resident ?? []).length
      const resident = (memory.resident ?? []).filter((one) => !wanted.has(one.id))
      const related = (memory.related ?? []).filter((one) => !wanted.has(one.id))
      if (resident.length === before && related.length === (memory.related ?? []).length) continue
      if (resident.length !== before) removedAnyResident = true
      changed.set(row.id, { ...parsed, memory: { ...memory, resident, related, ...(resident.length !== before ? { residentHash: '' } : {}) } })
    }
    if (removedAnyResident) {
      // A hash on a later message may also be stale once a resident row is gone.
      for (const row of rows) {
        const current = changed.get(row.id) ?? (() => {
          try {
            return JSON.parse(row.memory_block) as Snap
          } catch {
            return null
          }
        })()
        if (current?.memory === undefined || current.memory.residentHash === '') continue
        current.memory.residentHash = ''
        changed.set(row.id, current)
      }
    }
    const update = this.#db.prepare('UPDATE messages SET memory_block = ? WHERE id = ?')
    for (const [id, value] of changed) update.run(JSON.stringify(value), id)
  }

  /** One memory with its source join, for PATCH responses. */
  memoryDetail(userId: string, id: string): (MemoryRow & { task_kind: string | null; task_title: string | null; task_deleted: number | null; group_id: string | null; source_text: string | null }) | undefined {
    return this.#db
      .prepare(`SELECT m.*, t.kind AS task_kind, t.title AS task_title, t.deleted_at AS task_deleted,
          (SELECT g.id FROM groups g WHERE g.task_id = m.source_task_id) AS group_id,
          (SELECT text FROM messages msg WHERE msg.id = m.source_message_id) AS source_text
        FROM memories m LEFT JOIN tasks t ON t.id = m.source_task_id
        WHERE m.user_id = ? AND m.id = ?`)
      .get(userId, id) as unknown as (MemoryRow & { task_kind: string | null; task_title: string | null; task_deleted: number | null; group_id: string | null; source_text: string | null }) | undefined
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
         ON CONFLICT(user_id, friend_id) DO UPDATE SET status = excluded.status, address = excluded.address, trusted = CASE WHEN excluded.status = 'blocked' THEN 0 ELSE contacts.trusted END, updated_at = excluded.updated_at`,
      )
      .run(userId, friendId, address, status, now, now)
    return this.contact(userId, friendId)!
  }

  setContactStarred(userId: string, friendId: string, starred: boolean): void {
    this.#db.prepare('UPDATE contacts SET starred = ?, updated_at = ? WHERE user_id = ? AND friend_id = ?').run(starred ? 1 : 0, Date.now(), userId, friendId)
  }

  setContactTrusted(userId: string, friendId: string, trusted: boolean): void {
    this.#db.prepare('UPDATE contacts SET trusted = ?, updated_at = ? WHERE user_id = ? AND friend_id = ?').run(trusted ? 1 : 0, Date.now(), userId, friendId)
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

  setGroupMemberTrusted(groupId: string, userId: string, trusted: boolean): void {
    this.#db.prepare('UPDATE group_members SET trusted = ? WHERE group_id = ? AND user_id = ?').run(trusted ? 1 : 0, groupId, userId)
  }

  deleteGroup(groupId: string): void {
    this.#db.prepare('DELETE FROM groups WHERE id = ?').run(groupId)
  }

  listGroups(userId: string): { group: GroupRow; member: GroupMemberRow }[] {
    return this.#db
      .prepare('SELECT g.*, m.role AS member_role, m.joined AS member_joined, m.joined_at AS member_joined_at, m.trusted AS member_trusted, m.created_at AS member_created_at FROM groups g JOIN group_members m ON m.group_id = g.id AND m.user_id = ?')
      .all(userId)
      .map((row) => {
        const raw = row as unknown as GroupRow & {
          member_role: GroupMemberRow['role']
          member_joined: number
          member_joined_at: number | null
          member_trusted: number
          member_created_at: number
        }
        const { member_role, member_joined, member_joined_at, member_trusted, member_created_at, ...group } = raw
        return {
          group,
          member: { group_id: group.id, user_id: userId, role: member_role, joined: member_joined, joined_at: member_joined_at, trusted: member_trusted, created_at: member_created_at },
        }
      }) as { group: GroupRow; member: GroupMemberRow }[]
  }

  // face-to-face codes ----------------------------------------------------

  pruneFaceCodes(now: number): void {
    this.#db.prepare('DELETE FROM group_codes WHERE expires_at <= ?').run(now)
  }

  recordSafety(input: { id: string; ownerId: string; agentId: string; taskId: string; sourceKind: 'group' | 'dm'; sourceId: string; sourceName: string; requesterId: string | null; requesterName: string | null; kind: 'stop' | 'unavailable' | 'restore'; detail?: string | null; excerpt?: string | null }): void {
    this.#db.prepare('INSERT INTO safety_events (id, owner_id, agent_id, task_id, source_kind, source_id, source_name, requester_id, requester_name, kind, detail, excerpt, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.id, input.ownerId, input.agentId, input.taskId, input.sourceKind, input.sourceId, input.sourceName, input.requesterId, input.requesterName, input.kind, input.detail ?? null, input.excerpt ?? null, Date.now())
  }

  safetyDigest(ownerId: string, since: number): { sourceKind: 'group' | 'dm'; sourceId: string; sourceName: string; count: number; lastAt: number; events: { id: string; kind: string; detail: string | null; excerpt: string | null; requesterName: string | null; at: number }[] }[] {
    const rows = this.#db.prepare('SELECT * FROM safety_events WHERE owner_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 500').all(ownerId, since) as unknown as { id: string; source_kind: 'group' | 'dm'; source_id: string; source_name: string; kind: string; detail: string | null; excerpt: string | null; requester_name: string | null; created_at: number }[]
    const groups = new Map<string, { sourceKind: 'group' | 'dm'; sourceId: string; sourceName: string; count: number; lastAt: number; events: { id: string; kind: string; detail: string | null; excerpt: string | null; requesterName: string | null; at: number }[] }>()
    for (const row of rows) {
      const key = `${row.source_kind}:${row.source_id}`
      const found = groups.get(key) ?? { sourceKind: row.source_kind, sourceId: row.source_id, sourceName: row.source_name, count: 0, lastAt: row.created_at, events: [] }
      found.count += 1
      found.events.push({ id: row.id, kind: row.kind, detail: row.detail, excerpt: row.excerpt, requesterName: row.requester_name, at: row.created_at })
      groups.set(key, found)
    }
    return [...groups.values()]
  }

  setStatusNote(taskId: string, agentId: string, kind: string, text: string, detail: string | null, expiresAt: number | null): void {
    this.#db.prepare('INSERT INTO task_status_notes (task_id, agent_id, kind, text, detail, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(task_id, agent_id, kind) DO UPDATE SET text = excluded.text, detail = excluded.detail, updated_at = excluded.updated_at, expires_at = excluded.expires_at')
      .run(taskId, agentId, kind, text, detail, Date.now(), expiresAt)
  }

  statusNotes(taskId: string, now = Date.now()): { agentId: string; kind: string; text: string; detail: string | null; updatedAt: number; expiresAt: number | null }[] {
    this.#db.prepare('DELETE FROM task_status_notes WHERE task_id = ? AND expires_at IS NOT NULL AND expires_at <= ?').run(taskId, now)
    return this.#db.prepare('SELECT agent_id AS agentId, kind, text, detail, updated_at AS updatedAt, expires_at AS expiresAt FROM task_status_notes WHERE task_id = ? ORDER BY updated_at DESC').all(taskId) as unknown as { agentId: string; kind: string; text: string; detail: string | null; updatedAt: number; expiresAt: number | null }[]
  }

  clearStatusNotes(taskId: string, agentId: string, kinds: string[]): void {
    for (const kind of kinds) this.#db.prepare('DELETE FROM task_status_notes WHERE task_id = ? AND agent_id = ? AND kind = ?').run(taskId, agentId, kind)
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
