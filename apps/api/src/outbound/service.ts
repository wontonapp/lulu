import { randomUUID } from 'node:crypto'

import type { Db } from '../db.js'
import type { EventLog } from '../eventlog.js'
import { publicLink, PublicOriginError } from '../public-origin.js'
import { toText, splitText } from '../wechat/format.js'
import type { DeliveryRow, OutboundStore, RoundDelivery } from './store.js'

export interface Origin {
  channel: string
  accountId: string
  target: string
}

export interface OutboundDeps {
  db: Db
  store: OutboundStore
  log: EventLog
  appPublicOrigin: string
  wake: () => void
  /** How long a tool waits for the first send result; production uses 10 s. */
  waitMs?: number
}

export type SendOutcome =
  | { status: 'sent' }
  | { status: 'failed'; category: string; message: string }
  | { status: 'retrying'; category: string; message: string }
  | { status: 'sending' }

/** 12-07 16:31: one successful send went queued→sent in about 1 s. */
const SEND_WAIT_MS = 10_000

const UNSURE: Record<string, true> = { send_timeout: true, restart_unknown: true }

export interface DeliveryJson {
  status: RoundDelivery['status']
  sent: number
  total: number
  channel: string
  category?: string
  code?: string
  attempts: number
  lastAttemptAt: string | null
  canRetry: boolean
}

export function serializeDelivery(state: RoundDelivery): DeliveryJson {
  return {
    status: state.status,
    sent: state.sent,
    total: state.total,
    channel: state.channel,
    attempts: state.attempts,
    lastAttemptAt: state.lastAttemptAt > 0 ? new Date(state.lastAttemptAt).toISOString() : null,
    canRetry: state.status === 'failed' && !UNSURE[state.category ?? ''],
    ...(state.category ? { category: state.category } : {}),
    ...(state.code ? { code: state.code } : {}),
  }
}
const MAX_CHUNKS = 8

/** Enqueues what a round owes and tells the web its delivery state. */
export class Outbound {
  readonly #deps: OutboundDeps
  readonly #blockedRounds = new Set<string>()

  constructor(deps: OutboundDeps) {
    this.#deps = deps
  }

  wake(): void {
    this.#deps.wake()
  }

  /** Waits for the group's first real result, or returns `sending` after the deadline. */
  async waitResult(ids: readonly string[], timeoutMs = this.#deps.waitMs ?? SEND_WAIT_MS): Promise<SendOutcome> {
    const rows = ids.map((id) => this.#deps.store.get(id)).filter((row): row is DeliveryRow => row !== undefined)
    if (rows.length !== ids.length) return { status: 'failed', category: 'internal_error', message: '投递记录没建起来' }
    const outcome = (): SendOutcome | undefined => {
      const failed = rows.find((row) => row.status === 'failed')
      if (failed) return { status: 'failed', category: failed.error_category ?? 'rejected', message: failed.error_message ?? '没发出去' }
      if (rows.every((row) => row.status === 'sent')) return { status: 'sent' }
      const retrying = rows.find((row) => row.status === 'queued' && row.attempts > 0)
      if (retrying) return { status: 'retrying', category: retrying.error_category ?? 'limited', message: retrying.error_message ?? '对面限制发送，正在重试' }
      return undefined
    }
    const answered = outcome()
    if (answered?.status === 'sent' || answered?.status === 'failed') return answered

    const { promise, resolve } = Promise.withResolvers<SendOutcome>()
    let late = answered?.status === 'retrying'
    if (late) resolve(answered!)
    const offs = ids.map((id) => this.#deps.store.watch(id, () => {
      for (const row of rows) Object.assign(row, this.#deps.store.get(row.id) ?? row)
      const result = outcome()
      if (!result) return
      if (result.status === 'retrying') {
        if (!late) {
          late = true
          resolve(result)
        }
        return
      }
      for (const off of offs) off()
      if (late) this.#lateResult(rows.find((row) => row.id === (result.status === 'failed' ? rows.find((one) => one.status === 'failed')?.id : row.id)) ?? rows[0]!)
      else resolve(result)
    }))
    const timer = setTimeout(() => {
      late = true
      resolve({ status: 'sending' })
    }, timeoutMs)
    return promise.finally(() => {
      clearTimeout(timer)
      if (!late) for (const off of offs) off()
    })
  }

  /** The tool already said "sending"; leave the real result for the next turn only. */
  #lateResult(row: DeliveryRow): void {
    if (!row.task_id || !this.#deps.db.open) return
    const name = row.channel === 'wechat' ? '微信' : row.channel === 'feishu' ? '飞书' : row.channel === 'wecom' ? '企业微信' : row.channel
    const text = row.status === 'sent'
      ? `刚才那条已经送到${name}了。`
      : UNSURE[row.error_category ?? '']
        ? `刚才那条发往${name}的状态不确定：${row.error_message ?? '发送中断'}，先确认再重发。`
        : `刚才那条没送到${name}：${row.error_message ?? row.error_category ?? '发送失败'}。`
    this.#deps.db.raw
      .prepare('INSERT INTO outbound_context (id, task_id, round_id, text, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), row.task_id, row.round_id, text, Date.now())
  }

  /** The origin the round's user message carried, if it came from outside. */
  origin(taskId: string, roundId: string): Origin | undefined {
    const row = this.#deps.db.raw
      .prepare("SELECT origin_channel AS channel, origin_account_id AS account, origin_target AS target FROM messages WHERE task_id = ? AND round_id = ? AND role = 'user' AND origin_channel IS NOT NULL ORDER BY seq DESC LIMIT 1")
      .get(taskId, roundId) as { channel: string; account: string; target: string } | undefined
    return row ? { channel: row.channel, accountId: row.account, target: row.target } : undefined
  }

  /** Newest origin in the task; a quick reply may outrun its own round row. */
  originLatest(taskId: string): Origin | undefined {
    const row = this.#deps.db.raw
      .prepare("SELECT origin_channel AS channel, origin_account_id AS account, origin_target AS target FROM messages WHERE task_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1")
      .get(taskId) as { channel: string | null; account: string | null; target: string | null } | undefined
    return row?.channel && row.target ? { channel: row.channel, accountId: row.account ?? '', target: row.target } : undefined
  }

  /**
   * Enqueues a finished round's text (and its reaction fallback) inside the
   * caller's transaction. Returns false when the round has no outside origin.
   */
  round(taskId: string, roundId: string, text: string, emoji?: string, override?: Origin, kick = true): boolean {
    const origin = override ?? this.origin(taskId, roundId)
    if (!origin) return false
    const body = text.trim() === '' ? emoji?.trim() ?? '' : text
    return this.text(taskId, roundId, origin, body, undefined, kick)
  }

  /** Tell the other side that only the links blocked the send, and leave a note for the next turn. */
  #blocked(taskId: string, roundId: string, origin: Origin, error: PublicOriginError, kick = true): void {
    if (this.#blockedRounds.has(roundId)) return
    this.#blockedRounds.add(roundId)
    if (this.#blockedRounds.size > 1_000) this.#blockedRounds.delete(this.#blockedRounds.values().next().value!)
    const reason = error.source === 'url' ? '这条链接不是可用的公网 https 地址' : error.reason === 'unconfigured' ? '对外地址还没配置' : '对外地址不是公网地址'
    const text = `这条里的链接发不出去：${reason}。文件可以改用发文件。`
    this.#deps.db.raw
      .prepare('INSERT INTO outbound_context (id, task_id, round_id, text, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), taskId, roundId, `上一轮有链接没发出去：${reason}。照实告诉主人，或改用发文件。`, Date.now())
    this.#deps.store.enqueue({
      id: randomUUID(),
      userId: this.#deps.db.task(taskId)!.user_id,
      taskId,
      roundId,
      groupKey: `blocked:${roundId}`,
      channel: origin.channel,
      target: origin.target,
      payload: { kind: 'text', text },
    })
    if (kick) this.#deps.wake()
  }

  text(taskId: string, roundId: string, origin: Origin, markdown: string, messageId?: string, kick = true): boolean {
    let text: string
    try {
      text = toText(markdown, this.#deps.appPublicOrigin).trim()
    } catch (error) {
      if (!(error instanceof PublicOriginError)) throw error
      this.#blocked(taskId, roundId, origin, error, kick)
      return true
    }
    if (text === '' || text === 'NO_REPLY') return false
    const parts = splitText(text, 2_000, MAX_CHUNKS)
    const tail = publicLink(this.#deps.appPublicOrigin, `/t/${taskId}`)
    const finalParts = splitText(text, 2_000, MAX_CHUNKS + 1).length > MAX_CHUNKS
      ? [...parts, ...(tail ? [`太长了，剩下的看网页：${tail}`] : [])]
      : parts
    const userId = this.#deps.db.task(taskId)!.user_id
    finalParts.forEach((part, index) => {
      this.#deps.store.enqueue({
        userId,
        taskId,
        roundId,
        messageId,
        groupKey: `round:${roundId}`,
        channel: origin.channel,
        target: origin.target,
        payload: { kind: 'text', text: part },
        chunkIndex: index,
        chunkCount: finalParts.length,
        ...(index > 0 ? { notBefore: Date.now() + index * 1_200 } : {}),
      })
    })
    if (kick) this.#deps.wake()
    return true
  }

  /** A tool-initiated message, already snapshotted and with its web bubble. */
  media(taskId: string, roundId: string, origin: Origin, input: { id: string; messageId: string; kind: 'image' | 'file'; path: string; name: string }): void {
    this.#deps.store.enqueue({
      id: input.id,
      userId: this.#deps.db.task(taskId)!.user_id,
      taskId,
      roundId,
      messageId: input.messageId,
      groupKey: `media:${roundId}:${input.id}`,
      channel: origin.channel,
      target: origin.target,
      payload: { kind: input.kind, path: input.path, name: input.name },
    })
    this.#deps.wake()
    const row = this.#deps.store.get(input.id)
    if (row) void this.announceRow(row)
  }

  /** Tool text: gets its own bubble and delivery row. */
  sendText(taskId: string, roundId: string, origin: Origin, input: { id: string; messageId: string; text: string; formatted?: boolean }): string[] | undefined {
    const text = input.formatted ? input.text.trim() : toText(input.text, this.#deps.appPublicOrigin).trim()
    if (text === '') return undefined
    const parts = splitText(text, 2_000, MAX_CHUNKS)
    const ids: string[] = []
    parts.forEach((part, index) => {
      const row = this.#deps.store.enqueue({
        id: index === 0 ? input.id : undefined,
        userId: this.#deps.db.task(taskId)!.user_id,
        taskId,
        roundId,
        messageId: input.messageId,
        groupKey: `send:${input.id}`,
        channel: origin.channel,
        target: origin.target,
        payload: { kind: 'text', text: part },
        chunkIndex: index,
        chunkCount: parts.length,
        ...(index > 0 ? { notBefore: Date.now() + index * 1_200 } : {}),
      })
      ids.push(row.id)
    })
    this.#deps.wake()
    const row = this.#deps.store.get(ids.at(-1)!)
    if (row) void this.announceRow(row)
    return ids
  }

  bubbleStates(taskId: string, ids: readonly string[], userId: string): Map<string, RoundDelivery> {
    return this.#deps.store.byMessage(taskId, ids, userId)
  }

  /** ask_user text, missing from messages. */
  ask(taskId: string, roundId: string, question: string, questionId: string, override?: Origin): void {
    const origin = override ?? this.origin(taskId, roundId)
    if (!origin) return
    let text: string
    try {
      text = toText(question, this.#deps.appPublicOrigin)
    } catch (error) {
      if (!(error instanceof PublicOriginError)) throw error
      this.#blocked(taskId, roundId, origin, error)
      return
    }
    this.#deps.store.enqueue({
      userId: this.#deps.db.task(taskId)!.user_id,
      taskId,
      roundId,
      groupKey: `ask:${questionId}`,
      channel: origin.channel,
      target: origin.target,
      payload: { kind: 'text', text },
    })
    this.#deps.wake()
  }

  /** Failure/timeout summary for a round that produced no assistant text. */
  fail(taskId: string, roundId: string, text: string, override?: Origin): void {
    const origin = override ?? this.origin(taskId, roundId)
    if (!origin) return
    let body: string
    try {
      body = toText(text, this.#deps.appPublicOrigin)
    } catch (error) {
      if (!(error instanceof PublicOriginError)) throw error
      this.#blocked(taskId, roundId, origin, error)
      return
    }
    this.#deps.store.enqueue({
      userId: this.#deps.db.task(taskId)!.user_id,
      taskId,
      roundId,
      groupKey: `fail:${roundId}`,
      channel: origin.channel,
      target: origin.target,
      payload: { kind: 'text', text: body },
    })
    this.#deps.wake()
  }

  /** Enqueues a notification to every configured channel of the user. */
  notice(userId: string, taskId: string | null, id: string, text: string, reuse?: { roundId?: string; bubbleId?: string }): void {
    const link = this.#deps.db.raw.prepare("SELECT ilink_user_id FROM wechat_links WHERE user_id = ? AND status <> 'disconnected'").get(userId) as { ilink_user_id: string } | undefined
    if (!link) return
    let body: string
    try {
      body = toText(text, this.#deps.appPublicOrigin)
    } catch (error) {
      if (!(error instanceof PublicOriginError)) throw error
      body = text.replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, '').replace(/[ \t]{2,}/g, ' ').trim()
      if (body === '') return
    }
    const main = this.#deps.db.ensureMainTask(userId)
    const recent = !reuse && taskId === null
      ? undefined
      : !reuse
        ? (this.#deps.db.raw.prepare("SELECT round_id AS round, id AS bubble FROM bubbles WHERE task_id = ? AND text = ? AND (channel IS NULL OR channel = 'wechat') AND created_at > ? ORDER BY created_at DESC LIMIT 1").get(main.id, body, Date.now() - 5_000) as { round: string; bubble: string } | undefined)
        : undefined
    let roundId = reuse?.roundId ?? recent?.round
    let bubbleId = reuse?.bubbleId ?? recent?.bubble
    if (!roundId || !bubbleId) {
      roundId = randomUUID()
      this.#deps.db.createRound(roundId, main.id)
      bubbleId = randomUUID()
      this.#deps.db.addBubble({ id: bubbleId, taskId: main.id, roundId, type: 'text', text: body, channel: 'wechat' })
      this.#deps.db.indexBubble(bubbleId)
      this.#deps.db.finishRound(roundId, 'done', { tools: 0, durationMs: 0, ok: true })
      void this.#deps.log.append(main.id, 'message.bubble', { taskId: main.id, roundId, messageId: bubbleId, type: 'text', text: body, channel: 'wechat' }).catch(() => undefined)
    } else {
      this.#deps.db.updateBubbleChannel(bubbleId, 'wechat')
    }
    const row = this.#deps.store.enqueue({
      userId,
      taskId: main.id,
      roundId,
      messageId: bubbleId,
      groupKey: `notify:${id}`,
      channel: 'wechat',
      target: link.ilink_user_id,
      payload: { kind: 'text', text: body },
    })
    this.#deps.wake()
    void this.announceRow(row)
  }

  /** Kicks the worker and pushes the round's aggregate state to open pages. */
  async announce(taskId: string | null, roundId: string | null): Promise<void> {
    if (!taskId || !roundId || !this.#deps.db.open) return
    const owner = this.#deps.db.task(taskId)?.user_id
    if (!owner) return
    const state = this.#deps.store.rounds(taskId, [roundId], owner).get(roundId)
    if (!state) return
    await this.#deps.log.append(taskId, 'delivery.updated', { taskId, roundId, ...serializeDelivery(state) }).catch(() => undefined)
  }

  async announceRow(row: DeliveryRow): Promise<void> {
    if (!row.task_id || !row.round_id || !this.#deps.db.open) return
    if (row.message_id === null) {
      await this.announce(row.task_id, row.round_id)
      return
    }
    const state = this.#deps.store.byMessage(row.task_id, [row.message_id], row.user_id).get(row.message_id)
    if (!state) return
    await this.#deps.log.append(row.task_id, 'delivery.updated', { taskId: row.task_id, roundId: row.round_id, messageId: row.message_id, ...serializeDelivery(state) }).catch(() => undefined)
  }
}
