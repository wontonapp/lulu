/** Wire shapes of docs/api.md (悬赏). */

export type BountyStatus = 'open' | 'disputed' | 'settled' | 'part_settled' | 'cancelled' | 'expired'
export type BountyTab = 'open' | 'posted' | 'taken'

export interface Person {
  id: string
  name: string | null
}

export interface Statement {
  by: Person
  role: 'poster' | 'taker'
  text: string
  at: string
}

export interface Resolution {
  outcome: 'taker' | 'poster' | 'half'
  note: string
  /** Null when the ruling was the automatic split after the waiting time. */
  by: Person | null
  at: string
}

export interface Dispute {
  id: string
  bountyId: string
  deliveryId: string
  openedBy: Person & { role: 'poster' | 'taker' }
  statements: Statement[]
  status: 'open' | 'resolved'
  openedAt: string
  resolvedAt: string | null
  resolution: Resolution | null
}

/** What the list and the take, create and settle answers carry. */
export interface BountySummary {
  id: string
  poster: Person
  title: string
  description: string
  reward: number
  desiredForm: string | null
  status: BountyStatus
  deadlineAt: string
  autoSettleAt: string
  takers: number
  deliveries: number
  my?: { taken: boolean; workedTaskId: string | null; delivered: boolean }
  dispute?: Dispute | null
  createdAt: string
  updatedAt: string
  settledAt: string | null
}

/** One bounty read, the cancel answer and the admin view: who got how much, empty while it is open or in intervention. */
export interface Bounty extends BountySummary {
  payouts: Payout[]
}

export type DeliveryStatus = 'submitted' | 'rejected' | 'best' | 'paid'

export interface DeliveryItem {
  id: string
  name: string
  mime: string
  bytes: number
  kind: 'image' | 'video' | 'page' | 'file' | string
}

/** `items` is only there for the poster, the delivery's taker and an admin who is ruling on it. */
export interface Delivery {
  id: string
  taker: Person
  status: DeliveryStatus
  deliveredAt: string
  itemsCount: number
  note?: string | null
  rejectedReason?: string | null
  best?: boolean
  items?: DeliveryItem[]
}

export interface Payout {
  to: { id: string; name: string | null } | 'poster'
  amount: number
  reason: 'best' | 'participation' | 'refund'
}

export interface Source {
  kind: 'file' | 'page_version'
  ref: string
  name: string
  mime: string
  bytes: number
  createdAt: string
  group: 'task' | 'other_tasks' | 'pets' | 'pages'
  taskId?: string
  taskTitle?: string
}

export interface ItemPreview {
  id: string
  kind: string
  previewUrl: string | null
  expiresAt: string | null
}

export interface AdminRow {
  id: string
  title: string
  description: string
  reward: number
  poster: Person
  openedAt: string
  waitingDays: number
  dispute: { id: string; deliveryId: string; openedBy: Person & { role: string }; statement: string }
}

export type Outcome = Resolution['outcome']
