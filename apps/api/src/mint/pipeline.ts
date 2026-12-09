import type { AuditReport } from './audit-levels.js'
import type { AuditVote } from './agent/model.js'
import type { ItemRow, PetRow, MintFile, MintKind, MintManifest, PotionRow } from './types.js'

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
  summary: string
  needsImage: boolean
  steps: StepLog[]
}

export interface CheckResult {
  votes?: { segment: number; votes: AuditVote[] }[]
  ok: boolean
  issues: string[]
  warnings?: string[]
  reports?: AuditReport[]
  vision?: boolean
  upstream?: string
  retryLimit?: number
  blocked?: { jobId: string; detail: string }[]
  release?: 'portrait'
}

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
  normalize(kind: MintKind, request: Record<string, unknown>, context: { pet?: PetRow; usage: Usage }): Promise<NormalizedRequest>
  checkText(request: Record<string, unknown>, raw: Record<string, unknown> | undefined, usage: Usage): Promise<CheckResult & { steps: StepLog[] }>
  anyBackendOnline(): Promise<boolean>
  imageBackendOnline(): Promise<boolean>
  offlineReasons?(kinds: Array<'video' | 'image'>): Promise<string[]>
  precheckDraft(order: { kind: MintKind; base_pet_id: string | null }): void
  startDraft(input: { orderId: string; userId: string; kind: MintKind; request: Record<string, unknown>; attempt: number; charged?: { bound: number; tradable: number } }): Promise<StartResult>
  resumeAttempt?(attemptId: string): void
  startDrink(input: { pet: PetRow; potion: PotionRow; manifest: MintManifest; reuseId?: string }): Promise<StartResult>
  backgroundStates?(input: { itemId: string; userId: string; signature: { name: string; motion: string; durationSec: number } }): Promise<void>
  retryState?(input: { itemId: string; userId: string; key: string }): Promise<void>
  checkOutput(files: MintFile[], usage: Usage, attemptId?: string): Promise<CheckResult>
  findSimilar(input: { kind: MintKind; contentHash: string; embedding: number[] | null }): Promise<{ similarTo: string[]; embedding: number[] | null }>
  similarOrders?(kind: MintKind, request: Record<string, unknown>, usage: Usage): Promise<ItemRow[]>
  similarPortrait?(files: MintFile[], usage: Usage): Promise<ItemRow[]>
}
