import type { MintAction } from './constants.js'

export type MintKind = 'character' | 'transform'
export type ItemStatus = 'active' | 'frozen'
export type PetStatus = 'active' | 'revoked'
export type PotionStatus = 'unused' | 'generating' | 'used' | 'revoked'
export type OrderStatus = 'drafting' | 'review' | 'minted' | 'abandoned'
export type BountyStatus = 'open' | 'settled' | 'cancelled'
export type LedgerType = 'mint' | 'sale' | 'drink' | 'operator_transfer' | 'list' | 'delist' | 'freeze' | 'revoke' | 'grant'

/** Everything the UI may show about a design; `request` stays internal. */
export interface MintManifest {
  name: string
  description: string
  attributes: Record<string, string>
  actions: MintAction[]
  styleVersion: string | null
  model: string | null
  aiGenerated: true
  /** Default characters: roster order and whether the owner has decided it. */
  order?: number
  pending?: boolean
  default?: boolean
  /** Transparent renditions of the still and state clips (platform starters). */
  transparent?: { portrait?: { png: string; webp: string }; clips?: Record<string, { webm?: string; hevc?: string }> }
  /** State key to Chinese label for the default clips. */
  states?: Record<string, string>
  /** Character-only special action, proposed by the agent and confirmed. */
  signature?: { name: string; durationSec: number }
  /** Character default clip durations used by the compute tax. */
  taxDurations?: number[]
}

export interface MintFile {
  name: string
  sha256: string
  bytes?: number
  /** Stored clean file; the preview carries the 草稿 watermark. */
  fileId?: string
  previewFileId?: string
  coverFileId?: string
  /** Web sizes derived from the master: detail 1024, small 384. */
  detailFileId?: string
  smallFileId?: string
  previewSmallFileId?: string
  durationSec?: number
  action?: string
  /** Stills (portraits) are kept apart from clip checks. */
  kind?: 'image' | 'video'
}

export interface ItemRow {
  id: string
  kind: MintKind
  creator_id: string
  operator_id: string
  operator_since: number
  edition_size: number | null
  issued: number
  content_hash: string
  embedding: string | null
  manifest: string
  clips: string
  showcase_pet: string | null
  price: number | null
  author_price: number | null
  listed: number
  status: ItemStatus
  version: number
  created_at: number
}

export interface PetRow {
  id: string
  owner_id: string
  character_id: string
  name: string
  via: 'mint' | 'buy' | 'gift' | 'activity'
  paid_by: string | null
  source: string | null
  current_transform: string | null
  status: PetStatus
  created_at: number
}

export interface PotionRow {
  id: string
  transform_id: string
  holder_id: string
  via: 'buy' | 'gift' | 'activity'
  paid_by: string | null
  source: string | null
  status: PotionStatus
  used_on_pet: string | null
  used_at: number | null
  created_at: number
}

export interface OrderRow {
  id: string
  user_id: string
  kind: MintKind
  request: string
  slots: string
  base_pet_id: string | null
  held_credits: number
  bound_held: number
  voucher_held: number
  pay_with: 'credits' | 'voucher'
  attempts: number
  extra_bound: number
  extra_tradable: number
  status: OrderStatus
  summary: string | null
  definition_id: string | null
  deadline_at: number
  created_at: number
}

export interface DraftRow {
  id: string
  order_id: string
  files: string
  embedding: string | null
  check_result: string | null
  similar_to: string | null
  /** The attempt that drew these files; re-audits reuse its verdicts. */
  attempt_id: string | null
  /** Set when the owner waved a blocked portrait through. */
  released_stage: 'portrait' | null
  created_at: number
}

export interface BountyRow {
  id: string
  poster_id: string
  title: string
  credits: number
  status: BountyStatus
  deadline_at: number
  auto_settle_at: number
  best_delivery_id: string | null
  created_at: number
  updated_at: number
  settled_at: number | null
}

export interface BountyDeliveryRow {
  id: string
  bounty_id: string
  taker_id: string
  deliverable_ref: string
  delivered_at: number
  rejected: number
  created_at: number
}

export interface LedgerRow {
  seq: number
  definition_id: string | null
  pet_id: string | null
  potion_id: string | null
  type: LedgerType
  from: string | null
  to: string | null
  credits: number
  platform_fee: number
  prev_hash: string
  hash: string
  signature: string
  created_at: number
}

export interface CreditEntryRow {
  seq: number
  tx_id: string
  account_id: string
  delta: number
  reason: string
  ref: string | null
  created_at: number
}

export interface LedgerInput {
  definitionId?: string | null
  petId?: string | null
  potionId?: string | null
  type: LedgerType
  from?: string | null
  to?: string | null
  credits?: number
  platformFee?: number
}

/** One shared clip per (character, transform); waiters ride the same job. */
export interface ClipReuseRow {
  id: string
  character_id: string
  transform_id: string
  status: 'generating' | 'ready' | 'stale' | 'revoked'
  source: 'drink' | 'showcase'
  potion_id: string | null
  clips: string
  created_at: number
}
