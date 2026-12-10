import { ArrowLeft, ArrowLeftRight } from '@/components/icons'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { formatTime } from '@/lib/format'

import { useCancelTrade, useDecideTrade, useTrades } from './data'
import type { Trade, TradeSide } from './data'
import { petError } from './labels'
import { Cover } from './media'
import { SectionTitle } from './ui'

const RESULT: Record<string, string> = { accepted: '成了', declined: '没换', cancelled: '已撤回', void: '作废' }

function Side({ asset, mine }: { asset: TradeSide; mine: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Cover clip={undefined} portrait={asset.portrait} alt={asset.name} className="w-10 shrink-0 rounded" noToggle />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{asset.name}</span>
        <span className="block text-[11px] text-muted-foreground">{mine}</span>
      </span>
    </div>
  )
}

function TradeCard({ trade, withdrawn }: { trade: Trade; withdrawn: { current: Set<string> } }) {
  const decide = useDecideTrade()
  const cancel = useCancelTrade()
  const open = trade.status === 'open'
  const fail = (failure: Error) => toast.error(petError(failure).title, { description: petError(failure).hint })
  return (
    <div className="space-y-2 rounded-lg border p-3 text-sm">
      <p className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{trade.other}</span>
        {!open && <span className="shrink-0 whitespace-nowrap">{RESULT[trade.status] ?? trade.status} · {formatTime(trade.decidedAt ?? trade.createdAt)}</span>}
      </p>
      <div className="flex items-center gap-3">
        <Side asset={trade.give} mine={trade.incoming ? '对方给' : '你给'} />
        <ArrowLeftRight className="size-3.5 shrink-0 text-muted-foreground" />
        <Side asset={trade.want} mine={trade.incoming ? '你给' : '对方给'} />
      </div>
      {open && (
        <div className="flex items-center justify-end gap-2">
          {trade.incoming ? (
            <>
              <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ id: trade.id, accept: false }, { onSuccess: () => toast.success('已拒绝'), onError: fail })}>拒绝</Button>
              <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: trade.id, accept: true }, { onSuccess: () => toast.success('换好了'), onError: fail })}>确认</Button>
            </>
          ) : (
            <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => cancel.mutate(trade.id, {
              onSuccess: () => { withdrawn.current.add(trade.id); toast.success('已撤回，东西还在') },
              onError: fail,
            })}>撤回</Button>
          )}
        </div>
      )}
    </div>
  )
}

export function TransfersPage() {
  const trades = useTrades()
  const seen = useRef<Map<string, string> | null>(null)
  const withdrawn = useRef(new Set<string>())

  // The other side decides while this page is open: the live event only refetches,
  // so the result behind it has to be announced from the data change itself.
  useEffect(() => {
    if (!trades.isSuccess) return
    const next = new Map(trades.data.trades.map((trade) => [trade.id, trade.status]))
    if (seen.current) {
      for (const trade of trades.data.trades) {
        if (trade.incoming || seen.current.get(trade.id) !== 'open') continue
        if (trade.status === 'accepted') toast.success(`换成了：「${trade.give.name}」换到了「${trade.want.name}」`)
        else if (trade.status === 'declined') toast(`对方没换，「${trade.give.name}」还在`)
        else if (trade.status === 'cancelled' && !withdrawn.current.has(trade.id)) toast(`交换已撤回`)
        else if (trade.status === 'void') toast.error(`交换作废：「${trade.give.name}」或「${trade.want.name}」不在了`)
      }
    }
    seen.current = next
  }, [trades.data, trades.isSuccess])

  const all = trades.data?.trades ?? []
  const open = all.filter((trade) => trade.status === 'open')
  const finished = all.filter((trade) => trade.status !== 'open')

  return (
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-4">
      <div className="flex items-center gap-2">
      </div>
      {trades.isError && <ErrorState error={trades.error} onRetry={() => void trades.refetch()} />}
      <section>
        <SectionTitle>待处理</SectionTitle>
        {trades.isSuccess && open.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">没有待处理的交换。</p>}
        <div className="space-y-2">{open.map((trade) => <TradeCard key={trade.id} trade={trade} withdrawn={withdrawn} />)}</div>
      </section>
      {finished.length > 0 && (
        <section>
          <SectionTitle>已完成</SectionTitle>
          <div className="space-y-2">{finished.map((trade) => <TradeCard key={trade.id} trade={trade} withdrawn={withdrawn} />)}</div>
        </section>
      )}
    </div>
  )
}
