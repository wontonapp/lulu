export type Kind = 'character' | 'transform'
export type Via = 'default' | 'mint' | 'buy' | 'gift' | 'activity'

export interface AlphaSources {
  webm: string
  hevc?: string
}

export interface TransparentStill {
  png: string
  webp: string
}

export interface AlphaStill {
  /** Original still, for browsers that fail on the transparent WebP. */
  portraitFallback?: string | null
  portraitAlpha?: TransparentStill
  transparentPortrait?: boolean
}

export interface MediaClip {
  name: string
  url: string
  alpha?: AlphaSources
  /** 384px thumb when the API derived one. */
  thumb?: string
  poster: string
  portrait?: string | null
  sha256?: string
  bytes?: number
  kind?: 'image' | 'video'
  label?: string
  action?: string
  pending?: boolean
  failed?: boolean
  /** Why a background state failed; shown in folded details. */
  error?: string
}

export interface MintAction {
  name: string
  durationSec: number
}

export interface Manifest {
  name: string
  description: string
  attributes: Record<string, string>
  actions: MintAction[]
  aiGenerated: boolean
}

export interface Item {
  id: string
  kind: Kind
  creatorId: string
  creatorName?: string
  operatorId: string
  operatorName?: string
  operatorSince: string
  editionSize: number | null
  issued: number
  authorPrice: number
  remaining: number | null
  contentHash: string
  manifest: Manifest
  portrait: string | null
  portraitFallback?: string | null
  portraitAlpha?: TransparentStill
  transparentPortrait?: boolean
  /** 384px portrait for lists. */
  portraitSmall?: string
  turnaround?: string | null
  turnaroundSmall?: string
  clips: MediaClip[]
  price: number | null
  platformFee: number
  listed: boolean
  status: 'active' | 'frozen' | 'retired'
  createdAt: string
}

export interface Pet {
  id: string
  ownerId: string
  characterId: string
  name: string
  via: Via
  source: string | null
  status: 'active' | 'revoked'
  createdAt: string
  character: { id: string; name: string } | null
  portrait: string | null
  portraitFallback?: string | null
  portraitAlpha?: TransparentStill
  transparentPortrait?: boolean
  portraitSmall?: string
  clips: MediaClip[]
  unlocked: { id: string; transformId: string; name: string; portrait?: string | null; portraitSmall?: string; clips: MediaClip[] }[]
}

export interface Potion {
  id: string
  transformId: string
  holderId: string
  via: Via
  source: string | null
  status: 'unused' | 'generating' | 'used' | 'revoked'
  usedOnPet: string | null
  usedAt: string | null
  createdAt: string
  generation: Generation | null
  transform?: { id: string; name: string; portrait: string; portraitSmall?: string; clips: MediaClip[] }
}

export interface Credits {
  tradable: number
  bound: number
  total: number
}

export interface CreditEntry {
  seq: number
  txId: string
  amount: number
  account: 'tradable' | 'bound' | 'mixed'
  boundAmount: number
  tradableAmount: number
  reason: string
  business: string
  status: 'settled' | 'refunded' | 'processing'
  ref: string | null
  createdAt: string
}

export interface StarterRole extends AlphaStill {
  id: string
  name: string
  animal: string
  portrait: string
  clips: MediaClip[]
}

export interface StarterView {
  available: boolean
  picked: string | null
  roles: StarterRole[]
}

export interface Reward {
  type: 'credits' | 'potion' | 'pet'
  amount?: number
  tradable?: boolean
  transformId?: string
  characterId?: string
  preview?: { portrait: string | null; clip?: MediaClip } | null
}

export interface Activity {
  id: string
  kind: 'checkin' | 'daily_task' | 'campaign' | 'invite'
  title: string
  startsAt: string
  endsAt: string | null
  period: 'daily' | 'once'
  condition: string | null
  rewards: Reward[]
  autoGrant: boolean
  claimed: boolean
  eligible: boolean
}

export interface AdminActivity extends Activity {
  status: 'active' | 'ended'
  createdBy: string
  claims: number
  /** Registered users who have not claimed yet; same filter as the grant. */
  grantTargets: number
}

export interface TaxRate {
  kind: Kind
  slot: number
  amount: number
  updatedAt: string
  updatedBy: string
}

export interface TaxChange {
  seq: number
  kind: Kind
  slot: number
  oldAmount: number
  newAmount: number
  actorId: string
  effectiveAt: string
}

export interface BountyDelivery {
  id: string
  takerId: string
  takerName: string | null
  deliverableRef: string
  deliveredAt: string
  rejected: boolean
  best: boolean
}

export interface Bounty {
  id: string
  posterId: string
  posterName: string | null
  title: string
  credits: number
  status: 'open' | 'settled' | 'cancelled'
  takers: number
  deliveries: BountyDelivery[]
  bestDeliveryId: string | null
  mineTaken: boolean
  mineDelivered: boolean
  deadlineAt: string
  autoSettleAt: string
  createdAt: string
  updatedAt: string
  settledAt: string | null
}

export interface LedgerEvent {
  seq: number
  definition_id: string | null
  pet_id: string | null
  potion_id: string | null
  type: string
  from: string | null
  to: string | null
  credits: number
  platform_fee: number
  prev_hash: string
  hash: string
  signature: string
  created_at: string | number
}

export interface LedgerExport {
  publicKey: string
  complete: boolean
  events: LedgerEvent[]
}

export interface JobView {
  action: string
  state: string
  progress: number
  etaSeconds: number | null
  ahead: number
  error: string | null
  /** Background quality re-rolls of this segment; gate and audit share it. */
  redrawTries: number
}

export interface Generation {
  state: 'running' | 'assembling' | 'done' | 'failed'
  error: string | null
  category: string | null
  startedAt: string
  finishedAt: string | null
  jobs?: JobView[]
}

export interface Draft {
  id: string
  /** The owner already waved a blocked portrait through. */
  releasedStage?: 'portrait' | null
  files: MediaClip[]
  check: {
    ok: boolean
    issues: string[]
    warnings?: string[]
    reports?: { code: string; level: 'block' | 'warn'; text: string; raw: string; cell?: number; angle?: string }[]
    vision?: boolean
    upstream?: string
    release?: 'portrait'
    votes?: { segment: number; votes: { ok: boolean; issues: string[] }[] }[]
  } | null
  similarTo: string[]
  similar: { id: string; name: string; portrait: string | null; portraitFallback?: string | null; transparentPortrait?: boolean }[]
  createdAt: string
}

export interface Order {
  id: string
  kind: Kind
  request: { name?: string; description?: string; actions?: MintAction[]; signature?: { name: string; durationSec: number; motion: string }; signatureNote?: string; photo?: string }
  /** Owner's own photo for this design; only the order page shows it. */
  photoUrl?: string | null
  basePetId: string | null
  heldCredits: number
  boundHeld: number
  attempts: number
  status: 'drafting' | 'review' | 'minted' | 'abandoned'
  viewer: 'owner' | 'admin'
  /** Median seconds of the last 20 finished attempts of this kind; null without data. */
  estimateSeconds: number | null
  summary: string | null
  definitionId: string | null
  deadlineAt: string
  createdAt: string
  jobs: JobView[]
  generation: Generation | null
  drafts: Draft[]
  releases?: { ordinal: number | null; stage: 'portrait' | 'video'; issues?: string[]; reports?: unknown[]; createdAt: string }[]
}

export interface AdminOrder {
  id: string
  userId: string
  username: string | null
  kind: Kind
  request: { name?: string; description?: string; actions?: MintAction[]; signature?: { name: string; durationSec: number; motion: string }; signatureNote?: string }
  summary: string | null
  status: Order['status']
  attempts: number
  definitionId: string | null
  deadlineAt: string
  createdAt: string
  error: string | null
}

export interface AdminOrderStep {
  seq: number
  step: string
  input: unknown
  output: unknown
  at: string
}

export interface AdminOrderJob {
  action: string
  state: string
  backend: string | null
  errorCategory: string | null
  error: string | null
  durationMs: number | null
  at: string
}

export interface QueueBackend {
  id: string
  label: string
  kind: 'image' | 'video'
  online: boolean
  /** Why it is offline; absent while online. */
  reason?: string
  lastOnlineAt: string | null
  running: number
  queued: number
}

export interface QueueJob {
  id: string
  position: number
  kind: 'image' | 'video'
  orderKind: Kind | null
  state: string
  progress: number
  etaSeconds: number | null
  backend: string | null
  startedAt: string | null
  mine: boolean
  user: string
  action?: string
  motion?: string
  durationSec?: number
  petId?: string
  orderId?: string | null
  /** First line of the brief, cut server-side. */
  orderSummary?: string | null
}

export interface QueueView {
  backends: QueueBackend[]
  jobs: QueueJob[]
}
