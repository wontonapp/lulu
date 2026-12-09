import { PRESS } from '@/features/shell/dock'
import { cn } from '@/lib/utils'

/** What every card on 我的 shares: the rounded face, and nothing selectable on a long hold. */
export const TILE = cn('relative flex flex-col justify-between rounded-[22px] border bg-card p-4 shadow-xs select-none [-webkit-touch-callout:none]', PRESS)
