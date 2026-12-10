import { analyticsValueLabel, describeAnalyticsEvent } from '@cellar/shared'
import { useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { formatTime } from '@/lib/format'

import { useAdminUsers } from '../data'
import { useTimeline } from './data'

export function AnalyticsTimeline() {
  const users = useAdminUsers()
  const [search, setSearch] = useState('')
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null)
  const timeline = useTimeline(picked?.id ?? null)
  const hits = (users.data ?? [])
    .filter((user) => `${user.displayName} ${user.username}`.toLowerCase().includes(search.toLowerCase()))
    .slice(0, 8)
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Input placeholder="搜用户" value={search} onChange={(event) => setSearch(event.target.value)} className="max-w-sm" />
        {picked && (
          <p className="text-sm">
            {picked.name} <button type="button" className="ml-2 text-xs text-muted-foreground underline" onClick={() => setPicked(null)}>换一个</button>
          </p>
        )}
        {!picked && search !== '' && (
          <ul className="max-w-sm divide-y rounded-lg border bg-card">
            {hits.map((user) => (
              <li key={user.id}>
                <button type="button" className="flex w-full items-baseline justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => setPicked({ id: user.id, name: user.displayName || user.username })}>
                  <span className="min-w-0">{user.displayName || user.username}</span>
                  <span className="max-w-[50%] min-w-0 truncate font-mono text-xs text-muted-foreground">{user.username}</span>
                </button>
              </li>
            ))}
            {hits.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">没有这个人。</li>}
          </ul>
        )}
      </div>

      {picked && (timeline.isPending ? <Skeleton className="h-48" /> : timeline.isError ? <ErrorState error={timeline.error} onRetry={() => void timeline.refetch()} /> : (
        <ol className="divide-y rounded-lg border bg-card">
          {timeline.data.events.map((event) => (
            <li key={event.id} className="space-y-1 p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-xs">{describeAnalyticsEvent(event.name, event.props)}</span>
                <span className="text-xs text-muted-foreground">{formatTime(new Date(event.at).toISOString())} · {event.device ? analyticsValueLabel('device', event.device) : '—'}</span>
              </div>
              {event.path && <p className="text-[11px] text-muted-foreground">{analyticsValueLabel('route', event.path)}</p>}
            </li>
          ))}
          {timeline.data.events.length === 0 && <li className="p-6 text-center text-sm text-muted-foreground">还没有行为。</li>}
        </ol>
      ))}
    </div>
  )
}
