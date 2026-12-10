import { useState } from 'react'
import { useNavigate, useParams } from 'react-router'
import { toast } from 'sonner'

import { ThumbsUpRow } from '@/components/icons'
import { ErrorState } from '@/components/error-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Tag } from '@/features/pets/ui'
import { formatRelative } from '@/lib/format'

import { MineStrip, SubmissionRow } from './build-page'
import { useAddNote, useBuild, useClaim, useLike, useNotes } from './data'
import { CARD_STATUS, CARD_TYPE, cardState, cobuildError } from './labels'
import { Heading, Quiet, Section, SeeWork, Shell } from './parts'
import type { Card, Detail } from './types'

const NOTE_MAX = 200

function Notes({ buildId, card, writable }: { buildId: string; card: Card; writable: boolean }) {
  const notes = useNotes(card.id)
  const add = useAddNote(buildId, card.id)
  const [text, setText] = useState('')
  const send = (): void => {
    add.mutate(text.trim(), {
      onSuccess: () => setText(''),
      onError: (error) => toast.error(cobuildError(error).title, { description: cobuildError(error).hint }),
    })
  }
  return (
    <Section title="留言">
      {writable && (
        <form className="flex gap-2" onSubmit={(event) => { event.preventDefault(); if (text.trim() !== '' && !add.isPending) send() }}>
          <Input aria-label="留言" value={text} maxLength={NOTE_MAX} onChange={(event) => setText(event.target.value)} />
          <Button type="submit" disabled={text.trim() === '' || add.isPending}>{add.isPending && <Spinner />} 发</Button>
        </form>
      )}
      {notes.isPending ? <div className="flex min-h-9 items-center"><Spinner className="size-3.5" /></div>
        : notes.error ? <ErrorState compact error={notes.error} onRetry={() => void notes.refetch()} />
          : notes.data.length === 0 ? <Quiet>还没有留言</Quiet>
            : (
              <ul className="space-y-2">
                {notes.data.map((note) => (
                  <li key={note.id} className="rounded-xl bg-muted/60 px-3 py-2">
                    <p className="text-sm whitespace-pre-wrap break-words">{note.text}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{note.by} · {formatRelative(note.at)}</p>
                  </li>
                ))}
              </ul>
            )}
    </Section>
  )
}

function CardBody({ detail, card }: { detail: Detail; card: Card }) {
  const { build, mine } = detail
  const navigate = useNavigate()
  const claim = useClaim(build.id)
  const like = useLike(build.id)
  const live = build.status === 'live'
  const shown = cardState(card)
  const state = CARD_STATUS[shown]
  const holding = mine?.cardId === card.id
  // One card per build at a time; an open trial card reads as playable and is never claimed.
  const claimable = live && shown === 'open' && mine === null
  const fail = (error: unknown): void => { toast.error(cobuildError(error).title, { description: cobuildError(error).hint }) }
  const submissions = detail.submissions.filter((one) => one.cardId === card.id)
  return (
    <>
      <div className="space-y-2">
        <Heading>{card.title}</Heading>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Tag tone={state.tone}>{state.text}</Tag>
          <span>{CARD_TYPE[card.type]}</span>
          <span>{card.size} · {card.points} 点</span>
          {card.core && <Tag>核心</Tag>}
          {card.needsVote && <Tag>要投票</Tag>}
          {card.needsDep && <Tag>要加依赖</Tag>}
        </div>
        <p className="text-xs text-muted-foreground break-words">
          {card.proposer} 提的{card.claimant !== null && !holding ? ` · ${card.claimant} 在做` : ''}
        </p>
      </div>
      {holding && mine && <MineStrip buildId={build.id} mine={mine} card={card} />}
      <div className="flex gap-2">
        {claimable && (
          <Button
            data-claim
            disabled={claim.isPending}
            onClick={() => claim.mutate(card.id, { onSuccess: (made) => void navigate(`/side/${made.sideTaskId}`), onError: fail })}
          >
            {claim.isPending && <Spinner />} 认领
          </Button>
        )}
        <Button data-like variant="outline" aria-label="点赞" disabled={!live || like.isPending} onClick={() => like.mutate(card.id, { onError: fail })}>
          <ThumbsUpRow /> <span>{card.likes}</span>
        </Button>
      </div>
      <Section title="要做成什么"><p className="text-sm whitespace-pre-wrap break-words">{card.goal}</p></Section>
      <Section title="怎么算做完"><p className="text-sm whitespace-pre-wrap break-words">{card.acceptance}</p></Section>
      {card.paths.length > 0 && (
        <Section title="能改的地方">
          <ul className="space-y-1 font-mono text-xs break-all">{card.paths.map((one) => <li key={one}>{one}</li>)}</ul>
        </Section>
      )}
      {submissions.length > 0 && (
        <Section title="提交">
          <div className="space-y-2">{submissions.map((one) => <SubmissionRow key={one.id} buildId={build.id} submission={one} card={undefined} />)}</div>
        </Section>
      )}
      <Notes buildId={build.id} card={card} writable={live} />
    </>
  )
}

export function CobuildCardPage() {
  const { id = '', cardId = '' } = useParams()
  const detail = useBuild(id)
  const card = detail.data?.cards.find((one) => one.id === cardId)
  const share = detail.data?.build.shareToken
  return (
    <Shell title="任务卡" state={detail} onRetry={() => void detail.refetch()} action={card?.type === 'trial' && share ? <SeeWork token={share} /> : undefined}>
      {() => (card ? <CardBody detail={detail.data!} card={card} /> : <ErrorState copy={{ code: 'not_found', title: '没有这张卡', hint: '它可能已经被合并到别的卡里，回任务板看看。', detail: undefined }} />)}
    </Shell>
  )
}
