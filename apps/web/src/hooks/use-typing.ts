import { useCallback, useEffect, useRef } from 'react'

import { api } from '@/lib/api'

const EVERY_MS = 2_000

/**
 * Reports the composer's state to the task: at most one "still typing" per two
 * seconds, and an empty box always goes right away so a held burst can start.
 */
export interface TypingReporter {
  (hasText: boolean): void
  /** The person typed within the last second and a half. */
  recent(): boolean
}

export function useTyping(taskId: string | null | undefined): TypingReporter {
  const sentAt = useRef(0)
  const last = useRef<boolean | null>(null)
  const typedAt = useRef(0)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const report = useCallback((hasText: boolean): void => {
    if (hasText) typedAt.current = Date.now()
    if (!taskId) return
    const send = (value: boolean): void => {
      if (value && last.current === true) return
      last.current = value
      sentAt.current = Date.now()
      void api(`/api/tasks/${encodeURIComponent(taskId)}/typing`, { method: 'POST', body: { hasText: value } }).catch(() => undefined)
    }
    if (!hasText) {
      window.clearTimeout(timer.current)
      timer.current = undefined
      send(false)
      return
    }
    if (Date.now() - sentAt.current >= EVERY_MS) {
      send(true)
      return
    }
    if (timer.current !== undefined) return
    timer.current = window.setTimeout(() => {
      timer.current = undefined
      send(true)
    }, EVERY_MS - (Date.now() - sentAt.current))
  }, [taskId])
  return Object.assign(report, { recent: () => Date.now() - typedAt.current < 1_500 })
}
