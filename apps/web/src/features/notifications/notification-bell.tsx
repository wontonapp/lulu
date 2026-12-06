import { Bell, CheckCheck } from '@/components/icons'
import { useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

import { AgentAvatar } from '@/features/agents/avatar'

import { useMarkNotificationsRead, useNotifications } from './data'

export function NotificationList({ onNavigate, className }: { onNavigate?: () => void; className?: string }) {
  const feed = useNotifications()
  const markRead = useMarkNotificationsRead()
  const navigate = useNavigate()
  const items = feed.data?.notifications ?? []
  return (
    <div className={cn('', className)}>
      {items.length === 0 ? (
        <p className="px-3 py-8 text-center text-xs text-muted-foreground">还没有通知。任务跑完或在等你回答时会出现在这里。</p>
      ) : (
        items.map((item) => (
          <button
            key={item.id}
            type="button"
            className={cn('block w-full border-b px-3 py-2 text-left last:border-b-0 hover:bg-muted/60', !item.read && 'bg-unread/6')}
            onClick={() => {
              markRead.mutate([item.id])
              onNavigate?.()
              if (item.dmId && item.taskId) return navigate(`/dm/${item.taskId}`)
              if (item.groupId) return navigate(`/group/${item.groupId}`)
              if (item.taskId) navigate(`/t/${item.taskId}`)
              else if (item.scheduleId) navigate('/scheduled')
              else navigate('/')
            }}
          >
            <p className="flex items-center gap-2 text-xs font-medium">
              {!item.read && <span className="size-1.5 shrink-0 rounded-full bg-unread" />}
              {item.avatar && <AgentAvatar src={item.avatar} name={item.agentName ?? ''} className="size-5" />}
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
            </p>
            <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{item.body}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground/70">{formatRelative(item.createdAt)}</p>
          </button>
        ))
      )}
    </div>
  )
}

export function NotificationBell() {
  const feed = useNotifications()
  const markRead = useMarkNotificationsRead()
  const unread = feed.data?.unread ?? 0

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="relative size-8" aria-label={`通知${unread > 0 ? `（${unread} 条未读）` : ''}`}>
          <Bell />
          {unread > 0 && (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-unread px-1 text-[10px] font-medium text-white">
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="w-[min(20rem,calc(100vw-1.5rem))] p-0">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <span className="text-sm font-medium">通知</span>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 gap-1 text-xs text-muted-foreground"
            onClick={() => markRead.mutate(undefined)}
            disabled={unread === 0}
          >
            <CheckCheck className="size-3.5" /> 全部已读
          </Button>
        </div>
        <NotificationList className="max-h-80 overflow-y-auto" />
      </PopoverContent>
    </Popover>
  )
}
