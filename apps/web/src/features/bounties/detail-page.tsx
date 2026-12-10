import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { ChevronRight } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { useMe } from '@/features/auth/session'
import { formatTime } from '@/lib/format'

import { ConfirmDialog } from './confirm'
import { flatDeliveries, useBounty, useCancel, useDeliveries, useFindDelivery, useTake, useWork } from './data'
import { BountyFrame, Failed, InlineError, Waiting } from './frame'
import { disputeSide } from './role'
import { Resolution, Statements } from './statements'
import { DeliveryTag, ENDED, ResultSection, StatusTag, personName, timing } from './status'
import type { Bounty, Delivery } from './types'

/** The line a taker must read before handing the work to their lulu: only files and page versions can be delivered. */
export const FILE_RULE = '最后的成果必须存成文件'

function Actions({ bounty, me }: { bounty: Bounty; me: string | undefined }) {
  const navigate = useNavigate()
  const take = useTake(bounty.id)
  const work = useWork(bounty.id)
  const cancel = useCancel(bounty.id)
  const [asking, setAsking] = useState<'take' | 'cancel' | null>(null)
  const poster = bounty.poster.id === me
  const taken = bounty.my?.taken === true
  const open = bounty.status === 'open'
  const live = Date.parse(bounty.deadlineAt) > Date.now()
  const canTake = open && !poster && !taken && live
  const canWork = open && live && taken && !bounty.my?.workedTaskId
  const canDeliver = open && live && taken && !bounty.my?.delivered
  const canCancel = open && live && poster && bounty.takers === 0
  const taskId = bounty.my?.workedTaskId
  if (!canTake && !canWork && !canDeliver && !canCancel && !(open && taken && taskId)) return null

  const handOver = (): void => {
    work.mutate(undefined, {
      onSuccess: ({ taskId: id, taskUrl }) => void navigate(taskUrl.startsWith('/') && !taskUrl.startsWith('//') ? taskUrl : `/t/${id}`),
    })
  }
  return (
    <div role="group" aria-label="操作" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {canTake && <Button onClick={() => { take.reset(); setAsking('take') }}>接单</Button>}
        {canWork && <Button disabled={work.isPending} onClick={handOver}>交给我的噜噜</Button>}
        {open && taken && taskId && (
          <Button variant="outline" asChild><Link to={`/t/${taskId}`}>去看任务</Link></Button>
        )}
        {canDeliver && <Button variant="outline" asChild><Link to={`/bounties/${bounty.id}/deliver`}>交付</Link></Button>}
        {canCancel && <Button variant="outline" onClick={() => { cancel.reset(); setAsking('cancel') }}>取消悬赏</Button>}
      </div>
      {canDeliver && <p className="text-xs text-muted-foreground">{FILE_RULE}。</p>}
      {work.error ? <InlineError error={work.error} /> : null}
      <ConfirmDialog
        open={asking === 'take'}
        onOpenChange={(next) => !next && setAsking(null)}
        title="确认接单"
        confirm="接单"
        busy={take.isPending}
        error={take.error}
        onConfirm={() => take.mutate(undefined, { onSuccess: () => setAsking(null) })}
      >
        <p>接了不用交出东西，做完再交付；多人可以同时接。</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={asking === 'cancel'}
        onOpenChange={(next) => !next && setAsking(null)}
        title="取消这笔悬赏"
        confirm="取消悬赏"
        busy={cancel.isPending}
        error={cancel.error}
        onConfirm={() => cancel.mutate(undefined, { onSuccess: () => setAsking(null) })}
      >
        <p>托管的 {bounty.reward} 点会退回你的可交易点数。</p>
      </ConfirmDialog>
    </div>
  )
}

function DeliveryRow({ bounty, delivery }: { bounty: Bounty; delivery: Delivery }) {
  // Only the poster, the taker and an admin ruling get `items`; for anyone else the page says who and how many.
  const readable = delivery.items !== undefined
  const body = (
    <>
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="text-sm">{personName(delivery.taker)}</span>
        <DeliveryTag status={delivery.status} />
        <span className="text-xs text-muted-foreground">{delivery.itemsCount} 件 · {formatTime(delivery.deliveredAt)}</span>
      </span>
      {readable && delivery.note && <span className="mt-0.5 block text-xs text-muted-foreground">{delivery.note}</span>}
      {!readable && <span className="mt-0.5 block text-xs text-muted-foreground">内容只有发布者和交付人能看</span>}
    </>
  )
  return (
    <li>
      {readable ? (
        <Link to={`/bounties/${bounty.id}/deliveries/${delivery.id}`} className="flex items-center gap-2 rounded-xl border bg-card p-3 hover:bg-muted/50">
          <span className="min-w-0 flex-1">{body}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </Link>
      ) : (
        <div className="rounded-xl border bg-card p-3">{body}</div>
      )}
    </li>
  )
}

export function BountyDetailPage() {
  const { id = '' } = useParams()
  const me = useMe().data?.id
  const bounty = useBounty(id)
  const deliveries = useDeliveries(id)
  const rows = flatDeliveries(deliveries.data)
  const data = bounty.data
  const dispute = data?.dispute ?? null
  const disputed = useFindDelivery(deliveries, data?.dispute?.deliveryId).delivery
  const viewer = disputeSide(data, disputed ? [disputed] : [], me)
  const canReply = data?.status === 'disputed' && dispute?.status === 'open' && dispute.statements.length < 2 && viewer !== null && viewer !== dispute.openedBy.role
  const ended = data !== undefined && ENDED.includes(data.status)

  return (
    <BountyFrame title="悬赏">
      {bounty.isPending ? (
        <Waiting />
      ) : bounty.isError ? (
        <Failed error={bounty.error} onRetry={() => void bounty.refetch()} />
      ) : (
        <>
          <section className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusTag status={bounty.data.status} />
              <span className="font-mono text-sm font-medium tabular-nums">{bounty.data.reward} 点</span>
            </div>
            <h2 className="text-lg font-semibold">{bounty.data.title}</h2>
            <p className="text-xs text-muted-foreground">
              {personName(bounty.data.poster)} 发布 · {bounty.data.takers} 人接单 · {bounty.data.deliveries} 份交付
            </p>
            <p className="text-xs text-muted-foreground">{timing(bounty.data)}</p>
            <p className="break-words whitespace-pre-wrap text-sm">{bounty.data.description}</p>
            {bounty.data.desiredForm && <p className="text-sm text-muted-foreground">想要的成品形式：{bounty.data.desiredForm}</p>}
          </section>

          {dispute && (
            <section aria-label="介入" className="space-y-2 rounded-xl border border-warn/40 bg-warn/5 p-3">
              <p className="text-sm font-medium">
                {bounty.data.status === 'disputed' ? '平台介入中：赏金继续托管，自动结算已暂停。' : '这一单曾有平台介入。'}
              </p>
              <Statements dispute={dispute} />
              <Resolution dispute={dispute} />
              {canReply && <Button size="sm" variant="outline" asChild><Link to={`/bounties/${id}/dispute`}>补充说法</Link></Button>}
            </section>
          )}

          {ended && bounty.data.payouts.length > 0 && (
            <ResultSection payouts={bounty.data.payouts}>
              <h3 className="font-medium">结果</h3>
            </ResultSection>
          )}

          <Actions bounty={bounty.data} me={me} />

          <section aria-label="交付" className="space-y-2">
            <h3 className="text-sm font-medium">交付</h3>
            {deliveries.isPending ? (
              <Waiting />
            ) : deliveries.isError ? (
              <Failed error={deliveries.error} onRetry={() => void deliveries.refetch()} />
            ) : rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">还没有人交付</p>
            ) : (
              <ul className="space-y-2">{rows.map((one) => <DeliveryRow key={one.id} bounty={bounty.data} delivery={one} />)}</ul>
            )}
            {deliveries.hasNextPage && (
              <Button variant="outline" className="w-full" disabled={deliveries.isFetchingNextPage} onClick={() => void deliveries.fetchNextPage()}>更多</Button>
            )}
          </section>
        </>
      )}
    </BountyFrame>
  )
}
