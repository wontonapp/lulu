import { useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { toast } from 'sonner'

import { ChevronRight, MessageSquareRow, Plus, ThumbsUpRow, VoteRow } from '@/components/icons'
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Markdown } from '@/features/markdown'
import { Tag } from '@/features/pets/ui'
import { formatRelative, formatTime } from '@/lib/format'

import { useBuild, useRelease } from './data'
import { CARD_ORDER, CARD_STATUS, CARD_TYPE, REPORT_KIND, SUBMISSION_STATUS, VOTE_KIND, cardState, cobuildError } from './labels'
import { BuildState, Heading, Points, Portrait, Quiet, Section, SeeWork, Shell, Until } from './parts'
import type { Card, Detail, Mine, Submission, Vote } from './types'

const ROW = 'flex items-center gap-3 rounded-xl border bg-card px-3 py-2.5 transition-colors hover:bg-muted/50'

/** The card this viewer holds: where the work happens, and the way to give it back. */
export function MineStrip({ buildId, mine, card }: { buildId: string; mine: Mine; card: Card | undefined }) {
  const release = useRelease(buildId)
  const [asking, setAsking] = useState(false)
  const giveBack = (): void => {
    release.mutate(mine.claimId, {
      onSuccess: () => toast.success('放回去了'),
      onError: (error) => toast.error(cobuildError(error).title, { description: cobuildError(error).hint }),
    })
  }
  return (
    <div className="space-y-2 rounded-xl border bg-card p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">你手上的卡</p>
          <Link to={`/cobuild/${buildId}/cards/${mine.cardId}`} className="block text-sm font-medium break-words hover:underline">{card?.title ?? '这张卡'}</Link>
        </div>
        <Until iso={mine.deadlineAt} className="shrink-0 text-xs text-muted-foreground" />
      </div>
      <div className="flex gap-2">
        <Button asChild size="sm"><Link to={`/side/${mine.sideTaskId}`}>去做</Link></Button>
        <Button data-release size="sm" variant="outline" disabled={release.isPending} onClick={() => setAsking(true)}>放回</Button>
      </div>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>把这张卡放回去？</AlertDialogTitle>
            <AlertDialogDescription>放回后别人可以认领，没提交的改动不会带走。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>先不放</AlertDialogCancel>
            <AlertDialogAction data-confirm onClick={giveBack}>放回</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function VoteRowLink({ buildId, vote }: { buildId: string; vote: Vote }) {
  const open = vote.status === 'open'
  return (
    <Link to={`/cobuild/${buildId}/votes/${vote.id}`} data-kubai-trigger className={ROW}>
      <VoteRow aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm">{VOTE_KIND[vote.kind]}</span>
        <span className="block text-xs text-muted-foreground break-words">{vote.options.map((option) => option.label).join(' · ')}</span>
        {open && <Until iso={vote.closesAt} className="block text-xs text-muted-foreground" />}
      </span>
      <Tag tone={open ? (vote.myOptionId ? 'muted' : 'info') : 'muted'}>{open ? (vote.myOptionId ? '投过了' : '去投票') : '结束了'}</Tag>
    </Link>
  )
}

function CardRow({ buildId, card, mine }: { buildId: string; card: Card; mine: boolean }) {
  return (
    <Link to={`/cobuild/${buildId}/cards/${card.id}`} data-kubai-trigger className={ROW}>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="block text-sm break-words">{card.title}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>{CARD_TYPE[card.type]}</span>
          <span>{card.size} · {card.points} 点</span>
          {card.claimant !== null && <span>{mine ? '你在做' : `${card.claimant} 在做`}</span>}
          <span className="inline-flex items-center gap-1"><ThumbsUpRow aria-hidden className="size-3.5" />{card.likes}</span>
          {card.notes > 0 && <span className="inline-flex items-center gap-1"><MessageSquareRow aria-hidden className="size-3.5" />{card.notes}</span>}
        </span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  )
}

function Board({ detail }: { detail: Detail }) {
  const { build, cards, mine } = detail
  const groups = CARD_ORDER.map((status) => ({ status, cards: cards.filter((card) => cardState(card) === status) })).filter((group) => group.cards.length > 0)
  return (
    <div className="space-y-4">
      {build.status === 'live' && (
        <Button asChild size="sm" variant="outline"><Link to={`/cobuild/${build.id}/new`}><Plus /> 提一张卡</Link></Button>
      )}
      {groups.length === 0 && <Quiet>还没有卡</Quiet>}
      {groups.map((group) => (
        <Section key={group.status} title={`${CARD_STATUS[group.status].text} ${group.cards.length}`}>
          <div className="space-y-2">
            {group.cards.map((card) => <CardRow key={card.id} buildId={build.id} card={card} mine={mine?.cardId === card.id} />)}
          </div>
        </Section>
      ))}
    </div>
  )
}

export function SubmissionRow({ buildId, submission, card }: { buildId: string; submission: Submission; card: Card | undefined }) {
  const state = SUBMISSION_STATUS[submission.status]
  return (
    <Link to={`/cobuild/${buildId}/submissions/${submission.id}`} data-kubai-trigger className={ROW}>
      <Portrait src={submission.pet} name={submission.author} className="size-8" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm break-words">{card?.title ?? submission.description}</span>
        <span className="block truncate text-xs text-muted-foreground">{submission.author} · {formatRelative(submission.createdAt)}</span>
      </span>
      <Tag tone={state.tone}>{state.text}</Tag>
    </Link>
  )
}

const TABS = ['board', 'submissions', 'reports', 'brief'] as const
type Tab = (typeof TABS)[number]

export function CobuildBuildPage() {
  const { id = '' } = useParams()
  const [search, setSearch] = useSearchParams()
  const detail = useBuild(id)
  const tab: Tab = TABS.find((one) => one === search.get('tab')) ?? 'board'
  const build = detail.data?.build
  return (
    <Shell
      title="噜噜共建"
      state={detail}
      onRetry={() => void detail.refetch()}
      action={build?.shareToken ? <SeeWork token={build.shareToken} /> : undefined}
    >
      {() => {
        const data = detail.data!
        const cardOf = (cardId: string): Card | undefined => data.cards.find((card) => card.id === cardId)
        const openVotes = data.votes.filter((vote) => vote.status === 'open')
        const pastVotes = data.votes.filter((vote) => vote.status !== 'open')
        return (
          <>
            <div className="space-y-2">
              <Heading>{data.build.title}</Heading>
              <BuildState status={data.build.status} mode={data.build.mode} closesAt={data.build.closesAt} />
              <Points progress={data.build.progress} goal={data.build.goal} />
              {data.build.next !== '' && <p className="text-sm break-words"><span className="text-muted-foreground">下一步 </span>{data.build.next}</p>}
            </div>
            {data.mine && <MineStrip buildId={id} mine={data.mine} card={cardOf(data.mine.cardId)} />}
            {openVotes.length > 0 && <div className="space-y-2">{openVotes.map((vote) => <VoteRowLink key={vote.id} buildId={id} vote={vote} />)}</div>}
            <Tabs value={tab} onValueChange={(value) => setSearch(value === 'board' ? {} : { tab: value }, { replace: true })}>
              <TabsList>
                <TabsTrigger value="board">任务板</TabsTrigger>
                <TabsTrigger value="submissions">提交</TabsTrigger>
                <TabsTrigger value="reports">战报</TabsTrigger>
                <TabsTrigger value="brief">说明</TabsTrigger>
              </TabsList>
            </Tabs>
            {tab === 'board' && <Board detail={data} />}
            {tab === 'submissions' && (
              <div className="space-y-4">
                {data.submissions.length === 0 && pastVotes.length === 0 && <Quiet>还没有人提交</Quiet>}
                {data.submissions.length > 0 && <div className="space-y-2">{data.submissions.map((one) => <SubmissionRow key={one.id} buildId={id} submission={one} card={cardOf(one.cardId)} />)}</div>}
                {pastVotes.length > 0 && (
                  <Section title="投过的票">
                    <div className="space-y-2">{pastVotes.map((vote) => <VoteRowLink key={vote.id} buildId={id} vote={vote} />)}</div>
                  </Section>
                )}
              </div>
            )}
            {tab === 'reports' && (
              data.reports.length === 0
                ? <Quiet>还没有战报</Quiet>
                : (
                  <div className="space-y-3">
                    {data.reports.map((report) => (
                      <article key={report.id} className="space-y-1 rounded-xl border bg-card p-3">
                        <p className="text-xs text-muted-foreground">{REPORT_KIND[report.kind]} · {formatTime(report.createdAt)}</p>
                        <Markdown>{report.body}</Markdown>
                      </article>
                    ))}
                  </div>
                )
            )}
            {tab === 'brief' && (
              <div className="space-y-3">
                {data.build.brief !== '' && <p className="text-sm whitespace-pre-wrap break-words">{data.build.brief}</p>}
                {data.build.card !== '' && <Markdown>{data.build.card}</Markdown>}
                {data.build.official !== '' && <p className="text-xs text-muted-foreground">官方噜噜 {data.build.official}</p>}
                {data.build.brief === '' && data.build.card === '' && <Quiet>没有写说明</Quiet>}
              </div>
            )}
          </>
        )
      }}
    </Shell>
  )
}
