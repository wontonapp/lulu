import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

import { useScreen } from '@/features/shell/screen'
import { scrollerOf, usePageScroll, watchFrame } from '@/features/shell/scroller'

import { placeToReturnTo, putRowBack, rowInView, savePlace, type Spot } from './keep-place'
import {
  INITIAL_FOLLOW_STATE,
  distanceFromBottom,
  isNearBottom,
  nextFollowOnScroll,
  readScrollMetrics,
  shouldFollowContent,
  shouldShowScrollButton,
  syncFollowAfterLayout,
  syncFollowAtBottom,
  type ScrollFollowState,
} from './scroll-follow'

export type PreserveScrollAnchor = (anchorEl: HTMLElement | null, update: () => void) => void

const NOOP_ANCHOR: PreserveScrollAnchor = (_anchorEl, update) => update()

export const ThreadScrollAnchorContext = createContext<PreserveScrollAnchor>(NOOP_ANCHOR)

export function useThreadScrollAnchor(): PreserveScrollAnchor {
  return useContext(ThreadScrollAnchorContext)
}

/** Every thread row carries its message id here; sequence numbers repeat while a reply streams. */
const ROW = 'data-row-id'

function scrollNodeToBottom(node: HTMLElement): ScrollFollowState {
  const scroller = scrollerOf(node)
  scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  return syncFollowAtBottom(readScrollMetrics(scroller))
}

function runAnchoredUpdate(
  node: HTMLElement,
  anchorEl: HTMLElement,
  update: () => void,
  refs: {
    follow: RefObject<ScrollFollowState>
    suppress: RefObject<boolean>
    raf: RefObject<number | null>
    viewport: RefObject<HTMLDivElement | null>
    held: RefObject<{ row: string; offset: number } | null>
  },
  syncButton: (state: ScrollFollowState, target: HTMLElement) => void,
): void {
  refs.suppress.current = true
  const prevOverflowAnchor = node.style.overflowAnchor
  node.style.overflowAnchor = 'none'
  try {
    const beforeTop = anchorEl.getBoundingClientRect().top
    flushSync(update)
    const delta = anchorEl.getBoundingClientRect().top - beforeTop
    if (delta !== 0) scrollerOf(node).scrollTop += delta
  } catch (error) {
    // No frame is coming to lift it: a throwing render must not leave scroll handling off.
    refs.suppress.current = false
    throw error
  } finally {
    node.style.overflowAnchor = prevOverflowAnchor
  }
  const metrics = readScrollMetrics(scrollerOf(node))
  refs.follow.current = {
    following: refs.follow.current.following ? isNearBottom(metrics) : distanceFromBottom(metrics) <= 1,
    lastScrollTop: metrics.scrollTop,
    lastScrollHeight: metrics.scrollHeight,
    lastClientHeight: metrics.clientHeight,
  }
  syncButton(refs.follow.current, node)
  if (refs.raf.current !== null) cancelAnimationFrame(refs.raf.current)
  refs.raf.current = requestAnimationFrame(() => {
    refs.raf.current = null
    const current = refs.viewport.current
    if (current) {
      refs.follow.current = syncFollowAfterLayout(refs.follow.current, readScrollMetrics(scrollerOf(current)))
      syncButton(refs.follow.current, current)
      // The fold moved the rows on purpose; holding the old offset would undo it.
      refs.held.current = refs.follow.current.following ? null : rowInView(current, ROW)
    }
    refs.suppress.current = false
  })
}

interface ThreadScrollFollowOptions {
  viewport: RefObject<HTMLDivElement | null>
  content: RefObject<HTMLDivElement | null>
  active: boolean
  resetKey: string
  forceCount: number
  contentSignal: unknown
  /** Runs before auto-follow; return true when a prepend anchor owns scroll position. */
  beforeFollow?: () => boolean
  /** Which conversation this is, so leaving and coming back opens on the same line. */
  placeKey?: string | null
}

export interface ThreadScrollFollowHandle {
  showScrollButton: boolean
  scrollToBottom: () => void
  preserveAnchor: PreserveScrollAnchor
  stopFollowing: () => void
  following: boolean
}

function clearPendingAnchor(raf: RefObject<number | null>, suppress: RefObject<boolean>): void {
  if (raf.current !== null) {
    cancelAnimationFrame(raf.current)
    raf.current = null
  }
  suppress.current = false
}

/**
 * Keeps the thread viewport pinned to the latest output while the reader rests
 * at the bottom, stops immediately when they scroll up, resumes on scroll back
 * or button click, and holds the clicked row steady during fold/unfold.
 */
export function useThreadScrollFollow(options: ThreadScrollFollowOptions): ThreadScrollFollowHandle {
  const { viewport, content, active, resetKey, forceCount, contentSignal, beforeFollow, placeKey = null } = options
  // The first row in view while the reader is away from the bottom; WebKit
  // has no scroll anchoring, so late growth above it is undone by hand.
  const heldRef = useRef<{ row: string; offset: number } | null>(null)
  // A remembered place whose row is not on the page yet.
  const waitingRef = useRef<Spot & { row: string } | null>(null)
  const followRef = useRef<ScrollFollowState>({ ...INITIAL_FOLLOW_STATE })
  const suppressRef = useRef(false)
  const rafRef = useRef<number | null>(null)
  const lastForceRef = useRef(forceCount)
  const beforeFollowRef = useRef(beforeFollow)
  beforeFollowRef.current = beforeFollow
  const [showScrollButton, setShowScrollButton] = useState(false)
  const [following, setFollowing] = useState(true)

  const syncButton = useCallback((state: ScrollFollowState, node: HTMLElement) => {
    setShowScrollButton(shouldShowScrollButton(state, readScrollMetrics(scrollerOf(node))))
    setFollowing(state.following)
  }, [])

  const scrollToBottom = useCallback(() => {
    setFollowing(true)
    const node = viewport.current
    if (!node) return
    waitingRef.current = null
    heldRef.current = null
    followRef.current = scrollNodeToBottom(node)
    setShowScrollButton(false)
    if (placeKey !== null) savePlace(placeKey, { following: true, row: null, offset: 0, tail: '' })
  }, [viewport, placeKey])

  const save = useCallback(() => {
    if (placeKey === null || waitingRef.current) return
    savePlace(placeKey, { following: followRef.current.following, row: heldRef.current?.row ?? null, offset: heldRef.current?.offset ?? 0, tail: '' })
  }, [placeKey])

  const followIfNeeded = useCallback(
    (force = false) => {
      const node = viewport.current
      if (!node) return
      const wanted = waitingRef.current
      if (wanted && !force) {
        if (putRowBack(node, ROW, wanted)) {
          waitingRef.current = null
          heldRef.current = { row: wanted.row, offset: wanted.offset }
          followRef.current = { ...syncFollowAfterLayout(followRef.current, readScrollMetrics(scrollerOf(node))), following: false }
          syncButton(followRef.current, node)
        } else if (node.querySelector(`[${ROW}]`)) {
          // Rows are here and that one is not among them: open on the newest line.
          waitingRef.current = null
          followRef.current = scrollNodeToBottom(node)
          setFollowing(true)
          setShowScrollButton(false)
        }
        return
      }
      waitingRef.current = null
      const held = !force && beforeFollowRef.current?.() === true
      if (!held && shouldFollowContent(followRef.current, { force, suppressed: suppressRef.current })) {
        followRef.current = scrollNodeToBottom(node)
        setFollowing(true)
        setShowScrollButton(false)
      } else {
        if (!held && !suppressRef.current && !followRef.current.following && heldRef.current) putRowBack(node, ROW, heldRef.current)
        followRef.current = syncFollowAfterLayout(followRef.current, readScrollMetrics(scrollerOf(node)))
        syncButton(followRef.current, node)
      }
    },
    [viewport, syncButton],
  )

  /** A jump owns the next scroll; the newest line must not pull it back. */
  const stopFollowing = useCallback((): void => {
    const node = viewport.current
    if (!node) return
    waitingRef.current = null
    followRef.current = { ...followRef.current, following: false }
    heldRef.current = rowInView(node, ROW)
    syncButton(followRef.current, node)
  }, [syncButton, viewport])

  const preserveAnchor = useCallback<PreserveScrollAnchor>(
    (anchorEl, update) => {
      const node = viewport.current
      if (!node || !anchorEl) {
        update()
        return
      }
      runAnchoredUpdate(node, anchorEl, update, { follow: followRef, suppress: suppressRef, raf: rafRef, viewport, held: heldRef }, syncButton)
    },
    [viewport, syncButton],
  )

  useLayoutEffect(() => {
    clearPendingAnchor(rafRef, suppressRef)
    if (!active) return
    // While something is typed into this list scrolls inside itself (styles.css, features/shell/scroller.ts).
    viewport.current?.setAttribute('data-keep-place', '')
    followRef.current = { ...INITIAL_FOLLOW_STATE }
    heldRef.current = null
    waitingRef.current = placeToReturnTo(placeKey)
    if (waitingRef.current) {
      followRef.current = { ...followRef.current, following: false }
      followIfNeeded(false)
    } else scrollToBottom()
  }, [active, resetKey, placeKey, viewport, scrollToBottom, followIfNeeded])

  const page = usePageScroll()
  const screen = useScreen()
  const shownRef = useRef<{ page: boolean; keyboard: boolean; height: number | undefined } | null>(null)
  // The list just moved between the page and its own box, or the visible part
  // of the screen changed around it: before the paint it goes back to the
  // newest line, or to the line the reader had.
  useLayoutEffect(() => {
    const was = shownRef.current
    shownRef.current = { page, keyboard: screen.keyboard, height: screen.height }
    if (!active || !was || (was.page === page && was.keyboard === screen.keyboard && was.height === screen.height)) return
    followIfNeeded(false)
  }, [active, page, screen.keyboard, screen.height, followIfNeeded])
  useEffect(() => {
    if (!active) return
    const node = viewport.current
    if (!node) return
    const scroller = scrollerOf(node)
    let frame = 0
    const onScroll = (): void => {
      // The list just moved into or out of its own box: what scrolls now is
      // the other one, and the layout effect above has put it in place.
      if (scrollerOf(node).target !== scroller.target) return
      // A place being restored is not the reader's doing until they touch the list.
      if (suppressRef.current || waitingRef.current) return
      followRef.current = nextFollowOnScroll(followRef.current, readScrollMetrics(scroller))
      syncButton(followRef.current, node)
      // At once: content that arrives before the next frame is settled against
      // this row, and an older one would drag the list back.
      heldRef.current = followRef.current.following ? null : rowInView(node, ROW)
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(save)
    }
    const onTouch = (): void => {
      waitingRef.current = null
    }
    scroller.target.addEventListener('scroll', onScroll, { passive: true })
    node.addEventListener('wheel', onTouch, { passive: true })
    node.addEventListener('touchmove', onTouch, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => followIfNeeded(false))
    if (observer && content.current) observer.observe(content.current)
    const unwatch = watchFrame(node, () => followIfNeeded(false))
    return () => {
      clearPendingAnchor(rafRef, suppressRef)
      cancelAnimationFrame(frame)
      unwatch()
      scroller.target.removeEventListener('scroll', onScroll)
      node.removeEventListener('wheel', onTouch)
      node.removeEventListener('touchmove', onTouch)
      observer?.disconnect()
    }
  }, [active, viewport, content, followIfNeeded, syncButton, save, page])

  useLayoutEffect(() => {
    const forced = forceCount > lastForceRef.current
    lastForceRef.current = forceCount
    if (active) followIfNeeded(forced)
  }, [active, forceCount, contentSignal, followIfNeeded])

  return { showScrollButton, scrollToBottom, preserveAnchor, stopFollowing, following }
}

/**
 * Scroll-follow controller for an inner scrollable box (e.g. live reasoning).
 */
export function useBoxScrollFollow(
  box: RefObject<HTMLDivElement | null>,
  active: boolean,
  contentSignal: unknown,
): { onScroll: () => void; reset: () => void } {
  const followRef = useRef<ScrollFollowState>({ ...INITIAL_FOLLOW_STATE })

  const onScroll = useCallback(() => {
    const node = box.current
    if (!node) return
    followRef.current = nextFollowOnScroll(followRef.current, readScrollMetrics(node))
  }, [box])

  const reset = useCallback(() => {
    followRef.current = { ...INITIAL_FOLLOW_STATE }
  }, [])

  useLayoutEffect(() => {
    const node = box.current
    if (!node || !active) return
    if (shouldFollowContent(followRef.current)) {
      // This box scrolls itself, whatever scrolls the page around it.
      node.scrollTop = Math.max(0, node.scrollHeight - node.clientHeight)
      followRef.current = syncFollowAtBottom(readScrollMetrics(node))
    } else {
      followRef.current = syncFollowAfterLayout(followRef.current, readScrollMetrics(node))
    }
  }, [box, active, contentSignal])

  return { onScroll, reset }
}
