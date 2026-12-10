import { useEffect, useRef, useSyncExternalStore, type RefObject } from 'react'

/**
 * On a phone every page scrolls the document itself (see the end of
 * styles.css for why); on a computer a list scrolls inside its own box, and
 * so does a conversation's on a phone while something is typed into. Whatever
 * reads or moves a list's position goes through `scrollerOf`, so the same
 * code serves both.
 */
export const PAGE_SCROLL = '(max-width: 767px)'

function query(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(PAGE_SCROLL) : null
}

let typing = false
const typists = new Set<() => void>()

/** Something is typed into, from its focus until the keyboard has gone; features/shell/screen.ts is the one that knows. */
export function setTyping(next: boolean): void {
  if (next === typing) return
  typing = next
  for (const notify of typists) notify()
}

export function pageScrolls(): boolean {
  return (query()?.matches ?? false) && !typing
}

/** Whether the document scrolls; listeners set up on one side must be set up again on the other. */
export function usePageScroll(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const list = query()
      list?.addEventListener?.('change', notify)
      typists.add(notify)
      return () => {
        list?.removeEventListener?.('change', notify)
        typists.delete(notify)
      }
    },
    pageScrolls,
    () => false,
  )
}

/** A list's scroll position and the part of the screen it shows through, the same shape as an element's. */
export interface Scroller {
  scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
  scrollTo: (options: ScrollToOptions) => void
  /** The band of the screen the list shows through, in viewport coordinates. */
  frame: () => { top: number; bottom: number }
  /** How much of that band's bottom is under the bars fixed over it. */
  under: () => number
  /** Where the list's scroll events arrive. */
  target: EventTarget
  /** The root for an IntersectionObserver over the list's rows. */
  root: Element | null
}

const root = (): HTMLElement => (document.scrollingElement as HTMLElement | null) ?? document.documentElement

const PAGE: Scroller = {
  get scrollTop() {
    return root().scrollTop
  },
  set scrollTop(value: number) {
    root().scrollTop = value
  },
  get scrollHeight() {
    return root().scrollHeight
  },
  // iOS keeps the bottom of the layout here while the keyboard is up, and lets the document scroll that far.
  get clientHeight() {
    return window.innerHeight
  },
  scrollTo: (options) => window.scrollTo(options),
  frame: () => {
    const view = window.visualViewport
    return view ? { top: view.offsetTop, bottom: view.offsetTop + view.height } : { top: 0, bottom: window.innerHeight }
  },
  under: () => {
    const style = getComputedStyle(document.documentElement)
    return (parseFloat(style.getPropertyValue('--dock')) || 0) + (parseFloat(style.getPropertyValue('--tabs')) || 0)
  },
  // Read when used: features/shell/screen.ts loads this module where there is no window (test/routes.test.ts).
  get target() {
    return window
  },
  root: null,
}

function box(node: HTMLElement): Scroller {
  return {
    get scrollTop() {
      return node.scrollTop
    },
    set scrollTop(value: number) {
      node.scrollTop = value
    },
    get scrollHeight() {
      return node.scrollHeight
    },
    get clientHeight() {
      return node.clientHeight
    },
    scrollTo: (options) => node.scrollTo(options),
    frame: () => {
      const rect = node.getBoundingClientRect()
      return { top: rect.top, bottom: rect.bottom }
    },
    under: () => 0,
    target: node,
    root: node,
  }
}

/** What `list` scrolls with: the document on a phone, its own box on a computer. */
export function scrollerOf(list: HTMLElement): Scroller {
  return pageScrolls() ? PAGE : box(list)
}

/** An IntersectionObserver margin that leaves out `top` pixels and whatever is fixed over the bottom. */
export function marginOf(scroller: Scroller, top = 0, bottom = 0): string {
  return `${-Math.round(top)}px 0px ${-Math.round(bottom + scroller.under())}px 0px`
}

/**
 * Calls back when the list's own box or the space it shows through changes
 * size: a phone's toolbar folding, the keyboard, a bar fixed at the bottom
 * growing. Rows coming and going are the caller's own business.
 */
export function watchFrame(list: HTMLElement, run: () => void): () => void {
  if (!pageScrolls()) {
    if (typeof ResizeObserver === 'undefined') return () => undefined
    const watch = new ResizeObserver(() => run())
    watch.observe(list)
    return () => watch.disconnect()
  }
  const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => run())
  watch?.observe(document.documentElement)
  window.addEventListener('resize', run)
  return () => {
    watch?.disconnect()
    window.removeEventListener('resize', run)
  }
}

/** Runs `onScroll` on every scroll of the list in `viewport`, wherever its scroll events arrive; `mounted` changes when the list comes or goes. */
export function useListScroll(viewport: RefObject<HTMLElement | null>, onScroll: (scroller: Scroller) => void, mounted: unknown = true): void {
  const page = usePageScroll()
  const latest = useRef(onScroll)
  latest.current = onScroll
  useEffect(() => {
    const node = viewport.current
    if (!node) return
    const scroller = scrollerOf(node)
    const run = (): void => {
      // A scroll of the other one, sent as the list moved into or out of its own box.
      if (scrollerOf(node).target !== scroller.target) return
      latest.current(scroller)
    }
    scroller.target.addEventListener('scroll', run, { passive: true })
    return () => scroller.target.removeEventListener('scroll', run)
  }, [viewport, page, mounted])
}
