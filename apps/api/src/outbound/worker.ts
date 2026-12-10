import { readdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import { LEASE_MS, type DeliveryRow, type OutboundStore } from './store.js'
import type { Outbound } from './service.js'
import type { WechatError } from '../wechat/types.js'

const BACKOFF_MS = [5_000, 25_000, 120_000, 600_000]
const MAX_ATTEMPTS = 5
const RATE_PAUSE_MS = 60_000
const SAFE_ERROR: Record<string, string> = {
  window_closed: '超过一天没互动',
  rejected: '对面拒收',
  limited: '对面暂时限制发送',
  send_timeout: '发送超时',
  session_expired: '会话过期',
  token_invalid: '登录过期',
  not_linked: '连接不在了或换了账号',
  connect_failed: '连不上',
  egress_blocked: '出网代理拦住了',
  upstream_error: '对面出错',
  rate_limited: '对面限流',
  restart_unknown: '发送中断',
  credentials: '平台凭据不对',
  quota: '平台额度用完',
  kicked: '连接被别处顶掉',
  unconfigured: '管理员还没开通',
  invalid_input: '内容格式不对或文件不可用',
  unknown_channel: '渠道不认识',
  internal_error: '发送出错',
}

/** Platform codes are numbers or short snake_case identifiers; Node codes like ENOENT are dropped. */
function safeCode(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined
  if (typeof value !== 'string') return undefined
  return /^-?\d{1,12}$/.test(value) || /^[a-z][a-z0-9_]{1,31}$/.test(value) ? value : undefined
}

export function safeFailure(category: string, code: unknown): { category: string; message: string; code?: string } {
  const safe = safeCode(code)
  return { category, message: SAFE_ERROR[category] ?? '发送出错', ...(safe ? { code: safe } : {}) }
}

const RATE_TRIP = 3

export interface DeliveryWorkerDeps {
  store: OutboundStore
  outbound: Outbound
  deliver: (row: DeliveryRow) => Promise<string | undefined>
  delivered: (row: DeliveryRow) => void
  isOpen: () => boolean
  snapshotDir?: string
}

/** One loop drains outbound_deliveries; one stop flag ends it before the DB closes. */
export class DeliveryWorker {
  readonly #deps: DeliveryWorkerDeps
  readonly #ratePaused = new Map<string, number>()
  readonly #rateStrikes = new Map<string, number>()
  #loop: Promise<void> | undefined
  #stop = false
  #signal: (() => void) | undefined

  constructor(deps: DeliveryWorkerDeps) {
    this.#deps = deps
  }

  start(): void {
    this.#deps.store.recoverSending(Date.now())
    this.#run()
    void this.#cleanSnapshots().catch(() => undefined)
  }

  /** Failed media keeps its snapshot for manual retry; older ones go after 30 days. */
  async #cleanSnapshots(): Promise<void> {
    const dir = this.#deps.snapshotDir
    if (!dir) return
    const cutoff = Date.now() - 30 * 86_400_000
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const info = await stat(path.join(dir, name)).catch(() => undefined)
      if (info?.isFile() && info.mtimeMs < cutoff) await rm(path.join(dir, name), { force: true })
    }
  }

  /** Wakes the loop; ignored once settled so late enqueues cannot restart it. */
  wake(): void {
    if (this.#stop) return
    this.#signal?.()
    this.#run()
  }

  async settle(): Promise<void> {
    this.#stop = true
    this.#signal?.()
    await this.#loop
  }

  #run(): void {
    if (this.#loop || this.#stop) return
    this.#loop = this.#drain()
      .catch((error: unknown) => console.error('delivery worker failed', error))
      .finally(() => {
        this.#loop = undefined
      })
  }

  async #drain(): Promise<void> {
    while (!this.#stop) {
      if (!this.#deps.isOpen()) return
      const now = Date.now()
      const reclaimed = this.#deps.store.reclaimStale(now - LEASE_MS, now)
      for (const row of reclaimed) await this.#deps.outbound.announceRow(row)
      const row = this.#deps.store.claim(now)
      if (!row) {
        const next = this.#deps.store.nextDue()
        const waitMs = next === null ? Infinity : Math.max(0, next - Date.now())
        if (waitMs > 0) await this.#pause(waitMs)
        continue
      }
      const key = this.#key(row)
      if (this.#paused(key)) {
        this.#deps.store.markQueued(row.id, Math.max(0, row.attempts - 1), now + this.#pausedFor(key), 'rate_limited', '平台限流，稍后自动重试')
        await this.#deps.outbound.announceRow(row)
        continue
      }
      await this.#deps.outbound.announceRow(row)
      await this.#deliverOne(row)
    }
    if (this.#stop || !this.#deps.isOpen()) return
  }

  #pause(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    const timer = setTimeout(resolve, Math.min(ms, 600_000))
    timer.unref()
    this.#signal = () => {
      clearTimeout(timer)
      resolve()
    }
    return promise.finally(() => {
      this.#signal = undefined
    })
  }

  #key(row: DeliveryRow): string {
    return `${row.channel}:${row.user_id}`
  }

  #paused(key: string): boolean {
    const until = this.#ratePaused.get(key)
    if (until === undefined) return false
    if (Date.now() >= until) {
      this.#ratePaused.delete(key)
      this.#rateStrikes.delete(key)
      return false
    }
    return true
  }

  #pausedFor(key: string): number {
    return Math.max(0, (this.#ratePaused.get(key) ?? 0) - Date.now())
  }

  async #deliverOne(row: DeliveryRow): Promise<void> {
    try {
      const serverMessageId = await this.#deps.deliver(row)
      if (!this.#deps.isOpen()) return
      this.#deps.store.markSent(row.id, serverMessageId)
      if (row.payload.kind !== 'text') void rm(row.payload.path, { force: true })
      this.#deps.delivered(row)
    } catch (error) {
      if (!this.#deps.isOpen()) return
      const failure = error as Partial<WechatError> & { message?: string; code?: number | string }
      const { category, message, code } = safeFailure(failure.category ?? 'internal_error', failure.code)
      if (category === 'rate_limited' || category === 'limited') {
        const key = this.#key(row)
        const strikes = (this.#rateStrikes.get(key) ?? 0) + 1
        this.#rateStrikes.set(key, strikes)
        if (strikes >= RATE_TRIP) this.#ratePaused.set(key, Date.now() + RATE_PAUSE_MS)
        this.#retry(row, category, message, strikes >= RATE_TRIP ? RATE_PAUSE_MS : BACKOFF_MS[Math.min(row.attempts - 1, BACKOFF_MS.length - 1)]!, code)
      } else if (category === 'connect_failed' || category === 'egress_blocked' || category === 'upstream_error') {
        this.#retry(row, category, message, BACKOFF_MS[Math.min(row.attempts - 1, BACKOFF_MS.length - 1)]!, code)
      } else {
        this.#deps.store.failGroupAfter(row, category, message, code)
      }
    }
    if (this.#deps.isOpen()) await this.#deps.outbound.announceRow(row)
  }

  #retry(row: DeliveryRow, category: string, message: string, delayMs: number, code?: string): void {
    if (row.attempts >= MAX_ATTEMPTS) {
      this.#deps.store.failGroupAfter(row, category, message, code)
      return
    }
    const jitter = 1 + (Math.random() * 0.4 - 0.2)
    this.#deps.store.markQueued(row.id, row.attempts, Date.now() + Math.round(delayMs * jitter), category, message, code)
  }
}
