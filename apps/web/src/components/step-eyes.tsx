import { cn } from '@/lib/utils'

/* One eye: a felt rectangle with a notch cut from its top-left corner. */
const EYE = 'M2.9 0H7a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H1a1 1 0 0 1-1-1V3.1a1 1 0 0 1 1-1h.9V1a1 1 0 0 1 1-1Z'

/**
 * The mascots' step eyes. Used only where they say something: waiting on the
 * agent (`blink`), and the face of an agent that has no pet yet.
 */
export function StepEyes({ blink, className, label }: { blink?: boolean; className?: string; label?: string }) {
  return (
    <svg
      viewBox="0 0 24 11"
      fill="currentColor"
      className={cn('h-[11px] w-6 shrink-0', blink && 'step-eyes-blink', className)}
      {...(label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true })}
    >
      <path d={EYE} />
      <path d={EYE} transform="translate(16 0)" />
    </svg>
  )
}

/** A plain felt head with step eyes: the stand-in wherever a pet picture would be. */
export function PetPlaceholder({ className, label }: { className?: string; label?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={cn('size-full', className)} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <g fill="color-mix(in oklch, var(--foreground) 13%, var(--muted))">
        <circle cx="13.5" cy="17" r="6.5" />
        <circle cx="34.5" cy="17" r="6.5" />
        <ellipse cx="24" cy="28.5" rx="17" ry="13.5" />
      </g>
      <g fill="var(--foreground)" opacity="0.82" transform="translate(16.6 24) scale(0.62)">
        <path d={EYE} />
        <path d={EYE} transform="translate(16 0)" />
      </g>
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
