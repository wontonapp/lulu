import { FourTiles, MessagesSquare } from '@/components/icons-core'
import { Link, useLocation } from 'react-router'

import { CardIcon, usePinnedCard } from '@/features/me/cards'
import { PRESS } from '@/features/shell/dock'
import { cn } from '@/lib/utils'

import { AgentAvatar } from './avatar'
import { useAgent, useAgentTasks } from './data'

const SLOT = 'grid h-12 place-items-center'
// The lit slot sits on a rounded square, not a pill: it reads as a place, and the icons keep their size.
const TAB = cn('relative grid h-12 w-full max-w-[72px] place-items-center rounded-[20px]', PRESS)
const TAB_ON = 'bg-foreground/[0.07]'
const DIM = 'opacity-45 saturate-50'

/** Phones: messages, the main talk and the cards, plus the one card the user keeps at hand. */
export function MobileTabs({ active, className }: { active: 'chat' | 'me' | 'messages'; className?: string }) {
  const tasks = useAgentTasks().data ?? []
  const agent = useAgent()
  const pinned = usePinnedCard()
  const { pathname } = useLocation()
  const waiting = tasks.some((task) => task.status === 'waiting_user')
  const unread = agent.data?.unreadMessages ?? 0
  const chatAlert = waiting || agent.data?.unread === true
  const pet = agent.data?.pet
  // A pinned page that carries the bar lights its own slot, not the cards'.
  const onPinned = !!pinned && !pinned.external && pathname.replace(/\/+$/, '') === pinned.to
  const on = onPinned ? null : active

  return (
    <nav className={cn('glass mx-auto grid w-fit justify-center rounded-[28px] p-1', pinned ? 'grid-cols-[repeat(4,minmax(0,6rem))]' : 'grid-cols-[repeat(3,minmax(0,6rem))]', className)}>
      <Link to="/messages" aria-current={on === 'messages' ? 'page' : undefined} aria-label={unread > 0 ? `消息，${unread} 条未读` : '消息'} className={SLOT}>
        <span className={cn(TAB, on === 'messages' && TAB_ON)}>
          <MessagesSquare className={cn('size-[30px] transition-opacity', on !== 'messages' && DIM)} />
          {unread > 0 && <span className="absolute top-0.5 right-2.5 min-w-4 rounded-full bg-unread px-1 text-center text-[9px] leading-4 text-unread-foreground">{unread > 99 ? '99+' : unread}</span>}
        </span>
      </Link>
      <Link to="/" aria-current={on === 'chat' ? 'page' : undefined} aria-label={waiting ? '对话，等你回答' : chatAlert ? '对话，有未读' : '对话'} className={SLOT}>
        <span className={cn(TAB, on === 'chat' && TAB_ON)}>
          <AgentAvatar src={pet?.portraitSmall ?? pet?.portrait} fallback={pet?.portraitFallback} transparent={pet?.transparentPortrait} name={agent.data?.name ?? '噜噜'} className={cn('size-9 bg-transparent transition-opacity', on !== 'chat' && 'opacity-65')} />
          {chatAlert && <span aria-hidden className="absolute top-1.5 right-4 size-1.5 rounded-full bg-unread" />}
        </span>
      </Link>
      {pinned &&
        (pinned.external ? (
          <a href={pinned.to} aria-label={pinned.label} className={SLOT}>
            <span className={TAB}><CardIcon card={pinned} className={cn('size-[30px]', DIM)} /></span>
          </a>
        ) : (
          <Link to={pinned.to} aria-current={onPinned ? 'page' : undefined} aria-label={pinned.label} className={SLOT}>
            <span className={cn(TAB, onPinned && TAB_ON)}><CardIcon card={pinned} className={cn('size-[30px] transition-opacity', !onPinned && DIM)} /></span>
          </Link>
        ))}
      <Link to="/me" aria-current={on === 'me' ? 'page' : undefined} aria-label="我的" className={SLOT}>
        <span className={cn(TAB, on === 'me' && TAB_ON)}>
          <FourTiles className={cn('size-[30px] transition-opacity', on !== 'me' && DIM)} />
        </span>
      </Link>
    </nav>
  )
}
