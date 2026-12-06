import type { Db } from '../db.js'
import type { EventLog } from '../eventlog.js'
import type { LinkRow } from './types.js'

export interface OutboundHost {
  db: Db
  log: EventLog
  link(userId: string): LinkRow | undefined
  sendText(userId: string, text: string): Promise<void>
}

/** Follows the user's main chat and hands new assistant text to WeChat. */
export class WechatOutbound {
  readonly #host: OutboundHost
  readonly #unsubscribe = new Map<string, () => void>()

  constructor(host: OutboundHost) {
    this.#host = host
  }

  startAll(): void {
    const rows = this.#host.db.raw.prepare("SELECT user_id FROM wechat_links WHERE status IN ('active','error')").all() as unknown as { user_id: string }[]
    for (const row of rows) this.start(row.user_id)
  }

  start(userId: string): void {
    if (this.#unsubscribe.has(userId)) return
    const link = this.#host.link(userId)
    const main = this.#host.db.mainTask(userId)
    if (!link || !main) return
    const unsubscribe = this.#host.log.subscribe(main.id, (event) => {
      if (event.kind === 'message.assistant') {
        const payload = event.payload as { messageId: string; state: string }
        if (payload.state !== 'end') return
        const row = this.#host.db.message(payload.messageId)
        if (!row || row.role !== 'assistant') return
        const text = row.text.trim()
        if (text !== '' && text !== 'NO_REPLY') void this.#host.sendText(userId, text).catch(() => undefined)
        return
      }
      if (event.kind === 'task.notice') {
        const text = (event.payload as { text: string }).text.trim()
        if (text !== '') void this.#host.sendText(userId, text).catch(() => undefined)
      }
    })
    this.#unsubscribe.set(userId, unsubscribe)
  }

  stop(userId: string): void {
    this.#unsubscribe.get(userId)?.()
    this.#unsubscribe.delete(userId)
  }

  stopAll(): void {
    for (const unsubscribe of this.#unsubscribe.values()) unsubscribe()
    this.#unsubscribe.clear()
  }
}
