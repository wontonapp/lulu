import type { ReactNode } from 'react'

import { ErrorDetails, ErrorState } from '@/components/error-state'
import { PageHeader } from '@/components/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { RailShell } from '@/features/agents/rail-shell'

import { bountyError } from './errors'

/** The one skeleton of every bounty page: back and title on top, the page scrolling under it. */
export function BountyFrame({ title, end, children }: { title: ReactNode; end?: ReactNode; children: ReactNode }) {
  return (
    <RailShell>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col">
        <PageHeader title={title} className="pr-2.5 md:pr-6">{end}</PageHeader>
        <main className="scrollbar-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pt-4 pb-8 md:px-6">{children}</main>
      </div>
    </RailShell>
  )
}

export function Waiting() {
  return (
    <div className="space-y-2" aria-busy="true">
      <Skeleton className="h-20" />
      <Skeleton className="h-20" />
    </div>
  )
}

/** A failed read: one plain sentence, retry, and the code folded away. */
export function Failed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return <ErrorState copy={bountyError(error)} error={error} onRetry={onRetry} />
}

/** A refused action, read next to the button that was pressed. */
export function InlineError({ error }: { error: unknown }) {
  const copy = bountyError(error)
  return (
    <div role="alert" className="space-y-1 text-sm">
      <p className="text-destructive">{copy.title}。{copy.hint}</p>
      <ErrorDetails detail={copy.detail} />
    </div>
  )
}
