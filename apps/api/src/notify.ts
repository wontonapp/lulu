import { randomUUID } from 'node:crypto'

import { humanizePreviewLinks } from '@cellar/shared'
import type { ApiConfig } from './config.js'
import type { Db, ScheduleRow, TaskRow } from './db.js'
import type { Pusher } from './push.js'
import { sendWebhook } from './webhook.js'
import type { WechatNotify } from './wechat/notify.js'

/** In-site notifications (bell), the user's optional webhook, and web push. */
export class Notifier {
  readonly #deps: { config: ApiConfig; db: Db; push?: Pusher; wechat?: WechatNotify }

  constructor(deps: { config: ApiConfig; db: Db; push?: Pusher; wechat?: WechatNotify }) {
    this.#deps = deps
  }

  #link(taskId: string): string {
    return `${this.#deps.config.previewPublicOrigin}/t/${taskId}`
  }

  /** Last thing the agent said, one line: the useful human part of a run. */
  #summary(task: TaskRow): string {
    const text = humanizePreviewLinks(this.#deps.db.messages(task.id).filter((row) => row.role === 'assistant' && row.text.trim()).at(-1)?.text ?? '')
    const line = text.split('\n').map((part) => part.trim()).filter(Boolean).at(-1) ?? ''
    return line.length > 180 ? `${line.slice(0, 177)}…` : line
  }

  /** Proactive Agent check found something worth saying. */
  notifyAgentCheck(task: TaskRow, text: string, dedupeKey: string): void {
    const agent = this.#deps.db.agent(task.user_id)
    const name = agent && agent.name !== '小助手' ? agent.name : '噜噜'
    const title = `${name} 看了看：有新情况`
    const body = text.trim().slice(0, 300)
    this.#deps.db.addNotification({
      id: randomUUID(),
      userId: task.user_id,
      kind: 'agent_check',
      title,
      body,
      taskId: task.id,
      dedupeKey,
    })
    void this.#webhook(task, title, body)
    this.#push(task, title, body)
    this.#deps.wechat?.notify(task.user_id, task.id, 'agent_check', title, body)
  }

  notifyScheduledTask(task: TaskRow, scheduleId: string, scheduleTitle: string): void {
    const failed = task.status === 'failed'
    const title = failed ? `定时任务失败：${scheduleTitle}` : `定时任务跑完了：${scheduleTitle}`
    const summary = failed ? '' : this.#summary(task)
    const body = failed
      ? (task.error_message ?? '任务失败，点开看详情。').slice(0, 300)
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
    })
    void this.#webhook(task, title, body)
    this.#push(task, title, body)
    this.#deps.wechat?.notify(task.user_id, task.id, failed ? 'schedule_failed' : 'schedule_done', title, body)
  }

  /** The daily run budget is spent; say so in-site and skip this slot. */
  notifyScheduleSkipped(schedule: ScheduleRow, reason: string): void {
    this.#deps.db.addNotification({
      id: randomUUID(),
      userId: schedule.user_id,
      kind: 'schedule_skipped',
      title: `定时任务被跳过：${schedule.title}`,
      body: reason,
      scheduleId: schedule.id,
    })
    this.#deps.wechat?.notify(schedule.user_id, schedule.id, 'schedule_skipped', `定时任务被跳过：${schedule.title}`, reason)
  }

  /** Any own task that finishes or needs an answer while the page is closed. */
  notifyTask(task: TaskRow, kind: 'done' | 'failed' | 'waiting_user'): void {
    if (task.agent_check === 1) return
    const agent = this.#deps.db.agent(task.user_id)
    const prefix = agent ? `${agent.name}：` : ''
    const title = kind === 'done' ? `${prefix}任务完成了：${task.title}` : kind === 'failed' ? `${prefix}任务没做成：${task.title}` : `${prefix}任务在等你回答：${task.title}`
    const body =
      kind === 'failed'
        ? (task.error_message ?? '任务失败，点开看详情。').slice(0, 300)
        : kind === 'waiting_user'
          ? '噜噜提了一个问题，回答后继续。'
          : '点开看结果。'
    this.#deps.db.addNotification({
      id: randomUUID(),
      userId: task.user_id,
      kind: `task_${kind}`,
      title: title.slice(0, 120),
      body,
      taskId: task.id,
    })
    void this.#webhook(task, title, body)
    this.#push(task, title, body)
    if (task.kind !== 'main') {
      this.#deps.wechat?.notify(task.user_id, task.id, kind === 'done' ? 'task_done' : kind === 'failed' ? 'task_failed' : 'task_waiting', title, body)
    }
  }

  #push(task: TaskRow, title: string, body: string): void {
    void this.#deps.push
      ?.send(task.user_id, { title, body, url: this.#link(task.id), tag: task.id })
      .catch(() => undefined)
  }

  async #webhook(task: TaskRow, title: string, body: string): Promise<void> {
    const user = this.#deps.db.user(task.user_id)
    const url = user?.notify_webhook
    if (!url) return
    const link = this.#link(task.id)
    let payload: unknown
    if (url.includes('qyapi.weixin.qq.com')) {
      payload = { msgtype: 'text', text: { content: `${title}\n${body}\n${link}` } }
    } else if (url.includes('feishu.cn') || url.includes('larksuite.com')) {
      payload = { msg_type: 'text', content: { text: `${title}\n${body}\n${link}` } }
    } else {
      payload = { title, body, taskId: task.id, status: task.status, url: link }
    }
    try {
      await sendWebhook(url, payload, this.#deps.config.webhookAllowedNets)
    } catch {
      // A dead or blocked webhook must not affect the task.
    }
  }
}
