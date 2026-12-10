import { useState } from 'react'
import { useParams } from 'react-router'
import { toast } from 'sonner'

import { Check } from '@/components/icons'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Tag } from '@/features/pets/ui'
import { cn } from '@/lib/utils'

import { useBallot, useVote } from './data'
import { VOTE_KIND, cobuildError } from './labels'
import { Shell, Until } from './parts'
import type { Vote, VoteOption } from './types'

function Ballot({ buildId, vote }: { buildId: string; vote: Vote }) {
  const ballot = useBallot(buildId, vote.id)
  const [picked, setPicked] = useState<VoteOption | null>(null)
  const open = vote.status === 'open' && Date.parse(vote.closesAt) > Date.now()
  const total = vote.counts.reduce((sum, row) => sum + row.n, 0)
  const cast = (option: VoteOption): void => {
    ballot.mutate(option.id, {
      onSuccess: () => toast.success('投好了'),
      onError: (error) => toast.error(cobuildError(error).title, { description: cobuildError(error).hint }),
    })
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <Tag tone={open ? 'ok' : 'muted'}>{open ? '投票中' : '结束了'}</Tag>
        {open && <Until iso={vote.closesAt} />}
        <span>{total} 票</span>
      </div>
      <ul className="space-y-2">
        {vote.options.map((option) => {
          const n = vote.counts.find((row) => row.optionId === option.id)?.n ?? 0
          const mine = vote.myOptionId === option.id
          const won = vote.result?.winner === option.id
          return (
            <li key={option.id} data-option={option.id} className={cn('relative overflow-hidden rounded-xl border bg-card p-3', mine && 'border-primary')}>
              <span aria-hidden className="absolute inset-y-0 left-0 bg-muted/70" style={{ width: `${total === 0 ? 0 : (n / total) * 100}%` }} />
              <div className="relative flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                    <span className="min-w-0 wrap-anywhere">{option.label}</span>
                    {won && <Tag tone="ok">胜出</Tag>}
                    {mine && <Tag tone="info"><Check aria-hidden className="size-3" />你投的</Tag>}
                  </span>
                  {option.description !== '' && <span className="mt-0.5 block text-sm text-muted-foreground whitespace-pre-wrap break-words">{option.description}</span>}
                </span>
                <span className="shrink-0 text-sm tabular-nums text-muted-foreground" data-count>{n}</span>
                {open && vote.myOptionId === null && <Button data-cast size="sm" disabled={ballot.isPending} onClick={() => setPicked(option)}>投这个</Button>}
              </div>
            </li>
          )
        })}
      </ul>
      {vote.reason && <p className="text-sm text-muted-foreground">{vote.reason}</p>}
      <AlertDialog open={picked !== null} onOpenChange={(next) => { if (!next) setPicked(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>投给「{picked?.label}」？</AlertDialogTitle>
            <AlertDialogDescription>一人一票，投了不能改。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>再想想</AlertDialogCancel>
            <AlertDialogAction data-confirm onClick={() => { if (picked) cast(picked) }}>投</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

export function CobuildVotePage() {
  const { id = '', voteId = '' } = useParams()
  const vote = useVote(voteId)
  return (
    <Shell title={vote.data ? VOTE_KIND[vote.data.kind] : '投票'} state={vote} onRetry={() => void vote.refetch()}>
      {() => <Ballot buildId={id} vote={vote.data!} />}
    </Shell>
  )
}
