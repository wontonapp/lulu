import type { AgentReaction, AgentState, AgentToolKind, AgentToolTarget, EventKind, EventPayloads } from '@cellar/shared'

import { toolStep } from './agent-activity.js'
import type { Db, TaskRow } from './db.js'
import type { EventLog } from './eventlog.js'

/**
 * Derives Agent state from task events. The model never reports it. State is
 * debounced 1.5 s; clips are chosen from display_rules and rate-limited.
 */
export class AgentStateTracker {
  readonly #db: Db
  readonly #log: EventLog
  readonly #state = new Map<string, AgentState>()
  readonly #tool = new Map<string, AgentToolKind>()
  readonly #speaking = new Set<string>()
  readonly #target = new Map<string, AgentToolTarget>()
  readonly #reaction = new Map<string, AgentReaction>()
  readonly #pending = new Map<string, NodeJS.Timeout>()
  readonly #pendingTarget = new Map<string, AgentState>()
  readonly #pendingRound = new Map<string, string>()
  readonly #clipAt = new Map<string, number>()
  readonly #clipsThisMinute = new Map<string, { at: number; count: number }>()

  constructor(db: Db, log: EventLog) {
    this.#db = db
    this.#log = log
  }

  state(userId: string): AgentState {
    return this.#state.get(userId) ?? 'idle'
  }

  tool(userId: string): AgentToolKind | null {
    return this.#tool.get(userId) ?? null
  }

  reaction(userId: string): AgentReaction | null {
    return this.#reaction.get(userId) ?? null
  }

  /** Recompute from live task rows and emit after the debounce. */
  async refresh(userId: string, taskId?: string): Promise<void> {
    const rows = this.#db.raw
      .prepare("SELECT * FROM tasks WHERE user_id = ? AND deleted_at IS NULL AND status IN ('queued', 'running', 'waiting_user')")
      .all(userId) as unknown as TaskRow[]
    const assist = this.#db.raw
      .prepare("SELECT t.* FROM rounds r JOIN tasks t ON t.id = r.task_id WHERE r.agent_user_id = ? AND r.status = 'running' AND t.deleted_at IS NULL")
      .all(userId) as unknown as TaskRow[]
    for (const row of assist) if (!rows.some((known) => known.id === row.id)) rows.push(row)
    const next: AgentState = rows.some((row) => row.status === 'waiting_user')
      ? 'waiting'
      : rows.some((row) => row.status === 'running' && this.#tool.get(userId) !== undefined)
        ? 'working'
        : this.#speaking.has(userId)
          ? 'speaking'
          : rows.some((row) => row.status === 'running')
            ? 'thinking'
            : rows.some((row) => row.status === 'queued')
              ? 'listening'
              : 'idle'
    if (next === (this.#pendingTarget.get(userId) ?? this.state(userId))) return
    const target = taskId ?? this.#db.latestAgentRound(userId)?.task_id ?? this.#db.mainTask(userId)?.id
    if (target === undefined) return
    clearTimeout(this.#pending.get(userId))
    this.#pendingTarget.set(userId, next)
    const roundId = this.#db.latestAgentRound(userId)?.id ?? this.#db.latestRunningRound(target)?.id
    if (roundId) this.#pendingRound.set(userId, roundId)
    const timer = setTimeout(() => {
      if (!this.#db.open) return
      try {
      this.#pendingTarget.delete(userId)
      const pendingRound = this.#pendingRound.get(userId)
      this.#pendingRound.delete(userId)
      this.#state.set(userId, next)
      if (next === 'working') {
        const tool = this.#tool.get(userId)
        const targetInfo = this.#target.get(userId)
        void this.#emit(target, 'agent.state', { state: next, tool, ...(targetInfo ? { target: targetInfo } : {}), since: new Date().toISOString(), ...(pendingRound ? { roundId: pendingRound } : {}) })
      } else {
        void this.#emit(target, 'agent.state', { state: next, since: new Date().toISOString(), ...(pendingRound ? { roundId: pendingRound } : {}) })
      }
      void this.#clip(userId, target, next, pendingRound)
      } catch {
        // The test harness may close the database before a debounce fires.
      }
    }, 1_500)
    timer.unref()
    this.#pending.set(userId, timer)
  }

  async note(taskId: string, userId: string, kind: EventKind, payload: EventPayloads[EventKind]): Promise<void> {
    if (kind === 'task.token') {
      this.#speaking.add(userId)
      await this.refresh(userId, taskId)
    } else if (kind === 'task.reasoning') {
      this.#speaking.delete(userId)
      await this.refresh(userId, taskId)
    } else if (kind === 'tool.call') {
      const call = payload as EventPayloads['tool.call']
      const step = toolStep(call.name, call.args, call.connectorId)
      this.#tool.set(userId, step.kind)
      if (step.target) this.#target.set(userId, step.target)
      else this.#target.delete(userId)
      await this.refresh(userId, taskId)
    } else if (kind === 'tool.result') {
      this.#tool.delete(userId)
      this.#target.delete(userId)
      await this.refresh(userId, taskId)
    } else if (kind === 'task.status') {
      const status = (payload as EventPayloads['task.status']).status
      if (status !== 'running') this.#speaking.delete(userId)
      if (status === 'done' || status === 'failed') {
        const reaction = status === 'done' ? 'happy' : 'sorry'
        this.#reaction.set(userId, reaction)
        const roundId = this.#db.latestRunningRound(taskId)?.id
        await this.#emit(taskId, 'agent.reaction', { reaction, since: new Date().toISOString(), ...(roundId ? { roundId } : {}) })
      } else if (status === 'waiting_user') this.#tool.delete(userId)
      await this.refresh(userId, taskId)
    } else if (kind === 'agent.reaction') {
      await this.refresh(userId, taskId)
    }
  }

  /** Send a reaction now; the caller decides why. */
  async react(taskId: string, userId: string, reaction: AgentReaction): Promise<void> {
    this.#reaction.set(userId, reaction)
    const roundId = this.#db.latestRunningRound(taskId)?.id
    await this.#emit(taskId, 'agent.reaction', { reaction, since: new Date().toISOString(), ...(roundId ? { roundId } : {}) })
  }

  async #clip(userId: string, taskId: string, state: AgentState, roundId?: string): Promise<void> {
    const agent = this.#db.agent(userId)
    const petId = agent?.active_pet_id ?? null
    if (petId === null) return
    const rule = this.#db.displayRules('event', state)[0]
    if (!rule) return
    const pet = this.#db.raw.prepare('SELECT character_id FROM pets WHERE id = ?').get(petId) as { character_id: string } | undefined
    if (!pet) return
    const item = this.#db.raw.prepare('SELECT clips FROM item_definitions WHERE id = ?').get(pet.character_id) as { clips: string } | undefined
    const states = item ? (JSON.parse(item.clips) as { states?: Record<string, unknown> }[])[0]?.states ?? {} : {}
    const transforms = this.#db.raw
      .prepare('SELECT clips FROM pet_transforms WHERE pet_id = ?')
      .all(petId) as unknown as { clips: string }[]
    const has = Object.keys(states).includes(rule.clip) || transforms.some((row) => Object.keys(JSON.parse(row.clips) as Record<string, unknown>).includes(rule.clip))
    if (!has) return
    const now = Date.now()
    const last = this.#clipAt.get(userId) ?? 0
    // Minimum three seconds per clip; a one-shot clip may replay once.
    if (now - last < 3_000) return
    const minute = this.#clipsThisMinute.get(userId)
    const window = minute !== undefined && now - minute.at < 60_000 ? minute : { at: now, count: 0 }
    if (window.count >= 6) return
    window.count += 1
    this.#clipsThisMinute.set(userId, window)
    this.#clipAt.set(userId, now)
    await this.#emit(taskId, 'pet.clip', { petId, clip: rule.clip, mode: rule.clip === 'signature' ? 'once' : 'loop', since: new Date().toISOString(), ...(roundId ? { roundId } : {}) })
  }

  async #emit<K extends EventKind>(taskId: string, kind: K, payload: EventPayloads[K]): Promise<void> {
    await this.#log.append(taskId, kind, payload).catch(() => undefined)
  }
}
