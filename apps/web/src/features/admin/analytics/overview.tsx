import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from 'recharts'

import { ErrorState } from '@/components/error-state'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { analyticsEventLabel } from '@cellar/shared'

import { formatDuration, formatRelative } from '@/lib/format'

import { useAnalyticsOverview } from './data'

const chart = { users: { label: '新注册', color: 'var(--chart-1)' } } satisfies ChartConfig

function Kpi({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-mono text-2xl font-medium tabular-nums">{value}</div>
    </div>
  )
}

function Spark({ data }: { data: { day: string; users: number }[] }) {
  if (data.length === 0) return <p className="py-8 text-center text-sm text-muted-foreground">这段时间没有新注册。</p>
  return (
    <ChartContainer config={chart} className="h-40 w-full">
      <AreaChart data={data} margin={{ left: 0, right: 4, top: 4 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="day" tickLine={false} axisLine={false} tickMargin={6} tickFormatter={(day: string) => day.slice(5)} />
        <YAxis width={28} allowDecimals={false} tickLine={false} axisLine={false} />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Area dataKey="users" type="monotone" fill="var(--color-users)" fillOpacity={0.15} stroke="var(--color-users)" />
      </AreaChart>
    </ChartContainer>
  )
}

export function AnalyticsOverview() {
  const overview = useAnalyticsOverview(30)
  if (overview.isPending) return <Skeleton className="h-72" />
  if (overview.isError) return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
  const data = overview.data
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Kpi label="日活" value={data.active.day} />
        <Kpi label="周活" value={data.active.week} />
        <Kpi label="月活" value={data.active.month} />
      </div>

      <section className="rounded-lg border bg-card p-3">
        <h2 className="mb-2 text-sm font-medium">新注册 · 30 天</h2>
        <Spark data={data.signups} />
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-medium">留存</h2>
        <div className="overflow-x-auto rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>注册周</TableHead>
                <TableHead className="text-right">人数</TableHead>
                {Array.from({ length: 8 }, (_, week) => <TableHead key={week} className="text-right">{week} 周</TableHead>)}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.retention.map((row) => (
                <TableRow key={row.cohort}>
                  <TableCell className="font-mono text-xs">{row.cohort}</TableCell>
                  <TableCell className="text-right font-mono text-xs">{row.size}</TableCell>
                  {row.weeks.map((count, week) => (
                    <TableCell key={week} className="text-right font-mono text-xs">
                      {row.size === 0 ? '—' : `${count} · ${Math.round((count / row.size) * 100)}%`}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-2">
          <h2 className="text-sm font-medium">噜噜主动 · 30 天</h2>
          <div className="grid grid-cols-3 gap-2 rounded-lg border bg-card p-3">
            <Kpi label="主动次数" value={data.lulu.sent} />
            <Kpi label="有人回" value={data.lulu.replied} />
            <div className="rounded-lg border bg-card p-3">
              <div className="text-xs text-muted-foreground">中位回复</div>
              <div className="font-mono text-2xl font-medium">{data.lulu.medianReplyMs === null ? '—' : formatDuration(data.lulu.medianReplyMs)}</div>
            </div>
          </div>
        </section>

        <section className="space-y-2">
          <h2 className="text-sm font-medium">一周没回来</h2>
          {data.churn.length === 0 ? <p className="rounded-lg border bg-card py-8 text-center text-sm text-muted-foreground">都在。</p> : (
            <ul className="divide-y rounded-lg border bg-card">
              {data.churn.map((row) => (
                <li key={row.id} className="space-y-1 p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="min-w-0 text-sm">{row.displayName || row.username}</span>
                    <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground">{formatRelative(new Date(row.lastAt).toISOString())}</span>
                  </div>
                  <ol className="space-y-0.5 text-xs text-muted-foreground">
                    {row.last.map((event, index) => <li key={index}>{analyticsEventLabel(event.name)}</li>)}
                  </ol>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}
