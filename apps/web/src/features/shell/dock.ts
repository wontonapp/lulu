import { cn } from '@/lib/utils'

/**
 * The capsule at the bottom of a page. The composer of every conversation and
 * the card search sit in the same place with the same height and corners, so
 * the thumb finds them without looking. Under it: a little room above the tab
 * bar, the home indicator when nothing else is below (`alone`), or 8 px over
 * the keyboard, where it also widens to 8 px from the screen's edges.
 */
export function dock({ alone = false, keyboard = false }: { alone?: boolean; keyboard?: boolean } = {}): string {
  return cn('mx-auto w-full shrink-0 px-page', keyboard ? 'px-2 pb-2' : alone ? 'pb-[max(0.5rem,env(safe-area-inset-bottom))]' : 'pb-2')
}

export const CAPSULE = 'rounded-[28px] border bg-card shadow-sm transition-colors focus-within:border-ring/50'

/** A press sinks a little and springs back; the spring is skipped for readers who asked for less motion. */
export const PRESS =
  'transition-transform duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] active:scale-[0.94] active:duration-75 motion-reduce:transition-none motion-reduce:active:scale-100'
