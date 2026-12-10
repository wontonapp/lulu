import { useNavigate, useParams } from 'react-router'

import { PageHeader } from '@/components/page-header'
import { RailShell } from '@/features/agents/rail-shell'

import { useSchedules } from './data'
import { ScheduleDialog } from './schedule-dialog'
import { describeCron } from './frequency'

export function ScheduleNewPage() {
  const navigate = useNavigate()
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-xl flex-col">
        <PageHeader title="新建定时" />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8">
          <ScheduleDialog open inline onOpenChange={() => navigate('/scheduled')} onCreated={() => navigate('/scheduled')} />
        </div>
      </div>
    </RailShell>
  )
}

export function ScheduleEditPage() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const schedules = useSchedules()
  const schedule = schedules.data?.find((one) => one.id === id)
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-xl flex-col">
        <PageHeader title="定时" />
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-8">
          {schedule ? (
            <ScheduleDialog
              open
              inline
              scheduleId={schedule.id}
              initialPrompt={schedule.prompt}
              initialTitle={schedule.title}
              initialCron={schedule.cron}
              initialTimezone={schedule.timezone}
              initialOnce={schedule.once}
              onOpenChange={() => navigate('/scheduled')}
              onCreated={() => navigate('/scheduled')}
            />
          ) : (
            !schedules.isPending && <p className="text-sm text-muted-foreground">没有这个定时。</p>
          )}
          {schedule && <p className="mt-3 text-xs text-muted-foreground">{schedule.once ? '仅一次' : describeCron(schedule.cron)}</p>}
        </div>
      </div>
    </RailShell>
  )
}
