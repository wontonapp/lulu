import { ChevronUp } from '@/components/icons'
import { useEffect, useState } from 'react'

import type { PlanStep } from '@/lib/types'

import { planProgress, StepIcon } from './plan-card'

/**
 * Whether the newest in-thread plan card is on screen. The card lives deep in
 * the assistant-ui message tree, so find it by attribute instead of threading
 * a ref through the runtime.
 */
function usePlanCardOnScreen(): boolean {
  const [onScreen, setOnScreen] = useState(true)
  useEffect(() => {
    let observed: Element | null = null
    let frame = 0
    const io = new IntersectionObserver((entries) => {
      const last = entries[entries.length - 1]
      if (last) setOnScreen(last.isIntersecting)
    })
    const attach = (): void => {
      frame = 0
      const cards = document.querySelectorAll('[data-plan-card]')
      const card = cards[cards.length - 1] ?? null
      if (card === observed) return
      if (observed) io.unobserve(observed)
      observed = card
      if (card) io.observe(card)
      else setOnScreen(false)
    }
    attach()
    const mo = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(attach)
    })
    mo.observe(document.body, { childList: true, subtree: true })
    return () => {
      mo.disconnect()
      io.disconnect()
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
  return onScreen
}

/** Compact progress above the composer once the plan card has scrolled away. */
export function PinnedPlan({ steps }: { steps: PlanStep[] }) {
  const onScreen = usePlanCardOnScreen()
  const { done, total, current } = planProgress(steps)
  if (onScreen || total === 0 || !current) return null
  const index = steps.indexOf(current)
  return (
    <button
      type="button"
      onClick={() => {
        const cards = document.querySelectorAll('[data-plan-card]')
        cards[cards.length - 1]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }}
      className="mb-2 flex w-full items-center gap-2.5 rounded-lg border bg-card px-3 py-2 text-left text-[13px] shadow-xs transition-colors animate-in fade-in slide-in-from-bottom-1 hover:bg-muted/50"
    >
      <StepIcon status={current.status} />
      <span className="font-mono text-xs text-muted-foreground">
        {index + 1}/{total}
      </span>
      <span className="min-w-0 flex-1 truncate">{current.title}</span>
      <span className="relative hidden h-1 w-16 overflow-hidden rounded-full bg-muted sm:block">
        <span className="absolute inset-y-0 left-0 rounded-full bg-ok transition-[width] duration-500" style={{ width: `${Math.round((done / total) * 100)}%` }} />
      </span>
      <ChevronUp className="size-4 text-muted-foreground" />
    </button>
  )
}
