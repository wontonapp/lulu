import { notificationPath } from '@cellar/shared'
import { useNavigate } from 'react-router'
import { formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'

import { AgentAvatar } from '@/features/agents/avatar'

import { useMarkNoticesRead, useNotices } from './data'
import { SourceLink } from './source-link'

export function NotificationList({ onNavigate, className }: { onNavigate?: () => void; className?: string }) {
  const { items } = useNotices()
  const markRead = useMarkNoticesRead()
  const navigate = useNavigate()
  return (
    <div className={cn('', className)}>
      {items.length === 0 ? (
        <p className="px-3 py-8 text-center text-xs text-muted-foreground">还没有通知。</p>
      ) : (
        items.map((item) => (
          <div key={item.id} className={cn('border-b last:border-b-0 hover:bg-muted/60', !item.read && 'bg-unread/6')}>
            <button
              type="button"
              className={cn('block w-full px-3 pt-2 text-left', item.source ? 'pb-1' : 'pb-2')}
              onClick={() => {
                markRead.mutate([item.id])
                const path = notificationPath(item.target)
                if (path === null) return
                onNavigate?.()
                navigate(path)
              }}
            >
              <p className="flex items-center gap-2 text-xs font-medium">
                {!item.read && <span className="size-1.5 shrink-0 rounded-full bg-unread" />}
                {item.avatar && <AgentAvatar src={item.avatar} name={item.agentName ?? ''} className="size-5" />}
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
              </p>
              {item.body && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{item.body}</p>}
              <p className="mt-0.5 text-[11px] text-muted-foreground">{formatRelative(item.createdAt)}</p>
            </button>
            {item.source && <SourceLink source={item.source} className="mb-1 ml-1.5" {...(onNavigate ? { onNavigate } : {})} />}
          </div>
        ))
      )}
    </div>
  )
}
