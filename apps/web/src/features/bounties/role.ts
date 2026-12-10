import type { BountySummary, Delivery } from './types'

/**
 * Which side of an intervention the viewer is on. A taker who is not the author of the delivery
 * under intervention is a bystander: the API only lets the delivery's own taker add a line.
 */
export function disputeSide(bounty: BountySummary | undefined, rows: Delivery[], me: string | undefined): 'poster' | 'taker' | null {
  if (!bounty || !me) return null
  if (me === bounty.poster.id) return 'poster'
  const disputed = rows.find((one) => one.id === bounty.dispute?.deliveryId)
  return disputed?.taker.id === me ? 'taker' : null
}
