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
  | 'activity'
  | 'mint'
  | 'quota'
  | 'schedules'
  | 'pets'
  | 'admin'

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
  activity: { taskId: string }
  mint: Record<string, never>
  quota: Record<string, never>
  schedules: Record<string, never>
  pets: Record<string, never>
  admin: Record<string, never>
}

export interface UserEvent<K extends UserEventKind = UserEventKind> {
  seq: number
  kind: K
  payload: UserEventPayloads[K]
  at: number
}

type Listener = (event: UserEvent) => void

/** Per-user ring; 200 hints cover a reconnect, older gaps get `resync`. */
const RING = 200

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
  #seq = 0
  readonly #rings = new Map<string, UserEvent[]>()
  readonly #subs = new Map<string, Set<Listener>>()

  /** Bumps the sequence even when nobody listens, so a later resume sees the gap. */
  publish<K extends UserEventKind>(userId: string, kind: K, payload: UserEventPayloads[K]): UserEvent<K> {
    const event = { seq: ++this.#seq, kind, payload, at: Date.now() }
    const ring = this.#rings.get(userId) ?? []
    ring.push(event)
    if (ring.length > RING) ring.splice(0, ring.length - RING)
    this.#rings.set(userId, ring)
    for (const listener of this.#subs.get(userId) ?? []) {
      try {
        listener(event)
      } catch {
        // A broken socket must not stop the others.
      }
    }
    return event
  }

  subscribe(userId: string, after: number, listener: Listener): Subscription {
    const ring = this.#rings.get(userId) ?? []
    const oldest = ring[0]?.seq ?? this.#seq + 1
    const gap = after > 0 && (after > this.#seq || after < oldest - 1)
    const replay = ring.filter((event) => event.seq > after)
    const listeners = this.#subs.get(userId) ?? new Set<Listener>()
    this.#subs.set(userId, listeners)
    listeners.add(listener)
    return {
      replay,
      gap,
      unsubscribe: () => {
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
