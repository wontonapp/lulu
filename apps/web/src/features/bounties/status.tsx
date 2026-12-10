import type { ReactNode } from 'react'

import { Tag } from '@/features/pets/ui'
import { formatTime } from '@/lib/format'

import type { BountyStatus, BountySummary, DeliveryStatus, Payout, Person } from './types'

const BOUNTY: Record<BountyStatus, { text: string; tone: string }> = {
  open: { text: '开放中', tone: 'ok' },
  disputed: { text: '介入中', tone: 'warn' },
  settled: { text: '已结算', tone: 'muted' },
  part_settled: { text: '各一半', tone: 'muted' },
  cancelled: { text: '已取消', tone: 'muted' },
  expired: { text: '已过期', tone: 'muted' },
}

const DELIVERY: Record<DeliveryStatus, { text: string; tone: string }> = {
  submitted: { text: '已交付', tone: 'info' },
  rejected: { text: '不合适', tone: 'muted' },
  best: { text: '最好', tone: 'ok' },
  paid: { text: '已付款', tone: 'ok' },
}

export const ENDED: BountyStatus[] = ['settled', 'part_settled', 'cancelled', 'expired']

export function StatusTag({ status }: { status: BountyStatus }) {
  const one = BOUNTY[status] ?? { text: status, tone: 'muted' }
  return <Tag tone={one.tone}>{one.text}</Tag>
}

export function DeliveryTag({ status }: { status: DeliveryStatus }) {
  const one = DELIVERY[status] ?? { text: status, tone: 'muted' }
  return <Tag tone={one.tone}>{one.text}</Tag>
}

/** The one place that says who got how much, whether the list comes from this call's answer or from the bounty itself. */
export function ResultSection({ payouts, children }: { payouts: Payout[]; children?: ReactNode }) {
  return (
    <section aria-label="结果" className="space-y-2 rounded-xl border bg-card p-3 text-sm">
      {children}
      {payouts.length > 0 && <PayoutList payouts={payouts} />}
    </section>
  )
}

export const personName = (person: Person | null | undefined): string => person?.name ?? '有人'

/** One line of timing; a ruling pauses the automatic settlement, so none is promised then. */
export function timing(bounty: BountySummary): string {
  if (bounty.status === 'disputed') return `截止 ${formatTime(bounty.deadlineAt)} · 自动结算已暂停`
  if (bounty.status !== 'open') return bounty.settledAt ? `结束于 ${formatTime(bounty.settledAt)}` : ''
  const auto = bounty.deliveries > 0 ? ` · ${formatTime(bounty.autoSettleAt)} 自动结算` : ''
  return `截止 ${formatTime(bounty.deadlineAt)}${auto}`
}

const REASON: Record<Payout['reason'], string> = { best: '赏金', participation: '参与奖', refund: '退回发布者' }

/** Who got how much, from the answer to the settle or ruling call. */
export function PayoutList({ payouts }: { payouts: Payout[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {payouts.map((one, index) => (
        <li key={index} className="flex items-center justify-between gap-2">
          <span className="min-w-0">{one.to === 'poster' ? REASON.refund : `${personName(one.to)} · ${REASON[one.reason]}`}</span>
          <span className="shrink-0 font-mono tabular-nums">{one.amount} 点</span>
        </li>
      ))}
    </ul>
  )
}
