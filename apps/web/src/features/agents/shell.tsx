import { MessagesSquare, UserRound } from '@/components/icons'
import { Link } from 'react-router'

import { cn } from '@/lib/utils'

import { AgentAvatar } from './avatar'
import { useAgent, useAgentTasks } from './data'
import { useContacts, useDms } from '@/features/friends/data'
import { useGroups } from '@/features/groups/data'

/** Phones: messages, the main talk and me; everything else hangs off 我的. */
export function MobileTabs({ active, className }: { active: 'chat' | 'me' | 'messages'; className?: string }) {
  const tasks = useAgentTasks().data ?? []
  const agent = useAgent()
  const contacts = useContacts()
  const dms = useDms()
  const groups = useGroups()
  const running = tasks.filter((task) => ['queued', 'running', 'waiting_user'].includes(task.status)).length
  const waiting = tasks.some((task) => task.status === 'waiting_user')
  const unread =
    (contacts.data?.requests ?? []).length +
    (contacts.data?.contacts ?? []).reduce((sum, row) => sum + row.unread, 0) +
    (dms.data?.dms ?? []).reduce((sum, row) => sum + row.unread, 0) +
    (groups.data?.groups ?? []).reduce((sum, row) => sum + row.unread, 0)
  const pet = agent.data?.pet

  return (
    <nav className={cn('grid shrink-0 grid-cols-3 border-t bg-card pb-[env(safe-area-inset-bottom)]', className)}>
      <Link to="/messages" aria-current={active === 'messages' ? 'page' : undefined} aria-label={unread > 0 ? `消息，${unread} 条未读` : '消息'} className={cn('flex flex-col items-center gap-0.5 pt-1.5 pb-1.5 text-[11px]', active === 'messages' ? 'font-medium text-foreground' : 'text-muted-foreground')}>
        <span className={cn('relative grid h-7 w-12 place-items-center rounded-full', active === 'messages' && 'bg-secondary ring-1 ring-foreground/30')}>
          <MessagesSquare className={cn('size-7', active !== 'messages' && 'opacity-65')} />
          {unread > 0 && <span className="absolute -top-1 right-1 min-w-4 rounded-full bg-unread px-1 text-center text-[9px] leading-4 text-white dark:text-background">{unread > 99 ? '99+' : unread}</span>}
        </span>
        消息
      </Link>
      <Link to="/" aria-current={active === 'chat' ? 'page' : undefined} className={cn('flex flex-col items-center gap-0.5 pt-1.5 pb-1.5 text-[11px]', active === 'chat' ? 'font-medium text-foreground' : 'text-muted-foreground')}>
        <span className={cn('relative grid h-7 w-12 place-items-center rounded-full', active === 'chat' && 'bg-secondary ring-1 ring-foreground/30')}>
          <AgentAvatar src={pet?.portraitSmall ?? pet?.portrait} name={agent.data?.name ?? '噜噜'} className={cn('size-7', active !== 'chat' && 'opacity-60')} />
          {waiting && <span className="absolute -top-0.5 right-2 size-1.5 rounded-full bg-unread" aria-label="在等你" />}
        </span>
        对话
      </Link>
      <Link to="/me" aria-current={active === 'me' ? 'page' : undefined} aria-label={running > 0 ? `我的，${running} 个任务没完成` : '我的'} className={cn('flex flex-col items-center gap-0.5 pt-1.5 pb-1.5 text-[11px]', active === 'me' ? 'font-medium text-foreground' : 'text-muted-foreground')}>
        <span className={cn('relative grid h-7 w-12 place-items-center rounded-full', active === 'me' && 'bg-secondary ring-1 ring-foreground/30')}>
          <UserRound className={cn('size-7', active !== 'me' && 'opacity-65')} />
          {running > 0 && (
            <span data-testid="me-badge" className="absolute -top-1 right-1 min-w-4 rounded-full bg-unread px-1 text-center text-[9px] leading-4 text-white dark:text-background">{running}</span>
          )}
        </span>
        我的
      </Link>
    </nav>
  )
}
