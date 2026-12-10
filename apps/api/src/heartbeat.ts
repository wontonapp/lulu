import { createHash, randomUUID } from 'node:crypto'

import { DEFAULT_TIMEZONE } from '@cellar/shared'

import { resolveTimezone } from './clock.js'
import { containsSecret } from './memory.js'
import { DueTimer } from './due-timer.js'
import { nowLine } from './clock.js'
import type { Analytics } from './analytics/service.js'
import { DEFAULT_QUIET_HOURS, type AgentRow, type Db, type TaskRow } from './db.js'
import type { Notifier } from './notify.js'
import type { TaskManager } from './tasks.js'

/** Silent acknowledgements; both are accepted from a model or an old prompt. */
const SILENT_TOKENS = ['HEARTBEAT_OK', 'NO_REPLY'] as const
const MAX_QUIET_MINUTE = 24 * 60 - 1
const WINDOW = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/
const ENTRY_CHARS = 120

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

interface QuietWindow {
  start: number
  end: number
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterOf(timezone: string, fallback: string): Intl.DateTimeFormat {
  const zone = resolveTimezone(timezone, fallback)
  let formatter = formatters.get(zone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    formatters.set(zone, formatter)
  }
  return formatter
}

function localParts(date: Date, timezone: string, fallback = DEFAULT_TIMEZONE): ZonedParts {
  const parts = formatterOf(timezone, fallback).formatToParts(date)
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0')
  return { year: pick('year'), month: pick('month'), day: pick('day'), hour: pick('hour'), minute: pick('minute') }
}

/** The instant this local minute happens in `timezone`, guessed across DST shifts. */
function wallClockAt(y: number, m: number, d: number, minute: number, timezone: string): number {
  timezone = resolveTimezone(timezone, DEFAULT_TIMEZONE)
  const wall = Date.UTC(y, m - 1, d, 0, minute)
  const offset = (at: number): number => {
    const local = localParts(new Date(at), timezone)
    return Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute) - Math.floor(at / 60_000) * 60_000
  }
  let guess = wall - offset(wall)
  guess = wall - offset(guess)
  const reached = localParts(new Date(guess), timezone)
  const actual = Date.UTC(reached.year, reached.month - 1, reached.day, reached.hour, reached.minute)
  // A spring-forward gap lands before the asked wall time; move past it.
  if (actual < wall && wall - actual <= 3 * 60 * 60_000) guess += wall - actual
  return guess
}

/** Next time a local minute happens; today when still ahead, else tomorrow. */
export function nextQuietStart(now: number, timezone: string, startMinute: number, fallback = DEFAULT_TIMEZONE): number {
  timezone = resolveTimezone(timezone, fallback)
  const local = localParts(new Date(now), timezone)
  if (local.hour * 60 + local.minute < startMinute) {
    return wallClockAt(local.year, local.month, local.day, startMinute, timezone)
  }
  const tomorrow = new Date(Date.UTC(local.year, local.month - 1, local.day + 1))
  return wallClockAt(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), startMinute, timezone)
}

/** Next time a local minute happens for the end of a quiet window. */
export function nextQuietEnd(now: number, timezone: string, endMinute: number, fallback = DEFAULT_TIMEZONE): number {
  timezone = resolveTimezone(timezone, fallback)
  const local = localParts(new Date(now), timezone, fallback)
  if (local.hour * 60 + local.minute < endMinute) {
    return wallClockAt(local.year, local.month, local.day, endMinute, timezone)
  }
  const tomorrow = new Date(Date.UTC(local.year, local.month - 1, local.day + 1))
  return wallClockAt(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth() + 1, tomorrow.getUTCDate(), endMinute, timezone)
}

/** When an enabled heartbeat should wake: during quiet hours, at their end. */
export function nextWake(now: number, timezone: string, quietHours: string, lastAt: number | null, intervalMs: number, fallback = DEFAULT_TIMEZONE): number {
  const window = parseQuietHours(quietHours)
  if (inQuietHours(localParts(new Date(now), timezone, fallback), window)) return nextQuietEnd(now, timezone, window.end, fallback)
  if (lastAt === null) return now + 1_000
  return Math.max(now + 1_000, lastAt + intervalMs)
}

/** Next time local hour `startHour` begins; today when still ahead, else tomorrow. */
export function nextWindowStart(now: number, timezone: string, startHour: number): number {
  return nextQuietStart(now, timezone, startHour * 60)
}

export function parseQuietHours(text: string): QuietWindow {
  const match = WINDOW.exec(text.trim())
  if (!match) {
    const [hour1 = 22, minute1 = 0, hour2 = 8, minute2 = 0] = DEFAULT_QUIET_HOURS.split(/[-:]/).map(Number)
    return { start: hour1 * 60 + minute1, end: hour2 * 60 + minute2 }
  }
  return { start: Number(match[1]) * 60 + Number(match[2]), end: Number(match[3]) * 60 + Number(match[4]) }
}

/** Start is inclusive, end exclusive; an empty window never wakes. */
export function inQuietHours(parts: ZonedParts, window: QuietWindow): boolean {
  const minute = parts.hour * 60 + parts.minute
  if (window.start === window.end) return false
  if (window.start < window.end) return minute >= window.start && minute < window.end
  return minute >= window.start || minute < window.end
}

function validQuietHours(text: string): boolean {
  const match = WINDOW.exec(text.trim())
  if (!match) return false
  const start = Number(match[1]) * 60 + Number(match[2])
  const end = Number(match[3]) * 60 + Number(match[4])
  return start !== end && start <= MAX_QUIET_MINUTE && end <= MAX_QUIET_MINUTE
}

/** Removes edge acknowledgements; null means the user needs no notification. */
export function silentText(raw: string): string | null {
  let text = raw.trim()
  let seen = false
  for (const token of SILENT_TOKENS) {
    if (!text.includes(token)) continue
    seen = true
  }
  while (text !== '') {
    const match = SILENT_TOKENS.find((token) => text.startsWith(token))
    if (!match) break
    text = text.slice(match.length).replace(/^[。.!！,，:：\s]+/, '').trim()
    seen = true
  }
  while (text !== '') {
    const match = SILENT_TOKENS.find((token) => text.endsWith(token))
    if (!match) break
    text = text.slice(0, -match.length).replace(/[。.!！,，:：\s]+$/, '').trim()
    seen = true
  }
  if (text === '') return null
  return seen && text.length <= 300 ? null : text
}

interface Checklist {
  items: string[]
  /** Stable keys of internal status items included in this wake. */
  keys: string[]
  /** Waiting keys, checked again before the reminder is published. */
  waiting: string[]
  /** Whether a due, failed or interrupted internal item is also present. */
  other: boolean
  /** Connectors or the user list make the result depend on outside content. */
  dynamic: boolean
  empty: boolean
}

/**
 * One periodic read-only check per user. A wake writes at most one turn; a
 * silent answer leaves no card, no message and no notification.
 */
export class Heartbeat {
  readonly #db: Db
  readonly #tasks: TaskManager
  readonly #notifier: Notifier
  readonly #config: { defaultTimezone: string; heartbeatIntervalMinutes: number }
  readonly #analytics: Analytics
  #started = false
  readonly #wake = new DueTimer(() => {
    // Tests arm the timer but drive `tick` themselves.
    if (!this.#started) return
    void this.tick().finally(() => this.#arm())
  }, 1_000)
  readonly #busy = new Set<string>()

  constructor(deps: { db: Db; tasks: TaskManager; notifier: Notifier; config: { defaultTimezone: string; heartbeatIntervalMinutes: number }; analytics: Analytics }) {
    this.#db = deps.db
    this.#tasks = deps.tasks
    this.#notifier = deps.notifier
    this.#config = deps.config
    this.#analytics = deps.analytics
  }

  start(): void {
    this.#started = true
    this.#arm()
  }

  stop(): void {
    this.#wake.cancel()
  }

  get armed(): boolean {
    return this.#wake.armed
  }

  /** Settings or an agent changed; move the wake-up. */
  wake(): void {
    this.#arm()
  }

  get intervalMs(): number {
    return this.#config.heartbeatIntervalMinutes * 60_000
  }

  /** Earliest time any enabled heartbeat may fire; none means no timer. */
  #arm(): void {
    if (!this.#db.open) return
    const now = Date.now()
    let soonest = Number.POSITIVE_INFINITY
    for (const agent of this.#enabled()) {
      const at = this.#next(agent, now)
      if (at < soonest) soonest = at
    }
    if (Number.isFinite(soonest)) this.#wake.at(soonest)
    else this.#wake.cancel()
  }

  #enabled(): (AgentRow & { pref_timezone: string })[] {
    return this.#db.raw
      .prepare("SELECT a.*, u.pref_timezone FROM agents a JOIN users u ON u.id = a.user_id WHERE a.heartbeat_enabled = 1 AND u.is_anonymous = 0 AND u.onboarded_at IS NOT NULL")
      .all() as unknown as (AgentRow & { pref_timezone: string })[]
  }

  #next(agent: AgentRow & { pref_timezone: string }, now: number): number {
    return nextWake(now, agent.pref_timezone || this.#config.defaultTimezone, agent.quiet_hours, agent.heartbeat_last_at, this.intervalMs, this.#config.defaultTimezone)
  }

  async tick(now = Date.now()): Promise<void> {
    if (!this.#db.open) return
    for (const agent of this.#enabled()) {
      if (this.#due(agent, now)) await this.#run(agent, now)
    }
    this.#arm()
  }

  #due(agent: AgentRow & { pref_timezone: string }, now: number): boolean {
    if (this.#busy.has(agent.user_id)) return false
    const timezone = agent.pref_timezone || this.#config.defaultTimezone
    if (inQuietHours(localParts(new Date(now), timezone, this.#config.defaultTimezone), parseQuietHours(agent.quiet_hours))) return false
    return agent.heartbeat_last_at === null || now - agent.heartbeat_last_at >= this.intervalMs
  }

  async #run(agent: AgentRow & { pref_timezone: string }, now: number): Promise<void> {
    try {
    this.#busy.add(agent.user_id)
    const claimed = this.#db.raw
      .prepare('UPDATE agents SET heartbeat_last_at = ? WHERE user_id = ? AND (heartbeat_last_at IS NULL OR heartbeat_last_at <= ?)')
      .run(now, agent.user_id, now - this.intervalMs).changes
    if (claimed !== 1) {
      this.#busy.delete(agent.user_id)
      return
    }
      const checklist = this.#checklist(agent, now)
      if (checklist.empty) {
        this.#busy.delete(agent.user_id)
        return
      }
      let fired = false
      const finish = (task: TaskRow): void => {
        if (fired) return
        if (task.status === 'waiting_user') {
          this.#tasks.setStatus(task, 'done')
          fired = true
          this.#report(task)
          return
        }
        if (task.status === 'interrupted' || ['done', 'failed', 'cancelled'].includes(task.status)) {
          fired = true
          this.#report(task)
          return
        }
        this.#tasks.onSettled(task.id, finish)
      }
      const user = this.#db.user(agent.user_id)
      if (!user) throw new Error('no user')
      const main = this.#db.ensureMainTask(agent.user_id)
      const task = await this.#tasks.create(
        { id: user.id, username: user.username, display_name: user.display_name, role: user.role } as never,
        { prompt: '顺手看一眼下面的近况，有确实该跟对方说一声的事再开口，没事就安静待着（只回 HEARTBEAT_OK）。', kind: 'task', depth: 1, parentId: main.id, agentCheck: true, dynamic: JSON.stringify({ heartbeat: checklist.items, keys: checklist.keys, waiting: checklist.waiting, other: checklist.other, dynamic: checklist.dynamic, now: nowLine(agent.pref_timezone || this.#config.defaultTimezone, new Date(now)) }) },
      )
      this.#tasks.onSettled(task.id, finish)

      const fresh = this.#db.task(task.id)
      if (fresh?.status === 'waiting_user') this.#tasks.setStatus(fresh, 'done')
      if (fresh && ['done', 'failed', 'cancelled', 'interrupted'].includes(fresh.status)) finish(fresh)
    } catch (error) {
      console.warn('[heartbeat]', error)
      this.#busy.delete(agent.user_id)
    }
  }

  /**
   * What this user's lulu wakes up to: onboarding needs, due work, connectors
   * and the user's own checklist. Empty means no model call at all.
   */
  #checklist(agent: AgentRow & { pref_timezone: string }, now: number): Checklist {
    const timezone = agent.pref_timezone || this.#config.defaultTimezone
    const overall: string[] = []
    const sections: string[] = []
    const keys: string[] = []

    const since = agent.heartbeat_last_at ?? now - 24 * 60 * 60_000
    const sent = this.#db.raw
      .prepare("SELECT dedupe_key FROM notifications WHERE user_id = ? AND kind = 'agent_check' AND dedupe_key IS NOT NULL AND created_at > ?")
      .all(agent.user_id, now - 86_400_000) as unknown as { dedupe_key: string }[]
    const reminded = new Set(sent.flatMap((row) => row.dedupe_key.split('|')))
    const fresh = (key: string): boolean => !reminded.has(key)

    const due = (this.#db.raw
      .prepare('SELECT id, title, next_run_at FROM schedules WHERE user_id = ? AND status = \'active\' AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at LIMIT 5')
      .all(agent.user_id, now + this.intervalMs) as unknown as { id: string; title: string; next_run_at: number }[])
      .filter((row) => fresh(`due:${row.id}:${row.next_run_at}`))
    const failedRuns = (this.#db.raw
      .prepare("SELECT s.title, r.id, r.error, r.created_at FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id WHERE s.user_id = ? AND r.status = 'error' AND r.created_at >= ? ORDER BY r.created_at DESC LIMIT 5")
      .all(agent.user_id, since) as unknown as { title: string; id: string; error: string | null; created_at: number }[])
      .filter((row) => fresh(`run:${row.id}`))
    const waiting = (this.#db.raw
      .prepare("SELECT id, title, updated_at FROM tasks WHERE user_id = ? AND status = 'waiting_user' AND agent_check = 0 AND kind IN ('main', 'side', 'task') AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 5")
      .all(agent.user_id) as unknown as { id: string; title: string; updated_at: number }[])
      .filter((row) => fresh(`waiting:${row.id}:${row.updated_at}`))
    const failedCards = (this.#db.raw
      .prepare("SELECT id, title, error_message, updated_at FROM tasks WHERE user_id = ? AND status = 'failed' AND agent_check = 0 AND deleted_at IS NULL AND updated_at >= ? ORDER BY updated_at DESC LIMIT 5")
      .all(agent.user_id, since) as unknown as { id: string; title: string; error_message: string | null; updated_at: number }[])
      .filter((row) => fresh(`failed:${row.id}:${row.updated_at}`))

    const waitingKeys = waiting.map((row) => `waiting:${row.id}:${row.updated_at}`)
    const other = due.length + failedRuns.length + failedCards.length > 0
    keys.push(...due.map((row) => `due:${row.id}:${row.next_run_at}`))
    keys.push(...failedRuns.map((row) => `run:${row.id}`))
    keys.push(...waitingKeys)
    keys.push(...failedCards.map((row) => `failed:${row.id}:${row.updated_at}`))
    const dueLines = [
      ...due.map((row) => {
        const at = localParts(new Date(row.next_run_at), timezone, this.#config.defaultTimezone)
        return `- ${String(at.hour).padStart(2, '0')}:${String(at.minute).padStart(2, '0')} 定时「${row.title}」到点了`
      }),
      ...failedRuns.map((row) => `- 定时「${row.title}」上次没跑成${row.error ? `：${row.error.slice(0, ENTRY_CHARS)}` : ''}`),
      ...waiting.map((row) => {
        const line = (this.#db.lastAskBubble(row.id)?.text ?? '').replace(/\s+/g, ' ').trim()
        const question = line !== '' && !containsSecret(line) ? line.slice(0, ENTRY_CHARS) : ''
        return `- 任务「${row.title}」在等对方回答${question === '' ? '' : `：${question}`}`
      }),
      ...failedCards.map((row) => `- 任务「${row.title}」失败了${row.error_message ? `：${row.error_message.slice(0, ENTRY_CHARS)}` : ''}`),
    ]
    if (dueLines.length > 0) {
      overall.push(...dueLines)
      sections.push(['### 到点或需要照看的事', ...dueLines].join('\n'))
    }

    const connectors = (this.#db.raw
      .prepare("SELECT id, name, tools_json FROM connectors WHERE user_id = ? AND kind != 'skill' AND status != 'disconnected' AND enabled = 1 AND source != 'builtin' AND (catalog_id IS NULL OR catalog_id != 'zings-help') ORDER BY created_at, id")
      .all(agent.user_id) as unknown as { id: string; name: string; tools_json: string }[])
      .filter((row) => {
        try {
          return (JSON.parse(row.tools_json) as { readOnly?: boolean; readOnlyHint?: boolean }[]).some((tool) => tool.readOnly === true || tool.readOnlyHint === true)
        } catch {
          return false
        }
      })
      .slice(0, 8)
    if (connectors.length > 0) {
      const line = `已连：${connectors.map((row) => row.name).join('、')}。用只读工具看看有没有新的未读或待办，没有就不用看第二遍。`
      overall.push(line)
      sections.push(['### 连接器', line].join('\n'))
    }

    const dynamic = connectors.length > 0 || agent.heartbeat_list.trim() !== ''
    const list = agent.heartbeat_list.trim()
    if (list !== '') {
      overall.push(list)
      sections.push(['### 对方写的检查项', list].join('\n'))
    }
    if (overall.length === 0) return { items: [], keys: [], waiting: [], other: false, dynamic: false, empty: true }
    return { items: sections, keys, waiting: waitingKeys, other, dynamic, empty: false }
  }

  /** Dedupes, writes the main chat, notifies once, then deletes the card. */
  #report(task: TaskRow): void {
    try {
      const row = this.#db.task(task.id)
      if (!row) return
      if (row.status !== 'done') {
        console.warn(`[heartbeat] ${row.error_message ?? row.status}`)
        return
      }
      const text = silentText(this.#db.lastRenderableAssistant(task.id)?.text ?? '')
      if (text === null) return
      const meta = JSON.parse(this.#db.messages(task.id)[0]?.dynamic ?? '{}') as { keys?: string[]; waiting?: string[]; other?: boolean; dynamic?: boolean }
      const waiting = meta.waiting ?? []
      const stillWaiting = waiting.some((key) => this.#db.task(key.split(':')[1] ?? '')?.status === 'waiting_user')
      // The model may finish after the last waiting card was stopped; a stale
      // reminder alone is dropped, another trigger keeps the wake.
      if (waiting.length > 0 && !stillWaiting && !meta.other) return
      const stable = meta.keys ?? []
      const content = createHash('sha256').update(text.replace(/\s+/g, ' ')).digest('hex').slice(0, 16)
      const key = [...stable, ...(meta.dynamic ? [`content:${content}`] : [])].join('|') || content
      const sent = this.#db.raw.prepare("SELECT dedupe_key FROM notifications WHERE user_id = ? AND kind = 'agent_check' AND dedupe_key IS NOT NULL AND created_at > ?").all(task.user_id, Date.now() - 86_400_000) as unknown as { dedupe_key: string }[]
      // Dynamic-only keys may sit inside a previous composite key after its waiting item was filtered.
      const already = stable.length > 0 ? sent.some((row) => row.dedupe_key === key) : meta.dynamic ? sent.some((row) => row.dedupe_key.split('|').includes(`content:${content}`)) : sent.some((row) => row.dedupe_key === key)
      if (already) return

      const main = this.#db.ensureMainTask(task.user_id)
      const roundId = randomUUID()
      this.#db.createRound(roundId, main.id)
      const messageId = randomUUID()
      this.#db.addMessage({ id: messageId, taskId: main.id, role: 'assistant', text, roundId, seq: this.#db.nextMessageSeq(main.id) })
      const bubbleId = randomUUID()
      this.#db.addBubble({ id: bubbleId, roundId, taskId: main.id, type: 'text', text })
      this.#db.indexBubble(bubbleId)
      this.#db.finishRound(roundId, 'done', { tools: 0, durationMs: 0, ok: true })
      void this.#tasks.emit(main.id, 'task.notice', { taskId: main.id, roundId, messageId: bubbleId, text, heartbeat: true })
      this.#notifier.notifyHeartbeat(main, text, key, { roundId, bubbleId })
      this.#analytics.track({ id: task.user_id }, 'lulu.proactive', {})
    } finally {
      try {
        this.#db.hardDeleteTask(task.id)
      } catch (error) {
        console.warn('[heartbeat]', error)
      }
      this.#busy.delete(task.user_id)
    }
  }
}

// Re-exported for the settings route.
export { DEFAULT_QUIET_HOURS, validQuietHours }
