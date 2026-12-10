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
export const BAR_TITLE_TEXT = 'min-w-0 text-base font-semibold md:text-sm md:font-medium'
/** A single block line: the ellipsis only draws on a block box, so a title that is a flex row wraps its text in an inner `truncate` and uses `BAR_TITLE_TEXT`. */
export const BAR_TITLE = `${BAR_TITLE_TEXT} truncate`
export const BAR_SUBTITLE = 'block truncate text-[13px] text-muted-foreground md:text-[11px]'

/** The row of a top bar: 52 px for 44 px controls, no rule under it, no fill of its own. */
const BAR = 'flex h-(--bar) shrink-0 items-center gap-1 px-1.5 md:px-3'

/** The back control of every page that is not a tab root; where it lands is decided in `lib/back`. */
export function BackButton({ className, up }: { className?: string; up?: string }) {
  const back = useBack(up)
  return (
    <button type="button" onClick={back} data-back aria-label="返回" className={cn(BAR_BUTTON, className)}>
      <ArrowLeft />
    </button>
  )
}

/**
 * Top bar of a page below the tab roots: back on the left, the title, then whatever the page adds on the right.
 * On a phone the title scrolls away with the page while back and the controls on the right stay (`[data-bar]` in styles.css).
 */
export function PageHeader({ title, titleRef, up, className, children }: { title: ReactNode; titleRef?: Ref<HTMLHeadingElement>; up?: string; className?: string; children?: ReactNode }) {
  return (
    <header data-bar className={cn(BAR, className)}>
      <BackButton {...(up ? { up } : {})} />
      <h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className={cn(BAR_TITLE, 'outline-none')}>{title}</h1>
      {children !== undefined && <div className="bar-end ml-auto flex shrink-0 items-center gap-1 pr-1.5 md:pr-0">{children}</div>}
      <LinkStatus {...(children === undefined ? { className: 'ml-auto' } : {})} />
    </header>
  )
}

/**
 * The top bar of a conversation, over a list that scrolls under it. On a
 * phone it stays clear and each control floats on its own glass (`[data-float-bar]`
 * in styles.css), the title (`data-bar-title`) included; on a computer it is a
 * plain bar. Rows the page hangs under the bar (`below`) float with it; the
 * bar's whole height is kept in `--top` on its parent, and the list leaves
 * that much free at its top (`TOP_ROOM`).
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
    <div ref={box} data-float-bar className="float-top pointer-events-none absolute inset-x-0 top-0 z-20">
      <header className={cn(BAR, 'pointer-events-auto relative md:bg-background', className)}>
        {children}
        <LinkStatus />
      </header>
      {below !== undefined && <div data-bar-below className="relative md:pointer-events-auto md:bg-background">{below}</div>}
    </div>
  )
}

/** Top padding of a list under a `FloatingBar`, so its first line starts below the bar. */
export const TOP_ROOM = 'pt-[calc(var(--top,var(--bar))+0.5rem)]'
/** Scroll margin of a line jumped to in such a list, so it does not land under the bar. */
export const TOP_MARGIN = 'scroll-mt-[calc(var(--top,var(--bar))+0.5rem)]'

/** The top bar of a page whose top is its own content (a wordmark, a badge) instead of a title. */
export function TopBar({ width = 'max-w-3xl', children }: { width?: string; children: ReactNode }) {
  return (
    <header data-bar className={cn(BAR, 'mx-auto gap-3', width)}>
      {children}
      <LinkStatus className="ml-auto" />
    </header>
  )
}
