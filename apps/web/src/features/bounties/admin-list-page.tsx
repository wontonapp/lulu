import { Scroll } from '@/components/icons'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'

import { useAdminDisputes } from './data'
import { BountyFrame, Failed, Waiting } from './frame'
import { personName } from './status'

/** Bounties waiting for a ruling, the longest wait first. */
export function AdminBountiesPage() {
  const list = useAdminDisputes()
  const rows = list.data?.pages.flatMap((page) => page.bounties) ?? []
  return (
    <BountyFrame title="悬赏介入">
      {list.isPending ? (
        <Waiting />
      ) : list.isError ? (
        <Failed error={list.error} onRetry={() => void list.refetch()} />
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-14 text-sm text-muted-foreground">
          <Scroll className="size-8" />
          没有等裁定的悬赏
        </div>
      ) : (
        <ul className="space-y-2">
          {[...rows].sort((a, b) => b.waitingDays - a.waitingDays).map((row) => (
            <li key={row.id}>
              <Link to={`/admin/bounties/${row.id}`} className="block rounded-xl border bg-card p-3 hover:bg-muted/50">
                <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="font-mono text-sm font-medium tabular-nums text-foreground">{row.reward} 点</span>
                  已等 {row.waitingDays} 天 · {personName(row.poster)} 发布
                </span>
                <span className="mt-1 line-clamp-2 text-sm">{row.title}</span>
                <span className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{row.dispute.statement}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {list.hasNextPage && (
        <Button variant="outline" className="w-full" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>更多</Button>
      )}
    </BountyFrame>
  )
}
