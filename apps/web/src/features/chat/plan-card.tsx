import { Check, ChevronDown, Minus } from '@/components/icons'
import { useRef, useState } from 'react'

import { TOP_MARGIN } from '@/components/page-header'
import { Spinner } from '@/components/ui/spinner'
import type { PlanStep } from '@/lib/types'
import { cn } from '@/lib/utils'

import { useThreadScrollAnchor } from './use-scroll-follow'

export function StepIcon({ status }: { status: PlanStep['status'] }) {
  if (status === 'done')
    return (
      <span className="grid size-4 place-items-center rounded-full bg-ok text-background">
        <Check className="size-2.5" strokeWidth={3.5} />
      </span>
    )
  if (status === 'running')
    return (
      <span className="grid size-4 place-items-center text-seal">
        <Spinner className="size-4" />
      </span>
    )
  if (status === 'skipped')
    return (
      <span className="grid size-4 place-items-center rounded-full bg-muted text-muted-foreground">
        <Minus className="size-2.5" strokeWidth={3} />
      </span>
    )
  return <span className="block size-4 rounded-full border-[1.5px] border-muted-foreground/40" />
}

export function planProgress(steps: PlanStep[]): { done: number; total: number; current: PlanStep | undefined } {
  return {
    done: steps.filter((s) => s.status === 'done' || s.status === 'skipped').length,
    total: steps.length,
    current: steps.find((s) => s.status === 'running') ?? steps.find((s) => s.status === 'pending'),
  }
}

export function PlanCard({ steps, defaultOpen = true, className }: { steps: PlanStep[]; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const preserveAnchor = useThreadScrollAnchor()
  const { done, total } = planProgress(steps)
  if (total === 0) return null
  const pct = Math.round((done / total) * 100)
  return (
    <div data-plan-card className={cn('my-3 overflow-hidden rounded-lg border bg-card', TOP_MARGIN, className)}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => preserveAnchor(buttonRef.current, () => setOpen((v) => !v))}
        className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm"
        aria-expanded={open}
      >
        <span className="font-medium">计划</span>
        <span className="relative h-1 flex-1 overflow-hidden rounded-full bg-muted">
          <span className="absolute inset-y-0 left-0 rounded-full bg-ok transition-[width] duration-500" style={{ width: `${pct}%` }} />
        </span>
        <span className="font-mono text-xs text-muted-foreground">
          {done}/{total}
        </span>
        <ChevronDown className={cn('size-4 text-muted-foreground transition-transform', !open && '-rotate-90')} />
      </button>
      {open && (
        <ol className="border-t px-3.5 py-2">
          {steps.map((step, index) => (
            <li key={step.id} className="flex gap-3 py-1.5">
              <span className="mt-0.5">
                <StepIcon status={step.status} />
              </span>
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block text-sm',
                    step.status === 'done' && 'text-muted-foreground',
                    step.status === 'skipped' && 'text-muted-foreground line-through',
                    step.status === 'running' && 'font-medium',
                  )}
                >
                  <span className="mr-2 font-mono text-xs text-muted-foreground">{String(index + 1).padStart(2, '0')}</span>
                  {step.title}
                </span>
                {step.detail && <span className="mt-0.5 block text-xs text-muted-foreground">{step.detail}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
