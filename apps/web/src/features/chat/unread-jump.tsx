import { ChevronUp } from '@/components/icons'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { marginOf, scrollerOf, usePageScroll } from '@/features/shell/scroller'
import { cn } from '@/lib/utils'

interface UnreadJumpOptions {
  /** Messages from someone else since the conversation was opened. */
  count: number
  /** Value on the anchor item; null when none. */
  anchorId: string | null
  /** The scrolling message list. */
  viewport: RefObject<HTMLElement | null>
  /** Pull older pages until the anchor is rendered. Rejects when loading fails. */
  loadAnchor: () => Promise<void>
  /** The list must stop following its newest line before the jump moves it. */
  onJump?: () => void
  /** Attribute carrying the anchor id. */
  anchorAttr?: string
  /** Attribute carrying this jump's divider. */
  dividerAttr?: string
  /** Fires only after a successful landing for the still-current run. */
  onLanded?: (anchorId: string) => void
}
/** Waits between automatic retries after a failed page load. */
const RETRY_DELAYS = [400, 1200, 3000]
const MAX_ATTEMPTS = 4
/** How long the list must go without the anchor row appearing before it counts as not loaded. */
const ABSENT_QUIET_MS = 150
const paint = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  requestAnimationFrame(() => resolve())
  await promise
}


type Side = 'waiting' | 'above' | 'inside' | 'below' | 'seen'

/**
 * How far down from the top of what the list shows through something floats
 * over it: a bar floating over the list (its height inherits down as --top),
 * or the main crown, which can stretch past it, so take its real bottom. Text
 * scrolled under that is not on screen.
 */
function coverOf(root: HTMLElement): number {
  const bar = parseFloat(getComputedStyle(root).getPropertyValue('--top')) || 0
  const holder = root.parentElement?.parentElement?.parentElement ?? root
  const crown = holder.querySelector('.chat-crown')?.getBoundingClientRect()
  return Math.max(bar, crown ? crown.bottom - scrollerOf(root).frame().top : 0)
}

/**
 * Jumping back to the first unread item. The pill only exists while that item
 * is above the viewport; it is spent once by the jump or by scrolling it into
 * view, and never comes back during the visit. The divider stays behind.
 */
export function useUnreadJump({ count, anchorId, viewport, loadAnchor, onJump, anchorAttr = 'data-unread-anchor', dividerAttr = 'data-unread-divider', onLanded }: UnreadJumpOptions) {
  const [snapshot, setSnapshot] = useState<{ anchor: string | null; count: number }>({ anchor: null, count: 0 })
  const [markedId, setMarkedId] = useState<string | null>(null)
  const marked = anchorId !== null && markedId === anchorId
  const [side, setSide] = useState<Side>('waiting')
  const current = useRef(anchorId)
  current.current = anchorId
  const sideNow = useRef(side)
  sideNow.current = side
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const [version, setVersion] = useState(0)
  const [nodes, setNodes] = useState(0)
  const [settled, setSettled] = useState(false)
  // The first measurement decides whether an item already in view gets a line.
  const measured = useRef(false)
  const landing = useRef(false)
  const absent = useRef<number | null>(null)
  const clearAbsent = useCallback(() => {
    if (absent.current !== null) window.clearTimeout(absent.current)
    absent.current = null
  }, [])
  useEffect(() => clearAbsent, [clearAbsent])
  const seenFor = useRef<string | null>(null)
  const failed = useRef(false)
  failed.current = error
  const busy = useRef(false)
  busy.current = loading
  const attempts = useRef(0)
  const timer = useRef<number | null>(null)
  // A newer reveal cancels an older retry chain.
  const runId = useRef(0)
  // One page request at a time; a newer tap or online only asks for a retry.
  const inFlight = useRef(false)
  const again = useRef(false)
  const stepRef = useRef<(() => Promise<void>) | null>(null)
  const load = useRef(loadAnchor)
  load.current = loadAnchor

  const cancel = useCallback((keepRun = false) => {
    if (!keepRun || !landing.current) runId.current += 1
    attempts.current = 0
    again.current = false
    stepRef.current = null
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    setLoading(false)
    setError(false)
  }, [])

  useLayoutEffect(() => {
    setError(false)
    setMarkedId(null)
    measured.current = false
    landing.current = false
    clearAbsent()
    setSettled(false)
    seenFor.current = null
    setSnapshot({ anchor: anchorId, count })
    setSide(count > 0 ? 'waiting' : 'inside')
    cancel()
    return cancel
  }, [anchorId, cancel, clearAbsent])

  useLayoutEffect(() => {
    setSnapshot((value) => (value.anchor === anchorId && value.count > 0 ? value : { anchor: anchorId, count }))
  }, [anchorId, count])

  // The list first paints at its top, then the follow hook puts it where the
  // reader last was (usually the bottom); only after the position stops moving
  // does "in view" mean anything.
  useEffect(() => {
    let frame = 0
    let still = 0
    let last = -1
    const watch = (): void => {
      const top = viewport.current ? scrollerOf(viewport.current).scrollTop : 0
      still = Math.abs(top - last) < 1 ? still + 1 : 0
      last = top
      if (still >= 2) setSettled(true)
      else frame = requestAnimationFrame(watch)
    }
    frame = requestAnimationFrame(watch)
    return () => cancelAnimationFrame(frame)
  }, [anchorId, viewport])

  // Once the item is in view, or the boundary is empty, a pending retry has
  // nothing left to do and must not pull the list later.
  useEffect(() => {
    if (count === 0) {
      cancel()
      clearAbsent()
      setSide('seen')
      return
    }
    if (side === 'seen' || side === 'inside') cancel(true)
  }, [cancel, count, side])

  const find = useCallback((): HTMLElement | null => {
    const root = viewport.current
    const wanted = current.current
    if (!root || !wanted) return null
    return Array.from(root.querySelectorAll<HTMLElement>(`[${anchorAttr}]`)).find((node) => node.getAttribute(anchorAttr) === wanted) ?? null
  }, [anchorAttr, viewport])

  // The item's DOM node is replaced whenever a page refetches; re-measure it.
  // Only a change that adds or removes the anchor row matters: every other node
  // that comes while a reply streams is the intersection observer's business, and
  // a render and a rebuilt observer per chunk is the cost this avoids. Once the
  // pill is spent nothing here can change the answer, so the list goes unwatched.
  const spent = anchorId !== null && (markedId === anchorId || side === 'seen')
  useEffect(() => {
    const root = viewport.current
    if (!root || !anchorId || spent) return
    const holdsAnchor = (node: Node): boolean => node instanceof Element && (node.hasAttribute('data-unread-anchor') || node.querySelector('[data-unread-anchor]') !== null)
    const mutations = new MutationObserver((records) => {
      for (const record of records) {
        // A row that several messages share gets the anchor attribute in place, with no new node to see.
        if (record.type === 'attributes') return setNodes((value) => value + 1)
        for (const node of record.addedNodes) if (holdsAnchor(node)) return setNodes((value) => value + 1)
        for (const node of record.removedNodes) if (holdsAnchor(node)) return setNodes((value) => value + 1)
      }
    })
    mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-unread-anchor'] })
    return () => mutations.disconnect()
  }, [anchorId, spent, viewport])

  useLayoutEffect(() => {
    const root = viewport.current
    const node = find()
    if (!root || !settled) {
      // A switch commits with the old `settled`; a wait armed then must not outlive it.
      clearAbsent()
      return
    }
    if ((markedId === anchorId && anchorId !== null) || (anchorId !== null && seenFor.current === anchorId)) {
      clearAbsent()
      setSide('seen')
      return
    }
    if (!node) {
      // An unloaded page is above an item that has not been reached yet. The
      // row may also just be about to render, so only a list that stayed
      // quiet without it says so; claiming it earlier flashes a pill that
      // the next frame takes back. The wait runs on its own clock: a list that
      // keeps changing (streaming, step updates) must not push it back.
      if ((snapshot.anchor === anchorId ? snapshot.count : count) > 0 && sideNow.current !== 'inside' && sideNow.current !== 'above' && sideNow.current !== 'seen') {
        setSide('waiting')
        if (absent.current === null) {
          absent.current = window.setTimeout(() => {
            absent.current = null
            measured.current = true
            setSide('above')
          }, ABSENT_QUIET_MS)
        }
      }
      return
    }
    clearAbsent()
    const box = node.getBoundingClientRect()
    const scroller = scrollerOf(root)
    const frame = scroller.frame()
    const top = frame.top + coverOf(root)
    if (box.bottom > top && box.top < frame.bottom - scroller.under()) {
      if (measured.current && sideNow.current === 'above') setMarkedId(anchorId)
      measured.current = true
      seenFor.current = anchorId
      setSide('seen')
    } else if (box.bottom <= top) {
      measured.current = true
      setSide('above')
    } else {
      measured.current = true
      setSide('below')
    }
  }, [anchorId, clearAbsent, count, find, markedId, settled, snapshot, viewport, version, nodes])

  const page = usePageScroll()
  useLayoutEffect(() => {
    const root = viewport.current
    const node = find()
    if (!root || !node || !settled || typeof IntersectionObserver === 'undefined') return
    const scroller = scrollerOf(root)
    const cover = coverOf(root)
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      if (entry.isIntersecting) {
        if (seenFor.current === anchorId) {
          setSide('seen')
          return
        }
        if (sideNow.current === 'above') setMarkedId(anchorId)
        seenFor.current = anchorId
        setSide('seen')
        return
      }
      // Scrolling back down after the pill was spent must not wake it up.
      if (sideNow.current === 'seen') return
      const box = node.getBoundingClientRect()
      const frame = scroller.frame()
      if (box.bottom <= frame.top + cover) setSide('above')
      else if (box.top >= frame.bottom - scroller.under()) setSide('below')
    }, { root: scroller.root, threshold: 0, rootMargin: marginOf(scroller, cover, 2) })
    observer.observe(node)
    return () => observer.disconnect()
  }, [anchorId, find, settled, viewport, version, nodes, page])

  /**
   * Older pages need a request per try. A single lost response must not leave
   * the pill in a dead end, so keep trying with a growing pause and let the
   * online event pick the jump back up.
   */
  const request = useCallback(async (run: number): Promise<'done' | 'failed' | 'busy'> => {
    if (inFlight.current) {
      again.current = true
      return 'busy'
    }
    inFlight.current = true
    try {
      await load.current()
      return 'done'
    } catch {
      return 'failed'
    } finally {
      inFlight.current = false
      // The chat switched or a newer run started while this request ran.
      if (again.current && run !== runId.current) {
        again.current = false
        void stepRef.current?.()
      }
    }
  }, [])

  const reveal = useCallback(() => {
    // Nothing to jump to until the fresh unread boundary has landed.
    if (anchorId === null) return
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    const run = (runId.current += 1)
    attempts.current = 0
    setError(false)
    setLoading(true)
    const step = async (): Promise<void> => {
      if (run !== runId.current) return
      let node = find()
      if (!node) {
        const outcome = await request(run)
        if (run !== runId.current) return
        if (outcome === 'busy') return
        if (outcome === 'done') {
          // Let the loaded page (and the new anchor id) paint before looking again.
          await paint()
          await paint()
          if (run !== runId.current) return
          node = find()
        }
      }
      if (run !== runId.current) return
      if (node) {
        onJump?.()
        landing.current = true
        try {
          again.current = false
          attempts.current = 0
          setError(false)
          setLoading(false)
          setMarkedId(anchorId)
          seenFor.current = anchorId
          setSide('seen')
          setVersion((value) => value + 1)
          await paint()
          await paint()
          if (run !== runId.current) return
          const root = viewport.current
          const line = root?.querySelector<HTMLElement>(`[${dividerAttr}]`)
          if (root && line) {
            // Put the divider, not the bubble, below whatever covers the top of
            // the list; a header carried as top padding on the content counts too.
            const padding = parseFloat(getComputedStyle(root.firstElementChild ?? root).paddingTop) || 0
            const inset = Math.max(padding, coverOf(root))
            const scroller = scrollerOf(root)
            scroller.scrollTop += line.getBoundingClientRect().top - scroller.frame().top - inset - 12
            // The list holds the row that was in view when the jump began, and
            // a render before the scroll event (one comes from `onLanded`)
            // would put it back there; it holds the row landed on instead.
            onJump?.()
          }
          if (run === runId.current) onLanded?.(anchorId)
        } finally {
          landing.current = false
        }
        return
      }
      attempts.current += 1
      if (attempts.current >= MAX_ATTEMPTS) {
        setError(true)
        setLoading(false)
        return
      }
      timer.current = window.setTimeout(() => {
        timer.current = null
        void step()
      }, RETRY_DELAYS[Math.min(attempts.current - 1, RETRY_DELAYS.length - 1)])
    }
    stepRef.current = step
    void step()
  }, [anchorId, dividerAttr, find, onJump, onLanded, request, viewport])

  useEffect(() => {
    if (!marked) return
    viewport.current?.querySelector<HTMLElement>(`[${dividerAttr}]`)?.focus({ preventScroll: true })
  }, [dividerAttr, marked, viewport])

  const frozen = anchorId !== null && snapshot.anchor === anchorId ? snapshot.count : count
  useEffect(() => {
    const online = (): void => {
      if (frozen > 0 && (sideNow.current === 'above' || sideNow.current === 'waiting') && (failed.current || busy.current)) reveal()
    }
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [frozen, reveal])

  return {
    marked,
    markedId: marked ? anchorId : null,
    spent: side === 'seen',
    count: frozen,
    visible: settled && anchorId !== null && side === 'above' && frozen > 0,
    loading,
    error: error && side !== 'inside' && side !== 'seen',
    reveal,
  }
}

export function UnreadCapsule({
  count,
  loading,
  error,
  onReveal,
}: {
  count: number
  loading: boolean
  error: boolean
  onReveal: () => void
}) {
  const retry = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (error) retry.current?.focus({ preventScroll: true })
  }, [error])
  if (error) {
    return (
      <div role="status" className="pointer-events-auto flex min-h-9 items-center gap-1.5 rounded-full border border-warn/40 bg-card py-1 pr-1.5 pl-3 text-xs text-foreground shadow-sm">
        未读没加载出来
        <button ref={retry} type="button" className="rounded-full px-2 py-1 text-info hover:bg-info/10" onClick={onReveal}>
          重试
        </button>
      </div>
    )
  }
  return (
    <button
      type="button"
      className={cn(
        'pointer-events-auto relative flex min-h-9 items-center gap-1.5 rounded-full border border-info/40 bg-card px-3 text-xs whitespace-nowrap text-info shadow-sm transition-colors after:absolute after:-inset-x-1 after:-inset-y-1 hover:bg-info/10 dark:border-info/50 dark:bg-card/95',
        loading && 'text-info/70',
      )}
      onClick={onReveal}
      disabled={loading}
      data-unread-capsule
      aria-label={`跳到 ${count} 条未读`}
    >
      {loading ? '正在找未读' : `${count} 条未读`}
      <ChevronUp className="size-3.5" />
    </button>
  )
}

/** The line left above the first unread item for the rest of the visit. */
export function UnreadDivider() {
  return (
    <div className="my-3 flex items-center gap-3 text-[11px] text-info outline-none" data-unread-divider tabIndex={-1}>
      <span className="h-px flex-1 bg-info/40" />
      <span>以下是新消息</span>
      <span className="h-px flex-1 bg-info/40" />
    </div>
  )
}
