import { cn } from '@/lib/utils'

/** One eye: a felt rectangle with a notch cut from its top-left corner. */
export const STEP_EYE = 'M2.9 0H7a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H1a1 1 0 0 1-1-1V3.1a1 1 0 0 1 1-1h.9V1a1 1 0 0 1 1-1Z'

/**
 * The mascots' step eyes. Used only where they say something: waiting on the
 * agent (`blink`).
 */
export function StepEyes({ blink, className, label }: { blink?: boolean; className?: string; label?: string }) {
  return (
    <svg
      viewBox="0 0 24 11"
      fill="currentColor"
      className={cn('h-[11px] w-6 shrink-0', blink && 'step-eyes-blink', className)}
      {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <path d={STEP_EYE} />
      <path d={STEP_EYE} transform="translate(16 0)" />
    </svg>
  )
}

/** Whole-area wait: the eyes blink in the middle, nothing else moves. */
export function PageLoading({ className }: { className?: string }) {
  return (
    <div className={cn('grid h-full min-h-40 place-items-center text-foreground/70', className)}>
      <StepEyes blink label="加载中" className="h-[14px] w-[30px]" />
    </div>
  )
}
