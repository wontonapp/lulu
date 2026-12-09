import { ChevronUp } from '@/components/icons'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

import { cn } from '@/lib/utils'

interface UnreadJumpOptions {
  /** Messages from someone else since the conversation was opened. */
  count: number
  /** `data-unread-anchor` value on the first unread item; null when none. */
  anchorId: string | null
  /** The scrolling message list. */
  viewport: RefObject<HTMLElement | null>
  /** Pull older pages until the anchor is rendered. Rejects when loading fails. */
  loadAnchor: () => Promise<void>
  /** The list must stop following its newest line before the jump moves it. */
  onJump?: () => void
}
/** Waits between automatic retries after a failed page load. */
const RETRY_DELAYS = [400, 1200, 3000]
const MAX_ATTEMPTS = 4
const paint = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  requestAnimationFrame(() => resolve())
  await promise
}


type Side = 'waiting' | 'above' | 'inside' | 'below' | 'seen'

/**
 * Jumping back to the first unread item. The pill only exists while that item
 * is above the viewport; it is spent once by the jump or by scrolling it into
 * view, and never comes back during the visit. The divider stays behind.
 */
export function useUnreadJump({ count, anchorId, viewport, loadAnchor, onJump }: UnreadJumpOptions) {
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
    setSettled(false)
    seenFor.current = null
    setSnapshot({ anchor: anchorId, count })
    setSide(count > 0 ? 'waiting' : 'inside')
    cancel()
    return cancel
  }, [anchorId, cancel])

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
      const top = viewport.current?.scrollTop ?? 0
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
      setSide('seen')
      return
    }
    if (side === 'seen' || side === 'inside') cancel(true)
  }, [cancel, count, side])

  const find = useCallback((): HTMLElement | null => {
    const root = viewport.current
    const wanted = current.current
    if (!root || !wanted) return null
    return Array.from(root.querySelectorAll<HTMLElement>('[data-unread-anchor]')).find((node) => node.dataset.unreadAnchor === wanted) ?? null
  }, [viewport])

  // The item's DOM node is replaced whenever a page refetches; re-measure it.
  useEffect(() => {
    const root = viewport.current
    if (!root || !anchorId) return
    const mutations = new MutationObserver(() => setNodes((value) => value + 1))
    mutations.observe(root, { childList: true, subtree: true })
    return () => mutations.disconnect()
  }, [anchorId, viewport])

  useLayoutEffect(() => {
    const root = viewport.current
    const node = find()
    if (!root || !settled) return
    if ((markedId === anchorId && anchorId !== null) || (anchorId !== null && seenFor.current === anchorId)) {
      setSide('seen')
      return
    }
    if (!node) {
      measured.current = true
      // An unloaded page is above an item that has not been reached yet.
      if ((snapshot.anchor === anchorId ? snapshot.count : count) > 0 && sideNow.current !== 'inside') setSide('waiting')
      return
    }
    const box = node.getBoundingClientRect()
    const frame = root.getBoundingClientRect()
    if (box.bottom > frame.top && box.top < frame.bottom) {
      if (measured.current && (sideNow.current === 'above' || sideNow.current === 'waiting')) setMarkedId(anchorId)
      measured.current = true
      seenFor.current = anchorId
      setSide('seen')
    } else if (box.bottom <= frame.top) {
      measured.current = true
      setSide('above')
    } else {
      measured.current = true
      setSide('below')
    }
  }, [anchorId, count, find, markedId, settled, snapshot, viewport, version, nodes])

  useLayoutEffect(() => {
    const root = viewport.current
    const node = find()
    if (!root || !node || !settled || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      if (entry.isIntersecting) {
        if (seenFor.current === anchorId) {
          setSide('seen')
          return
        }
        if (sideNow.current === 'above' || sideNow.current === 'waiting') setMarkedId(anchorId)
        seenFor.current = anchorId
        setSide('seen')
        return
      }
      // Scrolling back down after the pill was spent must not wake it up.
      if (sideNow.current === 'seen') return
      const box = node.getBoundingClientRect()
      const frame = root.getBoundingClientRect()
      if (box.bottom <= frame.top) setSide('above')
      else if (box.top >= frame.bottom) setSide('below')
    }, { root, threshold: 0, rootMargin: '0px 0px -2px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [anchorId, find, settled, viewport, version, nodes])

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
          const line = root?.querySelector<HTMLElement>('[data-unread-divider]')
          if (root && line) {
            // Put the divider, not the bubble, below whatever covers the top of
            // the list: a header carried as top padding on the content, a bar
            // floating over the list (its height inherits down as --top), or the
            // main crown, which can stretch past both, so take its real bottom.
            const holder = root.parentElement?.parentElement?.parentElement ?? root
            const crown = holder.querySelector('.chat-crown')?.getBoundingClientRect()
            const padding = parseFloat(getComputedStyle(root.firstElementChild ?? root).paddingTop) || 0
            const bar = parseFloat(getComputedStyle(root).getPropertyValue('--top')) || 0
            const inset = Math.max(padding, bar, crown ? crown.bottom - root.getBoundingClientRect().top : 0)
            root.scrollTop += line.getBoundingClientRect().top - root.getBoundingClientRect().top - inset - 12
          }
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
  }, [anchorId, find, onJump, request, viewport])

  useEffect(() => {
    if (!marked) return
    viewport.current?.querySelector<HTMLElement>('[data-unread-divider]')?.focus({ preventScroll: true })
  }, [marked, viewport])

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
    count: frozen,
    visible: settled && anchorId !== null && (side === 'above' || side === 'waiting') && frozen > 0,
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
