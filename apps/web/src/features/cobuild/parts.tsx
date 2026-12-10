import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { ErrorDetails, ErrorState } from '@/components/error-state'
import { ExternalLink } from '@/components/icons'
import { BAR_PILL, PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { RailShell } from '@/features/agents/rail-shell'
import { Tag } from '@/features/pets/ui'
import { useNow } from '@/hooks/use-now'
import { formatDuration, formatTime } from '@/lib/format'
import { cn } from '@/lib/utils'

import { useFreshOnReturn } from './data'
import { MODE, cobuildError } from './labels'
import type { BuildMode, BuildStatus } from './types'

/** The frame of every page under 共建, the same as the other pages under 我的: back and title on top, one column, and the three states a read can be in. */
export function Shell({ title, action, state, onRetry, children }: { title: ReactNode; action?: ReactNode; state: { isPending: boolean; error: unknown }; onRetry: () => void; children: () => ReactNode }) {
  useFreshOnReturn()
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-2xl flex-col">
        <PageHeader title={title}>{action}</PageHeader>
        <div className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pt-4 pb-8 md:px-6">
          {state.isPending ? (
            <div className="space-y-3" aria-busy="true">
              <Skeleton className="h-24 rounded-xl" />
              <Skeleton className="h-24 rounded-xl" />
            </div>
          ) : state.error ? (
            <ErrorState copy={cobuildError(state.error)} error={state.error} onRetry={onRetry} />
          ) : (
            children()
          )}
        </div>
      </div>
    </RailShell>
  )
}

/** The build's published page, from the top bar. */
export function SeeWork({ token }: { token: string }) {
  return <Button asChild size="sm" variant="outline" className={BAR_PILL}><Link to={`/v/${token}`}><ExternalLink /> 看成品</Link></Button>
}

/** A refused write, read next to the control that was pressed: what happened, what to do, the code folded away. */
export function InlineError({ error }: { error: unknown }) {
  const copy = cobuildError(error)
  return (
    <div role="alert" className="space-y-1 text-sm">
      <p className="text-destructive">{copy.title}。{copy.hint}</p>
      <ErrorDetails detail={copy.detail} />
    </div>
  )
}

/** The heading of a page whose bar carries only what kind of page it is: a long title wraps here instead of being cut off in the bar. */
export function Heading({ children }: { children: ReactNode }) {
  return <h2 className="text-lg font-semibold break-words">{children}</h2>
}

/** Time left until `iso`, ticking; the clock time once it has passed. */
export function Until({ iso, className }: { iso: string; className?: string }) {
  const end = Date.parse(iso)
  const now = useNow(end > Date.now(), 1000)
  const left = end - now
  return <span className={cn('tabular-nums', className)} title={formatTime(iso)}>{left > 0 ? `还剩 ${formatDuration(left)}` : `${formatTime(iso)} 截止`}</span>
}

export function BuildState({ status, mode, closesAt }: { status: BuildStatus; mode: BuildMode; closesAt: string | null }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <Tag tone={status === 'live' ? 'ok' : 'muted'}>{status === 'live' ? '进行中' : status === 'draft' ? '还没开题' : '已收官'}</Tag>
      <span>{MODE[mode]}</span>
      {status === 'live' && closesAt && <Until iso={closesAt} />}
    </span>
  )
}

/** Points made against the goal; a build without a goal has no bar. */
export function Points({ progress, goal }: { progress: number; goal: number }) {
  if (goal <= 0) return null
  return (
    <div className="flex items-center gap-2">
      <Progress value={Math.min(100, (progress / goal) * 100)} aria-label="进度" />
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{progress} / {goal}</span>
    </div>
  )
}

export function Portrait({ src, name, className }: { src: string | null; name: string; className?: string }) {
  return src
    ? <img src={src} alt={name} title={name} className={cn('size-6 shrink-0 rounded-full bg-muted object-cover', className)} />
    : <span title={name} className={cn('grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[10px] text-muted-foreground', className)}>{name.slice(0, 1)}</span>
}

export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

export function Quiet({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-sm text-muted-foreground">{children}</p>
}
