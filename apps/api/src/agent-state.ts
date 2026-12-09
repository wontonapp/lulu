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
  readonly #target = new Map<string, AgentToolTarget>()
  readonly #reaction = new Map<string, AgentReaction>()
  readonly #pending = new Map<string, NodeJS.Timeout>()
  readonly #pendingTarget = new Map<string, AgentState>()
  readonly #pendingRound = new Map<string, string>()
  readonly #clipAt = new Map<string, number>()
  readonly #clipsThisMinute = new Map<string, { at: number; count: number }>()
  readonly #ruleAt = new Map<string, number>()
  readonly #busy = new Map<string, { until: number; timer: NodeJS.Timeout; explicit: boolean }>()
  readonly #queued = new Map<string, { taskId: string; userId: string; rule: import('./db.js').DisplayRuleRow; roundId?: string; expires: number }>()
  readonly #idle = new Map<string, { taskId: string; roundId?: string }>()
  #stopped = false

  constructor(db: Db, log: EventLog) {
    this.#db = db
    this.#log = log
  }

  stop(): void {
    this.#stopped = true
    for (const timer of this.#pending.values()) clearTimeout(timer)
    for (const busy of this.#busy.values()) clearTimeout(busy.timer)
    this.#busy.clear()
    this.#queued.clear()
    this.#idle.clear()
    this.#pending.clear()
    this.#pendingTarget.clear()
    this.#pendingRound.clear()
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
    if (this.#stopped) return
    const rows = this.#db.raw
      .prepare("SELECT * FROM tasks WHERE user_id = ? AND deleted_at IS NULL AND status IN ('queued', 'running', 'waiting_user')")
      .all(userId) as unknown as TaskRow[]
    const assist = this.#db.raw
      .prepare("SELECT t.* FROM rounds r JOIN tasks t ON t.id = r.task_id WHERE r.agent_user_id = ? AND r.status = 'running' AND t.deleted_at IS NULL")
      .all(userId) as unknown as TaskRow[]
    for (const row of assist) if (!rows.some((known) => known.id === row.id)) rows.push(row)
    const next: AgentState = rows.some((row) => row.status === 'waiting_user')
      ? 'waiting'
      : rows.some((row) => row.status === 'running' || row.status === 'queued')
        ? 'working'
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
    if (kind === 'tool.call') {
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

  /** A tool succeeded in an owner chat; explicit user rules may play now. */
  async rule(taskId: string, userId: string, tool: string, args: Record<string, unknown>): Promise<void> {
    if (this.#stopped) return
    const skill = tool === 'skill_load' && (args.offset === undefined || args.offset === 0) && typeof args.id === 'string' && args.id !== 'zings-help' ? args.id : null
    if (tool === 'skill_load' && skill === null) return
    const rules = skill === null ? this.#db.displayRules('tool', tool, userId) : this.#db.displayRules('skill', skill, userId)
    const rule = rules[0]
    if (!rule) return
    const roundId = this.#db.latestRunningRound(taskId)?.id
    const now = Date.now()
    const busy = this.#busy.get(userId)
    if (busy && now < busy.until && busy.explicit) {
      this.#queued.set(userId, { taskId, userId, rule, ...(roundId ? { roundId } : {}), expires: now + 15_000 })
      return
    }
    await this.#fire(taskId, userId, rule, roundId, true)
  }

  /** Send a reaction now; the caller decides why. */
  async react(taskId: string, userId: string, reaction: AgentReaction): Promise<void> {
    if (this.#stopped) return
    this.#reaction.set(userId, reaction)
    const roundId = this.#db.latestRunningRound(taskId)?.id
    await this.#emit(taskId, 'agent.reaction', { reaction, since: new Date().toISOString(), ...(roundId ? { roundId } : {}) })
  }

  async #clip(userId: string, taskId: string, state: AgentState, roundId?: string): Promise<void> {
    if (this.#stopped) return
    if (state !== 'idle') this.#idle.delete(userId)
    const busy = this.#busy.get(userId)
    if (busy && Date.now() < busy.until) {
      if (state === 'idle') this.#idle.set(userId, { taskId, ...(roundId ? { roundId } : {}) })
      return
    }
    await this.#playState(taskId, userId, state, roundId)
  }

  /** Built-in state clip; user rules only replace it at tool and skill moments. */
  async #playState(taskId: string, userId: string, state: AgentState, roundId?: string): Promise<void> {
    const clip = state === 'working' ? 'working' : 'idle'
    const petId = this.#db.agent(userId)?.active_pet_id
    if (!petId) return
    const pet = this.#db.raw.prepare("SELECT clips FROM item_definitions JOIN pets ON pets.character_id = item_definitions.id WHERE pets.id = ? AND pets.owner_id = ? AND pets.status = 'active'").get(petId, userId) as { clips: string } | undefined
    if (!pet) return
    const states = (JSON.parse(pet.clips) as { states?: Record<string, { durationSec?: number; pending?: boolean; failed?: boolean }> }[])[0]?.states ?? {}
    if (!states[clip] || states[clip].pending || states[clip].failed) return
    const now = Date.now()
    if (now - (this.#clipAt.get(userId) ?? 0) < 3_000) return
    const minute = this.#clipsThisMinute.get(userId)
    const window = minute !== undefined && now - minute.at < 60_000 ? minute : { at: now, count: 0 }
    if (window.count >= 6) return
    window.count += 1
    this.#clipsThisMinute.set(userId, window)
    this.#clipAt.set(userId, now)
    const minPlayMs = Math.max(4_000, Math.round((states[clip].durationSec ?? 0) * 1_000))
    const timer = setTimeout(() => { void this.#flush(userId) }, minPlayMs)
    timer.unref()
    this.#busy.set(userId, { until: now + minPlayMs, timer, explicit: false })
    await this.#emit(taskId, 'pet.clip', { petId, clip, mode: 'loop', since: new Date().toISOString(), minPlayMs, ...(roundId ? { roundId } : {}) })
  }

  #video(row: import('./db.js').DisplayRuleRow, userId: string): { clip: string; durationSec: number } | null {
    const pet = this.#db.agent(userId)?.active_pet_id
    if (!pet) return null
    const transform = this.#db.raw.prepare("SELECT item_definitions.status, pet_transforms.clips FROM pet_transforms JOIN item_definitions ON item_definitions.id = pet_transforms.transform_id JOIN pets ON pets.id = pet_transforms.pet_id WHERE pet_transforms.pet_id = ? AND pet_transforms.transform_id = ? AND pets.owner_id = ? AND pets.status = 'active'").get(pet, row.transform_id, userId) as { status: string; clips: string } | undefined
    if (!transform || transform.status !== 'active') return null
    const clips = JSON.parse(transform.clips) as { name?: string; kind?: string; pending?: boolean; failed?: boolean; durationSec?: number }[]
    const clip = clips.find((one) => !one.pending && !one.failed && one.kind !== 'image' && typeof one.name === 'string')
    if (!clip) return null
    return { clip: clip.name!, durationSec: clip.durationSec ?? 0 }
  }

  async #fire(taskId: string, userId: string, rule: import('./db.js').DisplayRuleRow, roundId: string | undefined, explicit: boolean): Promise<boolean> {
    const video = this.#video(rule, userId)
    if (!video) return false
    const now = Date.now()
    const ruleKey = `${userId}:${rule.id}`
    const lastRule = this.#ruleAt.get(ruleKey) ?? 0
    if (now - lastRule < 30_000) return false
    const busy = this.#busy.get(userId)
    const preempt = explicit && busy !== undefined && !busy.explicit
    if (!preempt && now - (this.#clipAt.get(userId) ?? 0) < 3_000) return false
    const minute = this.#clipsThisMinute.get(userId)
    const window = minute !== undefined && now - minute.at < 60_000 ? minute : { at: now, count: 0 }
    if (window.count >= 6) return false
    const petId = this.#db.agent(userId)?.active_pet_id
    if (!petId) return false
    const minPlayMs = Math.max(4_000, Math.round(video.durationSec * 1_000))
    window.count += 1
    this.#clipsThisMinute.set(userId, window)
    this.#clipAt.set(userId, now)
    this.#ruleAt.set(ruleKey, now)
    this.#queued.delete(userId)
    if (busy) clearTimeout(busy.timer)
    const timer = setTimeout(() => { void this.#flush(userId) }, minPlayMs)
    timer.unref()
    this.#busy.set(userId, { until: now + minPlayMs, timer, explicit })
    await this.#emit(taskId, 'pet.clip', { petId, clip: video.clip, mode: 'once', since: new Date().toISOString(), ruleId: rule.id, transformId: rule.transform_id, minPlayMs, ...(roundId ? { roundId } : {}) })
    return true
  }

  async #flush(userId: string): Promise<void> {
    const busy = this.#busy.get(userId)
    if (busy) clearTimeout(busy.timer)
    this.#busy.delete(userId)
    if (this.#stopped) return
    const queued = this.#queued.get(userId)
    this.#queued.delete(userId)
    if (queued && queued.expires >= Date.now() && await this.#fire(queued.taskId, userId, queued.rule, queued.roundId, true)) return
    const idle = this.#idle.get(userId)
    this.#idle.delete(userId)
    if (!idle) return
    await this.#playState(idle.taskId, userId, 'idle', idle.roundId)
  }

  async #emit<K extends EventKind>(taskId: string, kind: K, payload: EventPayloads[K]): Promise<void> {
    await this.#log.append(taskId, kind, payload).catch(() => undefined)
  }
}
