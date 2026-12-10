import { useCallback, useEffect, useId, useRef } from 'react'

/**
 * A full-screen view that has no address of its own (a preview, the picture
 * viewer, the computer tab) still owns one history entry while it is open, so
 * the browser back, the phone's edge swipe and the view's own back control all
 * close the view instead of leaving the page underneath it.
 *
 * The entry copies the router's state and adds `overlay`. Its `idx` is one
 * more than the page's, as a router push would make it: a link that replaces
 * the entry keeps that number, and `useBack` counts on it to know the page
 * below is still there. It stays free of the router so it also works in a
 * viewer that is rendered on its own.
 */

/** Overlays that are mounted right now; an `overlay` key outside this set belongs to a view that is gone. */
const live = new Set<string>()

const entryKey = (): unknown => (window.history.state as { overlay?: unknown } | null)?.overlay

/** Keys carry this per load: a key saved in an entry from an earlier load must never match a view of this one. */
const loadId = Math.random().toString(36).slice(2)

// An entry whose view is gone (a link inside the view moved on to another
// route, or the user went forward onto it) shows the page below it. Landing on
// one steps on, so one back always means one visible step.
// A reload while a view was open lands on such an entry too, and no popstate
// comes for it.
if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    const key = entryKey()
    if (typeof key === 'string' && !live.has(key)) window.history.back()
  })
  if (typeof entryKey() === 'string') window.history.back()
}

export interface OverlayHistory {
  /** The view's own back/close control: pops its entry, which closes it through the popstate listener. */
  close: () => void
  /** Whether the current entry is this view's. A link that leaves for another route replaces it then, so no dead entry stays behind. */
  onTop: () => boolean
}

export function useOverlayHistory(active: boolean, onClose: () => void): OverlayHistory {
  const key = `${loadId}${useId()}`
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const popping = useRef(false)

  useEffect(() => {
    if (!active) return
    popping.current = false
    const below = window.history.state as { idx?: unknown } | null
    const current = entryKey()
    // An entry left by a view that is gone (one preview replaced by another in
    // the same commit) is reused, or the next back would land on it and show
    // nothing new.
    if (typeof current === 'string' && !live.has(current)) window.history.replaceState({ ...below, overlay: key }, '')
    else window.history.pushState({ ...below, overlay: key, ...(typeof below?.idx === 'number' ? { idx: below.idx + 1 } : {}) }, '')
    live.add(key)
    const onPop = (): void => {
      if (entryKey() !== key) closeRef.current()
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      live.delete(key)
      // Closed by its parent while its entry is still on top (not by a back
      // step, not by a route change that already moved on). Deferred so a
      // view that takes over the entry in the same commit keeps it.
      // A back already on its way (the view's own close) must not get a second one.
      queueMicrotask(() => {
        if (popping.current || live.has(key) || entryKey() !== key) return
        popping.current = true
        window.history.back()
      })
    }
  }, [active, key])

  const close = useCallback(() => {
    if (entryKey() !== key) {
      closeRef.current()
      return
    }
    // A second tap before the first pop lands must not pop the page below too.
    if (popping.current) return
    popping.current = true
    window.history.back()
  }, [key])

  const onTop = useCallback(() => entryKey() === key, [key])

  return { close, onTop }
}
