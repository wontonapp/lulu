import path from 'node:path'

import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import type { TaskManager } from '../tasks.js'
import type { EventLog } from '../eventlog.js'
import type { ConnectorCrypto } from '../connectors/crypto.js'
import { WechatApi } from './api.js'
import { WechatLogins } from './login.js'
import { toText, splitText } from './format.js'
import { WechatOutbound } from './outbound.js'
import { WechatNotify, type NotifyKind } from './notify.js'
import { WechatWorkers } from './worker.js'
import type { LinkRow, LinkView, LoginView } from './types.js'
import { WechatError } from './types.js'

export interface WechatDeps {
  config: ApiConfig
  db: Db
  crypto: ConnectorCrypto
  log: EventLog
}

export class WechatService {
  readonly #deps: WechatDeps
  readonly #logins: WechatLogins
  readonly #workers: WechatWorkers
  readonly #outbound: WechatOutbound
  readonly #notify: WechatNotify
  #tasks: TaskManager | undefined

  constructor(deps: WechatDeps) {
    this.#deps = deps
    this.#logins = new WechatLogins({
      db: deps.db,
      apiFor: (baseUrl) => new WechatApi(baseUrl ?? deps.config.wechatIlinkBaseUrl),
      localTokens: (userId) => {
        const row = this.row(userId)
        return row && row.status !== 'disconnected' ? [this.token(row)] : []
      },
      onConfirmed: (userId, status) => this.#complete(userId, status),
    })
    this.#workers = new WechatWorkers({
      db: deps.db,
      stagingRoot: path.join(deps.config.storageRoot, 'staging'),
      row: (userId) => this.row(userId),
      token: (row) => this.token(row),
      apiFor: (baseUrl) => new WechatApi(baseUrl),
      tasks: () => {
        if (!this.#tasks) throw new Error('wechat workers started before tasks')
        return this.#tasks
      },
      send: (link, to, context, text) => this.send(link, to, context, text),
      saveContext: (userId, value) => this.saveContext(userId, value),
      note: (userId, message) => this.note(userId, message),
      setError: (userId, category, message, status) => this.setError(userId, category, message, status),
      clearError: (userId) => this.clearError(userId),
    })
    this.#outbound = new WechatOutbound({
      db: deps.db,
      log: deps.log,
      link: (userId) => this.row(userId),
      sendText: (userId, text) => this.sendText(userId, text),
    })
    this.#notify = new WechatNotify({ link: (userId) => this.row(userId), sendText: (userId, text) => this.sendText(userId, text) })
  }

  get notifier(): WechatNotify {
    return this.#notify
  }

  attachTasks(tasks: TaskManager): void {
    this.#tasks = tasks
  }

  row(userId: string): LinkRow | undefined {
    return this.#deps.db.raw.prepare('SELECT * FROM wechat_links WHERE user_id = ?').get(userId) as unknown as LinkRow | undefined
  }

  token(row: LinkRow): string {
    return this.#deps.crypto.open({ iv: row.token_iv, tag: row.token_tag, ciphertext: row.token_ciphertext })
  }

  view(userId: string): LinkView | null {
    const row = this.row(userId)
    if (!row || row.status === 'disconnected') return null
    return {
      linked: true,
      hint: row.token_hint,
      status: row.status,
      error: row.error_category ? { category: row.error_category, message: row.error_message ?? '' } : null,
      notify: row.notify === 1,
      notifyAgent: row.notify_agent === 1,
      createdAt: row.created_at,
      lastMessageAt: row.last_message_at,
    }
  }

  currentLogin(userId: string): LoginView | null {
    return this.#logins.current(userId)
  }

  async startLogin(userId: string): Promise<LoginView> {
    return this.#logins.start(userId)
  }

  login(userId: string, id: string): LoginView {
    const row = this.#logins.get(userId, id)
    if (row) return row
    const stored = this.#deps.db.raw.prepare('SELECT * FROM wechat_logins WHERE id = ? AND user_id = ?').get(id, userId) as unknown as
      | { id: string; status: LoginView['status']; qr_svg: string; expires_at: number; error: string | null }
      | undefined
    if (!stored) throw new WechatError('not_linked', '没有这个登录', 404)
    return { id: stored.id, status: stored.status, qr: stored.qr_svg, expiresAt: stored.expires_at, error: stored.error }
  }

  submitPin(userId: string, id: string, pin: string): LoginView {
    if (!/^\d{4,8}$/.test(pin)) throw new WechatError('invalid_input', 'PIN 是数字')
    return this.#logins.submitPin(userId, id, pin)
  }

  cancelLogin(userId: string, id: string): void {
    this.login(userId, id)
    this.#logins.cancel(id)
  }

  async disconnect(userId: string): Promise<void> {
    const row = this.row(userId)
    this.#logins.cancelUser(userId)
    if (!row) return
    this.#workers.stop(userId)
    this.#outbound.stop(userId)
    this.#deps.db.raw.prepare('DELETE FROM wechat_links WHERE user_id = ?').run(userId)
  }

  setNotify(userId: string, notify?: boolean, agent?: boolean): void {
    const row = this.row(userId)
    if (!row) throw new WechatError('not_linked', '还没连微信', 404)
    this.#deps.db.raw
      .prepare('UPDATE wechat_links SET notify = ?, notify_agent = ?, updated_at = ? WHERE user_id = ?')
      .run(notify === undefined ? row.notify : notify ? 1 : 0, agent === undefined ? row.notify_agent : agent ? 1 : 0, Date.now(), userId)
  }

  async #complete(userId: string, status: { botToken: string; botId: string; userId: string; baseUrl: string }): Promise<void> {
    const sealed = this.#deps.crypto.seal(status.botToken, status.botToken)
    const now = Date.now()
    this.#deps.db.raw
      .prepare(
        `INSERT INTO wechat_links (user_id, ilink_user_id, ilink_bot_id, base_url, token_iv, token_tag, token_ciphertext, token_hint,
           context_token, sync_buf, status, error_category, error_message, notify, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'active', NULL, NULL, 1, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET ilink_user_id = excluded.ilink_user_id, ilink_bot_id = excluded.ilink_bot_id,
           base_url = excluded.base_url, token_iv = excluded.token_iv, token_tag = excluded.token_tag,
           token_ciphertext = excluded.token_ciphertext, token_hint = excluded.token_hint, context_token = NULL, sync_buf = NULL,
           status = 'active', error_category = NULL, error_message = NULL, updated_at = excluded.updated_at`,
      )
      .run(userId, status.userId, status.botId, status.baseUrl, sealed.iv, sealed.tag, sealed.ciphertext, sealed.hint, now, now)

    this.#workers.stop(userId)
    this.#workers.start(userId)
    this.#outbound.stop(userId)
    this.#outbound.start(userId)
  }

  setError(userId: string, category: WechatError['category'], message: string, status: 'expired' | 'error'): void {
    const now = Date.now()
    this.#deps.db.raw
      .prepare('UPDATE wechat_links SET status = ?, error_category = ?, error_message = ?, last_error_at = ?, updated_at = ? WHERE user_id = ?')
      .run(status, category, message, now, now, userId)
  }

  clearError(userId: string): void {
    this.#deps.db.raw
      .prepare("UPDATE wechat_links SET status = 'active', error_category = NULL, error_message = NULL, updated_at = ? WHERE user_id = ?")
      .run(Date.now(), userId)
  }

  send(link: LinkRow, to: string, contextToken: string | undefined, text: string): Promise<void> {
    const api = new WechatApi(link.base_url)
    return api.sendMessage(this.token(link), WechatApi.text(to, text, contextToken)).then(() => undefined).catch((error: unknown) => {
      if (error instanceof WechatError && error.category === 'session_expired') this.setError(link.user_id, 'session_expired', '微信登录过期了', 'expired')
      throw error
    })
  }

  saveContext(userId: string, value: string): void {
    this.#deps.db.raw.prepare('UPDATE wechat_links SET context_token = ?, last_message_at = ?, updated_at = ? WHERE user_id = ?').run(value, Date.now(), Date.now(), userId)
  }

  note(userId: string, message: string): void {
    this.#deps.db.raw.prepare('UPDATE wechat_links SET error_message = ?, last_error_at = ? WHERE user_id = ?').run(message, Date.now(), userId)
  }

  async sendText(userId: string, markdown: string): Promise<void> {
    const link = this.row(userId)
    if (!link || link.status !== 'active') return
    if (!link.context_token) {
      this.note(userId, '微信还没有可以回复的会话')
      return
    }
    const api = new WechatApi(link.base_url)
    const text = toText(markdown, this.#deps.config.previewPublicOrigin)
    if (text === '') return
    const parts = splitText(text, 2_000, 8)
    const ticket = await api.getTypingTicket(this.token(link), link.ilink_user_id, link.context_token).catch(() => undefined)
    if (ticket) await api.sendTyping(this.token(link), link.ilink_user_id, ticket, 1).catch(() => undefined)
    try {
      for (const part of parts) {
        await this.send(link, link.ilink_user_id, link.context_token, part)
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
      if (parts.join('').length < text.length) {
        const main = this.#deps.db.mainTask(userId)
        const tail = main ? `太长了，剩下的看网页：${this.#deps.config.previewPublicOrigin}/t/${main.id}` : '太长了，剩下的看网页。'
        await this.send(link, link.ilink_user_id, link.context_token, tail)
      }
    } finally {
      if (ticket) await api.sendTyping(this.token(link), link.ilink_user_id, ticket, 2).catch(() => undefined)
    }
  }

  notify(userId: string, taskId: string | null, kind: NotifyKind, title: string, body: string): void {
    this.#notify.notify(userId, taskId, kind, title, body)
  }

  start(): void {
    this.#deps.db.raw.prepare('DELETE FROM wechat_seen WHERE at < ?').run(Date.now() - 7 * 24 * 60 * 60_000)
    this.#workers.startAll()
    this.#outbound.startAll()
  }

  stop(): void {
    this.#logins.stop()
    this.#workers.stopAll()
    this.#outbound.stopAll()
  }
}

