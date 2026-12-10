// A production database boots through Db(), not just fresh test DBs. These
// cases pin the shape older installs are on, so a SCHEMA statement that needs
// a newer column cannot run before the migration adds it.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it } from 'vitest'

import { Db, SCHEMA_VERSION } from '../src/db.js'

const dirs: string[] = []

function newFile(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'atelier-upgrade-'))
  dirs.push(dir)
  return path.join(dir, 'atelier.db')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** messages as it looked before 990d11f6 (no client_id, no later columns). */
function oldMessages(file: string): void {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text TEXT NOT NULL,
    attachments TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    seq INTEGER NOT NULL
  )`)
  db.close()
}

/** A v47 database whose page_versions predates round drafts. */
function oldPageVersions(file: string): void {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, display_username TEXT NOT NULL DEFAULT '', email TEXT, quota TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE pages (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id), task_id TEXT, title TEXT NOT NULL, current_version INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);
    CREATE TABLE page_versions (page_id TEXT NOT NULL REFERENCES pages(id), version INTEGER NOT NULL, created_at INTEGER NOT NULL, bytes INTEGER NOT NULL, manifest_json TEXT, PRIMARY KEY (page_id, version));
    INSERT INTO users (id, username, email) VALUES ('u1', 'u1', 'u1@x');
    INSERT INTO pages (id, owner_id, title, current_version, created_at, updated_at) VALUES ('p1', 'u1', '旧页', 1, 1, 1);
    INSERT INTO page_versions (page_id, version, created_at, bytes) VALUES ('p1', 1, 1, 12);
    PRAGMA user_version = 47`)
  db.close()
}

/** A v30 database whose bubbles table still lacks owner_ask. */
function oldBubbles(file: string): void {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, display_username TEXT DEFAULT '', quota TEXT DEFAULT '{}', created_at INTEGER DEFAULT 1, updated_at INTEGER DEFAULT 1);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, title TEXT, prompt TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);
    CREATE TABLE rounds (id TEXT PRIMARY KEY, task_id TEXT, started_at INTEGER);
    CREATE TABLE messages (id TEXT PRIMARY KEY, task_id TEXT, role TEXT, text TEXT, attachments TEXT DEFAULT '[]', seq INTEGER, created_at INTEGER);
    CREATE TABLE bubbles (
      id TEXT PRIMARY KEY, round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('text', 'deliverable', 'page', 'file', 'ask')),
      text TEXT, deliverable_id TEXT, page_id TEXT, file_path TEXT, question_id TEXT,
      card TEXT NOT NULL DEFAULT '', channel TEXT,
      created_at INTEGER NOT NULL, indexed INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO users (id, created_at, updated_at) VALUES ('u1', 1, 1); INSERT INTO tasks (id, user_id, status, created_at, updated_at) VALUES ('t1', 'u1', 'done', 1, 1); INSERT INTO rounds (id, task_id, started_at) VALUES ('r1', 't1', 1);
    INSERT INTO bubbles (id, round_id, task_id, type, text, card, channel, created_at) VALUES ('b1', 'r1', 't1', 'text', 'old', '{"kind":"x"}', 'wechat', 1);
    PRAGMA user_version = 30`)
  db.close()
}

const columns = (db: Db): string[] =>
  (db.raw.prepare("PRAGMA table_info('messages')").all() as unknown as { name: string }[]).map((col) => col.name)

/** agents as it looked before the heartbeat rewrite (schema 6). */
function oldAgents(file: string): void {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE agents (
    user_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    persona TEXT NOT NULL DEFAULT '',
    active_pet_id TEXT,
    check_enabled INTEGER NOT NULL DEFAULT 1,
    check_per_day INTEGER NOT NULL DEFAULT 2,
    check_window TEXT NOT NULL DEFAULT '08:00-22:00',
    check_list TEXT NOT NULL DEFAULT '看看我的任务和定时任务有没有失败或在等我；我说过要做的事有没有到期',
    check_last_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  INSERT INTO agents (user_id, name, created_at, updated_at) VALUES ('u1', '噜噜', 1, 1);
  PRAGMA user_version = 6`)
  db.close()
}

/** model_usage as it looked before voice metering (schema 9). */
function oldUsage(file: string): void {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE model_usage (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'self',
    purpose TEXT NOT NULL,
    source TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    cached_input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    estimated INTEGER NOT NULL DEFAULT 0,
    task_id TEXT,
    created_at INTEGER NOT NULL
  );
  INSERT INTO model_usage (id, user_id, purpose, source, input_tokens, output_tokens, created_at) VALUES ('u', 'u1', 'chat', 'platform', 10, 2, 1);
  PRAGMA user_version = 9`)
  db.close()
}

const usageColumns = (db: Db): string[] =>
  (db.raw.prepare("PRAGMA table_info('model_usage')").all() as unknown as { name: string }[]).map((col) => col.name)


const userColumns = (db: Db): string[] =>
  (db.raw.prepare("PRAGMA table_info('users')").all() as unknown as { name: string }[]).map((col) => col.name)

describe('upgrading an older database', () => {
  it('adds the feedback table to a v45 database', () => {
    const file = newFile()
    const first = new Db(file)
    first.raw.exec('DROP TABLE feedback')
    first.raw.exec('PRAGMA user_version = 45')
    first.close()

    const db = new Db(file)
    try {
      const columns = db.raw.prepare("PRAGMA table_info('feedback')").all() as unknown as { name: string }[]
      expect(columns.map((column) => column.name)).toEqual(expect.arrayContaining(['id', 'user_id', 'text', 'page', 'images', 'status', 'note']))
      expect((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    } finally {
      db.close()
    }
  })


  it('adds the pinned goal to a v21 summary table and defaults it empty', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.createTask({ id: 't1', userId: 'u1', kind: 'side', title: '', prompt: '', status: 'done' })
    first.raw.exec('ALTER TABLE conversation_summaries DROP COLUMN pinned_goal')
    first.raw.exec('PRAGMA user_version = 21')
    first.close()

    const db = new Db(file)
    try {
      const summaryCols = (db.raw.prepare("PRAGMA table_info('conversation_summaries')").all() as unknown as { name: string }[]).map((col) => col.name)
      expect(summaryCols).toContain('pinned_goal')
      db.saveSummary({ id: 's1', taskId: 't1', userId: 'u1', text: 'x', from: 1, to: 2, dataVersion: 0 })
      expect(db.activeSummary('t1')?.pinned_goal).toBe('')
    } finally {
      db.close()
    }
  })

  it('adds the skill catalog, backfills installed skills and the dynamic column', () => {
    const file = newFile()
    const first = new Db(file)
    first.raw.exec('DROP TABLE skill_catalog')
    first.raw.prepare("INSERT INTO connectors (id, user_id, kind, source, name, ref, tools_json, status, enabled, created_at, updated_at) VALUES ('c1', 'u1', 'skill', 'skill_zip', 'x', '', ?, 'active', 1, 1, 1)").run(JSON.stringify([{ name: 'tidy', description: '整理表格' }]))
    first.raw.exec('PRAGMA user_version = 16')
    first.close()

    const db = new Db(file)
    try {
      expect(columns(db)).toContain('dynamic')
      expect(db.raw.prepare('SELECT skill_id, line FROM skill_catalog WHERE connector_id = \'c1\'').get()).toEqual({ skill_id: 'tidy', line: '整理表格' })
    } finally {
      db.close()
    }
  })

  it('rebuilds bubbles so owner_ask cards can be stored', () => {
    const file = newFile()
    oldBubbles(file)
    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT text, card, channel FROM bubbles WHERE id = 'b1'").get()).toEqual({ text: 'old', card: '{"kind":"x"}', channel: 'wechat' })
      expect(() => db.addBubble({ id: 'b2', roundId: 'r1', taskId: 't1', type: 'owner_ask', text: 'new', card: '{"kind":"y"}', channel: 'feishu' })).not.toThrow()
      expect(db.raw.prepare("SELECT card, channel FROM bubbles WHERE id = 'b2'").get()).toEqual({ card: '{"kind":"y"}', channel: 'feishu' })
      expect(db.raw.prepare("SELECT 1 FROM history_docs WHERE id = 'b:b2'").get()).toBeTruthy()
      for (const trigger of ['bubbles_history_ai', 'bubbles_history_au', 'bubbles_history_ad']) {
        expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(trigger)).toBeTruthy()
      }
      for (const table of ['conversation_briefs', 'group_pauses', 'brief_reminded', 'owner_requests', 'conversation_notes']) {
        expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)).toBeTruthy()
      }
    } finally {
      db.close()
    }
  })

  it('adds client_id and its unique index to a table that predates them', () => {
    const file = newFile()
    oldMessages(file)
    const db = new Db(file)
    try {
      expect(columns(db)).toContain('client_id')
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'messages_client'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })

  it('renames the check columns, drops the daily limit and moves the old quiet default', () => {
    const file = newFile()
    oldAgents(file)
    const db = new Db(file)
    try {
      const agent = db.agent('u1')!
      expect(agent.name).toBe('噜噜')
      expect(agent.heartbeat_enabled).toBe(1)
      expect(agent.quiet_hours).toBe('22:00-08:00')
      expect(agent.heartbeat_list).toBe('')
      expect(agent.heartbeat_last_at).toBeNull()
      expect((db.raw.prepare("PRAGMA table_info('agents')").all() as unknown as { name: string }[]).map((col) => col.name)).not.toContain('check_per_day')
    } finally {
      db.close()
    }
  })

  it('keeps a user-chosen 08:00-22:00 on later schema bumps', () => {
    const file = newFile()
    oldAgents(file)
    const first = new Db(file)
    first.raw.prepare("UPDATE agents SET quiet_hours = '08:00-22:00' WHERE user_id = 'u1'").run()
    first.raw.exec('PRAGMA user_version = 9')
    first.close()

    const second = new Db(file)
    try {
      expect(second.agent('u1')?.quiet_hours).toBe('08:00-22:00')
    } finally {
      second.close()
    }
  })

  it('drops builtin and event display rules down to user tool and skill rules', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'old', displayName: 'Old', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.raw.exec(`DROP TABLE display_rules;
      CREATE TABLE display_rules (
        id TEXT PRIMARY KEY, owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('event', 'tool', 'skill')), trigger_key TEXT NOT NULL,
        transform_id TEXT REFERENCES item_definitions(id), clip TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, issued, content_hash, manifest, clips, status, created_at)
        VALUES ('tr', 'transform', 'u1', 'u1', 1, 1, 'h', '{}', '[]', 'active', 1);
      INSERT INTO display_rules (id, owner_id, trigger_kind, trigger_key, transform_id, clip, enabled, created_at, updated_at) VALUES
        ('builtin', NULL, 'event', 'working', NULL, 'working', 1, 1, 1),
        ('event', 'u1', 'event', 'idle', NULL, 'idle', 1, 1, 1),
        ('tool', 'u1', 'tool', 'file_read', 'tr', '', 1, 1, 1);
      PRAGMA user_version = 40`)
    first.close()

    const db = new Db(file)
    try {
      expect((db.raw.prepare('PRAGMA table_info(display_rules)').all() as unknown as { name: string; notnull: number }[]).map((col) => col.name)).toEqual(expect.arrayContaining(['owner_id', 'trigger_kind', 'trigger_key', 'transform_id', 'enabled']))
      expect((db.raw.prepare('PRAGMA table_info(display_rules)').all() as unknown as { name: string }[]).map((col) => col.name)).not.toContain('clip')
      expect(db.raw.prepare('SELECT id FROM display_rules ORDER BY id').all()).toEqual([{ id: 'tool' }])
    } finally {
      db.close()
    }
  })

  it('adds onboarded_at and the onboarding table to a v5 database', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'old', displayName: 'Old', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('ALTER TABLE users DROP COLUMN onboarded_at; DROP TABLE onboarding; PRAGMA user_version = 5')
    raw.close()

    const db = new Db(file)
    try {
      expect(userColumns(db)).toContain('onboarded_at')
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'onboarding'").get()).toBeTruthy()
      expect(db.user('u1')?.onboarded_at).toBeNull()
      const cols = (db.raw.prepare("PRAGMA table_info('onboarding')").all() as unknown as { name: string }[]).map((col) => col.name)
      expect(cols).toEqual(expect.arrayContaining(['checklist', 'greeted']))
      expect(cols).not.toContain('stage')
      expect(cols).not.toContain('draft')
    } finally {
      db.close()
    }
  })

  it('replaces the v25 onboarding row and adds the bubble card column', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'old', displayName: 'Old', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec(`
      UPDATE users SET onboarded_at = 5 WHERE id = 'u1';
      DROP TABLE onboarding;
      CREATE TABLE onboarding (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        stage TEXT NOT NULL DEFAULT 'face',
        draft TEXT NOT NULL DEFAULT '{}',
        quiet TEXT NOT NULL DEFAULT '22:00-08:00',
        started_at INTEGER NOT NULL,
        finished_at INTEGER
      );
      INSERT INTO onboarding (user_id, stage, draft, quiet, started_at, finished_at) VALUES ('u1', 'done', '{}', '23:00-07:00', 1, 2);
      ALTER TABLE bubbles DROP COLUMN card;
      PRAGMA user_version = 25
    `)
    raw.close()

    const db = new Db(file)
    try {
      const bubbleCols = (db.raw.prepare("PRAGMA table_info('bubbles')").all() as unknown as { name: string }[]).map((col) => col.name)
      expect(bubbleCols).toContain('card')
      const cols = (db.raw.prepare("PRAGMA table_info('onboarding')").all() as unknown as { name: string }[]).map((col) => col.name)
      expect(cols).not.toContain('stage')
      expect(cols).not.toContain('draft')
      expect(cols).toEqual(expect.arrayContaining(['checklist', 'greeted']))
      expect(db.onboarding('u1')).toMatchObject({ quiet: '23:00-07:00', checklist: '', greeted: 0, finished_at: 2 })
      expect(db.user('u1')?.onboarded_at).toBe(5)
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'bubbles_round'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })

  it('adds the round steps table to a v16 database', () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE round_steps; PRAGMA user_version = 16')
    raw.close()
    const db = new Db(file)
    try {
      for (const table of ['round_steps']) {
        expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)).toBeTruthy()
      }
    } finally {
      db.close()
    }
  })

  it('adds voice metering columns without billing old rows by mistake', () => {
    const file = newFile()
    oldUsage(file)
    const db = new Db(file)
    try {
      expect(usageColumns(db)).toContain('audio_seconds')
      expect(usageColumns(db)).toContain('billed')
      expect(db.raw.prepare("SELECT billed, audio_seconds FROM model_usage WHERE id = 'u'").get()).toEqual({ billed: 1, audio_seconds: 0 })
    } finally {
      db.close()
    }
  })

  it('adds the suggestion switches to a v15 database and defaults them on', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'old', displayName: 'Old', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('ALTER TABLE users DROP COLUMN suggest_followups; ALTER TABLE users DROP COLUMN suggest_history; ALTER TABLE users DROP COLUMN suggest_autocomplete; DROP TABLE message_reactions; PRAGMA user_version = 15')
    raw.close()

    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'message_reactions'").get()).toBeTruthy()
      expect(userColumns(db)).toEqual(expect.arrayContaining(['suggest_followups', 'suggest_history', 'suggest_autocomplete']))
      const user = db.user('u1')!
      expect(user.suggest_followups).toBe(1)
      expect(user.suggest_history).toBe(1)
      expect(user.suggest_autocomplete).toBe(1)
      db.updateProfile('u1', { suggestHistory: false })
      expect(db.user('u1')?.suggest_history).toBe(0)
      expect(db.user('u1')?.suggest_followups).toBe(1)
    } finally {
      db.close()
    }
  })

  it('creates the follow-up table on a v15 database', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'old', displayName: 'Old', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    const task = first.ensureMainTask('u1')
    const round = first.createRound('r1', task.id)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE round_follow_ups; PRAGMA user_version = 15')
    raw.close()

    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'round_follow_ups'").get()).toBeTruthy()
      db.setRoundFollowUps(round.id, task.id, [{ label: '拆成三份', prompt: '拆成三份' }])
      expect(db.roundFollowUps(round.id)).toEqual([{ label: '拆成三份', prompt: '拆成三份' }])
    } finally {
      db.close()
    }
  })

  it('adds the recommendation proposal table to a v15 database', () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE connector_proposals; PRAGMA user_version = 15')
    raw.close()
    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'connector_proposals'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })

  it('adds the one-time flag to existing schedules and keeps their default', () => {
    const file = newFile()
    const first = new Db(file)
    first.raw.prepare("INSERT INTO users (id, username, display_name, email) VALUES ('u1', 'u1', 'u1', 'u1@x')").run()
    first.raw.prepare("INSERT INTO schedules (id, user_id, title, prompt, attachments, cron, timezone, status, created_at, updated_at) VALUES ('s1', 'u1', 't', 'p', '[]', '0 8 * * *', 'UTC', 'active', 1, 1)").run()
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('ALTER TABLE schedules DROP COLUMN once; PRAGMA user_version = 26')
    raw.close()

    const db = new Db(file)
    try {
      expect(db.schedule('s1')?.once).toBe(0)
      expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    } finally {
      db.close()
    }
  })

  it('creates the channel tables on an install that predates them', () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE channel_bindings; DROP TABLE channel_codes; DROP TABLE channel_seen; DROP TABLE channel_attempts; PRAGMA user_version = 38')
    raw.close()

    const db = new Db(file)
    try {
      for (const table of ['channel_bindings', 'channel_codes', 'channel_seen', 'channel_attempts']) {
        expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)).toBeTruthy()
      }
      expect((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    } finally {
      db.close()
    }
  })

  it('creates the delivery context table on a v39 database', () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('DROP TABLE outbound_context; PRAGMA user_version = 39')
    raw.close()

    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'outbound_context'").get()).toBeTruthy()
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'outbound_context_pending'").get()).toBeTruthy()
      expect((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    } finally {
      db.close()
    }
  })

  it('adds the delivery error code to a v43 database', () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('ALTER TABLE outbound_deliveries DROP COLUMN error_code; PRAGMA user_version = 43')
    raw.close()

    const db = new Db(file)
    try {
      expect((db.raw.prepare("PRAGMA table_info('outbound_deliveries')").all() as unknown as { name: string }[]).some((col) => col.name === 'error_code')).toBe(true)
      expect((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    } finally {
      db.close()
    }
  })
})

describe('model limits table', () => {
  it('adds model_limits to a version 5 database', () => {
    const file = newFile()
    const raw = new DatabaseSync(file)
    raw.exec('PRAGMA user_version = 5')
    raw.close()
    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'model_limits'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })
})

describe('greenfield session storage', () => {
  it('has no legacy sessions table on a fresh database', () => {
    const db = new Db(newFile())
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it('drops populated legacy sessions, keeps ba_session and survives a second boot', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'old', displayName: 'Old', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.raw.exec(`CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ); CREATE INDEX sessions_user ON sessions(user_id);
    INSERT INTO sessions VALUES ('legacy', 'u1', 1, 9999999999999);
    INSERT INTO ba_session (id, token, user_id, expires_at) VALUES ('live', 'token', 'u1', '2099-01-01T00:00:00.000Z')`)
    first.close()

    const second = new Db(file)
    try {
      expect(second.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()).toBeUndefined()
      expect(second.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'sessions_user'").get()).toBeUndefined()
      expect(second.raw.prepare("SELECT id, token FROM ba_session").get()).toEqual({ id: 'live', token: 'token' })
    } finally {
      second.close()
    }

    const third = new Db(file)
    try {
      expect(third.raw.prepare("SELECT id FROM ba_session").get()).toEqual({ id: 'live' })
    } finally {
      third.close()
    }
  })
  it('adds the agent read column and rebinds client ids to their sender', () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec("DROP INDEX messages_client; CREATE UNIQUE INDEX messages_client ON messages(task_id, client_id) WHERE client_id IS NOT NULL; ALTER TABLE tasks DROP COLUMN agent_read_seq; PRAGMA user_version = 12")
    raw.close()

    const db = new Db(file)
    try {
      expect((db.raw.prepare("PRAGMA table_info('tasks')").all() as unknown as { name: string }[]).map((col) => col.name)).toContain('agent_read_seq')
      const index = db.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'messages_client'").get() as { sql: string }
      expect(index.sql).toContain('task_id, sender_id, client_id')
    } finally {
      db.close()
    }
  })

  it('adds the upload hash index before a v21 upload can use it', () => {
    const file = newFile()
    const old = new DatabaseSync(file)
    old.exec('PRAGMA user_version = 22')
    old.close()
    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'upload_hashes'").get()).toBeTruthy()
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'upload_daily'").get()).toBeTruthy()
      db.recordUploadHash({ caller_id: 'u1', sha256: 'a'.repeat(64), transform: 'webp-v1', source_size: 4, stored_size: 3, source_task_id: 't1', source_path: 'uploads/a.webp', source_mtime_ms: 1, created_at: 1 })
      expect(db.uploadHashByPath('t1', 'uploads/a.webp')?.sha256).toBe('a'.repeat(64))
    } finally {
      db.close()
    }
  })

  it('adds the cached vision answer to existing BYOK rows', () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec(`ALTER TABLE user_magpie DROP COLUMN vision;
      ALTER TABLE user_magpie DROP COLUMN vision_model;
      INSERT INTO user_magpie (user_id, key_iv, key_tag, key_ciphertext, key_hint, provider_id, model, updated_at)
        VALUES ('u1', 'iv', 'tag', 'cipher', 'hint', 'provider', 'model', 7);
      PRAGMA user_version = 34`)
    raw.close()

    const db = new Db(file)
    try {
      const cols = (db.raw.prepare("PRAGMA table_info('user_magpie')").all() as unknown as { name: string }[]).map((col) => col.name)
      expect(cols).toEqual(expect.arrayContaining(['vision', 'vision_model']))
      expect(db.raw.prepare('SELECT * FROM user_magpie WHERE user_id = ?').get('u1')).toMatchObject({ key_hint: 'hint', provider_id: 'provider', model: 'model', vision: null, vision_model: null })
      expect((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
    } finally {
      db.close()
    }
  })

  it("adds the personal voice glossary to an existing user", () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec("ALTER TABLE users DROP COLUMN voice_glossary; PRAGMA user_version = 32")
    raw.close()

    const db = new Db(file)
    try {
      expect((db.raw.prepare("PRAGMA table_info('users')").all() as unknown as { name: string }[]).map((col) => col.name)).toContain('voice_glossary')
    } finally {
      db.close()
    }
  })

  it('replaces page kv with the document store', () => {
    const file = newFile()
    const first = new Db(file)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec('CREATE TABLE page_kv (page_id TEXT NOT NULL, scope TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT \'\', key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (page_id, scope, user_id, key)); PRAGMA user_version = 33')
    raw.close()

    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'page_kv'").get()).toBeUndefined()
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'page_db'").get()).toBeTruthy()
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'page_assets'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })
})

describe('outbound web bubbles', () => {
  it('adds the channel column to an older bubbles table', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.createTask({ id: 't1', userId: 'u1', kind: 'main', title: '', prompt: '', status: 'done' })
    first.raw.exec('ALTER TABLE bubbles DROP COLUMN channel')
    first.raw.exec('PRAGMA user_version = 35')
    first.close()

    const db = new Db(file)
    try {
      const cols = (db.raw.prepare("PRAGMA table_info('bubbles')").all() as unknown as { name: string }[]).map((col) => col.name)
      expect(cols).toContain('channel')
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'outbound_message'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })
})

describe('outbound channel constraint', () => {
  it('rebuilds an old wechat/webhook CHECK so a new channel can be queued', () => {
    const file = newFile()
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE outbound_deliveries (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, task_id TEXT, round_id TEXT, message_id TEXT,
      group_key TEXT NOT NULL, channel TEXT NOT NULL CHECK (channel IN ('wechat', 'webhook')),
      target TEXT NOT NULL, payload TEXT NOT NULL, idempotency_key TEXT NOT NULL, client_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL DEFAULT 0, chunk_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'queued', recovered INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
      error_category TEXT, error_message TEXT, next_retry_at INTEGER, server_message_id TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      UNIQUE (channel, user_id, target, idempotency_key)
    );
    INSERT INTO outbound_deliveries (id, user_id, group_key, channel, target, payload, idempotency_key, client_id, created_at, updated_at)
      VALUES ('d1', 'u1', 'g', 'wechat', 't', '{}', 'k', 'c', 1, 1);
    PRAGMA user_version = 35`)
    old.close()

    const db = new Db(file)
    try {
      db.raw.prepare("INSERT INTO outbound_deliveries (id, user_id, group_key, channel, target, payload, idempotency_key, client_id, created_at, updated_at) VALUES ('d2', 'u1', 'g2', 'feishu', 't', '{}', 'k2', 'c2', 1, 1)").run()
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM outbound_deliveries").get()).toEqual({ n: 2 })
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'outbound_message'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })

  it('drops the v41 builtin display rows and empty builtin index', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'u1', displayName: 'U', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec(`DROP TABLE display_rules;
      CREATE TABLE display_rules (
        id TEXT PRIMARY KEY,
        pet_id TEXT REFERENCES pets(id) ON DELETE CASCADE,
        trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('event','time','idle_for')),
        trigger_key TEXT NOT NULL,
        clip TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1
      );
      INSERT INTO display_rules (id, trigger_kind, trigger_key, clip, priority, enabled) VALUES ('idle', 'event', 'idle', 'idle', 10, 1), ('work', 'event', 'working', 'working', 20, 1);
      PRAGMA user_version = 41`)
    raw.close()

    const db = new Db(file)
    try {
      expect(db.raw.prepare('SELECT COUNT(*) AS n FROM display_rules').get()).toEqual({ n: 0 })
      expect((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'display_rules_builtin'").get()).toBeUndefined()
    } finally {
      db.close()
    }
  })

  it('rebuilds display rules and drops the never-run kinds', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'u1', displayName: 'U', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec(`DROP TABLE display_rules;
      CREATE TABLE display_rules (
        id TEXT PRIMARY KEY,
        pet_id TEXT REFERENCES pets(id) ON DELETE CASCADE,
        trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('event','time','idle_for')),
        trigger_key TEXT NOT NULL,
        clip TEXT NOT NULL,
        priority INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1
      );
      INSERT INTO display_rules (id, trigger_kind, trigger_key, clip, priority, enabled) VALUES ('keep', 'event', 'working', 'working', 20, 1), ('drop', 'idle_for', '600', 'signature', 5, 1);
      PRAGMA user_version = 39`)
    raw.close()

    const db = new Db(file)
    try {
      const cols = (db.raw.prepare("PRAGMA table_info('display_rules')").all() as unknown as { name: string }[]).map((col) => col.name)
      expect(cols).toEqual(expect.arrayContaining(['owner_id', 'transform_id', 'created_at', 'updated_at']))
      expect(cols).not.toContain('pet_id')
      expect(cols).not.toContain('priority')
      expect(cols).not.toContain('clip')
      expect(db.raw.prepare('SELECT COUNT(*) AS n FROM display_rules').get()).toEqual({ n: 0 })
      expect((db.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION)
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'display_rules_owner'").get()).toBeTruthy()
    } finally {
      db.close()
    }
  })
})

describe('speech style table', () => {
  it('creates the table on a v55 database', () => {
    const file = newFile()
    const first = new Db(file)
    first.raw.exec('DROP TABLE speech_style')
    first.raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
    first.close()
    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'speech_style'").get()).toBeTruthy()
      expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    } finally {
      db.close()
    }
  })
})

describe('connector license column', () => {
  it('adds an empty license on an older database', () => {
    const file = newFile()
    const first = new Db(file)
    first.raw.prepare("INSERT INTO users (id, username, display_name, email) VALUES ('u1', 'u1', 'u1', 'u1@x')").run()
    first.raw.prepare("INSERT INTO connectors (id, user_id, kind, source, name, ref, tools_json, status, enabled, created_at, updated_at) VALUES ('c1', 'u1', 'skill', 'skill_zip', 'x', '', '[]', 'active', 1, 1, 1)").run()
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec(`ALTER TABLE connectors DROP COLUMN license; PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
    raw.close()

    const db = new Db(file)
    try {
      expect((db.raw.prepare('PRAGMA table_info(connectors)').all() as unknown as { name: string }[]).some((column) => column.name === 'license')).toBe(true)
      expect(db.raw.prepare("SELECT license FROM connectors WHERE id = 'c1'").get()).toEqual({ license: '' })
      expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    } finally {
      db.close()
    }
  })
})

describe('experiments column', () => {
  it('starts experiments empty on an older database', () => {
    const file = newFile()
    const first = new Db(file)
    first.raw.prepare("INSERT INTO users (id, username, display_name, email) VALUES ('u1', 'u1', 'u1', 'u1@x')").run()
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec(`ALTER TABLE users DROP COLUMN experiments; PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
    raw.close()

    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT experiments FROM users WHERE id = 'u1'").get()).toEqual({ experiments: '{}' })
      expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    } finally {
      db.close()
    }
  })
})

describe('blind entry manual column', () => {
  it('adds manual with a zero default to an older database', () => {
    const file = newFile()
    const first = new Db(file)
    first.raw.exec(`
      INSERT INTO blind_machines (id, title, kind, price, created_at) VALUES ('m', '机器', 'character', 1, 1);
      INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, issued, content_hash, manifest, clips, status, created_at)
        VALUES ('i', 'character', 'u', 'u', 1, 1, 'h', '{}', '[]', 'active', 1);
      INSERT INTO blind_entries (machine_id, item_id, tier) VALUES ('m', 'i', 'common');
      INSERT INTO users (id, username, display_name, email) VALUES ('u1', 'u1', 'u1', 'u1@x');
      INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, issued, content_hash, manifest, clips, status, created_at)
        VALUES ('tr', 'transform', 'u1', 'u1', 1, 1, 'h', '{}', '[]', 'active', 1);
      INSERT INTO display_rules (id, owner_id, trigger_kind, trigger_key, transform_id, enabled, created_at, updated_at)
        VALUES ('rule', 'u1', 'tool', 'file_read', 'tr', 1, 1, 1);
    `)
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec(`ALTER TABLE blind_entries DROP COLUMN manual; PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
    raw.close()

    const db = new Db(file)
    try {
      const columns = db.raw.prepare("PRAGMA table_info('blind_entries')").all() as unknown as { name: string }[]
      expect(columns.some((column) => column.name === 'manual')).toBe(true)
      expect(db.raw.prepare("SELECT manual FROM blind_entries WHERE item_id = 'i'").get()).toEqual({ manual: 0 })
      expect(db.raw.prepare("SELECT id, owner_id, trigger_kind, trigger_key FROM display_rules").all()).toEqual([
        { id: 'rule', owner_id: 'u1', trigger_kind: 'tool', trigger_key: 'file_read' },
      ])
      expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    } finally {
      db.close()
    }
  })

  it('adds round columns after an old page_versions table exists', () => {
    const file = newFile()
    oldPageVersions(file)
    const db = new Db(file)
    try {
      expect(db.raw.prepare("SELECT kind, status FROM page_versions WHERE page_id = 'p1' AND version = 1").get()).toEqual({ kind: 'legacy', status: 'final' })
      expect(db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'page_versions_round'").get()).toBeTruthy()
      expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    } finally {
      db.close()
    }
  })
})

describe('activity conditions', () => {
  it('renames the old task condition, but the stock title only', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    const insert = first.raw.prepare("INSERT INTO activities (id, kind, title, starts_at, period, condition, rewards, created_by, created_at) VALUES (?, 'daily_task', ?, 1, 'daily', ?, '[]', 'u1', 1)")
    insert.run('stock', '今天发一个任务', 'task_used_today')
    insert.run('custom', '管理员起的名字', 'task_used_today')
    insert.run('renamed', '今天发一个任务', 'message_today')
    first.raw.prepare(`INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, clips, price, listed, status, version, created_at) VALUES ('ZING-T-900001', 'transform', 'platform', 'platform', ?, NULL, 0, 'h', ?, '[]', NULL, 0, 'active', 0, ?)`).run(Date.now(), JSON.stringify({ name: 't', description: '', attributes: {}, actions: [{ name: 'a', durationSec: 1 }], styleVersion: null, model: null, aiGenerated: true }), Date.now())
    first.raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
    first.close()

    const db = new Db(file)
    try {
      expect(db.raw.prepare('SELECT id, title, condition FROM activities ORDER BY id').all()).toEqual([
        { id: 'custom', title: '管理员起的名字', condition: 'message_today' },
        { id: 'renamed', title: '今天发一个任务', condition: 'message_today' },
        { id: 'stock', title: '今天和噜噜聊一句', condition: 'message_today' },
      ])
      expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    } finally {
      db.close()
    }
  })
})

it('adds safety event and status note tables to the previous database with existing rows', () => {
  const file = newFile()
  const first = new Db(file)
  first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  first.createTask({ id: 't1', userId: 'u1', kind: 'main', title: '旧任务', prompt: 'p', status: 'done' })
  first.raw.exec(`DROP TABLE task_status_notes; DROP TABLE safety_events; PRAGMA user_version = ${SCHEMA_VERSION - 1}`)
  first.close()
  const db = new Db(file)
  try {
    expect(db.user('u1')?.username).toBe('u1')
    expect(db.task('t1')?.title).toBe('旧任务')
    db.recordSafety({ id: 'e1', ownerId: 'u1', agentId: 'u1', taskId: 't1', sourceKind: 'dm', sourceId: 'd1', sourceName: '小明', requesterId: null, requesterName: null, kind: 'unavailable' })
    db.setStatusNote('t1', 'u1', 'restart', '重启了', null, null)
    expect(db.safetyDigest('u1', 0)).toHaveLength(1)
    expect(db.statusNotes('t1')).toHaveLength(1)
    expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
  } finally {
    db.close()
  }
})

it('adds trust columns to a v48 database with existing rows', () => {
  const file = newFile()
  const first = new Db(file)
  first.raw.exec("INSERT INTO users (id, username, display_name, email, created_at) VALUES ('u1','u1','u1','u1@x',1), ('u2','u2','u2','u2@x',1)")
  first.raw.exec("INSERT INTO contacts (user_id, friend_id, status, created_at, updated_at) VALUES ('u1','u2','accepted',1,1)")
  first.raw.exec("INSERT INTO tasks (id, user_id, kind, title, prompt, status, created_at, updated_at) VALUES ('t1','u1','group','g','','done',1,1)")
  first.raw.exec("INSERT INTO groups (id, task_id, name, owner_id, created_at) VALUES ('g1','t1','g','u1',1)")
  first.raw.exec("INSERT INTO group_members (group_id, user_id, role, joined, created_at) VALUES ('g1','u1','owner',1,1)")
  first.raw.exec('ALTER TABLE contacts DROP COLUMN trusted; ALTER TABLE group_members DROP COLUMN trusted; PRAGMA user_version = 48')
  first.close()

  const db = new Db(file)
  expect(db.contact('u1', 'u2')?.trusted).toBe(0)
  expect(db.groupMember('g1', 'u1')?.trusted).toBe(0)
  db.setContactTrusted('u1', 'u2', true)
  db.setGroupMemberTrusted('g1', 'u1', true)
  expect(db.contact('u1', 'u2')?.trusted).toBe(1)
  expect(db.groupMember('g1', 'u1')?.trusted).toBe(1)
  db.close()
})

it('migrates the real v49 bounty schema and delivers afterwards', async () => {
  const file = newFile()
  const old = new DatabaseSync(file)
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT, display_name TEXT DEFAULT '', email TEXT, quota TEXT DEFAULT '{}', created_at INTEGER DEFAULT 1);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, user_id TEXT, kind TEXT, title TEXT, prompt TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER);
    CREATE TABLE deliverables (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE credit_accounts (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE credit_entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, tx_id TEXT NOT NULL, account_id TEXT NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL, ref TEXT, created_at INTEGER NOT NULL);
    CREATE TABLE bounties (id TEXT PRIMARY KEY, poster_id TEXT NOT NULL, title TEXT NOT NULL, credits INTEGER NOT NULL CHECK (credits > 0), status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled')), deadline_at INTEGER NOT NULL, auto_settle_at INTEGER NOT NULL, best_delivery_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, settled_at INTEGER);
    CREATE TABLE bounty_takers (bounty_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (bounty_id, user_id));
    CREATE TABLE bounty_deliveries (id TEXT PRIMARY KEY, bounty_id TEXT NOT NULL, taker_id TEXT NOT NULL, deliverable_ref TEXT NOT NULL, delivered_at INTEGER NOT NULL, rejected INTEGER NOT NULL DEFAULT 0 CHECK (rejected IN (0, 1)), created_at INTEGER NOT NULL, UNIQUE (bounty_id, taker_id));
    INSERT INTO users (id, username) VALUES ('u1', 'u1'), ('u2', 'u2');
    INSERT INTO tasks (id, user_id, title, status, created_at, updated_at) VALUES ('t1', 'u2', 'x', 'done', 1, 1);`)
  const now = Date.now()
  for (let i = 0; i < 28; i += 1) {
    old.prepare("INSERT INTO bounties (id, poster_id, title, credits, status, deadline_at, auto_settle_at, created_at, updated_at) VALUES (?, 'u1', '旧单', 10, 'open', ?, ?, 1, 1)").run(`b${i}`, now + 86_400_000, now + 7 * 86_400_000)
  }
  old.prepare("INSERT INTO bounty_takers (bounty_id, user_id, created_at) VALUES ('b1', 'u2', 1)").run()
  old.prepare("INSERT INTO bounty_deliveries (id, bounty_id, taker_id, deliverable_ref, delivered_at, created_at) VALUES ('d1', 'b0', 'u2', 'OLD-0001', 1, 1)").run()
  old.prepare("INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES ('dv1', 't1', '/tmp/x', 'x.txt', 1, 'text/plain', 1)").run()
  old.exec(`INSERT INTO credit_accounts (id, owner, kind, created_at) VALUES ('user:u1', 'u1', 'user', 1), ('escrow', 'escrow', 'escrow', 1);
    INSERT INTO credit_entries (tx_id, account_id, delta, reason, created_at) VALUES ('tx', 'user:u1', -10, 'bounty_hold', 1), ('tx', 'escrow', 10, 'bounty_hold', 1); PRAGMA user_version = 49`)
  old.close()
  const db = new Db(file)
  try {
    expect((db.raw.prepare('SELECT COUNT(*) AS n FROM bounties').get() as { n: number }).n).toBe(28)
    expect((db.raw.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM credit_entries WHERE account_id = 'escrow'").get() as { n: number }).n).toBe(10)
    expect(db.raw.prepare("SELECT note FROM bounty_deliveries WHERE id = 'd1'").get()).toEqual({ note: '旧作品编号：OLD-0001' })
    const cols = (db.raw.prepare("PRAGMA table_info('bounty_deliveries')").all() as { name: string }[]).map((row) => row.name)
    expect(cols).not.toContain('deliverable_ref')
    expect((db.raw.prepare("PRAGMA table_info('bounty_takers')").all() as { name: string }[]).map((row) => row.name)).toContain('task_id')
    const { deliverBounty } = await import('../src/bounties/service.js')
    const filePath = path.join(path.dirname(file), 'new.txt')
    await import('node:fs/promises').then((fs) => fs.writeFile(filePath, 'new'))
    db.raw.prepare("INSERT INTO deliverables (id, task_id, path, name, size, mime, created_at) VALUES ('dv2', 't1', ?, 'new.txt', 3, 'text/plain', 1)").run(filePath)
    const root = path.dirname(file)
    const delivered = await deliverBounty({ db, credits: {} as never, tasks: {} as never, artifactsDir: root, bountyDir: path.join(root, 'bounties'), mintMediaDir: path.join(root, 'mint'), dataDir: root, now: () => now, tx: (work) => work() }, 'u2', 'b1', { items: [{ kind: 'file', ref: 'deliverable:dv2' }] })
    expect(delivered.id).toBeTruthy()
    if (!db.raw.prepare("SELECT 1 FROM tasks WHERE user_id = 'u2' AND kind = 'main'").get()) db.raw.prepare("UPDATE tasks SET kind = 'main' WHERE id = 't1'").run()
    const { workBounty, viewBounty, takeBounty } = await import('../src/bounties/service.js')
    const ctx: import('../src/bounties/service.js').BountyCtx = { db, credits: {} as never, tasks: { create: async () => ({ id: 'task-x' }) } as never, artifactsDir: root, bountyDir: path.join(root, 'bounties'), mintMediaDir: path.join(root, 'mint'), dataDir: root, now: () => now, tx: (work) => work() }
    takeBounty(ctx, 'u2', 'b2')
    expect((await workBounty(ctx, 'u2', 'b2')).taskId).toBe('task-x')
    const row = db.raw.prepare("SELECT * FROM bounties WHERE id = 'b2'").get() as never
    expect((viewBounty(ctx, row, 'u2') as { my: { workedTaskId: string } }).my.workedTaskId).toBe('task-x')
    expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
  } finally { db.close() }
})

describe('legacy tool names in events', () => {
  it('rewrites only tool.call names, leaves bodies alone, and is idempotent', async () => {
    const { parseEvent } = await import('@cellar/shared')
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    first.raw.prepare(`INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, clips, price, listed, status, version, created_at) VALUES ('ZING-T-900001', 'transform', 'platform', 'platform', ?, NULL, 0, 'h', ?, '[]', NULL, 0, 'active', 0, ?)`).run(Date.now(), JSON.stringify({ name: 't', description: '', attributes: {}, actions: [{ name: 'a', durationSec: 1 }], styleVersion: null, model: null, aiGenerated: true }), Date.now())
    first.raw.exec('PRAGMA user_version = 49')
    first.raw.prepare("INSERT INTO display_rules (id, owner_id, trigger_kind, trigger_key, transform_id, enabled, created_at, updated_at) VALUES ('r1', 'u1', 'tool', 'file_read', 'ZING-T-900001', 1, 1, 1)").run()
    first.close()
    const events = path.join(path.dirname(file), 'events')
    mkdirSync(events, { recursive: true })
    const log = path.join(events, 't1.jsonl')
    writeFileSync(log, [
      JSON.stringify({ kind: 'tool.call', payload: { name: 'file.read', args: { path: 'file.read' } } }),
      JSON.stringify({ kind: 'tool.call', payload: { name: 'connector_dir:abcd1234', args: {} } }),
      JSON.stringify({ kind: 'tool.result', payload: { ok: true, result: { name: 'file.read' } } }),
      JSON.stringify({ kind: 'deliverable.created', payload: { name: 'file.read', path: 'out.txt' } }),
      JSON.stringify({ v: 2, id: 'e-ask', seq: 5, ts: new Date().toISOString(), kind: 'ask.user', payload: { taskId: 't1', questionId: 'q', question: '选哪个' } }),
      '',
    ].join('\n'))

    const db = new Db(file)
    try {
      const lines = readFileSync(log, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line) as { kind: string; payload: Record<string, unknown> })
      expect(lines[0]?.payload.name).toBe('file_read')
      expect(lines[0]?.payload.args).toEqual({ path: 'file.read' })
      expect(lines[1]?.payload.name).toBe('connector_dir_abcd1234')
      expect(lines[2]?.payload.result).toEqual({ name: 'file.read' })
      expect(lines[3]?.payload.name).toBe('file.read')
      expect(db.displayRules('tool', 'file_read', 'u1')).toHaveLength(1)
      expect(db.displayRules('tool', 'file.read', 'u1')).toHaveLength(0)
      // Old ask.user lines must still parse after the upgrade.
      expect(parseEvent(JSON.stringify(lines[4]!)).ok).toBe(true)
      expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
    } finally {
      db.close()
    }
    const again = readFileSync(log, 'utf8')
    const reopened = new Db(file)
    try {
      expect(readFileSync(log, 'utf8')).toBe(again)
    } finally {
      reopened.close()
    }
  })

  it('does not rescan event files when only the cards version moves 56 to 57', () => {
    const file = newFile()
    const first = new Db(file)
    first.raw.exec('PRAGMA user_version = 56')
    first.close()
    const events = path.join(path.dirname(file), 'events')
    mkdirSync(events, { recursive: true })
    const log = path.join(events, 't1.jsonl')
    const line = JSON.stringify({ kind: 'tool.call', payload: { name: 'file.read', args: {} } })
    writeFileSync(log, line)
    const old = new Date('2020-01-02T03:04:05Z')
    utimesSync(log, old, old)
    const before = statSync(log).mtimeMs

    const db = new Db(file)
    expect(db.raw.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: SCHEMA_VERSION })
    db.close()
    expect(readFileSync(log, 'utf8')).toBe(line)
    expect(statSync(log).mtimeMs).toBe(before)
  })

})

it('migrates a v50 bounty schema and does not rename tool names twice', async () => {
  const file = newFile()
  const first = new Db(file)
  first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  first.raw.prepare(`INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, clips, price, listed, status, version, created_at) VALUES ('ZING-T-900001', 'transform', 'platform', 'platform', ?, NULL, 0, 'h', ?, '[]', NULL, 0, 'active', 0, ?)`).run(Date.now(), JSON.stringify({ name: 't', description: '', attributes: {}, actions: [{ name: 'a', durationSec: 1 }], styleVersion: null, model: null, aiGenerated: true }), Date.now())
  first.raw.prepare("INSERT INTO display_rules (id, owner_id, trigger_kind, trigger_key, transform_id, enabled, created_at, updated_at) VALUES ('r1', 'u1', 'tool', 'file_read', 'ZING-T-900001', 1, 1, 1)").run()
  first.raw.exec('DROP TABLE bounty_delivery_items; DROP TABLE bounty_disputes; DROP TABLE bounty_deliveries; DROP TABLE bounty_takers; DROP TABLE bounties')
  first.raw.exec(`CREATE TABLE bounties (id TEXT PRIMARY KEY, poster_id TEXT NOT NULL, title TEXT NOT NULL, credits INTEGER NOT NULL CHECK (credits > 0), status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled')), deadline_at INTEGER NOT NULL, auto_settle_at INTEGER NOT NULL, best_delivery_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, settled_at INTEGER);
    CREATE TABLE bounty_takers (bounty_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (bounty_id, user_id));
    CREATE TABLE bounty_deliveries (id TEXT PRIMARY KEY, bounty_id TEXT NOT NULL, taker_id TEXT NOT NULL, deliverable_ref TEXT NOT NULL, delivered_at INTEGER NOT NULL, rejected INTEGER NOT NULL DEFAULT 0 CHECK (rejected IN (0, 1)), created_at INTEGER NOT NULL, UNIQUE (bounty_id, taker_id));
    INSERT INTO bounties (id, poster_id, title, credits, status, deadline_at, auto_settle_at, created_at, updated_at) VALUES ('b1', 'u1', '旧单', 10, 'open', 1, 1, 1, 1);
    INSERT INTO bounty_deliveries (id, bounty_id, taker_id, deliverable_ref, delivered_at, created_at) VALUES ('d1', 'b1', 'u1', 'OLD-1', 1, 1);
    PRAGMA user_version = 50`)
  first.close()
  const events = path.join(path.dirname(file), 'events')
  mkdirSync(events, { recursive: true })
  const log = path.join(events, 't1.jsonl')
  writeFileSync(log, JSON.stringify({ kind: 'tool.call', payload: { name: 'file_read', args: {} } }))
  const db = new Db(file)
  try {
    expect(db.raw.prepare("SELECT note FROM bounty_deliveries WHERE id = 'd1'").get()).toEqual({ note: '旧作品编号：OLD-1' })
    expect(db.displayRules('tool', 'file_read', 'u1')).toHaveLength(1)
    expect(JSON.parse(readFileSync(log, 'utf8')).payload.name).toBe('file_read')
    expect(db.raw.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
  } finally { db.close() }
  const again = readFileSync(log, 'utf8')
  const reopened = new Db(file)
  try {
    expect(readFileSync(log, 'utf8')).toBe(again)
  } finally { reopened.close() }
})

it('adds safety_reason to a v53 owner_requests table', () => {
  const file = newFile()
  const first = new Db(file)
  first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  first.createUser({ id: 'u2', username: 'u2', displayName: 'u2', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  first.createTask({ id: 't1', userId: 'u1', kind: 'friend', title: '', prompt: '', status: 'done' })
  first.addOwnerRequest({ id: 'o1', taskId: 't1', agentId: 'u1', requesterId: 'u2', question: 'x', draft: 'y' })
  first.raw.exec('ALTER TABLE owner_requests DROP COLUMN safety_reason')
  first.raw.exec('PRAGMA user_version = 53')
  first.close()

  const db = new Db(file)
  try {
    const cols = (db.raw.prepare("PRAGMA table_info('owner_requests')").all() as unknown as { name: string }[]).map((col) => col.name)
    expect(cols).toContain('safety_reason')
    expect(db.ownerRequest('o1')?.safety_reason).toBeNull()
    db.addOwnerRequest({ id: 'o2', taskId: 't1', agentId: 'u1', requesterId: 'u2', question: 'x', draft: 'y', safetyReason: '越界' })
    expect(db.ownerRequest('o2')?.safety_reason).toBe('越界')
  } finally {
    db.close()
  }
})

it('stores and clears an owner request safety reason', () => {
  const file = newFile()
  const db = new Db(file)
  try {
    db.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createUser({ id: 'u2', username: 'u2', displayName: 'u2', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    db.createTask({ id: 't1', userId: 'u1', kind: 'friend', title: '', prompt: '', status: 'done' })
    db.addOwnerRequest({ id: 'o1', taskId: 't1', agentId: 'u1', requesterId: 'u2', question: 'x', draft: 'y' })
    db.setOwnerRequestReason('o1', '替主人答应')
    expect(db.ownerRequest('o1')?.safety_reason).toBe('替主人答应')
    db.setOwnerRequestReason('o1', ' ')
    expect(db.ownerRequest('o1')?.safety_reason).toBeNull()
  } finally {
    db.close()
  }
})

describe('cards bubble type upgrade', () => {
  it('rebuilds the v54 bubbles table and keeps data, index and triggers', () => {
    const file = newFile()
    const first = new Db(file)
    first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    const task = first.createTask({ id: 'task-v54', userId: 'u1', title: 't', prompt: 'p', status: 'done' })
    const round = first.createRound('r-old', 'task-v54')
    first.addBubble({ id: 'b-text', roundId: 'r-old', taskId: 'task-v54', type: 'text', text: '老气泡' })
    first.addBubble({ id: 'b-ask', roundId: 'r-old', taskId: 'task-v54', type: 'owner_ask', text: '老提问' })
    first.close()
    const raw = new DatabaseSync(file)
    raw.exec(`CREATE TABLE bubbles_v54 (
      id TEXT PRIMARY KEY, round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('text','deliverable','page','file','ask','owner_ask')),
      text TEXT, deliverable_id TEXT, page_id TEXT, file_path TEXT, question_id TEXT,
      card TEXT NOT NULL DEFAULT '', channel TEXT, created_at INTEGER NOT NULL, indexed INTEGER NOT NULL DEFAULT 1)`)
    raw.exec('INSERT INTO bubbles_v54 SELECT id, round_id, task_id, type, text, deliverable_id, page_id, file_path, question_id, card, channel, created_at, indexed FROM bubbles')
    raw.exec(`DROP TABLE bubbles; ALTER TABLE bubbles_v54 RENAME TO bubbles; CREATE INDEX bubbles_round ON bubbles(round_id, created_at)`)
    raw.exec(`CREATE TRIGGER bubbles_history_ai AFTER INSERT ON bubbles WHEN new.text IS NOT NULL AND new.text != '' AND new.indexed = 1 BEGIN
      INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at) SELECT 'b:' || new.id, t.user_id, new.task_id, 'bubble', new.text, new.created_at FROM tasks t WHERE t.id = new.task_id; END`)
    raw.exec(`CREATE TRIGGER bubbles_history_au AFTER UPDATE OF text ON bubbles WHEN new.text IS NOT NULL AND new.text != '' AND new.indexed = 1 BEGIN
      DELETE FROM history_docs WHERE id = 'b:' || new.id; INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at) SELECT 'b:' || new.id, t.user_id, new.task_id, 'bubble', new.text, new.created_at FROM tasks t WHERE t.id = new.task_id; END`)
    raw.exec(`CREATE TRIGGER bubbles_history_ad AFTER DELETE ON bubbles BEGIN DELETE FROM history_docs WHERE id = 'b:' || old.id; END`)
    raw.exec('PRAGMA user_version = 56')
    raw.close()

    const db = new Db(file)
    try {
      expect(db.bubblesFor(['r-old']).map((row) => row.id)).toEqual(['b-text', 'b-ask'])
      expect(db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'bubbles_round'").get()).toBeTruthy()
      expect((db.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'bubbles_history_%'").get() as { n: number }).n).toBe(3)
      db.addBubble({ id: 'b-card', roundId: 'r-old', taskId: 'task-v54', type: 'card', card: '{}' })
      expect(db.raw.prepare("SELECT type FROM bubbles WHERE id = 'b-card'").get()).toEqual({ type: 'card' })
    } finally { db.close() }
  })

  it('adds read_card_rowid and backfills it from the old timestamp', () => {
  const file = newFile()
  const first = new Db(file)
  first.createUser({ id: 'u1', username: 'u1', displayName: 'u1', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  const main = first.ensureMainTask('u1')
  const round = first.createRound('r1', main.id)
  first.addBubble({ id: 'b1', roundId: round.id, taskId: main.id, type: 'owner_ask', text: '旧的' })
  first.addBubble({ id: 'b2', roundId: round.id, taskId: main.id, type: 'owner_ask', text: '新的' })
  first.raw.prepare('UPDATE bubbles SET created_at = 100 WHERE id = ?').run('b1')
  first.raw.prepare('UPDATE bubbles SET created_at = 200 WHERE id = ?').run('b2')
  first.raw.prepare('INSERT INTO task_reads (user_id, task_id, read_at, read_seq, read_card_rowid) VALUES (?, ?, 150, 0, 0)').run('u1', main.id)
  first.raw.exec('ALTER TABLE task_reads DROP COLUMN read_card_rowid; PRAGMA user_version = 57')
  first.close()

  const db = new Db(file)
  try {
    const row = db.raw.prepare('SELECT read_card_rowid FROM task_reads WHERE user_id = ? AND task_id = ?').get('u1', main.id) as { read_card_rowid: number }
    expect(row.read_card_rowid).toBe((db.raw.prepare('SELECT rowid FROM bubbles WHERE id = ?').get('b1') as { rowid: number }).rowid)
    expect(db.unreadFor(main.id, 0, 'u1', 'main').count).toBe(1)
  } finally {
    db.close()
  }
  })
})
