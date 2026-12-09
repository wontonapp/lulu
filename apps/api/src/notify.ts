import { randomUUID } from 'node:crypto'

import { humanizePreviewLinks, notificationPath, type NotificationTarget } from '@cellar/shared'
import type { ApiConfig } from './config.js'
import type { Db, ScheduleRow, TaskRow } from './db.js'
import type { Pusher } from './push.js'
import { sendWebhook } from './webhook.js'
import { webhookTargets, type WebhookPlatform } from './connect/webhooks.js'
import type { WechatNotify } from './wechat/notify.js'

/** In-site notifications (bell), the user's optional webhook, and web push. */
export class Notifier {
  readonly #deps: { config: ApiConfig; db: Db; push?: Pusher; wechat?: WechatNotify }

  constructor(deps: { config: ApiConfig; db: Db; push?: Pusher; wechat?: WechatNotify }) {
    this.#deps = deps
  }

  #link(target: NotificationTarget): string {
    return `${this.#deps.config.previewPublicOrigin}${notificationPath(target) ?? '/notifications'}`
  }

  /** Last thing the agent said, one line: the useful human part of a run. */
  #summary(task: TaskRow): string {
    const text = humanizePreviewLinks(this.#deps.db.lastRenderableAssistant(task.id)?.text ?? '')
    const line = text.split('\n').map((part) => part.trim()).filter(Boolean).at(-1) ?? ''
    return line.length > 180 ? `${line.slice(0, 177)}…` : line
  }

  /** A heartbeat found something worth saying. */
  notifyHeartbeat(task: TaskRow, text: string, dedupeKey: string, reuse?: { roundId?: string; bubbleId?: string }): void {
    const agent = this.#deps.db.agent(task.user_id)
    const name = agent && agent.name !== '小助手' ? agent.name : '噜噜'
    const title = `${name}：有新情况`
    const body = text.trim().slice(0, 300)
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
    const title = failed ? `定时失败：${scheduleTitle}` : `定时跑完了：${scheduleTitle}`
    const summary = failed ? '' : this.#summary(task)
    const body = failed
      ? (task.error_message ?? '失败，点开看详情。').slice(0, 300)
      : summary
        ? `${summary}\n点开看完整结果。`
        : `「${scheduleTitle}」跑完了，点开看结果。`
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
    this.#deps.db.addNotification({
      id: randomUUID(),
      userId: schedule.user_id,
      kind: 'schedule_skipped',
      title: `定时被跳过：${schedule.title}`,
      body: reason,
      scheduleId: schedule.id,
      target: { type: 'schedule', scheduleId: schedule.id },
    })
    this.#deps.wechat?.notify(schedule.user_id, null, 'schedule_skipped', `定时被跳过：${schedule.title}`, reason, `schedule:${schedule.id}`)
  }

  /** Any own task that finishes or needs an answer while the page is closed. */
  notifyTask(task: TaskRow, kind: 'done' | 'failed' | 'waiting_user'): void {
    if (task.agent_check === 1) return
    const agent = this.#deps.db.agent(task.user_id)
    const prefix = agent ? `${agent.name}：` : ''
    const subject = task.title.trim() || task.prompt.split('\n')[0]?.trim() || '查看结果'
    const title = kind === 'done' ? `${prefix}做好了：${subject}` : kind === 'failed' ? `${prefix}没做成：${subject}` : `${prefix}在等你回答：${subject}`
    const body = kind === 'failed' ? (task.error_message ?? '失败，点开看详情。').slice(0, 300) : kind === 'waiting_user' ? '噜噜提了一个问题，回答后继续。' : ''
    this.#deps.db.addNotification({
      id: randomUUID(),
      userId: task.user_id,
      kind: `task_${kind}`,
      title: title.slice(0, 120),
      body,
      taskId: task.id,
      target: task.kind === 'main' ? { type: 'main' } : task.kind === 'side' ? { type: 'side', taskId: task.id } : { type: 'task', taskId: task.id },
    })
    void this.#webhook(task, title, body, task.kind === 'main' ? { type: 'main' } : task.kind === 'side' ? { type: 'side', taskId: task.id } : { type: 'task', taskId: task.id })
    this.#push(task, title, body, task.kind === 'main' ? { type: 'main' } : task.kind === 'side' ? { type: 'side', taskId: task.id } : { type: 'task', taskId: task.id })
    if (task.kind !== 'main') {
      this.#deps.wechat?.notify(task.user_id, task.id, kind === 'done' ? 'task_done' : kind === 'failed' ? 'task_failed' : 'task_waiting', title, body)
    }
  }

  #push(task: TaskRow, title: string, body: string, target: NotificationTarget): void {
    void this.#deps.push
      ?.send(task.user_id, { title, body, url: this.#link(target), tag: task.id })
      .catch(() => undefined)
  }

  async #webhook(task: TaskRow, title: string, body: string, target: NotificationTarget): Promise<void> {
    const targets = webhookTargets(this.#deps.db.user(task.user_id)?.notify_webhook ?? null)
    if (targets.length === 0) return
    const link = this.#link(target)
    const payload = (platform: WebhookPlatform): unknown => {
      const text = `${title}\n${body}\n${link}`
      if (platform === 'wecom') return { msgtype: 'text', text: { content: text } }
      if (platform === 'feishu') return { msg_type: 'text', content: { text } }
      if (platform === 'dingtalk') return { msgtype: 'text', text: { content: text } }
      return { title, body, taskId: task.id, status: task.status, url: link }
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
