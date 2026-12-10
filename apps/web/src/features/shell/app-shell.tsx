import { useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { Outlet, useLocation } from 'react-router'

import { preload, type Loader } from '@/lib/retryable'
import { PageLoading } from '@/components/step-eyes'
import { MobileTabs } from '@/features/agents/shell'
import { useIsMobile } from '@/hooks/use-media'

import { Docked } from './docked'
import { useKeyboard } from './screen'
import { FrameContext, PAGE_AREA, PAGE_AREA_SELECTOR, tabFor, useFrameHeight, type Frame } from './frame'

/**
 * Everything behind the sign-in shares this one frame. A page switch swaps
 * only the outlet: the tab bar keeps its place and its state.
 */
export function AppShell({ warm }: { warm: Loader[] }) {
  const mobile = useIsMobile()
  const tab = tabFor(useLocation().pathname)
  // The keyboard needs the room the tab bar takes.
  const keyboard = useKeyboard()
  const framed = mobile && tab !== null
  const frame = useMemo<Frame>(() => ({ framed }), [framed])

  // The tab pages are one tap away: fetch their code while nothing else is
  // going on, so the tap does not wait on the network.
  useEffect(() => {
    const network = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
    // Offline, every fetch would fail; the page tries again when it is opened.
    // A slow radio has no spare bandwidth before the current page is useful.
    if (network?.saveData || ['slow-2g', '2g', '3g'].includes(network?.effectiveType ?? '') || !navigator.onLine) return
    const run = (): void => warm.forEach((load) => preload(load))
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(run, { timeout: 4000 })
      return () => window.cancelIdleCallback(id)
    }
    const timer = window.setTimeout(run, 1500)
    return () => window.clearTimeout(timer)
  }, [warm])

  // Pages without the bar lay themselves out against the screen, some by
  // scrolling the document, so the wrappers step out of the layout for them.
  return (
    <FrameContext.Provider value={frame}>
      <div className={framed ? 'flex h-dvh flex-col' : 'contents'}>
        <div {...(framed ? PAGE_AREA : {})} className={framed ? 'relative min-h-0 flex-1' : 'contents'}>
          <Outlet />
        </div>
        {framed && !keyboard && (
          <Docked tabs className="px-page pt-1 pb-[max(0.375rem,env(safe-area-inset-bottom))]">
            <MobileTabs active={tab} />
          </Docked>
        )}
      </div>
    </FrameContext.Provider>
  )
}

/**
 * The next page's code is slow to arrive: the eyes cover the page area of the
 * page still on screen, and the tab bar or the rail beside it does not move.
 * A page with nothing beside it (a phone page without the bar, the help page
 * of someone signed out) is covered whole.
 */
export function Waiting() {
  const area = document.querySelector(PAGE_AREA_SELECTOR)
  if (area) return createPortal(<PageLoading className="absolute inset-0 z-40 bg-background" />, area)
  return <PageLoading className="fixed inset-0 z-40 bg-background" />
}

/** A page whose code is still on the way: the eyes in the content area, the frame untouched. */
export function ContentLoading() {
  return <PageLoading className={useFrameHeight()} />
}
