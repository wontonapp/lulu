import type { Db } from '../db.js'
import type { TaskManager } from '../tasks.js'
import type { WechatApi } from './api.js'
import { handleMessages } from './inbound.js'
import type { LinkRow } from './types.js'
import { WechatError } from './types.js'
import type { VoiceService } from '../voice/service.js'

const EMPTY_DELAY_MS = 300
const MAX_BACKOFF_MS = 30_000
/** In-flight downloads get this long to finish after polling stops. */
const STOP_GRACE_MS = 5_000

export interface WorkerHost {
  db: Db
  stagingRoot: string
  /** Test/dev instances point the fake iLink at loopback. */
  mediaLoopback: boolean
  row(userId: string): LinkRow | undefined
  token(row: LinkRow): string
  apiFor(baseUrl: string): WechatApi
  tasks(): TaskManager
  send(link: LinkRow, to: string, contextToken: string | undefined, text: string): Promise<void>
  saveContext(userId: string, value: string): void
  voice(): VoiceService
  note(userId: string, message: string): void
  setError(userId: string, category: WechatError['category'], message: string, status: 'expired' | 'error'): void
  clearError(userId: string): void
  stopped(): boolean
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  const timer = setTimeout(resolve, ms)
  signal.addEventListener('abort', () => {
    clearTimeout(timer)
    resolve()
  }, { once: true })
  return promise
}

interface Run {
  stop: AbortController
  grace: AbortController
  run: Promise<void>
}

export class WechatWorkers {
  readonly #host: WorkerHost
  readonly #runs = new Map<string, Run>()
  /** Start and stop for one user run one after the other. */
  readonly #serial = new Map<string, Promise<void>>()

  constructor(host: WorkerHost) {
    this.#host = host
  }

  async startAll(): Promise<void> {
    const rows = this.#host.db.raw.prepare("SELECT user_id FROM wechat_links WHERE status IN ('active','error')").all() as unknown as { user_id: string }[]
    for (const row of rows) await this.start(row.user_id)
  }

  start(userId: string): Promise<void> {
    return this.#queue(userId, () => this.#start(userId))
  }

  stop(userId: string): Promise<void> {
    return this.#queue(userId, () => this.#stop(userId))
  }

  async stopAll(): Promise<void> {
    const runs = [...this.#runs.values()]
    for (const entry of runs) entry.stop.abort()
    const done = Promise.allSettled(runs.map((entry) => entry.run))
    if (!(await this.#within(done, STOP_GRACE_MS))) {
      for (const entry of runs) entry.grace.abort()
      await this.#within(done, 1_000)
    }
    for (const [userId, entry] of this.#runs) if (runs.includes(entry)) this.#runs.delete(userId)
  }

  #queue(userId: string, work: () => Promise<void>): Promise<void> {
    const previous = this.#serial.get(userId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    this.#serial.set(userId, next)
    void next.finally(() => {
      if (this.#serial.get(userId) === next) this.#serial.delete(userId)
    }).catch(() => undefined)
    return next
  }

  async #start(userId: string): Promise<void> {
    if (this.#host.stopped()) return
    if (this.#runs.get(userId)?.stop.signal.aborted === false) return
    const row = this.#host.row(userId)
    if (!row || row.status === 'expired' || row.status === 'disconnected') return
    const stop = new AbortController()
    const grace = new AbortController()
    try {
      void this.#host.apiFor(row.base_url).notifyStart(this.#host.token(row)).catch(() => undefined)
    } catch {
      // A changed key heals on the next rebind.
    }
    const run = this.#run(userId, stop, grace)
    this.#runs.set(userId, { stop, grace, run })
    void run
  }

  async #stop(userId: string): Promise<void> {
    const entry = this.#runs.get(userId)
    if (!entry) return
    entry.stop.abort()
    const row = this.#host.row(userId)
    if (row) {
      try {
        void this.#host.apiFor(row.base_url).notifyStop(this.#host.token(row)).catch(() => undefined)
      } catch {
        // Token may already be gone during a rebind.
      }
    }
    if (await this.#within(entry.run, STOP_GRACE_MS)) return
    entry.grace.abort()
    if (await this.#within(entry.run, 1_000)) return
    if (this.#runs.get(userId)?.stop === entry.stop) this.#runs.delete(userId)
  }

  async #within(promise: Promise<unknown>, ms: number): Promise<boolean> {
    const { promise: late, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(resolve, ms)
    try {
      return await Promise.race([promise.then(() => true, () => true), late.then(() => false)])
    } finally {
      clearTimeout(timer)
    }
  }

  async #run(userId: string, stop: AbortController, grace: AbortController): Promise<void> {
    const signal = stop.signal
    try {
      let failures = 0
      while (!signal.aborted) {
        const row = this.#host.row(userId)
        if (!row || row.status === 'expired' || row.status === 'disconnected') break
        const api = this.#host.apiFor(row.base_url)
        try {
          const token = this.#host.token(row)
          const response = await api.getUpdates(token, row.sync_buf ?? '', signal)
          if (signal.aborted) break
          const messages = response.msgs ?? []
          let complete = true
          if (messages.length > 0) complete = await handleMessages(this.#host, userId, messages, grace.signal)
          // A cut-off batch must be fetched again: seen rows for unfinished
          // messages were rolled back, so nothing is lost.
          if (!complete) break
          // A run detached after the grace timeout may wake up after a new run
          // already advanced the cursor; only the tracked one may write.
          if (this.#runs.get(userId)?.stop !== stop) break
          if (response.get_updates_buf && this.#host.db.open) {
            this.#host.db.raw.prepare('UPDATE wechat_links SET sync_buf = ?, updated_at = ? WHERE user_id = ?').run(response.get_updates_buf, Date.now(), userId)
          }
          // After a restart the slot map is empty; a first clean poll must not
          // erase an outbound error that survived in the row.
          if (failures > 0) this.#host.clearError(userId)
          failures = 0
          if (messages.length === 0) await wait(response.longpolling_timeout_ms && response.longpolling_timeout_ms < 1000 ? response.longpolling_timeout_ms : EMPTY_DELAY_MS, signal)
        } catch (error) {
          if (signal.aborted) break
          if (error instanceof WechatError && (error.category === 'session_expired' || error.category === 'token_invalid')) {
            this.#host.setError(userId, 'session_expired', '微信登录过期了，收不到也发不出', 'expired')
            this.#host.note(userId, '微信登录过期了')
            return
          }
          failures += 1
          const category = error instanceof WechatError && error.category === 'egress_blocked' ? 'egress_blocked' : error instanceof WechatError && error.category === 'connect_failed' ? 'connect_failed' : 'upstream_error'
          this.#host.setError(userId, category, category === 'connect_failed' ? '连不上微信' : '微信那边报错', 'error')
          await wait(Math.min(MAX_BACKOFF_MS, 2_000 * 2 ** (failures - 1)), signal)
        }
      }
    } finally {
      if (this.#runs.get(userId)?.stop === stop) this.#runs.delete(userId)
    }
  }
}
