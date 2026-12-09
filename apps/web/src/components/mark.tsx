import { cn } from '@/lib/utils'

/** The mark: the shared Zing SVG, so the logo lives in one file and the brand
 * module (which pulls the avatar) stays out of the entry graph. */
export function Mark({ className }: { className?: string }) {
  return (
    <img src="/icon.svg" alt="" aria-hidden draggable={false} width={28} height={28} loading="eager" decoding="sync" className={cn('inline-block size-7 shrink-0 select-none rounded-lg dark:brightness-[0.88]', className)} />
  )
}
