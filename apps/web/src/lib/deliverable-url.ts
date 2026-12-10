import type { Deliverable } from './types'

export function deliverableUrl(deliverable: Deliverable, token?: string): string {
  const id = deliverable.id ?? deliverable.deliverableId ?? ''
  return `/api/deliverables/id/${encodeURIComponent(id)}/download${token ? `?token=${encodeURIComponent(token)}` : ''}`
}
