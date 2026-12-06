import { Pause, Play } from '@/components/icons'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { describeError } from '@/lib/errors'
import { formatRelative } from '@/lib/format'

import { describeCron } from '../scheduled/frequency'
import { useAdminSchedules, useAdminScheduleStatus } from './data'

function ownerLabel(owner: unknown): string {
  if (!owner) return '—'
  if (typeof owner === 'string') return owner
  const o = owner as { displayName?: string; username?: string }
  return o.displayName || o.username || '—'
}

export function SchedulesSection() {
  const schedules = useAdminSchedules()
  const change = useAdminScheduleStatus()

  if (schedules.isPending) return <Skeleton className="h-64" />
  if (schedules.isError) return <ErrorState error={schedules.error} onRetry={() => void schedules.refetch()} />
  if (schedules.data.length === 0) return <p className="py-10 text-center text-sm text-muted-foreground">还没有定时任务。</p>

  const active = schedules.data.filter((schedule) => schedule.status === 'active').length
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">共 {schedules.data.length} 个，启用中 {active} 个</p>
      <div className="overflow-x-auto rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>负责人</TableHead>
              <TableHead>标题</TableHead>
              <TableHead>频率</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>下次</TableHead>
              <TableHead>最近</TableHead>
              <TableHead className="w-24 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {schedules.data.map((schedule) => (
              <TableRow key={schedule.id}>
                <TableCell className="whitespace-nowrap">{ownerLabel(schedule.owner)}</TableCell>
                <TableCell className="max-w-64">
                  <p className="truncate font-medium">{schedule.title}</p>
                  <p className="truncate text-xs text-muted-foreground">{schedule.prompt}</p>
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                  {describeCron(schedule.cron)}
                  <br />
                  {schedule.timezone}
                </TableCell>
                <TableCell>
                  <Badge variant={schedule.status === 'active' ? 'secondary' : 'outline'}>
                    {schedule.status === 'active' ? '启用' : '已暂停'}
                  </Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                  {schedule.nextRunAt ? formatRelative(schedule.nextRunAt) : '—'}
                </TableCell>
                <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                  {schedule.lastRunAt ? formatRelative(schedule.lastRunAt) : '—'}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={change.isPending}
                    onClick={() =>
                      change.mutate(
                        { id: schedule.id, status: schedule.status === 'active' ? 'paused' : 'active' },
                        { onError: (error) => toast.error(describeError(error).hint) },
                      )
                    }
                  >
                    {schedule.status === 'active' ? <Pause /> : <Play />}
                    {schedule.status === 'active' ? '暂停' : '恢复'}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
