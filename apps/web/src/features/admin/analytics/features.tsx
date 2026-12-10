import { analyticsEventLabel } from '@cellar/shared'
import { useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

import { useCatalog, useFeatures } from './data'

export function AnalyticsFeatures() {
  const features = useFeatures(30)
  const catalog = useCatalog()
  const [open, setOpen] = useState<string | null>(null)
  if (features.isPending) return <Skeleton className="h-72" />
  if (features.isError) return <ErrorState error={features.error} onRetry={() => void features.refetch()} />
  const labels = new Map((catalog.data?.features ?? []).map((feature) => [feature.key, feature.label]))
  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>功能</TableHead>
              <TableHead className="text-right">人数</TableHead>
              <TableHead className="text-right">次数</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {features.data.features.map((row) => (
              <TableRow key={row.feature} className={row.count === 0 ? 'text-muted-foreground' : ''}>
                <TableCell>
                  <button type="button" className="text-left text-sm" onClick={() => setOpen(open === row.feature ? null : row.feature)}>
                    {labels.get(row.feature) ?? '其他'}
                  </button>
                  {open === row.feature && (
                    <ul className="mt-1 space-y-0.5">
                      {row.events.map((event) => (
                        <li key={event.name} className="flex justify-between gap-4 font-mono text-[11px]">
                          <span className="min-w-0">{analyticsEventLabel(event.name)}</span>
                          <span className="shrink-0 whitespace-nowrap">{event.users} 人 · {event.count} 次</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </TableCell>
                <TableCell className="text-right font-mono text-xs tabular-nums">{row.users}</TableCell>
                <TableCell className="text-right font-mono text-xs tabular-nums">{row.count}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}
