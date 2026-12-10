import { useLayoutEffect, useRef, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

/**
 * A bar at the bottom of a page that stays on screen: the composer of a
 * conversation, the tab bar. On a phone, where the document scrolls, it is
 * fixed over the bottom of the screen (the tab bar at the edge, the rest above
 * it, all of it above the keyboard; see `.docked` in styles.css) and leaves a
 * spacer of its height in the page, so the page still ends above it. On a
 * computer it is a plain block at the end of the page's column.
 */
export function Docked({ tabs = false, className, children }: { tabs?: boolean; className?: string; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null)
  const room = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = bar.current
    const spacer = room.current
    if (!node || !spacer) return
    const name = tabs ? '--tabs' : '--dock'
    const measure = (): void => {
      const height = `${node.offsetHeight}px`
      spacer.style.height = height
      document.documentElement.style.setProperty(name, height)
    }
    measure()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    // The tab bar's bottom padding is the safe area, which iOS can hand over
    // after the first layout (seen on a home-screen app's launch); only the
    // border box changes then.
    watch?.observe(node, { box: 'border-box' })
    return () => {
      watch?.disconnect()
      document.documentElement.style.removeProperty(name)
    }
  }, [tabs])
  return (
    <>
      <div ref={room} aria-hidden className="docked-room" />
      <div ref={bar} data-docked={tabs ? 'tabs' : ''} className={cn('docked', className)}>
        {children}
      </div>
    </>
  )
}
