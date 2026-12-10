import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { useLocation } from 'react-router'

import { PAGE_AREA, useFrameHeight } from '@/features/shell/frame'
import { useIsMobile } from '@/hooks/use-media'

import { Retryable } from '@/lib/retryable'
import { Skeleton } from '@/components/ui/skeleton'

// The rail pulls the agent's avatar, status and chat list; pages keep their own
// content visible while it loads.
const loadRail = () => import('./agent-rail').then((m) => ({ default: m.AgentRail }))
const railFallback = <div className="space-y-2 p-3"><Skeleton className="h-16" /><Skeleton className="h-8" /><Skeleton className="h-8" /></div>

/** Every way a reader starts scrolling by hand; dragging the scrollbar is a pointerdown and nothing else. */
const MOVES = ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const
const GIVE_UP_MS = 3000

/** How far down each history entry was left, for this visit. */
const spots = new Map<string, number>()

/**
 * The column scrolls instead of the document, so it has to do what the
 * document did for free: take the keys right after a page opens, and come
 * back to where it was left.
 */
function usePageColumn() {
  const column = useRef<HTMLDivElement>(null)
  const { key } = useLocation()
  const restoring = useRef(false)
  useLayoutEffect(() => {
    const node = column.current
    if (!node) return
    const want = spots.get(key) ?? 0
    node.scrollTop = want
    if (node.scrollTop >= want) return
    // The list is still loading: follow it down until the spot exists. The
    // reader moving first ends it, and so does time: a list that came back
    // shorter never reaches the spot and must not be held to it.
    restoring.current = true
    const done = (): void => {
      restoring.current = false
      grow.disconnect()
      clearTimeout(giveUp)
    }
    const giveUp = setTimeout(done, GIVE_UP_MS)
    const grow = new ResizeObserver(() => {
      node.scrollTop = want
      if (node.scrollTop >= want) done()
    })
    for (const child of node.children) grow.observe(child)
    for (const type of MOVES) node.addEventListener(type, done, { once: true, passive: true })
    return () => {
      done()
      for (const type of MOVES) node.removeEventListener(type, done)
    }
  }, [key])
  useEffect(() => {
    const node = column.current
    // Focus left on the rail or nowhere would send PageDown and Space to an element that cannot scroll.
    if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true })
  }, [key])
  const onScroll = (): void => {
    if (column.current && !restoring.current) spots.set(key, column.current.scrollTop)
  }
  return { ref: column, onScroll, tabIndex: -1 }
}

/** Pages outside a conversation keep the agent rail on desktop; on phones the shell adds the tabs. */
export function RailShell({ children }: { children: ReactNode }) {
  const mobile = useIsMobile()
  const height = useFrameHeight()
  const column = usePageColumn()
  if (mobile) return <div className={height}>{children}</div>
  return (
    <div className="flex h-dvh">
      <aside className="w-64 shrink-0 border-r">
        <Retryable load={loadRail} fallback={railFallback} compact />
      </aside>
      {/* The page scrolls inside this column, so a wait covers what is on screen however far down the page is. */}
      <main {...PAGE_AREA} className="relative min-w-0 flex-1">
        <div {...column} className="scrollbar-thin h-full overflow-y-auto outline-none">{children}</div>
      </main>
    </div>
  )
}
