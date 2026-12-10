import { ErrorState } from '@/components/error-state'
import { PageHeader } from '@/components/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { sideChatName } from '@/features/agents/model'
import { RailShell } from '@/features/agents/rail-shell'
import { useArchivedSides } from '@/features/agents/side-actions'
import { SideLine } from '@/features/agents/side-menu'

/** Side chats put away from the list; each can come back or be deleted. */
export function ArchivedSidesPage() {
  const archived = useArchivedSides()
  const rows = archived.data ?? []
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="已归档" />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-3 pb-6">
          {archived.isPending ? (
            <Skeleton className="h-24" />
          ) : archived.isError ? (
            <ErrorState error={archived.error} onRetry={() => void archived.refetch()} />
          ) : (
            <div className="divide-y overflow-hidden rounded-xl border bg-card">
              {rows.map((chat) => <SideLine key={chat.id} chat={chat} name={chat.title || sideChatName(chat, rows)} archived />)}
              {rows.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">没有归档的临时会话。</p>}
            </div>
          )}
        </div>
      </div>
    </RailShell>
  )
}
