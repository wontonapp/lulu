import type { Db } from '../db.js'
import type { TaskManager } from '../tasks.js'
import type { WechatApi } from './api.js'
import { handleMessages } from './inbound.js'
import type { LinkRow } from './types.js'
import { WechatError } from './types.js'

const EMPTY_DELAY_MS = 300
const MAX_BACKOFF_MS = 30_000

export interface WorkerHost {
  db: Db
  stagingRoot: string
  row(userId: string): LinkRow | undefined
  token(row: LinkRow): string
  apiFor(baseUrl: string): WechatApi
  tasks(): TaskManager
  send(link: LinkRow, to: string, contextToken: string | undefined, text: string): Promise<void>
  saveContext(userId: string, value: string): void
  note(userId: string, message: string): void
  setError(userId: string, category: WechatError['category'], message: string, status: 'expired' | 'error'): void
  clearError(userId: string): void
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

export class WechatWorkers {
  readonly #host: WorkerHost
  readonly #stop = new Map<string, AbortController>()

  constructor(host: WorkerHost) {
    this.#host = host
  }

  startAll(): void {
    const rows = this.#host.db.raw.prepare("SELECT user_id FROM wechat_links WHERE status IN ('active','error')").all() as unknown as { user_id: string }[]
    for (const row of rows) this.start(row.user_id)
  }

  start(userId: string): void {
    if (this.#stop.has(userId)) return
    const row = this.#host.row(userId)
    if (!row || row.status === 'expired' || row.status === 'disconnected') return
    const controller = new AbortController()
    this.#stop.set(userId, controller)
    try {
      void this.#host.apiFor(row.base_url).notifyStart(this.#host.token(row)).catch(() => undefined)
    } catch {
      // A changed key heals on the next rebind.
    }
    void this.#run(userId, controller.signal)
  }

  stop(userId: string): void {
    this.#stop.get(userId)?.abort()
    this.#stop.delete(userId)
    const row = this.#host.row(userId)
    if (!row) return
    try {
      void this.#host.apiFor(row.base_url).notifyStop(this.#host.token(row)).catch(() => undefined)
    } catch {
      // Token may already be gone during a rebind.
    }
  }

  stopAll(): void {
    for (const controller of this.#stop.values()) controller.abort()
    this.#stop.clear()
  }

  async #run(userId: string, signal: AbortSignal): Promise<void> {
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
        if (messages.length > 0) await handleMessages(this.#host, userId, messages)
        if (response.get_updates_buf) {
          this.#host.db.raw.prepare('UPDATE wechat_links SET sync_buf = ?, updated_at = ? WHERE user_id = ?').run(response.get_updates_buf, Date.now(), userId)
        }
        if (row.status === 'error') this.#host.clearError(userId)
        failures = 0
        if (messages.length === 0) await wait(response.longpolling_timeout_ms && response.longpolling_timeout_ms < 1000 ? response.longpolling_timeout_ms : EMPTY_DELAY_MS, signal)
      } catch (error) {
        if (signal.aborted) break
        if (error instanceof WechatError && error.category === 'session_expired') {
          this.#host.setError(userId, 'session_expired', '微信登录过期了，收不到也发不出', 'expired')
          this.#host.note(userId, '微信登录过期了')
          this.#stop.delete(userId)
          return
        }
        failures += 1
        const category = error instanceof WechatError && error.category === 'egress_blocked' ? 'egress_blocked' : error instanceof WechatError && error.category === 'connect_failed' ? 'connect_failed' : 'upstream_error'
        this.#host.setError(userId, category, category === 'connect_failed' ? '连不上微信' : '微信那边报错', 'error')
        await wait(Math.min(MAX_BACKOFF_MS, 2_000 * 2 ** (failures - 1)), signal)
      }
    }
    this.#stop.delete(userId)
  }
}
