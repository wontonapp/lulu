import type { Db } from '../db.js'

const DAY = 86_400_000
const OVERDUE = 3 * DAY
const AUTO_HALF = 14 * DAY
const KEEP = 30 * DAY

/** The next sweep and cleanup instants from the rows that still need one. */
export function nextBountyWake(db: Db): { sweepAt: number | null; cleanupAt: number | null } {
  const open = db.raw.prepare("SELECT MIN(CASE WHEN EXISTS (SELECT 1 FROM bounty_deliveries d WHERE d.bounty_id = bounties.id) THEN auto_settle_at ELSE deadline_at END) AS at FROM bounties WHERE status = 'open'").get() as { at: number | null }
  const notify = db.raw.prepare("SELECT MIN(d.created_at) + ? AS at FROM bounty_disputes d JOIN bounties b ON b.id = d.bounty_id WHERE d.resolved_at IS NULL AND d.overdue_notified_at IS NULL AND b.status = 'disputed'").get(OVERDUE) as { at: number | null }
  const auto = db.raw.prepare("SELECT MIN(d.created_at) + ? AS at FROM bounty_disputes d JOIN bounties b ON b.id = d.bounty_id WHERE d.resolved_at IS NULL AND b.status = 'disputed'").get(AUTO_HALF) as { at: number | null }
  const sweeps = [open.at, notify.at, auto.at].filter((one): one is number => one !== null)
  const cleanup = db.raw.prepare("SELECT MIN(updated_at + ?) AS at FROM bounties b WHERE b.status IN ('settled','part_settled','cancelled','expired') AND EXISTS (SELECT 1 FROM bounty_delivery_items i JOIN bounty_deliveries d ON d.id = i.delivery_id WHERE d.bounty_id = b.id)").get(KEEP) as { at: number | null }
  return { sweepAt: sweeps.length === 0 ? null : Math.min(...sweeps), cleanupAt: cleanup.at }
}
