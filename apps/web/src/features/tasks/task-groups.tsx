import { CircleAlert, Archive, ArchiveUp, ChevronDown, MoreHorizontal, Pencil, Pin, PinOff, Trash } from '@/components/icons'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { STATUS_COPY } from '@/components/status'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { describeError } from '@/lib/errors'
import { formatDuration, formatRelative } from '@/lib/format'
import { taskTitle, type Task } from '@/lib/types'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

import { useDeleteTask, useUpdateTask } from './queries'

const ACTIVE = ['queued', 'running', 'waiting_user', 'interrupted']

/** A status this build does not know still lists its task, under 其他, rather than hiding it. */
const GROUPS: { key: string; title: string; match: (status: string) => boolean }[] = [
  { key: 'active', title: '进行中', match: (s) => ACTIVE.includes(s) },
  { key: 'done', title: '已完成', match: (s) => s === 'done' },
  { key: 'failed', title: '失败', match: (s) => s === 'failed' },
  { key: 'cancelled', title: '已停止', match: (s) => s === 'cancelled' },
  { key: 'other', title: '其他', match: (s) => !(s in STATUS_COPY) },
]

function elapsedOf(task: Task, now: number): number | null {
  if (typeof task.durationMs === 'number' && task.status !== 'running') return task.durationMs
  const start = Date.parse(task.createdAt)
  if (Number.isNaN(start)) return null
  const end = task.finishedAt ? Date.parse(task.finishedAt) : now
  return end - start
}

function metaOf(task: Task, now: number): string {
  if (task.status === 'queued') return task.queuePosition ? `排队第 ${task.queuePosition} 位` : '排队中'
  if (task.status === 'waiting_user') return '等你回复'
  if (task.status === 'interrupted') return '被打断，可继续'
  if (task.status === 'cancelled') return '已停止，可继续'
  if (task.status === 'running') return formatDuration(elapsedOf(task, now))
  const took = formatDuration(elapsedOf(task, now))
  const when = formatRelative(task.finishedAt ?? task.updatedAt ?? task.createdAt)
  return [STATUS_COPY[task.status] === '已停止' ? '已停止' : took, when].filter(Boolean).join(' · ')
}

function TaskRow({ task, active, now, onPick, fromMe }: { task: Task; active: boolean; now: number; onPick?: () => void; fromMe?: boolean }) {
  const navigate = useNavigate()
  const update = useUpdateTask()
  const remove = useDeleteTask()
  const [renaming, setRenaming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [name, setName] = useState(task.title ?? '')
  const change = (patch: { pinned?: boolean; archived?: boolean; title?: string }): void => {
    update.mutate({ taskId: task.id, ...patch }, { onError: (error) => toast.error(describeError(error).title) })
  }
  const rename = (): void => {
    const clean = name.trim()
    if (!clean || clean === task.title) {
      setRenaming(false)
      return
    }
    change({ title: clean })
    setRenaming(false)
  }
  const marker = task.unread ? 'unread' : task.status === 'failed' ? 'failed' : task.status === 'running' ? 'running' : null

  return (
    <div className="group relative">
      <Link
        to={`/t/${task.id}`}
        state={fromMe ? { tab: 'me' } : undefined}
        onClick={onPick}
        className={cn(
          'flex items-start gap-2.5 rounded-md py-2 pr-9 pl-2.5 text-sm transition-colors hover:bg-sidebar-accent',
          active && 'bg-sidebar-accent before:absolute before:top-3 before:left-0 before:h-4 before:w-[3px] before:rounded-full before:bg-foreground',
        )}
      >
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate', task.unread && 'font-semibold')}>{taskTitle(task)}</span>
          <span className="block truncate text-[11px] tabular-nums text-muted-foreground">
            {task.archived ? '已归档' : metaOf(task, now)}
          </span>
        </span>
      </Link>
      {marker === 'unread' && (
        <span className="absolute top-[13px] right-1 size-2 rounded-full bg-unread transition-opacity group-hover:opacity-0 group-has-[[data-state=open]]:opacity-0 max-md:right-9" aria-label="未读" />
      )}
      {marker === 'failed' && (
        <CircleAlert className="absolute top-1.5 right-1.5 size-3.5 text-destructive transition-opacity group-hover:opacity-0 max-md:right-9" title="失败" />
      )}
      {marker === 'running' && (
        <Spinner className="absolute top-1.5 right-1.5 size-3.5 text-muted-foreground transition-opacity group-hover:opacity-0 max-md:right-9" aria-label="进行中" />
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="absolute top-1.5 right-1 size-7 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:bg-sidebar-accent data-[state=open]:opacity-100 max-md:opacity-100"
            aria-label={`${taskTitle(task)}的更多操作`}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-40">
          <DropdownMenuItem onSelect={() => change({ pinned: !task.pinned })}>
            {task.pinned ? <PinOff /> : <Pin />}
            {task.pinned ? '取消置顶' : '置顶'}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setName(task.title ?? '')
              setRenaming(true)
            }}
          >
            <Pencil /> 重命名
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => change({ archived: !task.archived })}>
            {task.archived ? <ArchiveUp /> : <Archive />}
            {task.archived ? '取消归档' : '归档'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleting(true)}>
            <Trash /> 删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>重命名</DialogTitle>
            <DialogDescription>只改标题，对话内容不变。</DialogDescription>
          </DialogHeader>
          <Input autoFocus value={name} maxLength={80} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && rename()} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenaming(false)}>取消</Button>
            <Button onClick={rename} disabled={!name.trim()}>保存</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除「{taskTitle(task)}」？</AlertDialogTitle>
            <AlertDialogDescription>对话、附件和交付物一起删掉，不能恢复。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() =>
                remove.mutate(task.id, {
                  onSuccess: () => {
                    toast.success('已删除')
                    if (active) navigate('/')
                  },
                  onError: (error) => toast.error(describeError(error).title),
                })
              }
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

export function TaskGroups({ list, activeId, now, onPick, fromMe }: { list: Task[]; activeId: string | null; now: number; onPick?: () => void; fromMe?: boolean }) {
  const pinned = list.filter((task) => task.pinned && !task.archived)
  const archived = list.filter((task) => task.archived)
  const rest = list.filter((task) => !task.pinned && !task.archived)
  if (pinned.length > 0) {
    return (
      <>
        <Collapsible defaultOpen className="mt-2">
          <CollapsibleTrigger className="group/trigger flex w-full items-center gap-1 px-2.5 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground">
            <ChevronDown className="size-3 transition-transform group-data-[state=closed]/trigger:-rotate-90" />
            置顶
            <span className="ml-auto font-mono">{pinned.length}</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-px">
            {pinned.map((task) => (
              <TaskRow key={task.id} task={task} active={task.id === activeId} now={now} {...(onPick ? { onPick } : {})} {...(fromMe ? { fromMe } : {})} />
            ))}
          </CollapsibleContent>
        </Collapsible>
        <TaskGroups list={rest} activeId={activeId} now={now} {...(onPick ? { onPick } : {})} {...(fromMe ? { fromMe } : {})} />
        <ArchivedGroup list={archived} activeId={activeId} now={now} {...(onPick ? { onPick } : {})} {...(fromMe ? { fromMe } : {})} />
      </>
    )
  }
  return (
    <>
      {GROUPS.map((group) => {
        const rows = rest.filter((task) => group.match(task.status))
        if (rows.length === 0) return null
        return (
          <Collapsible key={group.key} defaultOpen className="mt-2">
            <CollapsibleTrigger className="group/trigger flex w-full items-center gap-1 px-2.5 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground">
              <ChevronDown className="size-3 transition-transform group-data-[state=closed]/trigger:-rotate-90" />
              {group.title}
              <span className="ml-auto font-mono">{rows.length}</span>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-px">
              {rows.map((task) => (
                <TaskRow key={task.id} task={task} active={task.id === activeId} now={now} {...(onPick ? { onPick } : {})} {...(fromMe ? { fromMe } : {})} />
              ))}
            </CollapsibleContent>
          </Collapsible>
        )
      })}
      <ArchivedGroup list={archived} activeId={activeId} now={now} {...(onPick ? { onPick } : {})} {...(fromMe ? { fromMe } : {})} />
    </>
  )
}

/** Archived tasks stay reachable but out of the status groups until restored. */
function ArchivedGroup({ list, activeId, now, onPick, fromMe }: { list: Task[]; activeId: string | null; now: number; onPick?: () => void; fromMe?: boolean }) {
  if (list.length === 0) return null
  return (
    <Collapsible className="mt-3">
      <CollapsibleTrigger className="group/trigger flex w-full items-center gap-1 px-2.5 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase hover:text-foreground">
        <ChevronDown className="size-3 transition-transform group-data-[state=closed]/trigger:-rotate-90" />
        已归档
        <span className="ml-auto font-mono">{list.length}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-px">
        {list.map((task) => (
          <TaskRow key={task.id} task={task} active={task.id === activeId} now={now} {...(onPick ? { onPick } : {})} {...(fromMe ? { fromMe } : {})} />
        ))}
      </CollapsibleContent>
    </Collapsible>
  )
}

