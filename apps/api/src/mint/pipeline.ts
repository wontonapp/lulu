import type { AuditReport } from './audit-levels.js'
import type { AuditVote } from './agent/model.js'
import type { ItemRow, PetRow, MintFile, MintKind, MintManifest, PotionRow } from './types.js'

/** Whose model usage a call belongs to; mint calls always have an owner. */
export interface Usage {
  userId: string
}

export interface StepLog {
  step: string
  input: unknown
  output: unknown
}

export interface NormalizedRequest {
  request: Record<string, unknown>
  /** One Chinese sentence the user confirms before generation. */
  summary: string
  /** New character or a visible appearance change needs image generation. */
  needsImage: boolean
  steps: StepLog[]
}

export interface CheckResult {
  /** Every raw audit vote, per segment, for the details and admin log. */
  votes?: { segment: number; votes: AuditVote[] }[]
  ok: boolean
  /** Blocking findings; every one keeps the draft unmatched. */
  issues: string[]
  /** Soft findings; a draft can still be used. */
  warnings?: string[]
  /** The same findings with stable codes and cells, for the UI. */
  reports?: AuditReport[]
  /** False when the model cannot read images; the draft then says unaudited. */
  vision?: boolean
  /** The audit itself could not finish (upstream error), not a failed verdict. */
  upstream?: string
  /** Image jobs: how many audit re-draws this kind allows. */
  retryLimit?: number
  /** Blocked video segments, by job id, for a targeted re-draw. */
  blocked?: { jobId: string; detail: string }[]
  /** The portrait was blocked and waits for the owner to wave it through. */
  release?: 'portrait'
}

/** What a start call already finished inline; the real pipeline leaves it empty. */
export interface StartResult {
  files?: MintFile[]
  check?: CheckResult
}

/**
 * Generation, moderation and similarity all live behind this port. When no
 * backend is configured production passes none: every route that needs one
 * answers `generator_not_connected` (503) and order creation does so before
 * any credit is held.
 */
export interface MintPipeline {
  /** Organizes the free-form brief and moderates it before credits move. */
  normalize(kind: MintKind, request: Record<string, unknown>, context: { pet?: PetRow; usage: Usage }): Promise<NormalizedRequest>
  /** Text moderation before credits move; `raw` is the user's own sentence. */
  checkText(request: Record<string, unknown>, raw: Record<string, unknown> | undefined, usage: Usage): Promise<CheckResult & { steps: StepLog[] }>
  /** Fails fast when no video backend answers, before any point moves. */
  anyBackendOnline(): Promise<boolean>
  /** Fails fast when no image backend answers; character work needs one. */
  imageBackendOnline(): Promise<boolean>
  /** One line per unreachable backend, for the gates' refusal message. */
  offlineReasons?(kinds: Array<'video' | 'image'>): Promise<string[]>
  /** Cheap input checks that must run before attempts or extra points move. */
  precheckDraft(order: { kind: MintKind; base_pet_id: string | null }): void
  /** Queues one attempt and returns; without a scheduler it also returns the files. */
  startDraft(input: { orderId: string; userId: string; kind: MintKind; request: Record<string, unknown>; attempt: number }): Promise<StartResult>
  /** Queues the rest of a version whose portrait the owner released. */
  resumeAttempt?(attemptId: string): void
  /** Same for drinking a potion on a pet. */
  startDrink(input: { pet: PetRow; potion: PotionRow; manifest: MintManifest; reuseId?: string }): Promise<StartResult>
  /** Platform-paid clips for the states the draft did not include. */
  backgroundStates?(input: { itemId: string; userId: string; signature: { name: string; motion: string; durationSec: number } }): Promise<void>
  /** Reshoots one pending or failed background state of a settled character. */
  retryState?(input: { itemId: string; userId: string; key: string }): Promise<void>
  /** Output moderation on files a start returned inline. */
  checkOutput(files: MintFile[], usage: Usage, attemptId?: string): Promise<CheckResult>
  /** Existing definition ids whose embedding is close to this draft. */
  findSimilar(input: { kind: MintKind; contentHash: string; embedding: number[] | null }): Promise<{ similarTo: string[]; embedding: number[] | null }>
  /** Existing designs the brief already collides with, before any charge. */
  similarOrders?(kind: MintKind, request: Record<string, unknown>, usage: Usage): Promise<ItemRow[]>
  /** Existing portraits the new draft too closely resembles. */
  similarPortrait?(files: MintFile[], usage: Usage): Promise<ItemRow[]>
}
