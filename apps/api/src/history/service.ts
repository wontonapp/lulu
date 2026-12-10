import { openRegularInside, type Paths } from '../paths.js'
import type { Db, TaskRow } from '../db.js'
import { CursorCodec } from './cursor.js'

export const LIMITS = {
  work: { default: 5, max: 10 },
  search: { max: 6, snippet: 200 },
  history: { max: 8, message: 350 },
  files: 16,
  file: 1200,
} as const

export class HistoryError extends Error {
  readonly code: 'not_found' | 'version_stale' | 'invalid_input'
  constructor(code: 'not_found' | 'version_stale' | 'invalid_input', message: string) {
    super(message)
    this.code = code
  }
}

interface WorkRow {
  id: string
  title: string
  status: string
  progress: string
  updatedAt: number
  current: boolean
}

interface FileItem {
  id: string
  name: string
  mime: string
  size: number
  version: number
  previewable: boolean
  published: boolean
  page: boolean
  /** App path to open the item: the page reader or the download. */
  link: string
}

export class HistoryService {
  readonly #db: Db
  readonly #paths: Paths
  readonly #cursors: CursorCodec

  constructor(db: Db, paths: Paths, sessionSecret: string) {
    this.#db = db
    this.#paths = paths
    this.#cursors = new CursorCodec(sessionSecret)
  }

  /** The works a chat may look at; null means "not allowed from here". */
  #scope(userId: string, kind: 'main' | 'side' | 'task' | 'friend' | 'group' | 'cobuild', taskId: string): { owner: string; works: string[] } {
    const own = this.#task(userId, taskId)
    if (kind === 'side') {
      const main = this.#db.mainTask(userId)
      return { owner: userId, works: main ? [main.id] : [] }
    }
    // Guests (friend/group) and cobuild sessions only see what the caller adds.
    if (kind !== 'main' && kind !== 'task') return { owner: userId, works: [] }
    const rows = this.#db.raw
      .prepare("SELECT id FROM tasks WHERE user_id = ? AND deleted_at IS NULL AND kind IN ('main','side','task','cobuild')")
      .all(userId) as unknown as { id: string }[]
    return { owner: own.user_id, works: rows.map((row) => row.id) }
  }

  #task(userId: string, taskId: string): TaskRow {
    const row = this.#db.task(taskId)
    if (!row || row.deleted_at !== null || row.user_id !== userId) throw new HistoryError('not_found', '没有这个对话')
    return row
  }

  #preview(taskId: string): { pageId: string | null; title: string; version: number; previewable: boolean; published: boolean } {
    const page = this.#db.pageByTask(taskId)
    if (!page) return { pageId: null, title: '', version: 0, previewable: false, published: false }
    const version = this.#db.pageVersions(page.id)[0]?.version ?? 0
    return {
      pageId: page.id,
      title: page.title,
      version,
      previewable: version > 0,
      published: this.#db.activeShare(page.id) !== undefined,
    }
  }

  #files(taskId: string): FileItem[] {
    const page = this.#preview(taskId)
    const files: FileItem[] = this.#db.deliverables(taskId).map((row, index) => ({
      id: row.id,
      name: row.name,
      mime: row.mime,
      size: row.size,
      version: index + 1,
      previewable: /^(text\/|image\/)/.test(row.mime),
      published: false,
      page: false,
      link: `/api/deliverables/${row.id}/download`,
    }))
    if (page.pageId) {
      files.unshift({
        id: page.pageId,
        name: page.title,
        mime: 'text/html',
        size: 0,
        version: page.version,
        previewable: page.previewable,
        published: page.published,
        page: true,
        link: page.published ? `/v/${this.#db.activeShare(page.pageId!)?.token}` : `/pages/${page.pageId}`,
      })
    }
    return files
  }

  #view(task: TaskRow): WorkRow & { kind: string; files: FileItem[] } {
    const preview = this.#preview(task.id)
    return {
      id: task.id,
      kind: task.kind,
      title: task.title || task.prompt.slice(0, 40) || '未命名',
      status: task.status,
      progress: task.progress_text || (preview.previewable ? '网页做好了' : ''),
      current: task.kind === 'main',
      updatedAt: task.updated_at,
      files: this.#files(task.id),
    }
  }

  listWork(userId: string, input: { query?: string; status?: string; limit?: number; cursor?: string }): { works: unknown[]; next: string | null } {
    const limit = clamp(input.limit ?? LIMITS.work.default, 1, LIMITS.work.max)
    const query = (input.query ?? '').trim()
    const status = (input.status ?? '').trim()
    const expected = { u: userId, t: 'search' as const, q: query, s: status }
    const cursor = this.#cursors.decode(input.cursor, expected)
    if (input.cursor && !cursor) throw new HistoryError('invalid_input', '游标不对，重新列一次')
    const params: (string | number)[] = [userId]
    // The main chat is work too; a page it made is otherwise invisible here.
    let where = "user_id = ? AND deleted_at IS NULL AND kind IN ('main','side','task','cobuild')"
    if (status && ['queued', 'running', 'waiting_user', 'done', 'failed', 'cancelled', 'interrupted'].includes(status)) {
      where += ' AND status = ?'
      params.push(status)
    }
    if (query) {
      where += " AND (title LIKE ? ESCAPE '\\' OR progress_text LIKE ? ESCAPE '\\')"
      params.push(`%${like(query)}%`, `%${like(query)}%`)
    }
    if (cursor?.at !== undefined && cursor.id) {
      where += ' AND (updated_at < ? OR (updated_at = ? AND id < ?))'
      params.push(cursor.at, cursor.at, cursor.id)
    }
    params.push(limit + 1)
    const rows = this.#db.raw
      .prepare(`SELECT * FROM tasks WHERE ${where} ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(...params) as unknown as TaskRow[]
    const more = rows.length > limit
    const page = rows.slice(0, limit)
    const last = page.at(-1)
    const next = more && last ? this.#cursors.encode({ v: 1, ...expected, at: last.updated_at, id: last.id }) : null
    return { works: page.map((row) => this.#view(row)), next }
  }

  search(userId: string, kind: 'main' | 'side' | 'task' | 'friend' | 'group' | 'cobuild', taskId: string, input: { query: string; limit?: number; cursor?: string }): { hits: unknown[]; next: string | null } {
    const scope = this.#scope(userId, kind, taskId)
    if (scope.works.length === 0) return { hits: [], next: null }
    const query = input.query.trim()
    if (query === '') throw new HistoryError('invalid_input', '要搜什么')
    const limit = clamp(input.limit ?? LIMITS.search.max, 1, LIMITS.search.max)
    const expected = { u: userId, t: 'search' as const, q: query, s: kind === 'side' ? 'side' : 'all' }
    const cursor = this.#cursors.decode(input.cursor, expected)
    if (input.cursor && !cursor) throw new HistoryError('invalid_input', '游标不对，重新搜一次')
    const works = scope.works
    const placeholders = works.map(() => '?').join(',')
    const cursorBits = cursor?.at !== undefined && cursor.id ? ' AND (d.created_at < ? OR (d.created_at = ? AND d.id < ?))' : ''
    const cursorParams = cursor?.at !== undefined && cursor.id ? [cursor.at, cursor.at, cursor.id] : []
    const rows =
      [...query].length >= 3
        ? (this.#db.raw
            .prepare(
              `SELECT d.id, d.task_id, d.kind, d.created_at, t.title,
                 snippet(history_fts, 0, '', '', '…', 24) AS snip
               FROM history_fts
               JOIN history_docs d ON d.rowid = history_fts.rowid
               JOIN tasks t ON t.id = d.task_id
               WHERE history_fts MATCH ? AND d.user_id = ? AND t.deleted_at IS NULL AND d.task_id IN (${placeholders})${cursorBits}
               ORDER BY d.created_at DESC, d.id DESC LIMIT ?`,
            )
            .all(`"${query.replace(/"/g, '""')}"`, userId, ...works, ...cursorParams, limit + 1) as unknown as SearchRow[])
        : (this.#db.raw
            .prepare(
              `SELECT d.id, d.task_id, d.kind, d.created_at, t.title, d.body AS snip
               FROM history_docs d JOIN tasks t ON t.id = d.task_id
               WHERE d.body LIKE ? ESCAPE '\\' AND d.user_id = ? AND t.deleted_at IS NULL AND d.task_id IN (${placeholders})${cursorBits}
               ORDER BY d.created_at DESC, d.id DESC LIMIT ?`,
            )
            .all(`%${like(query)}%`, userId, ...works, ...cursorParams, limit + 1) as unknown as SearchRow[])
    const kept: unknown[] = []
    for (const row of rows.slice(0, limit)) {
      const hit = this.#hit(row, query)
      if (hit) kept.push(hit)
    }
    const last = rows[Math.min(rows.length, limit) - 1]
    const next = rows.length > limit && last ? this.#cursors.encode({ v: 1, ...expected, at: last.created_at, id: last.id }) : null
    return { hits: kept, next }
  }

  /** Read the source row back; index rows never carry the answer themselves. */
  #hit(row: SearchRow, query: string): unknown | null {
    const sourceId = row.id.slice(2)
    if (row.kind === 'message') {
      const message = this.#db.message(sourceId)
      if (!message) return null
      return { workId: row.task_id, title: row.title, kind: 'message', messageId: message.id, role: message.role, text: clipAround(message.text, query, LIMITS.search.snippet), createdAt: new Date(message.created_at).toISOString() }
    }
    if (row.kind === 'bubble') {
      const bubble = this.#db.raw.prepare('SELECT * FROM bubbles WHERE id = ?').get(sourceId) as BubbleRow | undefined
      if (!bubble?.text) return null
      return { workId: row.task_id, title: row.title, kind: 'bubble', roundId: bubble.round_id, text: clipAround(bubble.text, query, LIMITS.search.snippet), createdAt: new Date(bubble.created_at).toISOString() }
    }
    if (row.kind === 'file') {
      const file = this.#db.deliverable(sourceId)
      if (!file) return null
      return { workId: row.task_id, title: row.title, kind: 'file', text: file.name, createdAt: new Date(file.created_at).toISOString() }
    }
    const task = this.#db.task(row.task_id)
    if (!task) return null
    if (row.kind === 'title') return { workId: task.id, title: row.title, kind: 'title', text: task.title, createdAt: new Date(task.updated_at).toISOString() }
    return { workId: task.id, title: row.title, kind: 'progress', text: task.progress_text, createdAt: new Date(task.updated_at).toISOString() }
  }

  read(userId: string, kind: 'main' | 'side' | 'task' | 'friend' | 'group' | 'cobuild', taskId: string, input: { workId?: string; anchor: string; direction?: 'before' | 'after'; cursor?: string }): { workId: string; title: string; messages: unknown[]; next: string | null } {
    const scope = this.#scope(userId, kind, taskId)
    const workId = input.workId ?? (kind === 'side' ? scope.works[0] : taskId)
    if (!workId || !scope.works.includes(workId)) throw new HistoryError('not_found', '没有这个对话或任务')
    const work = this.#task(userId, workId)
    const anchor = this.#db.message(input.anchor)
    if (!anchor || anchor.task_id !== workId) throw new HistoryError('not_found', '没有这条消息')
    const direction = input.direction === 'after' ? 'after' : 'before'
    const expected = { u: userId, t: 'read' as const, w: workId, a: anchor.id, d: direction as 'before' | 'after' }
    const cursor = this.#cursors.decode(input.cursor, expected)
    if (input.cursor && !cursor) throw new HistoryError('invalid_input', '游标不对，重新读一次')
    const limit = LIMITS.history.max
    const from = cursor?.n ? this.#db.message(cursor.n) : anchor
    if (!from || from.task_id !== workId) throw new HistoryError('not_found', '没有这条消息')
    const offset = cursor?.o ?? 0
    const rows = this.#db.raw
      .prepare(
        direction === 'before'
          ? 'SELECT * FROM messages WHERE task_id = ? AND seq <= ? ORDER BY seq DESC LIMIT ?'
          : 'SELECT * FROM messages WHERE task_id = ? AND seq >= ? ORDER BY seq ASC LIMIT ?',
      )
      .all(workId, from.seq, limit) as unknown as MessageRow[]
    const ordered = direction === 'before' ? rows.reverse() : rows
    const messages = ordered.map((row, index) => {
      const start = index === 0 ? offset : 0
      const text = row.text.slice(start, start + LIMITS.history.message)
      const truncated = start + LIMITS.history.message < row.text.length
      return {
        id: row.id,
        role: row.role,
        text,
        truncated,
        createdAt: new Date(row.created_at).toISOString(),
        ...(truncated ? { cursor: this.#cursors.encode({ v: 1, ...expected, n: row.id, o: start + LIMITS.history.message }) } : {}),
      }
    })
    const last = ordered.at(-1)
    const spent = ordered.length < limit
    const lastCursor = (messages.at(-1) as { cursor?: string } | undefined)?.cursor
    const next = last && !spent ? (lastCursor ?? this.#cursors.encode({ v: 1, ...expected, n: last.id, o: 0 })) : null
    return { workId, title: work.title || work.prompt.slice(0, 40), messages, next }
  }

  listFiles(userId: string, kind: 'main' | 'side' | 'task' | 'friend' | 'group' | 'cobuild', taskId: string, workId: string): { files: FileItem[] } {
    const scope = this.#scope(userId, kind, taskId)
    if (!scope.works.includes(workId)) throw new HistoryError('not_found', '没有这个对话或任务')
    return { files: this.#files(workId).slice(0, LIMITS.files) }
  }

  async readFile(userId: string, kind: 'main' | 'side' | 'task' | 'friend' | 'group' | 'cobuild', taskId: string, input: { workId: string; fileId: string; version: number; cursor?: string }): Promise<{ name: string; mime: string; text: string; truncated: boolean; next: string | null }> {
    const scope = this.#scope(userId, kind, taskId)
    if (!scope.works.includes(input.workId)) throw new HistoryError('not_found', '没有这个对话或任务')
    const files = this.#files(input.workId)
    const item = files.find((file) => file.id === input.fileId)
    if (!item) throw new HistoryError('not_found', '没有这个文件，重新列一次')
    if (item.version !== input.version) throw new HistoryError('version_stale', `文件已经是第 ${item.version} 版，重新列一次`)
    const expected = { u: userId, t: 'read' as const, w: input.workId, a: input.fileId, d: 'after' as const }
    const cursor = this.#cursors.decode(input.cursor, expected)
    if (input.cursor && !cursor) throw new HistoryError('invalid_input', '游标不对，重新读一次')
    const offset = cursor?.o ?? 0
    if (item.page) return { name: item.name, mime: item.mime, text: `网页「${item.name}」第 ${item.version} 版，${item.previewable ? '可以预览' : '还没有内容'}${item.published ? '，已经分享' : '，还没分享'}`, truncated: false, next: null }
    const row = this.#db.deliverable(item.id)
    if (!row) throw new HistoryError('not_found', '文件没了')
    const dir = this.#paths.deliverable(row.task_id)
    const opened = await openRegularInside(dir, row.path.slice(dir.length + 1)).catch(() => null)
    if (!opened) throw new HistoryError('not_found', '文件打不开')
    try {
      if (!/^(text\/|image\/)/.test(row.mime)) {
        return { name: row.name, mime: row.mime, text: `[${row.name}，${row.size} 字节，二进制文件]`, truncated: false, next: null }
      }
      const buffer = Buffer.alloc(Math.min(opened.size, offset + LIMITS.file * 4))
      const { bytesRead } = await opened.handle.read(buffer, 0, buffer.length, offset)
      const raw = buffer.subarray(0, bytesRead).toString('utf8')
      const text = raw.slice(0, LIMITS.file)
      const truncated = bytesRead === buffer.length || text.length < raw.length
      return { name: row.name, mime: row.mime, text, truncated, next: truncated ? this.#cursors.encode({ v: 1, ...expected, o: offset + text.length }) : null }
    } finally {
      await opened.handle.close().catch(() => undefined)
    }
  }
}

interface SearchRow {
  id: string
  task_id: string
  kind: string
  created_at: number
  title: string
  snip: string
}

interface BubbleRow {
  id: string
  round_id: string
  text: string | null
  created_at: number
}

interface MessageRow {
  id: string
  task_id: string
  role: string
  text: string
  created_at: number
  seq: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function like(value: string): string {
  return value.replace(/[\\%_]/g, (one) => `\\${one}`)
}

function clipAround(text: string, query: string, limit: number): string {
  const at = text.toLowerCase().indexOf(query.toLowerCase())
  const start = at <= 0 ? 0 : Math.max(0, at - Math.floor(limit / 3))
  const piece = text.slice(start, start + limit)
  return `${start > 0 ? '…' : ''}${piece}${start + limit < text.length ? '…' : ''}`
}

/** One-line progress seen by other chats; same status plus same text is a no-op. */
export function noteProgress(db: Db, taskId: string, text: string): void {
  const row = db.task(taskId)
  if (!row) return
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, 80)
  if (clean === '' || (row.progress_text === clean && row.progress_status === row.status)) return
  db.raw
    .prepare('UPDATE tasks SET progress_text = ?, progress_at = ?, progress_status = ? WHERE id = ?')
    .run(clean, Date.now(), row.status, taskId)
}

/** Writes a sentence from the settled state only when the status moved. */
export function settleProgress(db: Db, task: TaskRow): void {
  if (task.progress_status === task.status && task.progress_text !== '') return
  const files = db.deliverables(task.id)
  const text =
    task.status === 'done'
      ? files[0]
        ? `交付了「${files[0].name}」${files.length > 1 ? `等 ${files.length} 个文件` : ''}`
        : '做完了'
      : task.status === 'waiting_user'
        ? '在等你拍板'
        : task.status === 'failed'
          ? `没做成：${(task.error_message ?? '看看详情').slice(0, 50)}`
          : task.status === 'interrupted'
            ? '中途停下了，可以接着做'
            : ''
  if (text !== '') noteProgress(db, task.id, text)
}

/** True exactly once per task; the caller then posts the single report. */
export function claimReport(db: Db, taskId: string): boolean {
  const changed = db.raw.prepare('UPDATE tasks SET reported_at = ? WHERE id = ? AND reported_at IS NULL').run(Date.now(), taskId)
  return changed.changes > 0
}
