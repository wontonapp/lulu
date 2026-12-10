import { Download } from '@/components/icons'
import { useState } from 'react'
import { Link, useParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useMe } from '@/features/auth/session'
import { formatTime } from '@/lib/format'

import { ConfirmDialog } from './confirm'
import { useBounty, useDeliveries, useDownload, useFindDelivery, useReject, useSettle } from './data'
import { DeliveryItems } from './delivery-items'
import { BountyFrame, Failed, InlineError, Waiting } from './frame'
import { DeliveryTag, ResultSection, StatusTag, personName } from './status'
import type { Payout } from './types'

/** The browser saves the packed delivery; the address is short-lived and signed. */
function save(url: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  document.body.append(link)
  link.click()
  link.remove()
}

export function BountyDeliveryPage() {
  const { id = '', deliveryId = '' } = useParams()
  const me = useMe().data?.id
  const bounty = useBounty(id)
  const deliveries = useDeliveries(id)
  const reject = useReject(id)
  const settle = useSettle(id)
  const download = useDownload(id)
  const [asking, setAsking] = useState<'reject' | 'settle' | null>(null)
  const [reason, setReason] = useState('')
  const [paid, setPaid] = useState<Payout[] | null>(null)
  const { delivery, searching } = useFindDelivery(deliveries, deliveryId)
  const data = bounty.data
  const poster = data !== undefined && data.poster.id === me
  const mine = delivery !== undefined && delivery.taker.id === me
  const open = data?.status === 'open' && paid === null
  const rejected = delivery?.status === 'rejected'
  const settled = data !== undefined && (data.status === 'settled' || data.status === 'part_settled')
  // The best delivery and the ones that shared the rest are the poster's once paid; a rejected one is not.
  const canDownload = settled && poster && delivery !== undefined && !rejected
  const canDispute = open && delivery !== undefined && (poster || (mine && rejected))

  return (
    <BountyFrame title="交付预览">
      {bounty.isPending || deliveries.isPending || searching ? (
        <Waiting />
      ) : bounty.isError ? (
        <Failed error={bounty.error} onRetry={() => void bounty.refetch()} />
      ) : deliveries.isError ? (
        <Failed error={deliveries.error} onRetry={() => void deliveries.refetch()} />
      ) : !delivery ? (
        <p className="text-sm text-muted-foreground">找不到这份交付，它可能已经被清理。<Link className="underline" to={`/bounties/${id}`}>回悬赏</Link></p>
      ) : (
        <>
          <section className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusTag status={bounty.data.status} />
              <DeliveryTag status={delivery.status} />
            </div>
            <h2 className="text-base font-semibold">{bounty.data.title}</h2>
            <p className="text-xs text-muted-foreground">{personName(delivery.taker)} 交付 · {formatTime(delivery.deliveredAt)}</p>
            {delivery.note && <p className="whitespace-pre-wrap text-sm">{delivery.note}</p>}
            {rejected && delivery.rejectedReason && <p className="text-sm text-muted-foreground">不合适的理由：{delivery.rejectedReason}</p>}
          </section>

          {(paid ?? bounty.data.payouts).length > 0 && <ResultSection payouts={paid ?? bounty.data.payouts} />}

          {(open && poster && !rejected) || canDispute || canDownload ? (
            <div role="group" aria-label="操作" className="flex flex-wrap items-center gap-2">
              {open && poster && !rejected && (
                <>
                  <Button variant="outline" onClick={() => { reject.reset(); setAsking('reject') }}>标不合适</Button>
                  <Button onClick={() => { settle.reset(); setAsking('settle') }}>选为最好</Button>
                </>
              )}
              {canDispute && (
                <Button variant="outline" asChild>
                  <Link to={`/bounties/${id}/dispute?delivery=${encodeURIComponent(delivery.id)}`}>申请平台介入</Link>
                </Button>
              )}
              {canDownload && (
                <Button
                  variant="outline"
                  disabled={download.isPending}
                  onClick={() => download.mutate(delivery.id, { onSuccess: ({ url }) => save(url) })}
                >
                  <Download /> 下载
                </Button>
              )}
            </div>
          ) : null}
          {delivery.items === undefined ? (
            <p className="text-sm text-muted-foreground">内容只有发布者和交付人能看。</p>
          ) : (
            <DeliveryItems bountyId={id} delivery={delivery} />
          )}

          {download.error ? <InlineError error={download.error} /> : null}

          <ConfirmDialog
            open={asking === 'reject'}
            onOpenChange={(next) => !next && setAsking(null)}
            title="标为不合适"
            confirm="标不合适"
            disabled={reason.trim() === ''}
            busy={reject.isPending}
            error={reject.error}
            onConfirm={() => reject.mutate({ deliveryId: delivery.id, reason: reason.trim() }, { onSuccess: () => { setAsking(null); setReason('') } })}
          >
            <Textarea aria-label="理由" maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} />
          </ConfirmDialog>
          <ConfirmDialog
            open={asking === 'settle'}
            onOpenChange={(next) => !next && setAsking(null)}
            title="选这份为最好并付款"
            confirm="付款"
            busy={settle.isPending}
            error={settle.error}
            onConfirm={() => settle.mutate(delivery.id, { onSuccess: ({ payouts }) => { setAsking(null); setPaid(payouts) } })}
          >
            <p>{bounty.data.reward} 点赏金会按 80/20 分掉：最好的拿大头，其余没被标不合适的分一份。付款后不能撤回。</p>
          </ConfirmDialog>
        </>
      )}
    </BountyFrame>
  )
}
