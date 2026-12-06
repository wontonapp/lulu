import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { ErrorState } from '@/components/error-state'
import { StatusLabel } from '@/components/status'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatDuration, formatRelative } from '@/lib/format'
import { taskTitle } from '@/lib/types'

import { useAdminTasks } from './data'
import { OverviewSection } from './overview'
import { AnalyticsSection } from './analytics/analytics-page'
import { SandboxesSection } from './sandboxes'
import { AdminShell } from './shell'
import { UsersSection } from './users'
import { QueueSection } from '@/features/pets/queue-page'
import { SchedulesSection } from './schedules'
function ownerLabel(owner: unknown): string {
  if (!owner) return '—'
  if (typeof owner === 'string') return owner
  const o = owner as { displayName?: string; username?: string }
  return o.displayName || o.username || '—'
}

function TasksSection() {
  const tasks = useAdminTasks()
  if (tasks.isPending) return <Skeleton className="h-64" />
  if (tasks.isError) return <ErrorState error={tasks.error} onRetry={() => void tasks.refetch()} />
  if (tasks.data.length === 0) return <p className="py-10 text-center text-sm text-muted-foreground">还没有任务。</p>
  // The admin list may come without durations; drop the column rather than show blanks.
  const timed = tasks.data.some((task) => typeof task.durationMs === 'number')
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>任务</TableHead>
            <TableHead>用户</TableHead>
            <TableHead>状态</TableHead>
            {timed && <TableHead className="text-right">耗时</TableHead>}
            <TableHead className="hidden text-right md:table-cell">创建</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {tasks.data.map((task) => (
            <TableRow key={task.id}>
              <TableCell className="max-w-80 truncate text-sm">{taskTitle(task)}</TableCell>
              <TableCell className="text-xs">{ownerLabel(task.owner)}</TableCell>
              <TableCell>
                <StatusLabel status={task.status} />
                {task.status === 'queued' && task.queuePosition ? <span className="ml-1 font-mono text-[11px]">#{task.queuePosition}</span> : null}
              </TableCell>
              {timed && <TableCell className="text-right font-mono text-xs">{formatDuration(task.durationMs) || '—'}</TableCell>}
              <TableCell className="hidden text-right text-xs text-muted-foreground md:table-cell">{formatRelative(task.createdAt)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

export function AdminPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const [params] = useSearchParams()
  const analytics = location.pathname.startsWith('/admin/analytics')
  const section = analytics ? 'analytics' : params.get('tab') ?? 'overview'
  return (
    <AdminShell
      section={section}
      onSection={(value) => {
        if (value === 'pets') navigate('/admin/pets')
        else if (value === 'analytics') navigate('/admin/analytics')
        else navigate(`/admin?tab=${value}`)
      }}
    >
      {section === 'overview' && <OverviewSection />}
      {section === 'analytics' && <AnalyticsSection />}
      {section === 'sandboxes' && <SandboxesSection />}
      {section === 'users' && <UsersSection />}
      {section === 'tasks' && <TasksSection />}
      {section === 'queue' && <QueueSection />}
      {section === 'schedules' && <SchedulesSection />}
    </AdminShell>
  )
}
