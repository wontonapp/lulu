import { randomUUID } from 'node:crypto'

import type { LinkRow } from './types.js'

export type NotifyKind = 'task_done' | 'task_failed' | 'task_waiting' | 'schedule_done' | 'schedule_failed' | 'schedule_skipped' | 'agent_check'

const DEDUPE_MS = 60 * 60_000

export interface NotifyHost {
  link(userId: string): LinkRow | undefined
  notice(userId: string, taskId: string | null, id: string, text: string, reuse?: { roundId?: string; bubbleId?: string }): void
}

/** Bell notifications also go to the bound WeChat, without ever throwing. */
export class WechatNotify {
  readonly #host: NotifyHost
  readonly #sent = new Map<string, number>()

  constructor(host: NotifyHost) {
    this.#host = host
  }

  notify(userId: string, taskId: string | null, kind: NotifyKind, title: string, body: string, dedupe?: string, reuse?: { roundId?: string; bubbleId?: string }): void {
    const link = this.#host.link(userId)
    if (!link || link.status === 'disconnected') return
    if (kind === 'agent_check' ? link.notify_agent !== 1 : link.notify !== 1) return
    const key = dedupe ? `${userId}:${dedupe}` : `${userId}:${taskId ?? ''}:${kind}`
    const now = Date.now()
    const previous = this.#sent.get(key)
    if (previous && now - previous < DEDUPE_MS) return
    this.#sent.set(key, now)
    if (this.#sent.size > 1_000) {
      for (const [entry, at] of this.#sent) if (now - at > DEDUPE_MS) this.#sent.delete(entry)
    }
    const text = [title.trim(), body.trim()].filter(Boolean).join('\n')
    if (text !== '') this.#host.notice(userId, taskId, randomUUID(), text, reuse)
  }
}
