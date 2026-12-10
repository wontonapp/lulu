import { Link, useLocation } from 'react-router'

import { cn } from '@/lib/utils'

import { GroupMosaic } from './group-avatar'
import { useGroups } from './data'

/** `list` is the contacts page: rows as tall as a friend's, inside the caller's card. */
export function GroupRows({ onPick, className, limit, variant = 'rail' }: { onPick?: () => void; className?: string; limit?: number; variant?: 'rail' | 'list' }) {
  const groups = useGroups()
  const { pathname } = useLocation()
  const invites = (groups.data?.invites ?? []).slice(0, limit)
  const joined = (groups.data?.groups ?? []).slice(0, limit)
  const list = variant === 'list'
  const row = list ? 'flex items-center gap-2.5 py-2 text-sm' : 'relative flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent'
  const avatar = list ? 'size-9' : 'size-7'
  return (
    <div className={className}>
      {invites.length === 0 && joined.length === 0 && <p className={cn('text-xs text-muted-foreground', list ? 'py-3 text-center' : 'px-2 py-1')}>还没有群聊。</p>}
      {invites.map((invite) => (
        <Link key={invite.id} to={`/group/${invite.id}`} onClick={onPick} className={row}>
          <GroupMosaic images={invite.images} name={invite.name} className={avatar} />
          <span className="min-w-0 flex-1 truncate">
            {invite.name}
            <span className="ml-1 text-[11px] text-muted-foreground">{invite.inviter} 拉你进群</span>
          </span>
          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">待加入</span>
        </Link>
      ))}
      {joined.map((group) => (
        <Link key={group.id} to={`/group/${group.id}`} onClick={onPick} className={cn(row, !list && pathname === `/group/${group.id}` && 'bg-sidebar-accent font-medium before:absolute before:top-1/2 before:left-0 before:h-4 before:w-[3px] before:-translate-y-1/2 before:rounded-full before:bg-foreground')}>
          <GroupMosaic images={group.images} name={group.name} className={avatar} />
          <span className={cn('min-w-0 flex-1 truncate', list && 'font-medium')}>{group.name}</span>
          {group.typing.length > 0 && <span className="shrink-0 text-[10px] text-seal">输入中</span>}
          {group.unread > 0 && <span className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-unread px-1 text-[10px] text-unread-foreground">{group.unread}</span>}
        </Link>
      ))}
    </div>
  )
}
