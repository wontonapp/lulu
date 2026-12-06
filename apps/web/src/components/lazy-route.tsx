import { Component, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { lazy } from 'react'

import { ErrorState } from '@/components/error-state'
import { describeError } from '@/lib/errors'

/**
 * A lazy chunk that failed to download. The page stays put instead of
 * reloading; the reader gets one sentence and a retry, and a retry that lands
 * while the phone is offline waits for the network instead of failing again.
 */
function ChunkError({ error, onRetry, compact }: { error: Error; onRetry: () => void; compact?: boolean }) {
  const copy = describeError(error)
  const offline = typeof navigator !== 'undefined' && !navigator.onLine
  const [waiting, setWaiting] = useState(offline)
  const attempt = useCallback(() => {
    if (!navigator.onLine) {
      setWaiting(true)
      return
    }
    setWaiting(false)
    onRetry()
  }, [onRetry])
  useEffect(() => {
    if (!offline) return
    const retry = (): void => onRetry()
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [offline, onRetry])
  if (compact)
    return (
      <div className="flex flex-wrap items-center gap-1.5 py-1 text-xs text-muted-foreground">
        <span>这里没加载出来</span>
        <button type="button" className="rounded border px-1.5 py-0.5 hover:text-foreground" onClick={attempt}>
          {waiting ? '等网络' : '重试'}
        </button>
      </div>
    )
  return (
    <div className="grid min-h-40 place-items-center p-4">
      <div className="flex flex-col items-center gap-2">
        <ErrorState
          copy={{
            code: 'network',
            title: '这里没加载出来',
            hint: waiting ? '网络好了会自动接着加载，打过的话都还在。' : '网络出了点问题。重试一下，打过的话都还在。',
            detail: copy.detail,
          }}
          onRetry={attempt}
        />
        {waiting && <p className="text-xs text-muted-foreground">正在等网络…</p>}
      </div>
    </div>
  )
}

class Boundary extends Component<{ onRetry: () => void; compact?: boolean; children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  override render(): ReactNode {
    if (this.state.error) return <ChunkError error={this.state.error} onRetry={this.props.onRetry} compact={this.props.compact} />
    return this.props.children
  }
}

/** Suspense plus a retry that re-imports the module instead of reloading the page. */
export function Retryable({
  load,
  fallback,
  compact,
  ...props
}: {
  load: () => Promise<{ default: ComponentType<any> }>
  fallback: ReactNode
  compact?: boolean
  [key: string]: unknown
}) {
  const [attempt, setAttempt] = useState(0)
  // A new lazy component per attempt: React.lazy caches its rejected promise.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const Page = useMemo(() => lazy(load), [load, attempt])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  return (
    <Boundary key={attempt} onRetry={retry} compact={compact}>
      <Suspense fallback={fallback}>
        <Page {...props} />
      </Suspense>
    </Boundary>
  )
}
