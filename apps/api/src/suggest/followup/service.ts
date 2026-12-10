import type { Db, TaskRow } from '../../db.js'
import type { EventLog } from '../../eventlog.js'
import type { ApiConfig } from '../../config.js'
import type { ModelService } from '../../models/service.js'
import type { UsageLedger } from '../../usage.js'
import { completeJson, SuggestModelError } from '../model.js'
import { followUpSystem, followUpUser, parseFollowUps } from './prompt.js'

const TIMEOUT_MS = 6_000
const MIN_REPLY_CHARS = 25
/** Calls in flight across all tasks; anything over is dropped, not queued. */
const MAX_CONCURRENT = 2
const BREAK_AFTER = 3
const BREAK_MS = 30_000
const TYPING_MS = 60_000

export interface FollowUpDeps {
  db: Db
  log: EventLog
  config: ApiConfig
  usage: UsageLedger
  models?: ModelService
}

/**
 * Turns one finished, watched round into 0–3 questions the user may ask next.
 * Nothing here touches the chat loop: it reads rows the round already wrote and
 * appends one event.
 */
export class FollowUpService {
  readonly #deps: FollowUpDeps
  readonly #inflight = new Map<string, AbortController>()
  readonly #typing = new Map<string, { timer: NodeJS.Timeout; at: number }>()
  #failures = 0
  #brokenUntil = 0

  constructor(deps: FollowUpDeps) {
    this.#deps = deps
  }

  /** A newer line or a fresh round makes the old answer stale. */
  cancel(taskId: string): void {
    this.#inflight.get(taskId)?.abort()
    this.#inflight.delete(taskId)
  }

  /** Someone is typing in the box: hold new work until they stop. */
  /** `at` is the event time; a stale "still typing" from before the round end does not count. */
  typing(taskId: string, hasText: boolean, at = Date.now()): void {
    clearTimeout(this.#typing.get(taskId)?.timer)
    // Starting to type makes an in-flight answer stale.
    if (hasText) this.cancel(taskId)
    if (!hasText) {
      this.#typing.delete(taskId)
      return
    }
    this.#typing.set(taskId, { timer: setTimeout(() => this.#typing.delete(taskId), TYPING_MS).unref(), at })
  }

  stopAll(): void {
    for (const [taskId] of this.#inflight) this.cancel(taskId)
    for (const entry of this.#typing.values()) clearTimeout(entry.timer)
    this.#typing.clear()
  }

  async handleTurnEnded(taskId: string, roundId: string): Promise<void> {
    const { db, log } = this.#deps
    if (!db.open) return
    const task = db.task(taskId)
    if (!task || (task.kind !== 'main' && task.kind !== 'side')) return
    // Only a settled task: interrupted, stopped, running fast replies stay out.
    if (task.status !== 'done') return
    // Nobody is looking: a cron or background card would only cost money.
    if (!log.streamOpen(taskId)) return
    if (this.#typing.has(taskId)) return
    const owner = db.user(task.user_id)
    if (!owner || owner.suggest_followups !== 1) return
    // A user with their own model keeps conversations off the platform one.
    if (this.#deps.models?.resolve(task.user_id)) return
    // The user already sent the next line (another round is newer by now).
    const newest = db.rounds(taskId)[0]
    if (newest?.id !== roundId) return
    if (this.#inflight.size >= MAX_CONCURRENT) return
    if (Date.now() < this.#brokenUntil) return
    const reply = db
      .bubbles(roundId)
      .filter((bubble) => bubble.type === 'text')
      .map((bubble) => bubble.text ?? '')
      .join('\n')
      .trim()
    if (reply.length < MIN_REPLY_CHARS) return

    this.cancel(taskId)
    const controller = new AbortController()
    this.#inflight.set(taskId, controller)
    try {
      const rows = db.messages(taskId)
      const goal = rows.find((row) => row.role === 'user')?.text ?? task.prompt
      const data = await completeJson(this.#deps, {
        userId: task.user_id,
        taskId,
        purpose: 'predict_followup',
        system: followUpSystem(),
        user: followUpUser({ goal, rows, facts: factsOf(this.#deps.db, task, roundId) }),
        maxTokens: 160,
        timeoutMs: TIMEOUT_MS,
        signal: controller.signal,
      })
      const items = parseFollowUps(data)
      this.#succeeded()
      if (!db.open || items.length === 0 || controller.signal.aborted) return
      if (db.rounds(taskId)[0]?.id !== roundId) return
      db.setRoundFollowUps(roundId, taskId, items)
      await log.append(taskId, 'round.follow_ups', { taskId, roundId, items })
    } catch (error) {
      if (controller.signal.aborted) return
      const category = error instanceof SuggestModelError ? error.category : 'model_failed'
      this.#failed()
      if (!db.open) return
      void log
        .append(taskId, 'log', { level: 'warn', message: `后续问题没生成（${category}）：${error instanceof Error ? error.message : String(error)}` })
        .catch(() => undefined)
    } finally {
      if (this.#inflight.get(taskId) === controller) this.#inflight.delete(taskId)
    }
  }

  #failed(): void {
    this.#failures += 1
    if (this.#failures < BREAK_AFTER) return
    this.#failures = 0
    this.#brokenUntil = Date.now() + BREAK_MS
  }

  #succeeded(): void {
    this.#failures = 0
  }
}

/** One line the prompt can lean on so it asks about real output, not invented features. */
function factsOf(db: Db, task: TaskRow, roundId: string): string {
  const round = db.round(roundId)
  const since = round?.started_at ?? 0
  const names = db
    .deliverables(task.id)
    .filter((row) => row.created_at >= since)
    .map((row) => row.name)
  const preview = db.bubbles(roundId).some((bubble) => bubble.type === 'page')
  const left = db.steps(task.id).filter((step) => step.status !== 'done' && step.status !== 'skipped').length
  return `交付物: ${names.length > 0 ? names.slice(-3).join('、') : '无'}；预览: ${preview ? '有' : '无'}；计划剩余: ${left}`
}
