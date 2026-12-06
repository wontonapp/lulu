import { CalendarClock, Clock, Pause, Play, Plus, RotateCw, Trash } from '@/components/icons'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ErrorState } from '@/components/error-state'
import { RailShell } from '@/features/agents/rail-shell'
import { Skeleton } from '@/components/ui/skeleton'
import { BackLink } from '@/components/back-link'
import { describeError } from '@/lib/errors'
import { formatRelative, formatTime } from '@/lib/format'
import type { Schedule } from '@/lib/types'

import { useDeleteSchedule, useRunSchedule, useSchedules, useUpdateSchedule } from './data'
import { describeCron } from './frequency'
import { ScheduleDialog } from './schedule-dialog'

function ScheduleCard({ schedule }: { schedule: Schedule }) {
  const update = useUpdateSchedule()
  const run = useRunSchedule()
  const remove = useDeleteSchedule()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const paused = schedule.status === 'paused'

  const toggle = (): void => {
    update.mutate(
      { id: schedule.id, status: paused ? 'active' : 'paused' },
      {
        onSuccess: () => toast.success(paused ? '已恢复' : '已暂停'),
        onError: (error) => toast.error(describeError(error).title),
      },
    )
  }

  return (
    <article className="rounded-xl border bg-card p-4">
      <div className="flex items-start gap-3">
        <CalendarClock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-sm font-medium"><Link to={`/scheduled/${schedule.id}`} className="hover:underline">{schedule.title}</Link></h2>
            <Badge variant={paused ? 'secondary' : 'default'}>{paused ? '已暂停' : '运行中'}</Badge>
            <span className="text-xs text-muted-foreground">{describeCron(schedule.cron)} · {schedule.timezone}</span>
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{schedule.prompt}</p>
          <p className="mt-1.5 text-xs text-muted-foreground">
            {paused || !schedule.nextRunAt ? '下次：暂停中' : `下次：${formatTime(schedule.nextRunAt)}`}
            {schedule.lastRunAt ? ` · 上次：${formatRelative(schedule.lastRunAt)}` : ''}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon" className="size-8" aria-label={paused ? '恢复' : '暂停'} onClick={toggle} disabled={update.isPending}>
            {paused ? <Play /> : <Pause />}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="立即跑一次"
            disabled={run.isPending}
            onClick={() =>
              run.mutate(schedule.id, {
                onSuccess: () => toast.success('已开始跑一次'),
                onError: (error) => toast.error(describeError(error).title),
              })
            }
          >
            <RotateCw />
          </Button>
          <Button variant="ghost" size="icon" className="size-8" aria-label="改用这段提示词新建" onClick={() => setOpen(true)}>
            <Plus />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8 text-destructive"
            aria-label="删除"
            onClick={() =>
              remove.mutate(schedule.id, {
                onSuccess: () => toast.success('已删除'),
                onError: (error) => toast.error(describeError(error).title),
              })
            }
          >
            <Trash />
          </Button>
        </div>
      </div>

      {schedule.runs.length > 0 && (
        <div className="mt-3 border-t pt-2">
          <p className="mb-1 text-[11px] tracking-wide text-muted-foreground uppercase">最近几次</p>
          <ul className="space-y-1">
            {schedule.runs.map((item) => (
              <li key={item.id} className="flex items-center gap-2 text-xs">
                <Clock className="size-3 text-muted-foreground" />
                {item.status === 'error' ? (
                  <span className="truncate text-destructive">{item.error ?? '没启动'}</span>
                ) : item.status === 'skipped' ? (
                  <span className="truncate text-muted-foreground">{item.error ?? '已跳过'}</span>
                ) : item.taskId ? (
                  <Link className="truncate text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground" to={`/t/${item.taskId}`}>
                    查看这一次的任务
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}

      <ScheduleDialog open={open} onOpenChange={setOpen} initialPrompt={schedule.prompt} initialTitle={`${schedule.title}（副本）`} onCreated={() => navigate('/scheduled')} />
    </article>
  )
}

export function ScheduledPage() {
  const schedules = useSchedules()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)

  return (
    <RailShell active="me">
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-10 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-3xl items-center gap-2 px-3">
          <BackLink />
          <h1 className="text-sm font-medium">定时任务</h1>
          <span className="flex-1" />
          <Button size="sm" onClick={() => navigate('/scheduled/new')}>
            <Plus /> 新建
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 px-4 py-6 md:px-6">
        {schedules.isPending ? (
          <Skeleton className="h-40" />
        ) : schedules.isError ? (
          <ErrorState error={schedules.error} onRetry={() => void schedules.refetch()} />
        ) : schedules.data.length === 0 ? (
          <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
            <CalendarClock className="mx-auto mb-2 size-6" />
            还没有定时任务。
          </div>
        ) : (
          <div className="space-y-3">
            {schedules.data.map((schedule) => (
              <ScheduleCard key={schedule.id} schedule={schedule} />
            ))}
          </div>
        )}
      </main>

    </div>
    </RailShell>
  )
}
