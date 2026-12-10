import { ErrorState } from '@/components/error-state'
import { PageHeader } from '@/components/page-header'
import { Skeleton } from '@/components/ui/skeleton'

import { useAgentRest, useAgentTasks } from './data'
import { RailShell } from './rail-shell'
import { orderTasks, TaskList } from './task-list'

/** Every task the lulu was sent on; the same rows the left rail lists. */
export function TasksPage() {
  const tasks = useAgentTasks()
  // The first answer carries only the newest rows; the rail pulls the rest the same way.
  useAgentRest()
  const rows = orderTasks(tasks.data ?? [])
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="任务" />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-3 pb-6">
          {tasks.isPending ? (
            <Skeleton className="h-24 w-full rounded-xl" />
          ) : tasks.isError ? (
            <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} />
          ) : (
            <div className="divide-y overflow-hidden rounded-xl border bg-card">
              <TaskList tasks={rows} />
              {rows.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">还没有任务。</p>}
            </div>
          )}
        </div>
      </div>
    </RailShell>
  )
}
