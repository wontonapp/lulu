import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react'

import { ArrowLeft } from '@/components/icons'
import { LinkStatus } from '@/components/network-status'
import { useBack } from '@/lib/back'
import { cn } from '@/lib/utils'

/** Every control in a top bar: round, a 44 px target for a thumb and 36 for a pointer, around a 20 px icon. */
export const BAR_BUTTON =
  "grid size-11 shrink-0 place-items-center rounded-full text-foreground/80 hover:bg-muted hover:text-foreground md:size-9 [&_svg:not([class*='size-'])]:size-5 md:[&_svg:not([class*='size-'])]:size-[18px]"

/** A worded control in a top bar: 36 px tall, and a 44 px target around it for a thumb. */
export const BAR_PILL = "relative h-9 gap-1 rounded-full px-3 after:absolute after:-inset-1 after:content-[''] md:h-8 md:after:hidden"

/** The title of a top bar, and the line of state under it when there is one. */
export const BAR_TITLE = 'min-w-0 truncate text-base font-semibold md:text-sm md:font-medium'
export const BAR_SUBTITLE = 'block truncate text-[13px] text-muted-foreground md:text-[11px]'

/**
 * The row of a top bar: under the status bar, 52 px for 44 px controls, no
 * rule under it. The page's own background shows through, so on a phone that
 * draws under the status bar there is no band of another colour up there.
 */
const BAR = 'flex h-(--bar) shrink-0 items-center gap-1 px-1.5 pt-[env(safe-area-inset-top)] md:px-3'

/** The back control of every page that is not a tab root; where it lands is decided in `lib/back`. */
export function BackButton({ className, up }: { className?: string; up?: string }) {
  const back = useBack(up)
  return (
    <button type="button" onClick={back} data-back aria-label="返回" className={cn(BAR_BUTTON, className)}>
      <ArrowLeft />
    </button>
  )
}

/** Top bar of a page below the tab roots: back on the left, the title, then whatever the page adds on the right. */
export function PageHeader({ title, titleRef, up, className, children }: { title: ReactNode; titleRef?: Ref<HTMLHeadingElement>; up?: string; className?: string; children?: ReactNode }) {
  return (
    <header className={cn(BAR, className)}>
      <BackButton {...(up ? { up } : {})} />
      <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={cn(BAR_TITLE, 'outline-none')}>{title}</h1>
      {children !== undefined && <div className="bar-end ml-auto flex shrink-0 items-center gap-1 pr-1.5 md:pr-0">{children}</div>}
      <LinkStatus {...(children === undefined ? { className: 'ml-auto' } : {})} />
    </header>
  )
}

/**
 * A top bar over a list that scrolls under it. What passes under blurs and
 * fades out towards the top of the screen instead of meeting a painted band.
 * Rows the page hangs under the bar (`below`) float with it; the bar's whole
 * height is kept in `--top` on its parent, and the list leaves that much
 * free at its top (`TOP_ROOM`).
 */
export function FloatingBar({ below, className, children }: { below?: ReactNode; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = box.current
    const page = node?.parentElement
    if (!node || !page) return
    const measure = (): void => page.style.setProperty('--top', `${node.offsetHeight}px`)
    measure()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    watch?.observe(node)
    return () => {
      watch?.disconnect()
      page.style.removeProperty('--top')
    }
  }, [])
  return (
    <div ref={box} className="pointer-events-none absolute inset-x-0 top-0 z-20">
      <div aria-hidden className="veil veil-bar" />
      <header className={cn(BAR, 'pointer-events-auto relative', className)}>
        {children}
        <LinkStatus />
      </header>
      {below !== undefined && <div className="pointer-events-auto relative">{below}</div>}
    </div>
  )
}

/** Top padding of a list under a `FloatingBar`, so its first line starts below the bar. */
export const TOP_ROOM = 'pt-[calc(var(--top,var(--bar))+0.5rem)]'
/** Scroll margin of a line jumped to in such a list, so it does not land under the bar. */
export const TOP_MARGIN = 'scroll-mt-[calc(var(--top,var(--bar))+0.5rem)]'

/** The same bar on a page that scrolls the document: it stays at the top over the page, which fades out under it. */
export function StickyHeader({ title, width = 'max-w-3xl', children }: { title: ReactNode; width?: string; children?: ReactNode }) {
  return (
    <div className="sticky top-0 z-10">
      <div aria-hidden className="veil veil-bar" />
      <PageHeader title={title} className={cn('relative mx-auto', width)}>{children}</PageHeader>
    </div>
  )
}
