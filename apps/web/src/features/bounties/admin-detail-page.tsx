import { useState } from 'react'
import { useParams } from 'react-router'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useMe } from '@/features/auth/session'

import { ConfirmDialog } from './confirm'
import { useAdminBounty, useResolve } from './data'
import { DeliveryItems } from './delivery-items'
import { BountyFrame, Failed, Waiting } from './frame'
import { Resolution, Statements, outcomeText } from './statements'
import { DeliveryTag, ResultSection, StatusTag, personName } from './status'
import type { Outcome, Payout } from './types'

const OUTCOMES: Outcome[] = ['taker', 'poster', 'half']

/** Reads the requirement, both sides and the delivery, then rules once. */
export function AdminBountyPage() {
  const { id = '' } = useParams()
  const me = useMe().data?.id
  const query = useAdminBounty(id)
  const resolve = useResolve(id)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [note, setNote] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [payouts, setPayouts] = useState<Payout[] | null>(null)

  return (
    <BountyFrame title="裁定">
      {query.isPending ? (
        <Waiting />
      ) : query.isError ? (
        <Failed error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          <section className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <StatusTag status={query.data.bounty.status} />
              <span className="font-mono text-sm font-medium tabular-nums">{query.data.bounty.reward} 点</span>
            </div>
            <h2 className="text-lg font-semibold">{query.data.bounty.title}</h2>
            <p className="text-xs text-muted-foreground">{personName(query.data.bounty.poster)} 发布</p>
            <p className="break-words whitespace-pre-wrap text-sm">{query.data.bounty.description}</p>
            {query.data.bounty.desiredForm && <p className="text-sm text-muted-foreground">想要的成品形式：{query.data.bounty.desiredForm}</p>}
          </section>

          <section aria-label="双方说法" className="space-y-2">
            <h3 className="text-sm font-medium">双方说法</h3>
            <Statements dispute={query.data.dispute} />
          </section>

          <section aria-label="被介入的交付" className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="text-sm font-medium">{personName(query.data.delivery.taker)} 的交付</h3>
              <DeliveryTag status={query.data.delivery.status} />
            </div>
            {query.data.delivery.note && <p className="text-sm text-muted-foreground">{query.data.delivery.note}</p>}
            {query.data.delivery.rejectedReason && <p className="text-sm text-muted-foreground">标不合适的理由：{query.data.delivery.rejectedReason}</p>}
            {/* The server lets an admin read a delivery's contents only while the intervention is open. */}
            {query.data.bounty.status === 'disputed' && <DeliveryItems bountyId={id} delivery={query.data.delivery} />}
          </section>

          {query.data.dispute.status === 'resolved' || payouts ? (
            <ResultSection payouts={payouts ?? query.data.bounty.payouts}>
              <Resolution dispute={query.data.dispute} />
            </ResultSection>
          ) : me !== undefined && (me === query.data.bounty.poster.id || me === query.data.delivery.taker.id) ? (
            <p role="note" className="rounded-xl border border-warn/40 bg-warn/5 p-3 text-sm">你是这一单的当事人，不能自己裁定，需要别的管理员来。</p>
          ) : (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault()
                if (outcome && note.trim()) {
                  resolve.reset()
                  setConfirm(true)
                }
              }}
            >
              <fieldset className="space-y-1.5">
                <legend className="mb-1.5 text-sm font-medium">裁定结果</legend>
                {OUTCOMES.map((one) => (
                  <label key={one} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="outcome" checked={outcome === one} onChange={() => setOutcome(one)} />
                    {outcomeText(one)}
                  </label>
                ))}
              </fieldset>
              <div className="space-y-1.5">
                <Label htmlFor="ruling-note">说明</Label>
                <Textarea id="ruling-note" maxLength={1000} rows={4} value={note} onChange={(event) => setNote(event.target.value)} />
              </div>
              <Button type="submit" disabled={!outcome || note.trim() === ''}>裁定</Button>
            </form>
          )}

          <ConfirmDialog
            open={confirm}
            onOpenChange={setConfirm}
            title="确认裁定"
            confirm="裁定"
            busy={resolve.isPending}
            error={resolve.error}
            onConfirm={() => {
              if (outcome) resolve.mutate({ outcome, note: note.trim() }, { onSuccess: (done) => { setConfirm(false); setPayouts(done.payouts) } })
            }}
          >
            <p>{outcome ? outcomeText(outcome) : ''}。裁定后不能改，赏金马上按结果分。</p>
          </ConfirmDialog>
        </>
      )}
    </BountyFrame>
  )
}
