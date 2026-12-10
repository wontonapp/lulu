import { randomUUID } from 'node:crypto'

import type { UsagePurpose, UsageScope } from '@cellar/shared'

import type { Db } from './db.js'
import type { TokenUsage } from './quota.js'

/** Append-only model usage. The sum is what A41a pauses on. */
export class UsageLedger {
  readonly #db: Db
  onRecord?: (userId: string) => void

  constructor(db: Db) {
    this.#db = db
  }

  record(input: { userId: string; scope?: UsageScope; purpose: UsagePurpose; source: 'platform' | 'own'; inputTokens: number; cachedInputTokens?: number; cacheWriteTokens?: number; outputTokens: number; audioSeconds?: number; billed?: boolean; taskId?: string; estimated?: boolean; model?: string; usagePhase?: 'first' | 'follow' | 'turn' }): void {
    if (!this.#db.open) return
    this.#db.addUsage({
      id: randomUUID(),
      userId: input.userId,
      scope: input.scope ?? 'self',
      purpose: input.purpose,
      source: input.source,
      inputTokens: Math.max(0, Math.round(input.inputTokens)),
      cachedInputTokens: Math.max(0, Math.round(input.cachedInputTokens ?? 0)),
      cacheWriteTokens: Math.max(0, Math.round(input.cacheWriteTokens ?? 0)),
      outputTokens: Math.max(0, Math.round(input.outputTokens)),
      audioSeconds: Math.max(0, Math.round(input.audioSeconds ?? 0)),
      billed: input.billed !== false,
      estimated: input.estimated === true,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.usagePhase ? { usagePhase: input.usagePhase } : {}),
    })
    this.onRecord?.(input.userId)
  }

  sum(userId: string, scope: UsageScope, since: number, until = Date.now(), purpose?: UsagePurpose, billedOnly = true): { input: number; cachedInput: number; output: number } {
    return this.#db.usageSum(userId, scope, since, until, purpose, billedOnly)
  }


  /** Every chat of one kind (all friends or all groups). */
  sumKind(userId: string, kind: 'friend' | 'group', since: number, until = Date.now()): { input: number; cachedInput: number; output: number } {
    return this.#db.usageSumKind(userId, kind, since, until)
  }

  /** Account-wide token sums across self, friends and groups. */
  sumAll(userId: string, since: number, until = Date.now()): TokenUsage {
    return this.#db.usageSumAll(userId, since, until)
  }
}
