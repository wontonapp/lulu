import { validateAnalyticsEvent, type AnalyticsEventName, type PropsOf } from '@cellar/shared'

import type { Db } from '../db.js'
import { AnalyticsStore, type StoredEvent } from './store.js'

const MAX_QUEUE = 500
const MAX_PATH = 200

export type Device = 'phone' | 'desktop' | 'bot' | 'unknown'

export interface TrackContext {
  sessionId?: string | null
  path?: string | null
  userAgent?: string | null
  device?: Device
  at?: number
}

export interface ClientEvent {
  name: string
  props?: unknown
  path?: string
  at?: number
}

export interface AssignmentSource {
  /** Persisted groups only; asking here must not expose anyone. */
  groupsFor(userId: string): Record<string, string>
}

export function deviceOf(userAgent: string | null | undefined): Device {
  if (!userAgent) return 'unknown'
  if (/bot|crawler|spider/i.test(userAgent)) return 'bot'
  if (/iphone|android.*mobile|mobile.*android|ipod/i.test(userAgent)) return 'phone'
  return 'desktop'
}

function pathOf(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return null
  return raw.slice(0, MAX_PATH)
}

/**
 * Buffers into one transaction per tick. `track` never awaits disk: callers on
 * the request path only pay validation and a JSON stringify.
 */
export class Analytics {
  readonly #store: AnalyticsStore
  readonly #now: () => number
  #queue: StoredEvent[] = []
  #scheduled = false
  #waiters: (() => void)[] = []
  #assignments: AssignmentSource | null = null
  #groups = new Map<string, Record<string, string>>()

  constructor(db: Db, now: () => number = Date.now) {
    this.#store = new AnalyticsStore(db)
    this.#now = now
  }

  setAssignments(source: AssignmentSource): void {
    this.#assignments = source
  }

  #push(event: StoredEvent): void {
    this.#queue.push(event)
    if (!this.#scheduled) {
      this.#scheduled = true
      setImmediate(() => {
        this.#scheduled = false
        this.flush()
      })
    }
    if (this.#queue.length >= MAX_QUEUE) this.flush()
  }

  #stored(userId: string | null, name: string, props: Record<string, string | number | boolean>, ctx: TrackContext): StoredEvent {
    const experiments = userId ? this.#groupsOf(userId) : {}
    return {
      userId,
      sessionId: ctx.sessionId ?? null,
      name,
      at: ctx.at ?? this.#now(),
      path: pathOf(ctx.path),
      device: ctx.device ?? deviceOf(ctx.userAgent),
      experiments: Object.keys(experiments).length > 0 ? JSON.stringify(experiments) : null,
      props: JSON.stringify(props),
    }
  }

  #groupsOf(userId: string): Record<string, string> {
    const cached = this.#groups.get(userId)
    if (cached) return cached
    const groups = this.#assignments?.groupsFor(userId) ?? {}
    this.#groups.set(userId, groups)
    return groups
  }

  rememberGroups(userId: string, key: string, variant: string): void {
    const groups = this.#groupsOf(userId)
    groups[key] = variant
  }

  track<N extends AnalyticsEventName>(user: { id: string } | null, name: N, props: PropsOf<N>, ctx: TrackContext = {}): void {
    const checked = validateAnalyticsEvent(name, props)
    if (!checked.ok) throw new Error(checked.reason)
    this.#push(this.#stored(user?.id ?? null, checked.name, checked.props, ctx))
  }

  /** Front-end batch; the first bad event names the index and the reason. */
  capture(userId: string | null, events: ClientEvent[], ctx: TrackContext): number {
    const checked: { name: AnalyticsEventName; props: Record<string, string | number | boolean>; path: string | null; at: number }[] = []
    for (const [index, event] of events.entries()) {
      const result = validateAnalyticsEvent(event.name, event.props)
      if (!result.ok) throw new Error(`event ${index}: ${result.reason}`)
      const at = typeof event.at === 'number' && Number.isFinite(event.at) ? Math.min(Math.max(event.at, this.#now() - 86_400_000), this.#now()) : this.#now()
      checked.push({ name: result.name, props: result.props, path: pathOf(event.path), at })
    }
    for (const event of checked) this.#push(this.#stored(userId, event.name, event.props, { ...ctx, path: event.path, at: event.at }))
    return checked.length
  }

  /** Runs synchronously; failures keep the batch for the next tick and stay visible. */
  flush(): void {
    if (this.#queue.length === 0) {
      for (const resolve of this.#waiters.splice(0)) resolve()
      return
    }
    const batch = this.#queue
    this.#queue = []
    try {
      this.#store.insertMany(batch)
    } catch (error) {
      this.#queue = [...batch, ...this.#queue]
      console.error('analytics flush failed', error)
      if (!this.#scheduled) {
        this.#scheduled = true
        setImmediate(() => {
          this.#scheduled = false
          this.flush()
        })
      }
      return
    }
    if (this.#queue.length === 0) for (const resolve of this.#waiters.splice(0)) resolve()
  }

  /** Test helper: resolves after everything queued so far has hit the table. */
  drained(): Promise<void> {
    if (this.#queue.length === 0 && !this.#scheduled) return Promise.resolve()
    const { promise, resolve } = Promise.withResolvers<void>()
    this.#waiters.push(resolve)
    return promise
  }

  prune(retainMs = 400 * 86_400_000): void {
    this.#store.pruneBefore(this.#now() - retainMs)
  }

  count(): number {
    return this.#store.count()
  }
}
