import { Plus, Scroll } from '@/components/icons'
import { Link, useSearchParams } from 'react-router'

import { BAR_PILL } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { useBountyList } from './data'
import { BountyFrame, Failed, Waiting } from './frame'
import { StatusTag, personName, timing } from './status'
import type { BountySummary, BountyTab } from './types'

const TABS: { value: BountyTab; label: string }[] = [
  { value: 'open', label: '开放中' },
  { value: 'posted', label: '我发布的' },
  { value: 'taken', label: '我接的' },
]

function Row({ bounty }: { bounty: BountySummary }) {
  return (
    <li>
      <Link to={`/bounties/${bounty.id}`} className="block rounded-xl border bg-card p-3 hover:bg-muted/50" data-kubai-trigger>
        <span className="flex flex-wrap items-center gap-1.5">
          <StatusTag status={bounty.status} />
          <span className="font-mono text-sm font-medium tabular-nums">{bounty.reward} 点</span>
        </span>
        <span className="mt-1 line-clamp-2 text-sm">{bounty.title}</span>
        <span className="mt-0.5 block text-xs text-muted-foreground">
          {personName(bounty.poster)} 发布 · {bounty.takers} 人接单 · {bounty.deliveries} 份交付
        </span>
        <span className="mt-0.5 block text-xs text-muted-foreground">{timing(bounty)}</span>
      </Link>
    </li>
  )
}

export function BountiesPage() {
  const [params] = useSearchParams()
  const tab = TABS.find((one) => one.value === params.get('tab'))?.value ?? 'open'
  const list = useBountyList(tab)
  const rows = list.data?.pages.flatMap((page) => page.bounties) ?? []
  return (
    <BountyFrame
      title="悬赏"
      end={
        <Button size="sm" className={BAR_PILL} asChild>
          <Link to="/bounties/new"><Plus /> 发布悬赏</Link>
        </Button>
      }
    >
      <nav aria-label="悬赏分类" className="flex gap-1 border-b">
        {TABS.map((one) => (
          <Link
            key={one.value}
            to={`/bounties?tab=${one.value}`}
            replace
            aria-current={one.value === tab ? 'page' : undefined}
            className={cn(
              'border-b-2 px-3 pb-2.5 text-sm transition-colors',
              one.value === tab ? 'border-foreground font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {one.label}
          </Link>
        ))}
      </nav>
      {list.isPending ? (
        <Waiting />
      ) : list.isError ? (
        <Failed error={list.error} onRetry={() => void list.refetch()} />
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-14 text-sm text-muted-foreground">
          <Scroll className="size-8" />
          这里还没有悬赏
        </div>
      ) : (
        <ul className="space-y-2">{rows.map((bounty) => <Row key={bounty.id} bounty={bounty} />)}</ul>
      )}
      {list.hasNextPage && (
        <Button variant="outline" className="w-full" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
          更多
        </Button>
      )}
    </BountyFrame>
  )
}
