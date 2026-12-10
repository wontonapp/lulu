import { CheckCheck } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { RailShell } from '@/features/agents/rail-shell'

import { NotificationList } from './notification-list'
import { useMarkNoticesRead, useNotices } from './data'

/** Notices that belong to no conversation. */
export function NotificationsPage() {
  const { unread } = useNotices()
  const markRead = useMarkNoticesRead()
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="通知">
          <Button variant="ghost" size="sm" className="gap-1 text-xs text-muted-foreground" onClick={() => markRead.mutate(undefined)} disabled={unread === 0}>
            <CheckCheck className="size-4" /> 全部已读
          </Button>
        </PageHeader>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto pt-4">
          <div className="mx-4 mb-6 overflow-hidden rounded-xl border bg-card">
            <NotificationList />
          </div>
        </div>
      </div>
    </RailShell>
  )
}
