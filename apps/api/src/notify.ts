import { randomUUID } from 'node:crypto'

import { humanizePreviewLinks, notificationPath, type NotificationTarget } from '@cellar/shared'
import type { ApiConfig } from './config.js'
import { containsSecret } from './memory.js'
import type { Db, ScheduleRow, TaskRow } from './db.js'
import type { Pusher } from './push.js'
import { publicLink } from './public-origin.js'
import { sendWebhook } from './webhook.js'
import { webhookTargets, type WebhookPlatform } from './connect/webhooks.js'
import type { WechatNotify } from './wechat/notify.js'

/** A secret anywhere in the line is hidden whole; a mid-cut secret would leak. */
const HIDDEN = '[含号码或密钥，已隐藏]'
function clip(text: string, max: number): string {
  if (containsSecret(text)) return HIDDEN
  return text.length > max ? `${text.slice(0, max - 3)}…` : text
}

export interface BatchDetail { deliverables: { id: string; name: string; size: number; mime: string }[]; pages: { id: string; title: string }[]; roundId?: string }

/** In-site notifications (bell), the user's optional webhook, and web push. */
export class Notifier {
  readonly #deps: { config: ApiConfig; db: Db; push?: Pusher; wechat?: WechatNotify; onCard?: (taskId: string, roundId: string, bubbleId: string, text: string, type: 'text' | 'page' | 'deliverable', extra?: Record<string, unknown>) => void }

  constructor(deps: { config: ApiConfig; db: Db; push?: Pusher; wechat?: WechatNotify; onCard?: (taskId: string, roundId: string, bubbleId: string, text: string, type: 'text' | 'page' | 'deliverable', extra?: Record<string, unknown>) => void }) {
    this.#deps = deps
  }

  #link(target: NotificationTarget): string | null {
    return publicLink(this.#deps.config.appPublicOrigin, notificationPath(target) ?? '/notifications')
  }

  /** Last thing the agent said, one line: the useful human part of a run. */
  #summary(task: TaskRow): string {
    const text = humanizePreviewLinks(this.#deps.db.lastRenderableAssistant(task.id)?.text ?? '')
    const lines = text.split('\n').map((part) => part.trim()).filter(Boolean)
    // A closing fence, rule or table border is not a conclusion.
    const line = lines.reverse().find((part) => !/^```/.test(part) && !/^[-*_]{3,}$/.test(part) && !/^\|?[\s:|-]+\|?$/.test(part)) ?? ''
    return clip(line, 180)
  }

  #errorText(task: TaskRow): string {
    return clip(task.error_message ?? '点开看看任务卡', 300)
  }

  /** The newest unanswered ask_user question, so the owner can answer in place. */
  #question(task: TaskRow): { id: string; text: string } | undefined {
    const ask = this.#deps.db.lastAskBubble(task.id)
    const text = ask?.text?.trim() ?? ''
    if (!ask || text === '') return undefined
    return { id: ask.question_id ?? ask.id, text: clip(text, 160) }
  }

  #headline(task: TaskRow, kind: 'done' | 'failed'): string {
    const subject = this.#subject(task)
    return kind === 'failed' ? `「${subject}」没跑成` : `「${subject}」弄好了`
  }

  /** A heartbeat found something worth saying. */
  notifyHeartbeat(task: TaskRow, text: string, dedupeKey: string, reuse?: { roundId?: string; bubbleId?: string }): void {
    const full = text.trim().slice(0, 300)
    const first = full.split('\n')[0]?.trim() ?? ''
    const title = first.length > 48 ? `${first.slice(0, 47)}…` : first || '有新情况'
    const body = full
    this.#deps.db.addNotification({
      id: randomUUID(),
      userId: task.user_id,
      kind: 'agent_check',
      title,
      body,
      taskId: task.id,
      target: { type: 'main' },
      dedupeKey,
    })
    void this.#webhook(task, title, body, { type: 'main' })
    this.#push(task, title, body, { type: 'main' })
    this.#deps.wechat?.notify(task.user_id, task.id, 'agent_check', title, body, dedupeKey, reuse)
  }

  notifyScheduledTask(task: TaskRow, scheduleId: string, scheduleTitle: string): void {
    const failed = task.status === 'failed'
    const title = failed ? `「${scheduleTitle}」没跑成` : `「${scheduleTitle}」跑完了`
    const body = failed ? this.#errorText(task) : this.#summary(task)
    this.#deps.db.addNotification({
      id: randomUUID(),
      userId: task.user_id,
      kind: failed ? 'schedule_failed' : 'schedule_done',
      title,
      body,
      taskId: task.id,
      scheduleId,
      target: { type: 'task', taskId: task.id },
    })
    void this.#webhook(task, title, body, { type: 'task', taskId: task.id })
    this.#push(task, title, body, { type: 'task', taskId: task.id })
    this.#deps.wechat?.notify(task.user_id, task.id, failed ? 'schedule_failed' : 'schedule_done', title, body)
  }

  /** The daily run budget is spent; say so in-site and skip this slot. */
  notifyScheduleSkipped(schedule: ScheduleRow, reason: string): void {
    const title = `「${schedule.title}」这趟先跳过了`
    this.#deps.db.addNotification({
      id: randomUUID(),
      userId: schedule.user_id,
      kind: 'schedule_skipped',
      title,
      body: reason,
      scheduleId: schedule.id,
      target: { type: 'schedule', scheduleId: schedule.id },
    })
    this.#deps.wechat?.notify(schedule.user_id, null, 'schedule_skipped', title, reason, `schedule:${schedule.id}`)
  }

  /** Round-only extras queued for a side/task finish. */
  #pending = new Map<string, { kind: 'done' | 'failed'; items: Map<string, TaskRow>; details: Map<string, BatchDetail>; viewing: boolean; quiet: NodeJS.Timeout; hard: NodeJS.Timeout }>()
  #details = new Map<string, BatchDetail>()

  /** Adds this round's fresh deliverables and changed pages; appends across rounds. */
  addDetail(taskId: string, detail: BatchDetail): boolean {
    const merged = this.#details.get(taskId) ?? { deliverables: [], pages: [], roundId: undefined }
    for (const item of detail.deliverables) if (!merged.deliverables.some((old) => old.id === item.id)) merged.deliverables.push(item)
    for (const page of detail.pages) if (!merged.pages.some((old) => old.id === page.id)) merged.pages.push(page)
    if (detail.roundId) merged.roundId ??= detail.roundId
    this.#details.set(taskId, merged)
    let pending = false
    for (const batch of this.#pending.values()) if (batch.items.has(taskId)) {
      batch.details.set(taskId, merged)
      pending = true
    }
    return pending
  }

  /** Any own task that finishes or needs an answer while the page is closed. */
  notifyTask(task: TaskRow, kind: 'done' | 'failed' | 'waiting_user', viewing = false): void {
    if (task.agent_check === 1 || task.kind === 'friend' || task.kind === 'group') return
    if (kind === 'waiting_user' || (task.kind !== 'side' && task.kind !== 'task')) {
      if (!viewing) this.#immediate(task, kind)
      return
    }
    const key = `${task.user_id}:${kind}:${kind === 'failed' ? task.error_category ?? task.error_message ?? '' : ''}`
    const batch = this.#pending.get(key)
    if (batch) {
      batch.items.set(task.id, task)
      batch.viewing &&= viewing
      clearTimeout(batch.quiet)
      batch.quiet = this.#quiet(key)
      return
    }
    const hard = setTimeout(() => this.#flush(key), 120_000)
    hard.unref()
    this.#pending.set(key, { kind, items: new Map([[task.id, task]]), details: new Map(), viewing, quiet: this.#quiet(key), hard })
  }

  #quiet(key: string): NodeJS.Timeout {
    const timer = setTimeout(() => this.#flush(key), 20_000)
    timer.unref()
    return timer
  }

  /** Publishes every open batch now; one bad batch cannot block the rest. */
  flush(): void {
    for (const key of [...this.#pending.keys()]) {
      try {
        this.#flush(key)
      } catch (error) {
        console.warn('[notify]', (error as Error).stack)
      }
    }
  }

  #flush(key: string): void {
    const batch = this.#pending.get(key)
    if (!batch) return
    this.#pending.delete(key)
    clearTimeout(batch.quiet)
    clearTimeout(batch.hard)
    if (this.#deps.db.open) this.#sendBatch(batch.items, batch.kind, batch.viewing, batch.details)
    for (const id of batch.items.keys()) this.#details.delete(id)
  }

  #subject(task: TaskRow): string {
    const own = task.title.trim()
    return (own !== '' && own !== '临时会话' ? own : task.prompt.replace(/\s+/g, ' ').trim().slice(0, 20)) || '查看结果'
  }

  #sendBatch(items: Map<string, TaskRow>, kind: 'done' | 'failed', viewing: boolean, details: Map<string, BatchDetail>): void {
    const all = [...items.values()]
    const first = all[0]!
    const title = all.length > 1
      ? `${all.length} 件${kind === 'failed' ? '都没跑成' : '都弄好了'}`
      : this.#headline(first, kind)
    const target: NotificationTarget = all.length > 1 ? { type: 'main' } : first.kind === 'side' ? { type: 'side', taskId: first.id } : { type: 'task', taskId: first.id }
    const main = this.#deps.db.ensureMainTask(first.user_id)
    let roundId: string | undefined
    let roundOwned = false
    let bubbleId: string | undefined
    const lines: string[] = []
    for (const task of all.slice(0, 10)) {
      const detail = details.get(task.id) ?? this.#details.get(task.id)
      const products = [...(detail?.pages.map((page) => ({ id: page.id, name: page.title })) ?? []), ...(detail?.deliverables ?? [])]
      const shownProducts = products.slice(0, 3)
      const names = shownProducts.map((item) => item.name).join('、') + (products.length > 3 ? ` 等 ${products.length} 个` : '')
      const link = publicLink(this.#deps.config.appPublicOrigin, notificationPath(task.kind === 'side' ? { type: 'side', taskId: task.id } : { type: 'task', taskId: task.id }) ?? '/notifications')
      const suffix = link ? `\n${link}` : ''
      const summary = kind === 'done' ? this.#summary(task) : ''
      if (all.length === 1) {
        if (kind === 'failed') lines.push(this.#errorText(task))
        else if (summary) lines.push(summary)
        if (names) lines.push(`成品：${names}`)
      } else if (kind === 'failed') {
        lines.push(`「${this.#subject(task)}」没跑成：${this.#errorText(task).slice(0, 120)}${suffix}`)
      } else {
        lines.push(`「${this.#subject(task)}」${summary ? `：${summary}` : names ? `：${names}` : '弄好了'}${suffix}`)
      }
      if (detail && (detail.deliverables.length > 0 || detail.pages.length > 0)) {
        if (!roundId) {
          roundId = detail.roundId ?? randomUUID()
          if (!detail.roundId) {
            this.#deps.db.createNoticeRound(roundId, main.id, first.id)
            this.#deps.db.finishRound(roundId, 'done', { tools: 0, durationMs: 0, ok: true })
            roundOwned = true
          }
        }
        for (const page of task.kind === 'task' ? [] : detail.pages) {
          const id = randomUUID()
          this.#deps.db.addBubble({ id, roundId, taskId: main.id, type: 'page', pageId: page.id, text: page.title })
          void this.#deps.onCard?.(main.id, roundId, id, page.title, 'page', { pageId: page.id })
        }
        for (const item of task.kind === 'task' ? [] : detail.deliverables) {
          const id = randomUUID()
          this.#deps.db.addBubble({ id, roundId, taskId: main.id, type: 'deliverable', deliverableId: item.id, text: item.name })
          void this.#deps.onCard?.(main.id, roundId, id, item.name, 'deliverable', { deliverableId: item.id, deliverableSize: item.size, deliverableMime: item.mime })
        }
      }
    }
    // The title, the count tail and the whole link must survive; only the
    // middle gives way, so a cut never lands inside the URL.
    const tail = all.length > 10 ? `\n等共 ${all.length} 件` : ''
    const link = this.#link(target)
    const room = 1_800 - title.length - 1 - tail.length - (link ? link.length + 1 : 0)
    let body = lines.join('\n')
    if (body.length > room) body = `${body.slice(0, Math.max(0, room - 1))}…`
    body += tail
    const plain = body
    body = link ? (plain ? `${plain}\n${link}` : link) : plain
    const hasProducts = [...new Set([...details.values(), ...[...items.keys()].map((id) => this.#details.get(id)).filter((detail): detail is BatchDetail => detail !== undefined)])].some((detail) => detail.deliverables.length + detail.pages.length > 0)
    const card = `${title}\n${body}`
    if (hasProducts) {
      if (!roundId) {
        roundId = randomUUID()
        this.#deps.db.createNoticeRound(roundId, main.id, first.id)
        this.#deps.db.finishRound(roundId, 'done', { tools: 0, durationMs: 0, ok: true })
        roundOwned = true
      }
      bubbleId = randomUUID()
      this.#deps.db.addBubble({ id: bubbleId, roundId, taskId: main.id, type: 'text', text: card.slice(0, 1_800) })
      this.#deps.db.indexBubble(bubbleId)
      this.#deps.onCard?.(main.id, roundId, bubbleId, card, 'text')
    }
    if (viewing) return
    this.#deps.db.addNotification({ id: randomUUID(), userId: first.user_id, kind: `task_${kind}`, title: title.slice(0, 120), body: plain.slice(0, 1_800), taskId: first.id, target })
    void this.#webhook(first, title, plain, target)
    this.#push(first, title, plain, target)
    const wechatKind = kind === 'failed' ? 'task_failed' : 'task_done'
    this.#deps.wechat?.notify(first.user_id, main.id, wechatKind, title, body, `batch:${wechatKind}:${randomUUID()}`, roundId && bubbleId ? { roundId, bubbleId } : undefined)
  }

  /** Wording for main, cobuild, waiting and other kinds that are not batched. */
  #immediate(task: TaskRow, kind: 'done' | 'failed' | 'waiting_user'): void {
    const subject = this.#subject(task)
    const title = kind === 'failed'
      ? this.#headline(task, 'failed')
      : kind === 'waiting_user'
        ? `「${subject}」卡在一步，等你定`
        : this.#headline(task, 'done')
    const ask = kind === 'waiting_user' ? this.#question(task) : undefined
    const body = kind === 'failed'
      ? this.#errorText(task)
      : kind === 'waiting_user'
        ? ask?.text ?? '在等你回一句。'
        : this.#summary(task)
    const target: NotificationTarget = task.kind === 'main' ? { type: 'main' } : task.kind === 'side' ? { type: 'side', taskId: task.id } : { type: 'task', taskId: task.id }
    this.#deps.db.addNotification({ id: randomUUID(), userId: task.user_id, kind: `task_${kind}`, title: title.slice(0, 120), body, taskId: task.id, target })
    void this.#webhook(task, title, body, target)
    this.#push(task, title, body, target)
    if (task.kind === 'side' || task.kind === 'task') this.#deps.wechat?.notify(task.user_id, task.id, kind === 'done' ? 'task_done' : kind === 'failed' ? 'task_failed' : 'task_waiting', title, body, ask ? `ask:${ask.id}` : undefined)
  }

  #push(task: TaskRow, title: string, body: string, target: NotificationTarget): void {
    void this.#deps.push
      ?.send(task.user_id, { title, body, url: this.#link(target) ?? '/notifications', tag: task.id })
      .catch(() => undefined)
  }

  async #webhook(task: TaskRow, title: string, body: string, target: NotificationTarget): Promise<void> {
    const targets = webhookTargets(this.#deps.db.user(task.user_id)?.notify_webhook ?? null)
    if (targets.length === 0) return
    const link = this.#link(target)
    const payload = (platform: WebhookPlatform): unknown => {
      const text = [title, body, link].filter(Boolean).join('\n')
      if (platform === 'wecom') return { msgtype: 'text', text: { content: text } }
      if (platform === 'feishu') return { msg_type: 'text', content: { text } }
      if (platform === 'dingtalk') return { msgtype: 'text', text: { content: text } }
      return { title, body, taskId: task.id, status: task.status, url: link ?? undefined }
    }
    await Promise.all(
      targets.map(async (target) => {
        try {
          await sendWebhook(target.url, payload(target.platform), this.#deps.config.webhookAllowedNets)
        } catch {
          // A dead or blocked webhook must not affect the task.
        }
      }),
    )
  }
}
