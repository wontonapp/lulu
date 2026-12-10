import { useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useMe } from '@/features/auth/session'

import { ConfirmDialog } from './confirm'
import { useBounty, useDeliveries, useDisputeReply, useFindDelivery, useOpenDispute } from './data'
import { BountyFrame, Failed, Waiting } from './frame'
import { disputeSide } from './role'
import { Resolution, Statements } from './statements'
import { personName } from './status'

const MAX = 1000

function StatementBox({ label, button, value, onChange, onSubmit }: { label: string; button: string; value: string; onChange: (value: string) => void; onSubmit: () => void }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="statement">{label}</Label>
      <Textarea id="statement" maxLength={MAX} rows={5} value={value} onChange={(event) => onChange(event.target.value)} />
      <Button disabled={value.trim() === ''} onClick={onSubmit}>{button}</Button>
    </div>
  )
}

/** Opens an intervention on one delivery, or adds the other side's one line to an open one. */
export function BountyDisputePage() {
  const { id = '' } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const me = useMe().data?.id
  const bounty = useBounty(id)
  const deliveries = useDeliveries(id)
  const open = useOpenDispute(id)
  const reply = useDisputeReply(id)
  const [text, setText] = useState('')
  const [confirm, setConfirm] = useState(false)
  const data = bounty.data
  const dispute = data?.dispute ?? null
  const { delivery: target, searching: lookingForTarget } = useFindDelivery(deliveries, dispute?.deliveryId ?? params.get('delivery'))
  const viewer = disputeSide(data, target ? [target] : [], me)
  const canReply = dispute?.status === 'open' && dispute.statements.length < 2 && viewer !== null && viewer !== dispute.openedBy.role
  const back = (): void => void navigate(`/bounties/${id}`, { replace: true })
  const mutation = dispute ? reply : open

  return (
    <BountyFrame title={dispute ? '平台介入' : '申请介入'}>
      {bounty.isPending || deliveries.isPending || lookingForTarget ? (
        <Waiting />
      ) : bounty.isError ? (
        <Failed error={bounty.error} onRetry={() => void bounty.refetch()} />
      ) : (
        <>
          <p className="text-sm">{bounty.data.title}</p>
          {dispute ? (
            <section aria-label="双方说法" className="space-y-3">
              <Statements dispute={dispute} />
              <Resolution dispute={dispute} />
              {canReply && (
                <StatementBox label="补充你的说法" button="提交补充" value={text} onChange={setText} onSubmit={() => { reply.reset(); setConfirm(true) }} />
              )}
            </section>
          ) : target && bounty.data.status === 'open' ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">针对 {personName(target.taker)} 的这份交付。</p>
              <StatementBox label="你的说法" button="申请平台介入" value={text} onChange={setText} onSubmit={() => { open.reset(); setConfirm(true) }} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">现在没有可以申请介入的交付。<Link className="underline" to={`/bounties/${id}`}>回悬赏</Link></p>
          )}
          <ConfirmDialog
            open={confirm}
            onOpenChange={setConfirm}
            title={dispute ? '确认补充说法' : '确认申请介入'}
            confirm={dispute ? '提交' : '申请介入'}
            busy={mutation.isPending}
            error={mutation.error}
            onConfirm={() => {
              const statement = text.trim()
              if (dispute) reply.mutate(statement, { onSuccess: back })
              else if (target) open.mutate({ deliveryId: target.id, statement }, { onSuccess: back })
            }}
          >
            <p>{dispute ? '只能补一句，提交后不能改。' : '对方会收到通知，管理员裁定前这一单的其他操作都会停下。'}</p>
          </ConfirmDialog>
        </>
      )}
    </BountyFrame>
  )
}
