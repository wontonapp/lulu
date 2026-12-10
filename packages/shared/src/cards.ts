/** One renderer contract for every server-proposed card. */
export type CardKind = 'site_action' | 'onboarding' | 'cobuild' | 'connector' | 'ask'
export type CardStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'done' | 'failed'
export type CardActionStyle = 'primary' | 'secondary' | 'danger'

export interface CardAction {
  key: string
  label: string
  style: CardActionStyle
}

export interface CardView {
  id: string
  kind: CardKind
  status: CardStatus
  title: string
  body: string
  actions: CardAction[]
  expiresAt: number
  createdAt: number
  decidedAt: number | null
  result: unknown
}

/** A frozen HTTP action the user must approve before the server runs it. */
export interface SiteActionCard extends CardView {
  kind: 'site_action'
  action: {
    method: 'POST' | 'PATCH' | 'DELETE'
    /** OpenAPI key, e.g. /api/mint/items/{id}/buy. */
    template: string
    /** Concrete URL after replacing {params}. */
    path: string
    params: Record<string, string>
    body: unknown
    costCredits: number
    fingerprint: string
  }
}

export const CARD_STATUS: readonly CardStatus[] = ['pending', 'approved', 'rejected', 'expired', 'done', 'failed']
