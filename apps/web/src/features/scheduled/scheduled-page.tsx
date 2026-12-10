import { COMMON_TIMEZONES } from '@cellar/shared'
import { BellRing, CalendarClock, Clock, MoreHorizontal, Pause, Play, Plus, RotateCw, Trash } from '@/components/icons'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ErrorState } from '@/components/error-state'
import { RailShell } from '@/features/agents/rail-shell'
import { enablePush, usePushState } from '@/features/notifications/push'
import { Skeleton } from '@/components/ui/skeleton'
import { PageHeader } from '@/components/page-header'
import { describeError } from '@/lib/errors'
import { formatRelative } from '@/lib/format'
import type { Schedule } from '@/lib/types'

import { useDeleteSchedule, useRunSchedule, useSchedules, useUpdateSchedule } from './data'
import { describeCron } from './frequency'
import { ScheduleDialog } from './schedule-dialog'

/** Seed prompts often start with a speaking instruction; the card says it plainly. */
function naturalPrompt(prompt: string): string {
  return prompt.replace(/^(提醒用户|告诉用户|通知用户)[：:]\s*/, '')
}

function nextLabel(at: number | string, timezone: string): string {
  const instant = typeof at === 'number' ? at : Date.parse(at)
  const parts = (value: number) => {
    const found = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(value)
    return Object.fromEntries(found.map((part) => [part.type, part.value]))
  }
  const when = parts(instant)
  const now = parts(Date.now())
  const time = `${String(Number(when.hour)).padStart(2, '0')}:${when.minute}`
  const day = `${when.year}-${when.month}-${when.day}`
  const today = `${now.year}-${now.month}-${now.day}`
  if (day === today) return `今天 ${time}`
  const tomorrow = parts(Date.now() + 86_400_000)
  if (day === `${tomorrow.year}-${tomorrow.month}-${tomorrow.day}`) {
    return `${Number(when.hour) >= 5 && Number(when.hour) < 12 ? '明早' : '明天'} ${time}`
  }
  return `${Number(when.month)} 月 ${Number(when.day)} 日 ${time}`
}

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
            <Badge variant={paused ? 'secondary' : schedule.once ? 'outline' : 'default'}>{schedule.once ? (paused ? '已结束' : '仅一次') : paused ? '已暂停' : '已开启'}</Badge>
          </div>
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{naturalPrompt(schedule.prompt)}</p>
          {(paused ? schedule.lastRunAt : true) && (
            <p className="mt-1.5 text-xs text-muted-foreground">
              {paused ? `上次：${formatRelative(schedule.lastRunAt!)}` : `${schedule.nextRunAt ? nextLabel(schedule.nextRunAt, schedule.timezone) : '还没排下一次'}${schedule.lastRunAt ? ` · 上次：${formatRelative(schedule.lastRunAt)}` : ''}`}
            </p>
          )}
          <details className="mt-1 text-[11px] text-muted-foreground">
            <summary className="cursor-pointer">{schedule.once ? '仅一次' : describeCron(schedule.cron)}</summary>
            <span className="font-mono">{schedule.cron !== describeCron(schedule.cron) ? `${schedule.cron} · ` : ''}{COMMON_TIMEZONES.find((zone) => zone.zone === schedule.timezone)?.label ?? schedule.timezone}</span>
          </details>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon" className="size-8" aria-label={paused ? '恢复' : '暂停'} onClick={toggle} disabled={update.isPending}>
            {paused ? <Play /> : <Pause />}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="size-8" aria-label="更多"><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                disabled={run.isPending}
                onSelect={() =>
                  run.mutate(schedule.id, {
                    onSuccess: () => toast.success('已开始执行'),
                    onError: (error) => toast.error(describeError(error).title),
                  })
                }
              >
                <RotateCw /> 立即执行一次
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setOpen(true)}><Plus /> 复制一份</DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onSelect={() =>
                  remove.mutate(schedule.id, {
                    onSuccess: () => toast.success('已删除'),
                    onError: (error) => toast.error(describeError(error).title),
                  })
                }
              >
                <Trash /> 删除
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {schedule.runs.length > 0 && (
        <div className="mt-3 border-t pt-2">
          <p className="mb-1 text-[11px] tracking-wide text-muted-foreground uppercase">最近几次</p>
          <ul className="space-y-1">
            {schedule.runs.map((item) => (
              <li key={item.id} className="flex items-center gap-2 text-xs">
                <Clock className="size-3 shrink-0 text-muted-foreground" />
                {item.status === 'error' ? (
                  <span className="truncate text-destructive">{item.error ?? '没启动'}</span>
                ) : item.status === 'skipped' ? (
                  <span className="truncate text-muted-foreground">{item.error ?? '已跳过'}</span>
                ) : item.taskId ? (
                  <Link className="truncate text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground" to={`/t/${item.taskId}`}>
                    查看这一次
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
  const push = usePushState()
  const [pushBusy, setPushBusy] = useState(false)
  const navigate = useNavigate()
  const pushOff = push.data !== undefined && push.data.publicKey !== '' && push.data.any === false
  const askPush = async (): Promise<void> => {
    if (!push.data?.publicKey) return
    setPushBusy(true)
    try {
      await enablePush(push.data.publicKey)
      await push.refetch()
      toast.success('通知开了')
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : describeError(failure).title)
    } finally {
      setPushBusy(false)
    }
  }

  return (
    <RailShell>
    <div className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col">
      <PageHeader title="定时">
        <Button size="sm" onClick={() => navigate('/scheduled/new')}>
          <Plus /> 新建
        </Button>
      </PageHeader>

      <main className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-6 md:px-6">
        {pushOff && (schedules.data?.length ?? 0) > 0 && (
          <div className="flex items-center gap-2 rounded-xl border border-warn/40 bg-warn/10 px-3 py-2 text-sm">
            <BellRing className="size-4 shrink-0 text-warn" />
            <span className="flex-1">通知还没开，到点收不到。</span>
            <Button size="sm" variant="outline" disabled={pushBusy} onClick={() => void askPush()}>开启</Button>
          </div>
        )}
        {schedules.isPending ? (
          <Skeleton className="h-40" />
        ) : schedules.isError ? (
          <ErrorState error={schedules.error} onRetry={() => void schedules.refetch()} />
        ) : schedules.data.length === 0 ? (
          <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
            <CalendarClock className="mx-auto mb-2 size-6" />
            还没有定时。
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
