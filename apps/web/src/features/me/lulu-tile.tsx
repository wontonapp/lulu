import { Link } from 'react-router'

import { Pin } from '@/components/icons'
import { AgentAvatar } from '@/features/agents/avatar'
import { useLuluStatus } from '@/features/lulu/status'
import { useHold } from '@/hooks/use-hold'
import { cn } from '@/lib/utils'

import type { Card } from './cards'
import { TILE } from './tile'

/** The first card on 我的: the lulu's picture, its name and what it is doing; it opens the lulu page and is held into the tab bar like any card. */
export function LuluTile({ card, pinned, onHold }: { card: Card; pinned: boolean; onHold?: () => void }) {
  const lulu = useLuluStatus()
  const press = useHold(onHold)
  return (
    <Link to={card.to} draggable={false} data-kubai-trigger data-pinned={pinned || undefined} className={cn(TILE, 'h-24 flex-row items-center justify-start gap-3')} {...press}>
      <AgentAvatar src={lulu.pet?.portraitSmall ?? lulu.pet?.portrait} fallback={lulu.pet?.portraitFallback} transparent={lulu.pet?.transparentPortrait} name={lulu.name} className="size-14" busy={lulu.busy} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.95rem] font-medium">{lulu.name}</span>
        {lulu.word !== '' && <span className={cn('block truncate text-xs', lulu.busy ? 'text-seal' : 'text-muted-foreground')}>{lulu.word}</span>}
      </span>
      {pinned && <Pin aria-label="在底栏" className="size-4 shrink-0" />}
    </Link>
  )
}
