import { COMMON_TIMEZONES } from '@cellar/shared'
import { BellRing, CalendarClock } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError } from '@/lib/api'
import { describeError } from '@/lib/errors'
import { enablePush, usePushState } from '@/features/notifications/push'
import { toast } from 'sonner'

import { useCreateSchedule, useUpdateSchedule } from './data'
import { cronFor, describeCron, WEEKDAY_NAMES, type FrequencyKind } from './frequency'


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
  initialOnce = false,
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
  initialOnce?: boolean
}) {
  const create = useCreateSchedule()
  const update = useUpdateSchedule()
  const [prompt, setPrompt] = useState(initialPrompt)
  const [title, setTitle] = useState(initialTitle)
  const [kind, setKind] = useState<FrequencyKind>('daily')
  const [time, setTime] = useState('09:00')
  const [weekday, setWeekday] = useState(1)
  const [dayOfMonth, setDayOfMonth] = useState(1)
  const [month, setMonth] = useState(1)
  const [once, setOnce] = useState(initialOnce)
  const push = usePushState()
  const [pushBusy, setPushBusy] = useState(false)
  const [custom, setCustom] = useState('0 9 * * *')
  const [timezone, setTimezone] = useState('Asia/Shanghai')

  useEffect(() => {
    if (!open) return
    setPrompt(initialPrompt)
    setTitle(initialTitle)
    if (initialCron) setCustom(initialCron)
    setOnce(initialOnce)
    if (initialTimezone) setTimezone(initialTimezone)

  }, [open, initialPrompt, initialTitle, initialCron, initialTimezone, initialOnce])
  const cron = cronFor(kind, time, weekday, dayOfMonth, month, custom)
  const pushOff = open && push.data !== undefined && push.data.publicKey !== '' && push.data.any === false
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

  const submit = async (): Promise<void> => {
    if (prompt.trim() === '') {
      toast.error('先写要让噜噜做什么')
      return
    }
    try {
      const body = {
        prompt: prompt.trim(),
        ...(title.trim() ? { title: title.trim() } : {}),
        cron,
        timezone,
        ...(sourceTaskId ? { sourceTaskId } : {}),
        once,
      }
      if (scheduleId) await update.mutateAsync({ id: scheduleId, ...body })
      else await create.mutateAsync(body)
      toast.success(scheduleId ? '已保存' : '已设为定时', { description: `${once ? '仅一次' : describeCron(cron)}（${COMMON_TIMEZONES.find((zone) => zone.zone === timezone)?.label ?? timezone}）` })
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
        <DialogHeader className="[--dialog-title-pl:0px]">
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="size-4" /> {sourceTaskId ? '设为定时' : '新建定时'}
          </DialogTitle>
        </DialogHeader>
        )}
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="schedule-title">名称（可选）</Label>
            <Input id="schedule-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="例如：每天早上的竞品简报" maxLength={80} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="schedule-prompt">要做什么</Label>
            <Textarea id="schedule-prompt" value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={4} maxLength={16_000} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="schedule-kind">频率</Label>
              <select
                id="schedule-kind"
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-muted"
                value={kind}
                onChange={(event) => setKind(event.target.value as FrequencyKind)}
              >
                <option value="daily">每天</option>
                <option value="weekdays">工作日</option>
                <option value="weekly">每周</option>
                <option value="monthly">每月</option>
                <option value="yearly">每年</option>
                <option value="custom">自定义周期</option>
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
                  className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-muted"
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
            {(kind === 'monthly' || kind === 'yearly') && (
              <div className="space-y-1.5">
                {kind === 'yearly' && (
                  <select
                    aria-label="月份"
                    className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-muted"
                    value={month}
                    onChange={(event) => setMonth(Number(event.target.value))}
                  >
                    {Array.from({ length: 12 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1} 月</option>)}
                  </select>
                )}
                <Label htmlFor="schedule-day">{kind === 'yearly' ? '几号' : '每月几号'}</Label>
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
                <Label htmlFor="schedule-cron">自定义规则（分 时 日 月 周）</Label>
                <Input id="schedule-cron" value={custom} onChange={(event) => setCustom(event.target.value)} className="font-mono" />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="schedule-tz">时区</Label>
              <select
                id="schedule-tz"
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm dark:bg-muted"
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
              >
                {COMMON_TIMEZONES.map((zone) => (
                  <option key={zone.zone} value={zone.zone}>
                    {zone.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={once} onChange={(event) => setOnce(event.target.checked)} />
            只提醒一次，到点后自己结束
          </label>
        </div>
        {pushOff && (
          <div className="flex items-center gap-2 rounded-lg border border-warn/40 bg-warn/10 px-3 py-2 text-xs">
            <BellRing className="size-4 shrink-0 text-warn" />
            <span className="flex-1">通知还没开，到点收不到。</span>
            <Button size="sm" variant="outline" disabled={pushBusy} onClick={() => void askPush()}>开启</Button>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={() => void submit()} disabled={create.isPending}>
            {(create.isPending || update.isPending) && <Spinner />} 保存定时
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
