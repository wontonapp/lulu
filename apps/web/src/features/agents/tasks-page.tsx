import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Check, ChevronRight, Plus, Search } from '@/components/icons'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { api } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { cn } from '@/lib/utils'

import { overviewKey, useAgentChats, useAgentRest, useAgentTasks } from './data'
import { useNewTask } from './open-side'
import { RailShell } from './rail-shell'
import { useArchivedSides } from './side-actions'
import { mergeTasks, TaskList, type TaskItem } from './task-list'

/** Every task: the ones the owner opened and the ones the lulu sent out, as the left rail lists them. */
export function TasksPage() {
  const chats = useAgentChats()
  const tasks = useAgentTasks()
  // The first answer carries only the newest rows; the rail pulls the rest the same way.
  useAgentRest()
  const fresh = useNewTask()
  const client = useQueryClient()
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const archivedId = useId()
  const archived = useArchivedSides(showArchived)
  const items = mergeTasks(chats.data ?? [], tasks.data ?? [])
  const needle = query.trim().toLowerCase()
  const shown = needle ? items.filter((item) => item.name.toLowerCase().includes(needle)) : items
  const rename = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => api(`/api/tasks/${id}`, { method: 'PATCH', body: { title } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: overviewKey }),
    onError: (failure) => {
      const copy = describeError(failure)
      toast.error(copy.title, { description: copy.hint })
    },
  })
  const save = (): void => {
    if (editing && draft.trim()) rename.mutate({ id: editing, title: draft.trim() })
    setEditing(null)
  }
  const startRename = (item: TaskItem): void => {
    setEditing(item.id)
    setDraft(item.title)
  }
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title="任务">
          <Button variant="outline" size="sm" data-track="side.new" disabled={fresh.pending} onClick={fresh.start}>
            <Plus /> 新建任务
          </Button>
        </PageHeader>
        <div className="px-4 pt-3 pb-1">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜任务" className="pl-8" />
          </div>
        </div>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 py-2 pb-6">
          {tasks.isPending ? (
            <Skeleton className="h-24 w-full rounded-xl" />
          ) : tasks.isError ? (
            <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} />
          ) : (
            <div className="divide-y overflow-hidden rounded-xl border bg-card">
              <TaskList
                items={shown}
                menus
                onRename={startRename}
                {...(editing
                  ? {
                      editing: {
                        id: editing,
                        editor: (
                          <div className="flex min-h-12 items-center gap-2 px-3 text-sm">
                            <Input autoFocus value={draft} maxLength={80} className="h-8" onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') save() }} />
                            <Button size="icon" variant="ghost" className="size-8" aria-label="保存名字" onClick={save}><Check className="size-4" /></Button>
                          </div>
                        ),
                      },
                    }
                  : {})}
              />
              {items.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">还没有任务。</p>}
              {items.length > 0 && shown.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">没有匹配的任务。</p>}
            </div>
          )}
          <button
            type="button"
            aria-expanded={showArchived}
            aria-controls={archivedId}
            onClick={() => setShowArchived((open) => !open)}
            className="mt-3 flex min-h-12 w-full items-center gap-2 rounded-xl border bg-card px-3 text-left text-sm hover:bg-accent"
          >
            <span className="min-w-0 flex-1">已归档</span>
            <ChevronRight className={cn('size-4 text-muted-foreground transition-transform', showArchived && 'rotate-90')} />
          </button>
          <div id={archivedId} hidden={!showArchived} className="mt-2">
            {showArchived &&
              (archived.isPending ? (
                <Skeleton className="h-24 rounded-xl" />
              ) : archived.isError ? (
                <ErrorState error={archived.error} onRetry={() => void archived.refetch()} />
              ) : (
                <div className="divide-y overflow-hidden rounded-xl border bg-card">
                  <TaskList items={mergeTasks(archived.data ?? [], [])} menus archived />
                  {(archived.data ?? []).length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">没有归档的任务。</p>}
                </div>
              ))}
          </div>
        </div>
      </div>
    </RailShell>
  )
}
