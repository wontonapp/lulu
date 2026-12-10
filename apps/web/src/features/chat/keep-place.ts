import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { useScreen } from '@/features/shell/screen'
import { scrollerOf, usePageScroll, watchFrame } from '@/features/shell/scroller'
import { dropOnSignOut } from '@/lib/kept'

import { INITIAL_FOLLOW_STATE, isNearBottom, nextFollowOnScroll, readScrollMetrics, syncFollowAfterLayout, syncFollowAtBottom, type ScrollFollowState } from './scroll-follow'

/** Where a reader was in one conversation when they last looked at it. */
export interface Spot {
  following: boolean
  /** The first row in view and how far its top sat below the list's top edge. */
  row: string | null
  offset: number
  /** The newest thing the list held then; a different one on return is news. */
  tail: string
}

// Kept for the life of the tab: leaving for another page unmounts the list,
// and coming back has to open on the same line.
const spots = new Map<string, Spot>()
// More conversations than anyone reads in a sitting; the least recently seen go first.
const MOST = 200

/** Forgets every remembered place. */
export function forgetPlaces(): void {
  spots.clear()
}
dropOnSignOut(forgetPlaces)

interface KeepPlaceOptions {
  viewport: RefObject<HTMLElement | null>
  /** Which conversation this is; null while there is none to remember. */
  placeKey: string | null
  /** The attribute every row carries with its own id, e.g. `data-round`. */
  rowAttr: string
  /** Changes exactly when something newer than before is at the end of the list. */
  tail: string
  /** Count of news-worthy rows in the current tail, for arrival counting. */
  tailValue?: number
}

export interface KeepPlace {
  /** True while the list rests on its newest line and should stay there. */
  following: () => boolean
  /** Something newer arrived below while the reader was elsewhere in the list, or away from the page. */
  hasNew: boolean
  /** Messages that arrived since the reader left the newest line. */
  newCount: number
  toLatest: (behavior?: ScrollBehavior) => void
  /** A jump owns the next scroll; the newest line must not pull it back. */
  stopFollowing: () => void
}

const top = (node: Element): number => node.getBoundingClientRect().top

function rowWith(node: HTMLElement, rowAttr: string, id: string): HTMLElement | null {
  for (const row of node.querySelectorAll<HTMLElement>(`[${rowAttr}]`)) if (row.getAttribute(rowAttr) === id) return row
  return null
}

/**
 * The row the eye is on — the first one not entirely above the top edge of what the list shows through — and where it sits.
 * Rows run down the page in document order, so the first one whose bottom is past the edge is found by
 * halving: a long history costs a handful of layout reads per scroll event, not one per row.
 */
export function rowInView(node: HTMLElement, rowAttr: string): { row: string; offset: number } | null {
  const edge = scrollerOf(node).frame().top
  const rows = node.querySelectorAll<HTMLElement>(`[${rowAttr}]`)
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (rows[mid]!.getBoundingClientRect().bottom > edge) high = mid
    else low = mid + 1
  }
  const row = rows[low]
  return row ? { row: row.getAttribute(rowAttr)!, offset: top(row) - edge } : null
}

/** Scrolls so that row sits `offset` below the list's top edge again; false when it is not on the page. */
export function putRowBack(node: HTMLElement, rowAttr: string, want: { row: string; offset: number }): boolean {
  const row = rowWith(node, rowAttr, want.row)
  if (!row) return false
  const scroller = scrollerOf(node)
  const drift = top(row) - scroller.frame().top - want.offset
  if (Math.abs(drift) >= 1) scroller.scrollTop += drift
  return true
}

export function savePlace(key: string, spot: Spot): void {
  spots.delete(key)
  spots.set(key, spot)
  if (spots.size > MOST) spots.delete(spots.keys().next().value!)
}

/** The place to reopen a conversation at, when the reader left it away from the newest line. */
export function placeToReturnTo(key: string | null): (Spot & { row: string }) | null {
  const saved = key === null ? undefined : spots.get(key)
  return saved && !saved.following && saved.row !== null ? { ...saved, row: saved.row } : null
}

/**
 * The one owner of a conversation's scroll position. Everything that changes
 * the list's height after a paint — late markdown, a card's data, a picture, the
 * keyboard, the tab bar — would otherwise move the text under the reader, and
 * WebKit has no scroll anchoring to hide it. So: resting on the newest line
 * stays on it, anywhere else keeps the first row in view where it was, and
 * both survive leaving the page and coming back. Callers ask for the bottom
 * through `toLatest`; nothing else writes `scrollTop` for these reasons.
 */
export function useKeepPlace({ viewport, placeKey, rowAttr, tail, tailValue }: KeepPlaceOptions): KeepPlace {
  const follow = useRef<ScrollFollowState>({ ...INITIAL_FOLLOW_STATE })
  const held = useRef<{ row: string; offset: number } | null>(null)
  // A place to return to whose row is not on the page yet.
  const waiting = useRef<Spot | null>(null)
  // A tap inside the list is about to change its height on purpose.
  const acting = useRef(false)
  // A smooth scroll to the newest line is on its way; pinning would cut it short.
  const gliding = useRef(0)
  // The reader has touched, wheeled, clicked or typed since the list opened.
  const handled = useRef(false)
  const tailRef = useRef(tail)
  const [hasNew, setHasNew] = useState(false)
  const [newCount, setNewCount] = useState(0)
  const lastValue = useRef(0)
  const countedTail = useRef(tail)

  /** Takes the row in view now as the one to hold. */
  const look = useCallback((): void => {
    const node = viewport.current
    if (node) held.current = follow.current.following ? null : rowInView(node, rowAttr)
  }, [viewport, rowAttr])

  const save = useCallback((): void => {
    if (placeKey !== null) savePlace(placeKey, { following: follow.current.following, row: held.current?.row ?? null, offset: held.current?.offset ?? 0, tail: tailRef.current })
  }, [placeKey])

  const remember = useCallback((): void => {
    look()
    save()
  }, [look, save])

  // The height of the box when the list was last put in place.
  const box = useRef(0)
  /** Whether the box grew since the list was last put in place. */
  const grew = useCallback((node: HTMLElement): boolean => {
    const was = box.current
    box.current = scrollerOf(node).clientHeight
    return was > 0 && box.current > was
  }, [])

  const pin = useCallback((): void => {
    const node = viewport.current
    if (!node) return
    const scroller = scrollerOf(node)
    const end = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    // When the box grows (the keyboard goes, the toolbar comes back) WebKit
    // clamps the position at once, but iOS keeps showing the old offset, an
    // empty band under the last line, until the next touch; writing the
    // position the page already holds does not reach the screen, so it is
    // moved off it and back. Only then: every move is a scroll event, and one
    // on each render would close an open bubble menu.
    if (grew(node) && end >= 1 && Math.abs(scroller.scrollTop - end) < 1) scroller.scrollTop = end - 1
    scroller.scrollTop = end
    follow.current = syncFollowAtBottom(readScrollMetrics(scroller))
    held.current = null
  }, [viewport, grew])

  /** Puts the held row back where it was; false when that row is not on the page. */
  const hold = useCallback((): boolean => {
    const node = viewport.current
    if (!node) return false
    grew(node)
    if (!held.current || !putRowBack(node, rowAttr, held.current)) return false
    follow.current = syncFollowAfterLayout(follow.current, readScrollMetrics(scrollerOf(node)))
    return true
  }, [viewport, rowAttr, grew])

  const settle = useCallback((): void => {
    const node = viewport.current
    if (!node) return
    if (waiting.current) {
      const saved = waiting.current
      held.current = saved.row === null ? null : { row: saved.row, offset: saved.offset }
      if (hold()) {
        waiting.current = null
        setHasNew(saved.tail !== tailRef.current)
        remember()
      } else if (node.querySelector(`[${rowAttr}]`)) {
        // The list is here and that row is not in it: there is no place to
        // go back to, so open on the newest line like a first visit.
        waiting.current = null
        pin()
        remember()
      }
      return
    }
    if (acting.current) {
      // The reader opened or closed something: the list stays where their
      // finger is, and no longer counts as resting on the bottom if it is not.
      acting.current = false
      const metrics = readScrollMetrics(scrollerOf(node))
      follow.current = { ...syncFollowAfterLayout(follow.current, metrics), following: follow.current.following && isNearBottom(metrics) }
      remember()
      return
    }
    if (!follow.current.following) hold()
    else if (gliding.current === 0) pin()
  }, [viewport, rowAttr, hold, pin, remember])

  const toLatest = useCallback((behavior: ScrollBehavior = 'instant'): void => {
    setNewCount(0)
    const node = viewport.current
    if (!node) return
    waiting.current = null
    held.current = null
    setHasNew(false)
    if (behavior === 'instant') pin()
    else {
      follow.current = { ...follow.current, following: true }
      const scroller = scrollerOf(node)
      scroller.scrollTo({ top: scroller.scrollHeight, behavior })
      window.clearTimeout(gliding.current)
      // Browsers do not say when a smooth scroll ends or was interrupted.
      gliding.current = window.setTimeout(() => {
        gliding.current = 0
        if (follow.current.following) pin()
      }, 1000)
    }
    remember()
  }, [viewport, pin, remember])

  const stopFollowing = useCallback((): void => {
    const node = viewport.current
    if (!node) return
    waiting.current = null
    follow.current = { ...follow.current, following: false }
    held.current = rowInView(node, rowAttr)
    remember()
  }, [remember, rowAttr, viewport])

  const opened = useRef<{ node: HTMLElement | null; key: string | null }>({ node: null, key: null })
  const [list, setList] = useState<HTMLElement | null>(null)
  const screen = useScreen()
  const shown = useRef<{ keyboard: boolean; height: number | undefined } | null>(null)
  // Before every paint. A conversation that just opened goes back to the
  // remembered line, else to the newest one, so its first paint is in place;
  // after that, rows that came or went in this render are settled here.
  useLayoutEffect(() => {
    const node = viewport.current
    if (!node) return
    const before = tailRef.current
    tailRef.current = tail
    const beforeValue = lastValue.current
    lastValue.current = tailValue ?? 0
    const was = shown.current
    shown.current = { keyboard: screen.keyboard, height: screen.height }
    if (was && (was.keyboard !== screen.keyboard || was.height !== screen.height)) {
      // The shell is held to the visible screen (features/shell/screen.ts) and
      // the list answers the same change here, before the paint, so the input
      // and the last line move as one. A tap on the list that closed the
      // keyboard is not the reader opening something.
      acting.current = false
      window.clearTimeout(gliding.current)
      gliding.current = 0
    }
    if (opened.current.node !== node || opened.current.key !== placeKey) {
      opened.current = { node, key: placeKey }
      // While something is typed into this list scrolls inside itself (styles.css, features/shell/scroller.ts).
      node.setAttribute('data-keep-place', '')
      handled.current = false
      setList(node)
      follow.current = { ...INITIAL_FOLLOW_STATE }
      held.current = null
      countedTail.current = tail
      setNewCount(0)
      const saved = placeToReturnTo(placeKey)
      setHasNew(false)
      if (saved) {
        follow.current = { ...syncFollowAfterLayout(follow.current, readScrollMetrics(scrollerOf(node))), following: false }
        waiting.current = saved
        settle()
      } else {
        waiting.current = null
        pin()
      }
      return
    }
    // A place still being restored judges news itself, against what it held when the reader left.
    const restoring = waiting.current !== null
    settle()
    if (before === '') setHasNew(false)
    if (before !== '' && before !== tail && !follow.current.following && !restoring && countedTail.current !== tail) {
      countedTail.current = tail
      setHasNew(true)
      setNewCount((value) => value + Math.max(0, (tailValue ?? 0) - beforeValue))
    }
    if (follow.current.following) setNewCount(0)
    if (!waiting.current) remember()
  })

  const page = usePageScroll()
  useEffect(() => {
    const node = list
    if (!node) return
    const scroller = scrollerOf(node)
    let frame = 0
    const onScroll = (): void => {
      // Typing just moved the list into or out of its own box: what
      // scrolls now is the other one, and the layout effect has put it in place.
      if (scrollerOf(node).target !== scroller.target) return
      // A place being restored is not the reader's doing until they touch the list.
      if (waiting.current) return
      const metrics = readScrollMetrics(scroller)
      // iOS Safari moves a freshly loaded document by itself, under a second
      // after the list came to rest on its newest line, with no script asking
      // and with scroll restoration off (measured on the iOS 26.5 simulator).
      // Before the reader lays a hand on the page, leaving the bottom is not theirs.
      if (page && !handled.current && follow.current.following && gliding.current === 0 && !isNearBottom(metrics)) {
        pin()
        return
      }
      follow.current = nextFollowOnScroll(follow.current, metrics)
      if (follow.current.following) {
        setHasNew(false)
        setNewCount(0)
      }
      // At once: a render before the next frame settles against this row, and
      // an older one would drag the list back to where the reader came from.
      look()
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(save)
    }
    const onTouch = (): void => {
      window.clearTimeout(gliding.current)
      gliding.current = 0
      if (!waiting.current) return
      waiting.current = null
      follow.current = nextFollowOnScroll(follow.current, readScrollMetrics(scroller))
    }
    let clear = 0
    const onClick = (): void => {
      acting.current = true
      // This frame's resize callbacks run after its animation frames, so the
      // flag has to outlive one of them.
      cancelAnimationFrame(clear)
      clear = requestAnimationFrame(() => {
        clear = requestAnimationFrame(() => {
          acting.current = false
        })
      })
    }
    const onHand = (): void => {
      handled.current = true
    }
    const HANDS = ['pointerdown', 'touchstart', 'wheel', 'keydown'] as const
    for (const type of HANDS) window.addEventListener(type, onHand, { capture: true, passive: true })
    scroller.target.addEventListener('scroll', onScroll, { passive: true })
    node.addEventListener('wheel', onTouch, { passive: true })
    node.addEventListener('touchmove', onTouch, { passive: true })
    node.addEventListener('click', onClick, true)
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(settle)
    for (const child of node.children) watch?.observe(child)
    const unwatch = watchFrame(node, settle)
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(clear)
      window.clearTimeout(gliding.current)
      gliding.current = 0
      unwatch()
      for (const type of HANDS) window.removeEventListener(type, onHand, { capture: true })
      scroller.target.removeEventListener('scroll', onScroll)
      node.removeEventListener('wheel', onTouch)
      node.removeEventListener('touchmove', onTouch)
      node.removeEventListener('click', onClick, true)
      watch?.disconnect()
    }
  }, [list, look, save, settle, page])

  return { following: useCallback(() => follow.current.following, []), hasNew, newCount, toLatest, stopFollowing }
}
