import { useCallback, useEffect, useRef, useState } from 'react'

import { api, ApiError, isApiError } from '@/lib/api'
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
   * Pull status-shaped queries again: after a reconnect, when the page
   * becomes visible, and on `resync`. Events alone must not be the truth.
   */
  onSync?: () => void
}

const PAGE = 200

/**
 * History first (JSON pages), then SSE from the last seq. Events are applied
 * in small batches so token floods do not render once per token. Pages that
 * fold their own view pass `fold: false` to skip the duplicate TaskView.
 */
export function useTaskStream(taskId: string | null, options: TaskStreamOptions = {}): TaskStream {
  const fold = options.fold !== false
  const [view, setView] = useState<TaskView>(EMPTY_VIEW)
  const [version, setVersion] = useState(0)
  const [state, setState] = useState<StreamState>('idle')
  const [error, setError] = useState<ApiError | null>(null)
  const eventsRef = useRef<WireEvent[]>([])
  const lastSeqRef = useRef(0)
  const touchedRef = useRef(0)
  const lastTouchedRef = useRef(0)
  const nudgeRef = useRef<(() => void) | null>(null)
  const syncRef = useRef(options.onSync)
  syncRef.current = options.onSync

  const resync = useCallback((): void => {
    lastTouchedRef.current = Date.now()
    nudgeRef.current?.()
    syncRef.current?.()
  }, [])

  const touchedAt = useCallback(() => Math.max(touchedRef.current, lastTouchedRef.current), [])

  useEffect(() => {
    if (!taskId) return
    const wake = (): void => {
      if (document.visibilityState === 'visible') resync()
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', resync)
    return () => {
      document.removeEventListener('visibilitychange', wake)
      window.removeEventListener('online', resync)
    }
  }, [taskId, resync])

  useEffect(() => {
    eventsRef.current = []
    lastSeqRef.current = 0
    touchedRef.current = 0
    setView(EMPTY_VIEW)
    setVersion((v) => v + 1)
    setError(null)
    if (!taskId) {
      setState('idle')
      return
    }
    setState('loading')
    const controller = new AbortController()
    const signal = controller.signal
    let current = EMPTY_VIEW
    let lastSeq = lastSeqRef.current
    let opened = false
    let pending: WireEvent[] = []
    let timer: ReturnType<typeof setTimeout> | null = null

    const flush = (): void => {
      timer = null
      if (signal.aborted || pending.length === 0) return
      const batch = pending
      pending = []
      if (fold) {
        for (const event of batch) current = applyEvent(current, event)
        setView(current)
      }
      eventsRef.current = eventsRef.current.concat(batch)
      setVersion((v) => v + 1)
    }
    const push = (event: WireEvent): void => {
      if (event.seq <= lastSeq) return
      lastSeq = event.seq
      lastSeqRef.current = event.seq
      touchedRef.current = Date.now()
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


    const run = async (): Promise<void> => {
      // 1. History. A missing route just means we start from the live stream.
      try {
        for (;;) {
          const page = await api<{ events?: unknown[]; lastSeq?: number }>(
            `/api/tasks/${encodeURIComponent(taskId)}/events/history`,
            { query: { after: lastSeq, limit: PAGE }, signal },
          )
          const list = (page.events ?? []).map(toWireEvent).filter((e): e is WireEvent => e !== null)
          for (const event of list) push(event)
          if (list.length < PAGE) break
        }
        flush()
      } catch (failure) {
        if (signal.aborted) return
        if (isApiError(failure) && !['not_wired'].includes(failure.code)) {
          setError(failure)
          setState('failed')
          if (['not_found', 'unauthorized', 'forbidden'].includes(failure.code)) return
        }
      }
      // 2. Live tail.
      await streamSse({
        url: `/api/tasks/${encodeURIComponent(taskId)}/events?after=${lastSeq}`,
        signal,
        lastEventId: lastSeq ? String(lastSeq) : null,
        onOpen: () => {
          setState('live')
          setError(null)
          touchedRef.current = Date.now()
          // A reconnect may have skipped the terminal status; ask for it.
          if (opened) syncRef.current?.()
          opened = true
          void checkDraining()
        },
        onConnection: (abort) => {
          nudgeRef.current = abort
        },
        onFrame: (frame) => {
          try {
            const parsed = JSON.parse(frame.data) as { kind?: unknown }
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
          nudgeRef.current = null
          const status = (failure as { status?: number }).status
          if (status === 404) {
            setError(new ApiError('not_found', 404, 'task not found'))
            setState('failed')
          } else if (status === 401 || status === 403) {
            setError(new ApiError(status === 401 ? 'unauthorized' : 'forbidden', status, 'stream refused'))
            setState('failed')
          } else {
            setState('reconnecting')
          }
        },
      })
    }
    void run()
    return () => {
      controller.abort()
      if (timer) clearTimeout(timer)
    }
  }, [taskId])

  return { view, events: eventsRef.current, version, state, error, resync, touchedAt }
}
