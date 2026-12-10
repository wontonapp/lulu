import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError } from '@/lib/api'
import { dropOnSignOut, keptEpoch } from '@/lib/kept'
import { clearStream, noteStream } from '@/lib/network'
import { useCacheRestored, useCacheVerified } from '@/lib/query-cache'
import { streamSse } from '@/lib/sse'
import { applyEvent, EMPTY_VIEW, toWireEvent, type TaskView, type WireEvent } from '@/lib/task-view'

export type StreamState = 'idle' | 'loading' | 'live' | 'updating' | 'reconnecting' | 'failed'

export interface TaskStream {
  /** Live fold of every event received so far. */
  view: TaskView
  /** All events, in order; stable array identity per `version`. */
  events: readonly WireEvent[]
  version: number
  state: StreamState
  error: ApiError | null
  /** Drop the open connection and resume from the last seq right away. */
  resync: () => void
  /** When the last event arrived, or the last resync was asked for. */
  touchedAt: () => number
}

export interface TaskStreamOptions {
  fold?: boolean
  /**
   * First seq to read. Everything before it is already in the durable table,
   * so no history pages are pulled. `null` means "not known yet": wait.
   */
  from?: number | null
  /**
   * Pull status-shaped queries again: after a reconnect, when the page
   * becomes visible, and on `resync`. Events alone must not be the truth.
   */
  onSync?: () => void
  /** Raw events after cursor checks; for side channels outside the fold. */
  onEvent?: (event: WireEvent) => void
  /**
   * Hold what was received for the page's next visit. A reader of the tail
   * only (one that waits for a single kind of event) passes `false`: its
   * slice is not the conversation's and must not stand in for it.
   */
  keep?: boolean
}

interface Kept {
  events: WireEvent[]
  view: TaskView
  /** The cursor the slice was opened after: it holds everything in (fromSeq, lastSeq]. */
  fromSeq: number
  lastSeq: number
}

// What each stream had received when its page was last on screen. A page
// that comes back starts from it and resumes after its last seq, so its first
// paint is the one the reader left; replaying the journal again would rebuild
// the open rounds a moment later and move every line under them.
const kept = new Map<string, Kept>()
const MOST_KEPT = 6

dropOnSignOut(() => kept.clear())

/**
 * Live SSE from `from`, folded in small batches so token floods do not render
 * once per token. Pages that fold their own view pass `fold: false` to skip
 * the duplicate TaskView.
 */
export function useTaskStream(taskId: string | null, options: TaskStreamOptions = {}): TaskStream {
  const verified = useCacheVerified()
  const restored = useCacheRestored()
  const fold = options.fold !== false
  const from = options.from
  const fromRef = useRef(from)
  fromRef.current = from
  // `undefined` is the old shape (replay from 0); `null` means not known yet.
  const fromKnown = from !== null
  const keep = options.keep !== false
  const key = taskId && keep ? `${taskId}:${fold ? 'view' : 'events'}` : null
  const first = useRef(key ? kept.get(key) : undefined).current
  const [view, setView] = useState<TaskView>(first?.view ?? EMPTY_VIEW)
  const [version, setVersion] = useState(0)
  const [state, setState] = useState<StreamState>('idle')
  const [error, setError] = useState<ApiError | null>(null)
  const viewRef = useRef<TaskView>(first?.view ?? EMPTY_VIEW)
  const eventsRef = useRef<WireEvent[]>(first?.events ?? [])
  const lastSeqRef = useRef(first?.lastSeq ?? 0)
  // Where the slice in hand begins; `null` until a connection opens one.
  const sliceFromRef = useRef<number | null>(first?.fromSeq ?? null)
  const touchedRef = useRef(0)
  const lastTouchedRef = useRef(0)
  const nudgeRef = useRef<((immediate?: boolean) => void) | null>(null)
  const activeRef = useRef<string | null>(first ? taskId : null)
  const connectedRef = useRef(false)
  const stoppedRef = useRef(false)
  const syncRef = useRef(options.onSync)
  syncRef.current = options.onSync
  const eventRef = useRef(options.onEvent)
  eventRef.current = options.onEvent

  const resync = useCallback((): void => {
    lastTouchedRef.current = Date.now()
    nudgeRef.current?.()
    syncRef.current?.()
  }, [])

  const touchedAt = useCallback(() => Math.max(touchedRef.current, lastTouchedRef.current), [])

  useEffect(() => {
    if (!taskId) return
    stoppedRef.current = false
    const wake = (): void => {
      if (stoppedRef.current || document.visibilityState !== 'visible') return
      if (!connectedRef.current) nudgeRef.current?.(true)
      resync()
    }
    const offline = (): void => {
      if (stoppedRef.current) return
      connectedRef.current = false
      nudgeRef.current?.()
      setState('reconnecting')
      noteStream(`task:${taskId}`, 'reconnecting')
    }
    const online = (): void => {
      if (stoppedRef.current) return
      if (!connectedRef.current) nudgeRef.current?.(true)
      resync()
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('offline', offline)
    window.addEventListener('online', online)
    return () => {
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('offline', offline)
      window.removeEventListener('online', online)
    }
  }, [taskId, resync])

  useEffect(() => {
    if (!verified) return
    const reset = (): void => {
      viewRef.current = EMPTY_VIEW
      eventsRef.current = []
      lastSeqRef.current = 0
      sliceFromRef.current = null
      setView(EMPTY_VIEW)
      setVersion((v) => v + 1)
      setState('loading')
    }
    if (!taskId) {
      activeRef.current = null
      reset()
      setState('idle')
      return
    }
    const same = activeRef.current === taskId
    const saved = same || !key ? undefined : kept.get(key)
    if (saved) {
      viewRef.current = saved.view
      eventsRef.current = saved.events
      lastSeqRef.current = saved.lastSeq
      sliceFromRef.current = saved.fromSeq
      setView(saved.view)
      setVersion((v) => v + 1)
    } else if (!same) reset()
    if (!fromKnown) {
      activeRef.current = taskId
      if (!same) setState('loading')
      return
    }
    // A later refetch may move the boundary; the open connection already
    // carries everything from its own cursor, so only a task switch reconnects.
    if (same && connectedRef.current) return
    const start = fromRef.current ?? 0
    // A slice opened later than this page asks for has a hole before it;
    // resuming after its end would never fill the hole.
    if (sliceFromRef.current !== null && sliceFromRef.current > Math.max(0, start - 1)) reset()
    // Resuming after a drop: continue from what was already applied, not from
    // a boundary that may have moved past it. Otherwise the first event at
    // `start` would be skipped (`after` is exclusive).
    const upstream = lastSeqRef.current > 0 ? lastSeqRef.current : Math.max(0, start - 1)
    sliceFromRef.current ??= upstream
    const sliceFrom = sliceFromRef.current
    const signedIn = keptEpoch()
    activeRef.current = taskId
    setError(null)
    setState('loading')
    const controller = new AbortController()
    const signal = controller.signal
    let current = viewRef.current
    let lastSeq = upstream
    let opened = false
    let pending: WireEvent[] = []
    let timer: ReturnType<typeof setTimeout> | null = null

    const flush = (): void => {
      timer = null
      if (pending.length === 0) return
      const batch = pending
      pending = []
      if (fold) {
        for (const event of batch) current = applyEvent(current, event)
        viewRef.current = current
        setView(current)
      }
      eventsRef.current = eventsRef.current.concat(batch)
      lastSeqRef.current = lastSeq
      // Unmounting on sign-out flushes too; that must not put the old account's slice back.
      if (key && signedIn === keptEpoch()) {
        kept.delete(key)
        kept.set(key, { events: eventsRef.current, view: viewRef.current, fromSeq: sliceFrom, lastSeq })
        if (kept.size > MOST_KEPT) kept.delete(kept.keys().next().value!)
      }
      setVersion((v) => v + 1)
    }
    const push = (event: WireEvent): void => {
      if (signal.aborted || event.seq <= lastSeq) return
      lastSeq = event.seq
      touchedRef.current = Date.now()
      eventRef.current?.(event)
      pending.push(event)
      if (!timer) timer = setTimeout(flush, 40)
    }
    const checkDraining = async (): Promise<void> => {
      try {
        const response = await fetch('/healthz', { cache: 'no-store', signal })
        const body = (await response.json()) as { draining?: unknown }
        if (body.draining === true) setState('updating')
      } catch {
        // The reconnect banner already covers an unreachable server.
      }
    }

    const streamId = `task:${taskId}`
    const run = async (): Promise<void> => {
      await streamSse({
        url: `/api/tasks/${encodeURIComponent(taskId)}/events?after=${upstream}`,
        signal,
        nudgeDelayMs: 3_000,
        lastEventId: upstream ? String(upstream) : null,
        onOpen: () => {
          connectedRef.current = true
          if (signal.aborted) return
          setState('live')
          noteStream(streamId, 'live')
          setError(null)
          touchedRef.current = Date.now()
          // A reconnect may have skipped the terminal status; ask for it.
          if (opened) {
            syncRef.current?.()
            void checkDraining()
          }
          opened = true
        },
        onConnection: (abort) => {
          nudgeRef.current = abort
        },
        onFrame: (frame) => {
          if (frame.event === 'boot') {
            // A cold screen has no snapshot yet; a restored one was painted
            // seconds ago and its live cursor already covers the gap.
            if (!restored) syncRef.current?.()
            return
          }
          if (frame.event === 'evicted') {
            stoppedRef.current = true
            nudgeRef.current = null
            clearStream(streamId)
            setState('idle')
            return true
          }
          try {
            const parsed = JSON.parse(frame.data) as { kind?: unknown }
            if (parsed.kind === 'server.restarting') { nudgeRef.current?.(); return }
            if (parsed.kind === 'server.draining') {
              setState('updating')
              return
            }
            const event = toWireEvent(parsed)
            if (event) push(event)
          } catch {
            // keepalive or malformed frame: nothing to apply
          }
        },
        onError: (failure) => {
          connectedRef.current = false
          const status = typeof failure === 'object' && failure !== null && 'status' in failure ? Number(failure.status) : undefined
          if (status === 404 || status === 401 || status === 403) {
            stoppedRef.current = true
            nudgeRef.current = null
          }
          if (status === 404) {
            setError(new ApiError('not_found', 404, 'task not found'))
            clearStream(streamId)
            setState('failed')
          } else if (status === 401 || status === 403) {
            setError(new ApiError(status === 401 ? 'unauthorized' : 'forbidden', status, 'stream refused'))
            clearStream(streamId)
            setState('failed')
          } else {
            noteStream(streamId, 'reconnecting')
            setState('reconnecting')
          }
        },
      })
    }
    void run()
    return () => {
      // The last 40 ms of events already advanced the cursor; render them here
      // so a reconnect for a moved boundary does not drop them.
      flush()
      connectedRef.current = false
      clearStream(streamId)
      controller.abort()
      clearTimeout(timer ?? undefined)
    }
    // `view` is the fold so far; re-running on it would drop the connection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, fromKnown, fold, keep, verified, restored])

  return { view, events: eventsRef.current, version, state, error, resync, touchedAt }
}
