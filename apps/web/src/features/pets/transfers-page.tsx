import { ArrowLeft, ArrowLeftRight } from '@/components/icons'
import { Link } from 'react-router'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { useDecideTrade, useTrades } from './data'
import type { TradeSide } from './data'
import { Cover } from './media'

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

export function TransfersPage() {
  const trades = useTrades()
  const decide = useDecideTrade()
  return (
    <div className="mx-auto max-w-2xl space-y-4 px-4 py-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" size="sm" asChild><Link to="/pets"><ArrowLeft /> 噜噜</Link></Button>
        <h1 className="flex items-center gap-1.5 text-base font-semibold"><ArrowLeftRight className="size-4" /> 交换</h1>
      </div>
      {trades.isSuccess && trades.data.trades.length === 0 && <p className="py-10 text-center text-sm text-muted-foreground">没有待处理的交换。</p>}
      <div className="space-y-2">
        {(trades.data?.trades ?? []).map((trade) => (
          <div key={trade.id} className="space-y-2 rounded-lg border p-3 text-sm">
            <p className="truncate">
              {trade.incoming
                ? `${trade.other} 想用「${trade.give.name}」换你的「${trade.want.name}」`
                : `你用「${trade.give.name}」换 ${trade.other} 的「${trade.want.name}」`}
            </p>
            <div className="flex items-center gap-3">
              <Side asset={trade.give} mine={trade.incoming ? `对方给` : '你给'} />
              <ArrowLeftRight className="size-3.5 shrink-0 text-muted-foreground" />
              <Side asset={trade.want} mine={trade.incoming ? '你给' : '对方给'} />
            </div>
            <div className="flex items-center gap-2">
              <p className="flex-1 text-xs text-muted-foreground">{trade.incoming ? '确认后双方的东西互换。' : '已发出，等对方确认。'}</p>
              {trade.incoming && (
                <>
                  <Button size="sm" variant="outline" onClick={() => decide.mutate({ id: trade.id, accept: false }, { onSuccess: () => toast.success('已拒绝') })}>拒绝</Button>
                  <Button size="sm" onClick={() => decide.mutate({ id: trade.id, accept: true }, { onSuccess: () => toast.success('换好了'), onError: (failure) => toast.error((failure as Error).message) })}>确认</Button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
