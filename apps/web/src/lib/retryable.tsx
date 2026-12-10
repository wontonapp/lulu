import { Component, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { lazy } from 'react'

import { ErrorState } from '@/components/error-state'
import { describeError } from '@/lib/errors'
import { claimRecovery, isMissingChunk, isPageBusy, isStaleChunk, recentlyReloaded, recoverMissingChunk } from '@/lib/chunk-recovery'


/**
 * A lazy chunk that failed to download. The page stays put instead of
 * reloading; the reader gets one sentence and a retry, and a retry that lands
 * while the phone is offline waits for the network instead of failing again.
 */
function ChunkError({ error, onRetry, compact, auto, onAutoRetry }: { error: Error; onRetry: () => void; compact?: boolean; auto: boolean; onAutoRetry: () => void }) {
  const copy = describeError(error)
  const offline = typeof navigator !== 'undefined' && !navigator.onLine
  const missing = isMissingChunk(error)
  const [waiting, setWaiting] = useState(offline)
  // Offline and non-chunk failures have nothing to probe: show the way out now.
  const [phase, setPhase] = useState<'recovering' | 'stuck'>(!missing || offline || recentlyReloaded() ? 'stuck' : 'recovering')
  // `yes` only after the probe saw a 404; a lost request stays `no`.
  const [stale, setStale] = useState<'unknown' | 'yes' | 'no'>('unknown')
  const retried = useRef(false)
  const attempt = useCallback(() => {
    if (!navigator.onLine) {
      setWaiting(true)
      return
    }
    setWaiting(false)
    if (stale === 'yes') {
      // The file is really gone; only a reload can fetch the new shell.
      window.location.reload()
      return
    }
    // Packet loss and manual retries stay on the page (no lost drafts).
    onRetry()
  }, [onRetry, stale])
  useEffect(() => {
    if (!missing || offline) return
    // A draft, or a small bubble inside a page someone is still reading, must
    // not lose its place to a reload; those ask before refreshing.
    const hold = compact === true || isPageBusy()
    if (hold) claimRecovery()
    let live = true
    const settle = async (gone: boolean): Promise<void> => {
      if (!live) return
      setStale(gone ? 'yes' : 'no')
      if (gone && !hold && !isPageBusy()) {
        const reloading = await recoverMissingChunk(error, true)
        if (live && !reloading) setPhase('stuck')
        return
      }
      setPhase('stuck')
    }
    if (recentlyReloaded()) {
      // The page was just reloaded; only the probe can tell loss from removal.
      setPhase('stuck')
      void isStaleChunk(error).then(settle)
      return () => {
        live = false
      }
    }
    setPhase('recovering')
    // One in-place re-import first: packet loss keeps the same file, a deploy
    // does not. Only a stale URL may reload the page.
    const timer = window.setTimeout(() => {
      if (!live) return
      if (!retried.current && auto) {
        retried.current = true
        onAutoRetry()
        onRetry()
        return
      }
      void isStaleChunk(error).then(settle)
    }, 500)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [auto, compact, error, missing, offline, onAutoRetry, onRetry])
  useEffect(() => {
    if (!offline) return
    const retry = (): void => onRetry()
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [offline, onRetry])
  // A missing file probes first; until it settles there is nothing to choose,
  // and a button that may vanish under the finger is worse than a short wait.
  const probing = missing && phase !== 'stuck'
  if (probing && !compact)
    return (
      <div className="grid min-h-40 place-items-center p-4 text-sm text-muted-foreground">
        正在更新页面…
      </div>
    )
  if (compact)
    return (
      <div className="flex flex-wrap items-center gap-1.5 py-1 text-xs text-muted-foreground">
        <span>{probing ? '正在更新页面…' : stale === 'yes' ? '页面是旧版本，这里没加载出来' : '这里没加载出来'}</span>
        {!probing && (
          <button type="button" className="rounded border px-1.5 py-0.5 hover:text-foreground" onClick={attempt}>
            {waiting ? '等网络' : '重试'}
          </button>
        )}
      </div>
    )
  return (
    <div className="grid min-h-40 place-items-center p-4">
      <div className="flex flex-col items-center gap-2">
        <ErrorState
          copy={{
            code: 'network',
            title: stale === 'yes' ? '页面是旧版本，没加载出来' : '这里没加载出来',
            hint: stale === 'yes' ? '新版本已经装好了，点重试刷新一次。' : waiting ? '网络好了会自动接着加载，打过的话都还在。' : '网络出了点问题。重试一下，打过的话都还在。',
            detail: copy.detail,
          }}
          onRetry={attempt}
        />
        {waiting && <p className="text-xs text-muted-foreground">正在等网络…</p>}
      </div>
    </div>
  )
}

interface BoundaryProps {
  onRetry: () => void
  /** The page this boundary is showing. A different page starts clean. */
  page: unknown
  compact?: boolean
  auto: boolean
  onAutoRetry: () => void
  children: ReactNode
}

class Boundary extends Component<BoundaryProps, { error: Error | null; page: unknown }> {
  override state = { error: null as Error | null, page: this.props.page }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  // Sibling routes reuse this instance, so one page's failed download would
  // otherwise stay on screen over every page opened after it.
  static getDerivedStateFromProps(props: BoundaryProps, state: { error: Error | null; page: unknown }): { error: null; page: unknown } | null {
    return props.page === state.page ? null : { error: null, page: props.page }
  }

  override render(): ReactNode {
    if (this.state.error) return <ChunkError error={this.state.error} onRetry={this.props.onRetry} compact={this.props.compact} auto={this.props.auto} onAutoRetry={this.props.onAutoRetry} />
    return this.props.children
  }
}

export type Loader = () => Promise<{ default: ComponentType<any> }>

// A page whose code already arrived renders in the same pass. React.lazy
// would suspend once more on every mount and flash the fallback.
const loaded = new WeakMap<Loader, ComponentType<any>>()

function fetched(load: Loader): Promise<{ default: ComponentType<any> }> {
  return load().then((module) => {
    loaded.set(load, module.default)
    return module
  })
}

/** True once a page's code is in memory and it can paint in one pass. */
export function isLoaded(load: Loader): boolean {
  return loaded.has(load)
}

/** Settles when the page's code arrived or failed; the page itself reports a failure when it is opened. */
export function whenLoaded(load: Loader): Promise<void> {
  return loaded.has(load) ? Promise.resolve() : fetched(load).then(() => undefined, () => undefined)
}

/** Fetch a page's code ahead of the tap. A failure here is silent: opening the page tries again and reports. */
export function preload(load: Loader): void {
  void whenLoaded(load)
}

/** Suspense plus a retry that re-imports the module instead of reloading the page. */
export function Retryable({
  load,
  fallback,
  compact,
  ...props
}: {
  load: Loader
  fallback: ReactNode
  compact?: boolean
  [key: string]: unknown
}) {
  const [attempt, setAttempt] = useState(0)
  // Only the first failure may retry in place; the next one checks the file.
  const [autoLeft, setAutoLeft] = useState(1)
  // A new lazy component per attempt: React.lazy caches its rejected promise.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const Page = useMemo(() => loaded.get(load) ?? lazy(() => fetched(load)), [load, attempt])
  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  const spendAuto = useCallback(() => setAutoLeft(0), [])
  return (
    <Boundary key={attempt} page={load} onRetry={retry} compact={compact} auto={autoLeft > 0} onAutoRetry={spendAuto}>
      <Suspense fallback={fallback}>
        <Page {...props} />
      </Suspense>
    </Boundary>
  )
}
