import type { ActivityStep as WireStep } from '@cellar/shared'
import { useQuery } from '@tanstack/react-query'
import { useLayoutEffect, useRef, useState } from 'react'

import { ErrorState } from '@/components/error-state'
import { Brain, ChevronRight, ListChecksRow } from '@/components/icons'
import { Spinner } from '@/components/ui/spinner'
import { api } from '@/lib/api'
import { processLabel } from '@/lib/tools'
import { cn } from '@/lib/utils'

import type { Round } from './model'
import { activityStep, groupSteps } from './status-steps'
import { StepLines } from './step-lines'

const ROW = 'flex max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground'

/** Thinking is only held for rounds this page watched; history carries the steps alone. */
function Thoughts({ text, onGrown }: { text: string; onGrown: () => void }) {
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    if (open) onGrown()
  }, [open, onGrown])
  return (
    <div data-round-thoughts>
      <button type="button" aria-expanded={open} data-kubai-trigger className={cn(ROW, '-ml-2', open && 'text-foreground')} onClick={() => setOpen((value) => !value)}>
        <Brain aria-hidden className="size-3.5 shrink-0" />
        <span>想了什么</span>
        <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} />
      </button>
      {open && <p className="scrollbar-thin mb-1.5 ml-[1.375rem] max-h-[22rem] overflow-y-auto border-l border-foreground/10 pl-3 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{text}</p>}
    </div>
  )
}

function Steps({ taskId, roundId, used, onGrown }: { taskId: string; roundId: string; used: number; onGrown: () => void }) {
  const steps = useQuery({
    // Steps only ever get added, so the count says when to read again; a
    // finished round's count, and so its list, no longer changes.
    queryKey: ['round-steps', taskId, roundId, used],
    queryFn: () => api<{ steps: WireStep[] }>(`/api/tasks/${encodeURIComponent(taskId)}/rounds/${encodeURIComponent(roundId)}/steps`),
    staleTime: Infinity,
    retry: false,
    placeholderData: (previous) => previous,
  })
  const shown = steps.isPending ? 'wait' : steps.isError ? 'failed' : steps.data.steps.length
  useLayoutEffect(onGrown, [shown, onGrown])
  if (steps.isPending) return <div className="flex min-h-9 items-center"><Spinner className="size-3.5" /></div>
  if (steps.isError) return <ErrorState compact error={steps.error} onRetry={() => void steps.refetch()} className="py-1.5" />
  return <StepLines groups={groupSteps(steps.data.steps.map(activityStep))} />
}

function Entry({ taskId, round, used, thoughts }: { taskId: string | null; round: Round; used: number; thoughts: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // The newest round sits against the input; what opens below the line would
  // land behind it. Nearest: a block already in view does not move.
  // Braces: newer Chromium returns a promise here, and an effect that returns
  // one takes it for its clean-up.
  const reveal = useRef((): void => {
    box.current?.scrollIntoView({ block: 'nearest' })
  }).current
  useLayoutEffect(() => {
    if (open) reveal()
  }, [open, reveal])
  return (
    <div ref={box} data-round-process className="mt-2 scroll-mb-3">
      <button type="button" aria-expanded={open} data-kubai-trigger className={cn(ROW, '-ml-2', open && 'bg-muted/70 text-foreground')} onClick={() => setOpen((value) => !value)}>
        <ListChecksRow aria-hidden className="size-3.5 shrink-0" />
        <span>{processLabel(used)}</span>
        <ChevronRight className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <div className="mt-1 mb-1 ml-1.5 max-w-md border-l pl-3">
          {thoughts !== '' && <Thoughts text={thoughts} onGrown={reveal} />}
          {used > 0 && taskId && <Steps taskId={taskId} roundId={round.id} used={used} onGrown={reveal} />}
        </div>
      )}
    </div>
  )
}

/**
 * The way into how a round got, or is getting, to its answer: one small line,
 * closed until asked, while it runs as much as afterwards.
 */
export function RoundProcess({ taskId, round }: { taskId: string | null; round: Round }) {
  if (!round.process) return null
  const used = round.process.tools.length
  const thoughts = round.process.steps.filter((step) => step.key === 'reasoning').map((step) => step.text.trim()).filter(Boolean).join('\n\n')
  if (used === 0 && thoughts === '') return null
  return <Entry taskId={taskId} round={round} used={used} thoughts={thoughts} />
}
