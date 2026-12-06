import type { DatabaseSync } from 'node:sqlite'

/**
 * Cross-chat search index. Source tables stay authoritative: every hit is read
 * back from its own table, so a soft-deleted task or a removed deliverable can
 * never leak through an index row.
 *
 * FTS5 `trigram` was checked on the target SQLite 3.46.1; it searches Chinese
 * substrings of three characters. One- and two-character queries fall back to
 * LIKE over the same docs table.
 */
const DDL = `
CREATE TABLE IF NOT EXISTS history_docs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'bubble', 'title', 'progress', 'file')),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS history_docs_user ON history_docs(user_id, created_at DESC);
CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(
  body, content='history_docs', content_rowid='rowid', tokenize='trigram'
);

CREATE TRIGGER IF NOT EXISTS history_docs_ai AFTER INSERT ON history_docs BEGIN
  INSERT INTO history_fts(rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER IF NOT EXISTS history_docs_ad AFTER DELETE ON history_docs BEGIN
  INSERT INTO history_fts(history_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
END;
CREATE TRIGGER IF NOT EXISTS history_docs_au AFTER UPDATE ON history_docs BEGIN
  INSERT INTO history_fts(history_fts, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO history_fts(rowid, body) VALUES (new.rowid, new.body);
END;

CREATE TRIGGER IF NOT EXISTS messages_history_ai AFTER INSERT ON messages
WHEN new.text != '' AND new.indexed = 1 BEGIN
  INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at)
  SELECT 'm:' || new.id, t.user_id, new.task_id, 'message', new.text, new.created_at FROM tasks t WHERE t.id = new.task_id;
END;
CREATE TRIGGER IF NOT EXISTS messages_history_au AFTER UPDATE OF text ON messages
WHEN new.text != '' AND new.indexed = 1 BEGIN
  DELETE FROM history_docs WHERE id = 'm:' || new.id;
  INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at)
  SELECT 'm:' || new.id, t.user_id, new.task_id, 'message', new.text, new.created_at FROM tasks t WHERE t.id = new.task_id;
END;
CREATE TRIGGER IF NOT EXISTS messages_history_ad AFTER DELETE ON messages BEGIN
  DELETE FROM history_docs WHERE id = 'm:' || old.id;
END;

CREATE TRIGGER IF NOT EXISTS bubbles_history_ai AFTER INSERT ON bubbles
WHEN new.text IS NOT NULL AND new.text != '' AND new.indexed = 1 BEGIN
  INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at)
  SELECT 'b:' || new.id, t.user_id, new.task_id, 'bubble', new.text, new.created_at FROM tasks t WHERE t.id = new.task_id;
END;
CREATE TRIGGER IF NOT EXISTS bubbles_history_au AFTER UPDATE OF text ON bubbles
WHEN new.text IS NOT NULL AND new.text != '' AND new.indexed = 1 BEGIN
  DELETE FROM history_docs WHERE id = 'b:' || new.id;
  INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at)
  SELECT 'b:' || new.id, t.user_id, new.task_id, 'bubble', new.text, new.created_at FROM tasks t WHERE t.id = new.task_id;
END;
CREATE TRIGGER IF NOT EXISTS bubbles_history_ad AFTER DELETE ON bubbles BEGIN
  DELETE FROM history_docs WHERE id = 'b:' || old.id;
END;

CREATE TRIGGER IF NOT EXISTS tasks_history_title_ai AFTER INSERT ON tasks
WHEN new.title != '' BEGIN
  INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at)
  VALUES ('t:' || new.id, new.user_id, new.id, 'title', new.title, new.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS tasks_history_title_au AFTER UPDATE OF title ON tasks
WHEN new.title != '' BEGIN
  INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at)
  VALUES ('t:' || new.id, new.user_id, new.id, 'title', new.title, new.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS tasks_history_progress_au AFTER UPDATE OF progress_text ON tasks
WHEN new.progress_text != '' BEGIN
  INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at)
  VALUES ('p:' || new.id, new.user_id, new.id, 'progress', new.progress_text, new.updated_at);
END;

CREATE TRIGGER IF NOT EXISTS deliverables_history_ai AFTER INSERT ON deliverables BEGIN
  INSERT OR REPLACE INTO history_docs(id, user_id, task_id, kind, body, created_at)
  SELECT 'f:' || new.id, t.user_id, new.task_id, 'file', new.name, new.created_at FROM tasks t WHERE t.id = new.task_id;
END;
CREATE TRIGGER IF NOT EXISTS deliverables_history_ad AFTER DELETE ON deliverables BEGIN
  DELETE FROM history_docs WHERE id = 'f:' || old.id;
END;
`

export function ensureHistorySchema(raw: DatabaseSync): void {
  raw.exec('PRAGMA secure_delete = ON')
  const columns = raw.prepare('PRAGMA table_info(tasks)').all() as unknown as { name: string }[]
  for (const [name, ddl] of [
    ['progress_text', "ALTER TABLE tasks ADD COLUMN progress_text TEXT NOT NULL DEFAULT ''"],
    ['progress_at', 'ALTER TABLE tasks ADD COLUMN progress_at INTEGER'],
    ['progress_status', "ALTER TABLE tasks ADD COLUMN progress_status TEXT NOT NULL DEFAULT ''"],
  ] as const) {
    if (!columns.some((column) => column.name === name)) raw.exec(ddl)
  }
  // Streamed text stays unsearchable until the row is complete; existing rows count as complete.
  for (const table of ['messages', 'bubbles']) {
    const names = (raw.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]).map((column) => column.name)
    if (!names.includes('indexed')) raw.exec(`ALTER TABLE ${table} ADD COLUMN indexed INTEGER NOT NULL DEFAULT 1`)
  }
  // The triggers are IF NOT EXISTS, so an older database keeps the old definitions unless they go first.
  raw.exec(`
    DROP TRIGGER IF EXISTS messages_history_ai;
    DROP TRIGGER IF EXISTS messages_history_au;
    DROP TRIGGER IF EXISTS bubbles_history_ai;
    DROP TRIGGER IF EXISTS bubbles_history_au;
  `)
  raw.exec(DDL)
  const docs = raw.prepare('SELECT COUNT(*) AS n FROM history_docs').get() as { n: number }
  if (docs.n === 0) {
    raw.exec(`
      INSERT OR IGNORE INTO history_docs(id, user_id, task_id, kind, body, created_at)
        SELECT 't:' || id, user_id, id, 'title', title, updated_at FROM tasks WHERE title != '' AND deleted_at IS NULL;
      INSERT OR IGNORE INTO history_docs(id, user_id, task_id, kind, body, created_at)
        SELECT 'm:' || m.id, t.user_id, m.task_id, 'message', m.text, m.created_at FROM messages m JOIN tasks t ON t.id = m.task_id WHERE m.text != '' AND t.deleted_at IS NULL;
      INSERT OR IGNORE INTO history_docs(id, user_id, task_id, kind, body, created_at)
        SELECT 'b:' || b.id, t.user_id, b.task_id, 'bubble', b.text, b.created_at FROM bubbles b JOIN tasks t ON t.id = b.task_id WHERE b.text IS NOT NULL AND b.text != '' AND t.deleted_at IS NULL;
      INSERT OR IGNORE INTO history_docs(id, user_id, task_id, kind, body, created_at)
        SELECT 'f:' || d.id, t.user_id, d.task_id, 'file', d.name, d.created_at FROM deliverables d JOIN tasks t ON t.id = d.task_id WHERE t.deleted_at IS NULL;
    `)
  }
}
