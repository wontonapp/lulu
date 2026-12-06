import { CalendarClock } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { toast } from 'sonner'

import { useCreateSchedule, useUpdateSchedule } from './data'
import { cronFor, describeCron, WEEKDAY_NAMES, type FrequencyKind } from './frequency'

const TIMEZONES = ['Asia/Shanghai', 'Asia/Tokyo', 'Europe/London', 'America/New_York', 'UTC']

export function ScheduleDialog({
  open,
  onOpenChange,
  initialPrompt = '',
  initialTitle = '',
  sourceTaskId,
  onCreated,
  inline,
  scheduleId,
  initialCron,
  initialTimezone,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialPrompt?: string
  initialTitle?: string
  sourceTaskId?: string
  onCreated?: () => void
  inline?: boolean
  scheduleId?: string
  initialCron?: string
  initialTimezone?: string
}) {
  const create = useCreateSchedule()
  const update = useUpdateSchedule()
  const [prompt, setPrompt] = useState(initialPrompt)
  const [title, setTitle] = useState(initialTitle)
  const [kind, setKind] = useState<FrequencyKind>('daily')
  const [time, setTime] = useState('09:00')
  const [weekday, setWeekday] = useState(1)
  const [dayOfMonth, setDayOfMonth] = useState(1)
  const [custom, setCustom] = useState('0 9 * * *')
  const [timezone, setTimezone] = useState('Asia/Shanghai')

  useEffect(() => {
    if (!open) return
    setPrompt(initialPrompt)
    setTitle(initialTitle)
    if (initialCron) setCustom(initialCron)
    if (initialTimezone) setTimezone(initialTimezone)
  }, [open, initialPrompt, initialTitle, initialCron, initialTimezone])

  const cron = cronFor(kind, time, weekday, dayOfMonth, custom)

  const submit = async (): Promise<void> => {
    if (prompt.trim() === '') {
      toast.error('先写提示词')
      return
    }
    try {
      const body = {
        prompt: prompt.trim(),
        ...(title.trim() ? { title: title.trim() } : {}),
        cron,
        timezone,
        ...(sourceTaskId ? { sourceTaskId } : {}),
      }
      if (scheduleId) await update.mutateAsync({ id: scheduleId, ...body })
      else await create.mutateAsync(body)
      toast.success(scheduleId ? '已保存' : '已设为定时', { description: `${describeCron(cron)}（${timezone}）` })
      onOpenChange(false)
      onCreated?.()
    } catch (failure) {
      if (failure instanceof ApiError && failure.message) {
        toast.error(failure.message)
      } else {
        const copy = describeError(failure)
        toast.error(copy.title, { description: copy.hint })
      }
    }
  }

  const body = (
    <>
        {!inline && (
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="size-4" /> {sourceTaskId ? '设为定时任务' : '新建定时任务'}
          </DialogTitle>
        </DialogHeader>
        )}
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="schedule-title">名称（可选）</Label>
            <Input id="schedule-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：每天早上的竞品简报" maxLength={80} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="schedule-prompt">提示词</Label>
            <Textarea id="schedule-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={4} maxLength={16_000} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="schedule-kind">频率</Label>
              <select
                id="schedule-kind"
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                value={kind}
                onChange={(event) => setKind(event.target.value as FrequencyKind)}
              >
                <option value="daily">每天</option>
                <option value="weekdays">工作日</option>
                <option value="weekly">每周</option>
                <option value="monthly">每月</option>
                <option value="custom">自定义 cron</option>
              </select>
            </div>
            {kind !== 'custom' && (
              <div className="space-y-1.5">
                <Label htmlFor="schedule-time">时间</Label>
                <Input id="schedule-time" type="time" value={time} onChange={(event) => setTime(event.target.value)} />
              </div>
            )}
            {kind === 'weekly' && (
              <div className="space-y-1.5">
                <Label htmlFor="schedule-weekday">星期几</Label>
                <select
                  id="schedule-weekday"
                  className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                  value={weekday}
                  onChange={(event) => setWeekday(Number(event.target.value))}
                >
                  {WEEKDAY_NAMES.map((name, index) => (
                    <option key={name} value={index}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {kind === 'monthly' && (
              <div className="space-y-1.5">
                <Label htmlFor="schedule-day">每月几号</Label>
                <Input
                  id="schedule-day"
                  type="number"
                  min={1}
                  max={31}
                  value={dayOfMonth}
                  onChange={(event) => setDayOfMonth(Math.min(31, Math.max(1, Number(event.target.value) || 1)))}
                />
              </div>
            )}
            {kind === 'custom' && (
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="schedule-cron">cron（分 时 日 月 周）</Label>
                <Input id="schedule-cron" value={custom} onChange={(event) => setCustom(event.target.value)} className="font-mono" />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="schedule-tz">时区</Label>
              <select
                id="schedule-tz"
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-input/30"
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
              >
                {TIMEZONES.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={() => void submit()} disabled={create.isPending}>
            {(create.isPending || update.isPending) && <Spinner />} 保存定时任务
          </Button>
        </DialogFooter>
    </>
  )

  if (inline) return <Dialog open><div className="space-y-4">{body}</div></Dialog>

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {body}
      </DialogContent>
    </Dialog>
  )
}
