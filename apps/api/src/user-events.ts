import { randomUUID } from 'node:crypto'

import { STYLE_EVENT } from '@cellar/shared'

/** Hints a page needs; the row in SQLite stays the truth after any hint. */
export type UserEventKind =
  | 'notification'
  | 'tasks'
  | 'task'
  | 'contacts'
  | 'dms'
  | 'dm'
  | 'groups'
  | 'group'
  | 'agent'
  | 'face'
  | 'wechat'
  | 'channels'
  | 'activity'
  | 'mint'
  | 'cobuild'
  | 'quota'
  | 'schedules'
  | 'safety'
  | 'pets'
  | 'admin'
  | 'boot'
  | 'restart'
  | 'connectors'
  | typeof STYLE_EVENT

export interface UserEventPayloads {
  notification: { id: string; kind: string }
  tasks: Record<string, never>
  task: { taskId: string; status?: string }
  contacts: Record<string, never>
  dms: Record<string, never>
  dm: { taskId: string }
  groups: Record<string, never>
  group: { groupId: string }
  agent: Record<string, never>
  face: { code: string }
  wechat: Record<string, never>
  channels: Record<string, never>
  activity: { taskId: string }
  mint: Record<string, never>
  cobuild: { buildId: string }
  quota: Record<string, never>
  schedules: Record<string, never>
  safety: Record<string, never>
  pets: Record<string, never>
  admin: Record<string, never>
  boot: Record<string, never>
  restart: { at: number }
  connectors: Record<string, never>
  [STYLE_EVENT]: Record<string, never>
}

export interface UserEvent<K extends UserEventKind = UserEventKind> {
  seq: number
  kind: K
  payload: UserEventPayloads[K]
  at: number
}

type Listener = (events: UserEvent[]) => void

/** Per-user ring; 200 hints cover a reconnect, older gaps get `resync`. */
const RING = 200
/** Offline accounts are dropped first; the buffer is only for reconnects. */
const MAX_USERS = 500

export interface Subscription {
  /** Events after `after`, ascending. */
  replay: UserEvent[]
  /** The requested cursor fell out of the ring (or predates this process). */
  gap: boolean
  unsubscribe: () => void
}

/**
 * In-process fan-out for user-visible changes. `seq` is process-wide and
 * monotonic; a reconnect resumes by `Last-Event-ID`. Payloads are tiny: the
 * page refetches the query named by `kind` instead of trusting the frame.
 */
export class UserEvents {
  /** Cursors from another process cannot be trusted; the page resyncs. */
  readonly generation = randomUUID()
  #seq = 0
  readonly #order = new Map<string, true>()
  readonly #rings = new Map<string, UserEvent[]>()
  readonly #subs = new Map<string, Set<Listener>>()
  readonly #queues = new Map<Listener, UserEvent[]>()

  /** Bumps the sequence even when nobody listens, so a later resume sees the gap. */
  publish<K extends UserEventKind>(userId: string, kind: K, payload: UserEventPayloads[K]): UserEvent<K> {
    const event = { seq: ++this.#seq, kind, payload, at: Date.now() }
    const ring = this.#rings.get(userId) ?? []
    ring.push(event)
    if (ring.length > RING) ring.splice(0, ring.length - RING)
    this.#rings.set(userId, ring)
    this.#order.delete(userId)
    this.#order.set(userId, true)
    while (this.#order.size > MAX_USERS) {
      const candidates = [...this.#order.keys()]
      const victim = candidates.find((id) => this.connections(id) === 0) ?? candidates[0]
      if (victim === undefined) break
      this.#order.delete(victim)
      this.#rings.delete(victim)
    }
    for (const listener of this.#subs.get(userId) ?? []) this.#enqueue(listener, event)
    return event
  }

  /** Live hints only: no ring for offline users, so a broadcast cannot evict their resumes. */
  broadcast<K extends UserEventKind>(kind: K, payload: UserEventPayloads[K]): void {
    const event = { seq: ++this.#seq, kind, payload, at: Date.now() }
    for (const listeners of this.#subs.values()) {
      for (const listener of listeners) this.#enqueue(listener, event)
    }
  }

  #enqueue(listener: Listener, event: UserEvent): void {
    const queue = this.#queues.get(listener)
    if (queue) {
      queue.push(event)
      return
    }
    const queued = [event]
    this.#queues.set(listener, queued)
    queueMicrotask(() => {
      while (queued.length > 0) {
        try {
          listener(queued.splice(0, 100))
        } catch {
          // A broken socket must not stop the others.
        }
      }
      this.#queues.delete(listener)
    })
  }

  subscribe(userId: string, after: number | null, listener: Listener): Subscription {
    const ring = this.#rings.get(userId) ?? []
    const oldest = ring[0]?.seq ?? this.#seq + 1
    const gap = after !== null && (after > this.#seq || after < oldest - 1)
    const replay = ring.filter((event) => event.seq > (after ?? 0))
    this.#order.delete(userId)
    this.#order.set(userId, true)
    const listeners = this.#subs.get(userId) ?? new Set<Listener>()
    this.#subs.set(userId, listeners)
    listeners.add(listener)
    return {
      replay,
      gap,
      unsubscribe: () => {
        this.#queues.delete(listener)
        listeners.delete(listener)
        if (listeners.size === 0) this.#subs.delete(userId)
      },
    }
  }

  /** Live SSE connections for a user. */
  connections(userId: string): number {
    return this.#subs.get(userId)?.size ?? 0
  }

  get seq(): number {
    return this.#seq
  }
}
