import { createHash } from 'node:crypto'

import { DueTimer } from './due-timer.js'
import type { Db, AgentRow, TaskRow } from './db.js'
import type { Notifier } from './notify.js'
import type { TaskManager } from './tasks.js'
import type { Analytics } from './analytics/service.js'

const CHECK_MIN_GAP_MS = 30 * 60_000
const CHECK_MAX_DELAY_MS = 60 * 60_000

function localParts(date: Date, timezone: string): { hour: number; minute: number; midnight: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '0'
  const hour = Number(pick('hour'))
  const minute = Number(pick('minute'))
  const utc = Date.UTC(Number(pick('year')), Number(pick('month')) - 1, Number(pick('day')))
  return { hour, minute, midnight: utc - new Date().getTimezoneOffset() * 60_000 }
}

/** Twice a day, only in the active window, read-only, rate limited per user. */
export class AgentCheck {
  readonly #db: Db
  readonly #tasks: TaskManager
  readonly #notifier: Notifier
  readonly #config: { defaultTimezone: string }
  readonly #analytics: Analytics
  readonly #wake = new DueTimer(() => {
    void this.tick().finally(() => this.#arm())
  }, 1_000)
  #busy = new Set<string>()

  constructor(deps: { db: Db; tasks: TaskManager; notifier: Notifier; config: { defaultTimezone: string }; analytics: Analytics }) {
    this.#db = deps.db
    this.#tasks = deps.tasks
    this.#notifier = deps.notifier
    this.#config = deps.config
    this.#analytics = deps.analytics
  }

  start(): void {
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

  /** Earliest time any enabled check may fire; none means no timer. */
  #arm(): void {
    if (!this.#db.open) return
    const rows = this.#db.raw
      .prepare("SELECT a.*, u.is_anonymous, u.pref_timezone FROM agents a JOIN users u ON u.id = a.user_id WHERE a.check_enabled = 1 AND u.is_anonymous = 0")
      .all() as unknown as (AgentRow & { is_anonymous: number; pref_timezone: string })[]
    const now = Date.now()
    let soonest = Number.POSITIVE_INFINITY
    for (const agent of rows) {
      const timezone = agent.pref_timezone || this.#config.defaultTimezone
      const { hour, midnight } = localParts(new Date(now), timezone)
      const [start = 8, end = 22] = agent.check_window.split('-').map((part) => Number(part.split(':')[0]))
      const windowMs = (end - start) * 60 * 60_000
      let at: number
      if (hour < start) at = midnight + start * 60 * 60_000
      else if (hour >= end) at = midnight + 86_400_000 + start * 60 * 60_000
      else if (agent.check_last_at === null) at = now + 1_000
      else {
        const gap = agent.check_per_day <= 0 ? CHECK_MIN_GAP_MS : Math.max(CHECK_MIN_GAP_MS, windowMs / agent.check_per_day)
        at = agent.check_last_at + gap
      }
      // A capped or blocked agent is retried later instead of on every wake.
      if (at <= now) at = now + Math.min(CHECK_MAX_DELAY_MS, Math.max(1_000, windowMs))
      if (at < soonest) soonest = at
    }
    if (Number.isFinite(soonest)) this.#wake.at(soonest)
    else this.#wake.cancel()
  }

  async tick(now = Date.now()): Promise<void> {
    if (!this.#db.open) return
    const rows = this.#db.raw
      .prepare("SELECT a.*, u.is_anonymous, u.pref_timezone FROM agents a JOIN users u ON u.id = a.user_id WHERE a.check_enabled = 1 AND u.is_anonymous = 0")
      .all() as unknown as (AgentRow & { is_anonymous: number; pref_timezone: string })[]
    for (const agent of rows) {
      if (await this.#due(agent, now)) await this.#run(agent, now)
    }
    this.#arm()
  }

  async #due(agent: AgentRow & { pref_timezone: string }, now: number): Promise<boolean> {
    if (this.#busy.has(agent.user_id)) return false
    const timezone = agent.pref_timezone || this.#config.defaultTimezone
    const { hour, minute, midnight } = localParts(new Date(now), timezone)
    const [start = 8, end = 22] = agent.check_window.split('-').map((part) => Number(part.split(':')[0]))
    if (hour < start || hour >= end) return false
    const gap = agent.check_per_day <= 0 ? CHECK_MIN_GAP_MS : Math.max(CHECK_MIN_GAP_MS, ((end - start) * 60 * 60_000) / agent.check_per_day)
    if (agent.check_last_at !== null && now - agent.check_last_at < gap) return false
    const sent = (this.#db.raw
      .prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind = 'agent_check' AND created_at >= ?")
      .get(agent.user_id, midnight) as { n: number }).n
    // Three checks in a row left unread halve the daily budget.
    const recent = this.#db.raw
      .prepare("SELECT read_at FROM notifications WHERE user_id = ? AND kind = 'agent_check' ORDER BY created_at DESC LIMIT 3")
      .all(agent.user_id) as unknown as { read_at: number | null }[]
    const cap = recent.length >= 3 && recent.every((row) => row.read_at === null) ? Math.max(1, Math.ceil(agent.check_per_day / 2)) : agent.check_per_day
    void minute
    return sent < cap
  }

  async #run(agent: AgentRow, now: number): Promise<void> {
    this.#busy.add(agent.user_id)
    this.#db.raw.prepare('UPDATE agents SET check_last_at = ? WHERE user_id = ?').run(now, agent.user_id)
    const prompt = [
      '这是一次主动检查，用只读工具看一遍，别改文件。',
      `检查清单：${agent.check_list}`,
      '没事就只回 NO_REPLY，一个字都不要多说。有要用户知道的情况，就在主对话里用一两句说清楚。',
    ].join('\n')
    let fired = false
    const finish = (task: TaskRow): void => {
      if (fired) return
      if (!['done', 'failed', 'cancelled'].includes(task.status)) {
        this.#tasks.onSettled(task.id, finish)
        return
      }
      fired = true
      this.#report(task)
    }
    try {
      const user = this.#db.user(agent.user_id)
      if (!user) throw new Error('no user')
      const main = this.#db.ensureMainTask(agent.user_id)
      const task = await this.#tasks.create(
        { id: user.id, username: user.username, display_name: user.display_name, role: user.role } as never,
        { prompt, kind: 'task', parentId: main.id, agentCheck: true },
      )
      this.#tasks.onSettled(task.id, finish)
      const fresh = this.#db.task(task.id)
      if (fresh && ['done', 'failed', 'cancelled'].includes(fresh.status)) finish(fresh)
    } catch {
      this.#busy.delete(agent.user_id)
    }
  }

  /** One notification per finding; a silent NO_REPLY sends nothing. */
  #report(task: TaskRow): void {
    try {
      const row = this.#db.task(task.id)
      if (!row) return
      const text = this.#db.messages(task.id).filter((message) => message.role === 'assistant').at(-1)?.text.trim() ?? ''
      if (text === '' || text === 'NO_REPLY' || text.includes('NO_REPLY') || row.status !== 'done') return
      const key = createHash('sha256').update(text.replace(/\s+/g, ' ')).digest('hex').slice(0, 32)
      const seen = this.#db.raw.prepare('SELECT 1 FROM notifications WHERE user_id = ? AND dedupe_key = ? AND created_at > ?').get(task.user_id, key, Date.now() - 86_400_000)
      if (!seen) {
        this.#notifier.notifyAgentCheck(row, text, key)
        this.#analytics.track({ id: task.user_id }, 'lulu.proactive', {})
      }
      void this.#tasks.emit(task.id, 'task.notice', { taskId: task.id, text })
    } finally {
      this.#busy.delete(task.user_id)
    }
  }
}
