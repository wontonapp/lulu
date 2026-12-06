import { CheckCheck } from '@/components/icons'

import { Button } from '@/components/ui/button'
import { RailShell } from '@/features/agents/rail-shell'

import { NotificationList } from './notification-bell'
import { useMarkNotificationsRead, useNotifications } from './data'

/** The bell's feed as a page, for the phone bar's 通知 entry. */
export function NotificationsPage() {
  const feed = useNotifications()
  const markRead = useMarkNotificationsRead()
  const unread = feed.data?.unread ?? 0
  return (
    <RailShell active="me">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <header className="flex items-center justify-between px-4 pt-6 pb-4">
          <h1 className="text-lg font-medium">通知</h1>
          <Button variant="ghost" size="sm" className="gap-1 text-xs text-muted-foreground" onClick={() => markRead.mutate(undefined)} disabled={unread === 0}>
            <CheckCheck className="size-4" /> 全部已读
          </Button>
        </header>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
          <div className="mx-4 mb-6 overflow-hidden rounded-xl border bg-card">
            <NotificationList />
          </div>
        </div>
      </div>
    </RailShell>
  )
}
