import { Search } from '@/components/icons'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'

import { ErrorState } from '@/components/error-state'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { BackLink } from '@/components/back-link'
import { RailShell } from '@/features/agents/rail-shell'
import { useNow } from '@/hooks/use-now'

import { useTaskSearch, useTasks } from './queries'
import { TaskGroups } from './task-groups'

/** Everything the old task rail listed, now a page of its own. */
export function TasksPage() {
  const tasks = useTasks()
  const [query, setQuery] = useState('')
  const searching = query.trim().length > 0
  const search = useTaskSearch(query)
  const rows = useMemo(
    () => (searching ? (search.data ?? []) : (tasks.data ?? [])),
    [searching, search.data, tasks.data],
  )
  const anyRunning = rows.some((task) => task.status === 'running')
  const now = useNow(anyRunning, 1000)

  return (
    <RailShell active="me">
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <BackLink />
        <h1 className="text-sm font-medium">任务</h1>
      </header>
      <div className="shrink-0 px-3 py-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索任务" className="h-8 bg-background pl-8" />
        </div>
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {(tasks.isPending || (searching && search.isPending)) && (
          <div className="space-y-2 p-2">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
        )}
        {tasks.isError && <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} compact className="p-3" />}
        {!searching && tasks.isSuccess && rows.length === 0 && <p className="px-3 py-6 text-sm text-muted-foreground">还没有任务。</p>}
        {searching && search.isSuccess && rows.length === 0 && (
          <p className="px-3 py-6 text-sm text-muted-foreground">没有匹配“{query}”的任务。</p>
        )}
        <TaskGroups list={rows} activeId={null} now={now} fromMe />
      </div>
    </div>
    </RailShell>
  )
}
