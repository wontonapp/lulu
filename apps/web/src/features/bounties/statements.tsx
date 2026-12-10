import { formatTime } from '@/lib/format'

import { personName } from './status'
import type { Dispute, Outcome } from './types'

const SIDE = { poster: '发布者', taker: '交付人' } as const
const OUTCOME: Record<Outcome, string> = { taker: '付给接单人', poster: '退回发布者', half: '各一半' }

export const outcomeText = (outcome: Outcome): string => OUTCOME[outcome]

/** Both sides, side by side on a wide screen, so neither has to be hunted for. */
export function Statements({ dispute }: { dispute: Dispute }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {dispute.statements.map((one, index) => (
        <blockquote key={index} className="min-w-0 rounded-lg border bg-card p-3 text-sm">
          <p className="mb-1 text-xs text-muted-foreground">{SIDE[one.role]} {personName(one.by)} · {formatTime(one.at)}</p>
          <p className="whitespace-pre-wrap">{one.text}</p>
        </blockquote>
      ))}
    </div>
  )
}

export function Resolution({ dispute }: { dispute: Dispute }) {
  const one = dispute.resolution
  if (!one) return null
  return (
    <div className="space-y-1 text-sm">
      <p className="font-medium">裁定：{outcomeText(one.outcome)}</p>
      {one.note && <p className="whitespace-pre-wrap text-muted-foreground">{one.note}</p>}
    </div>
  )
}
