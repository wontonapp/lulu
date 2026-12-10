import { useEffect, useRef, type RefObject } from 'react'
import { useSearchParams } from 'react-router'

/** How long the located row keeps its mark. */
const MARK_MS = 2400
/** Older pages one link may pull before it gives up; a row that far back is not worth the whole history. */
export const MAX_PAGES = 15

interface BubbleTargetOptions {
  /** The scrolling message list; rows carry their id in `data-bubble`. */
  viewport: RefObject<HTMLElement | null>
  /** The newest page of history is settled, so "not found" means something. */
  ready: boolean
  hasOlder: boolean
  loading: boolean
  /** The last older page failed to load. */
  failed?: boolean
  loadOlder: () => void
  /** The list must stop following its newest line before the jump moves it. */
  stopFollowing: () => void
  /** Changes whenever the list's rows change. */
  signal: string
}

/** Older pages asked for one link; `seenLoading` is set once a request was actually seen under way. */
interface PageCount {
  id: string
  count: number
  signal: string | null
  seenLoading: boolean
}

const paint = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()))

/**
 * A page opened from cache is not the newest page: the row a fresh notice
 * points at may be in the refresh that is still on its way.
 */
export function historySettled(history: { isSuccess: boolean; isError?: boolean; isFetching: boolean; isFetchingNextPage: boolean }): boolean {
  // A failed older page leaves the query in `error`, not `success`; that is
  // an answer too, and the link must be able to give up on it.
  return (history.isSuccess || Boolean(history.isError)) && (!history.isFetching || history.isFetchingNextPage)
}

/**
 * `/?bubble=<id>` from a notice: bring that row into view, mark it for a
 * moment, then take the parameter out of the address (replacing the entry) so
 * a refresh or Back does not jump again. A row older than what is loaded pulls
 * older history until it shows up; one that never does (a failed page, a page
 * that changed nothing, too many pages) leaves the list at its newest line,
 * quietly.
 */
export function useBubbleTarget({ viewport, ready, hasOlder, loading, failed = false, loadOlder, stopFollowing, signal }: BubbleTargetOptions): void {
  const [params, setParams] = useSearchParams()
  const wanted = params.get('bubble')
  const latest = useRef({ loadOlder, stopFollowing, setParams })
  latest.current = { loadOlder, stopFollowing, setParams }
  const landing = useRef<string | null>(null)
  const marked = useRef<HTMLElement | null>(null)
  const timer = useRef<number | null>(null)
  const pages = useRef<PageCount>({ id: '', count: 0, signal: null, seenLoading: false })

  const unmark = (): void => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    marked.current?.removeAttribute('data-located')
    marked.current = null
  }
  useEffect(() => unmark, [])

  useEffect(() => {
    const clear = (): void => {
      latest.current.setParams((current) => {
        const next = new URLSearchParams(current)
        next.delete('bubble')
        return next
      }, { replace: true })
    }
    if (!wanted) {
      landing.current = null
      pages.current = { id: '', count: 0, signal: null, seenLoading: false }
      return
    }
    if (landing.current === wanted || !ready) return
    if (pages.current.id !== wanted) pages.current = { id: wanted, count: 0, signal: null, seenLoading: false }
    const node = Array.from(viewport.current?.querySelectorAll<HTMLElement>('[data-bubble]') ?? []).find((one) => one.dataset.bubble === wanted)
    if (!node) {
      const asked = pages.current
      if (loading) {
        if (asked.count > 0) asked.seenLoading = true
        return
      }
      if (asked.count > 0 && failed) {
        clear()
        return
      }
      // "Nothing changed" only means something once the request has been
      // seen to run: an effect that runs twice in a row has not waited for it.
      const unchanged = asked.count > 0 && asked.seenLoading && asked.signal === signal
      if (!hasOlder || asked.count >= MAX_PAGES || unchanged) {
        clear()
        return
      }
      if (asked.count > 0 && !asked.seenLoading && asked.signal === signal) return
      asked.count += 1
      asked.signal = signal
      asked.seenLoading = false
      latest.current.loadOlder()
      return
    }
    let cancelled = false
    latest.current.stopFollowing()
    void (async () => {
      // The list first paints at its top and the follow hook then puts it
      // back where the reader was; scroll after that.
      await paint()
      await paint()
      if (cancelled || !node.isConnected) return
      node.scrollIntoView({ block: 'center' })
      // Taking the parameter out re-renders the list; it must hold this
      // place, not the one the jump left.
      latest.current.stopFollowing()
      unmark()
      node.setAttribute('data-located', '')
      marked.current = node
      timer.current = window.setTimeout(unmark, MARK_MS)
      landing.current = wanted
      clear()
    })()
    return () => {
      cancelled = true
    }
  }, [wanted, ready, hasOlder, loading, failed, signal, viewport])
}
