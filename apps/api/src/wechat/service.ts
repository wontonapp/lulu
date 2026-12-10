import path from 'node:path'

import type { ApiConfig } from '../config.js'
import type { Db } from '../db.js'
import type { TaskManager } from '../tasks.js'
import type { EventLog } from '../eventlog.js'
import type { ConnectorCrypto } from '../connectors/crypto.js'
import { toSessionUser } from '../auth.js'
import { connected as platformConnected } from '../onboarding/checklist.js'
import { WECHAT_WINDOW_MS, WechatApi } from './api.js'
import { encryptUpload } from './media.js'
import { WechatLogins } from './login.js'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import type { DeliveryRow } from '../outbound/store.js'
import type { Outbound } from '../outbound/service.js'
import type { VoiceService } from '../voice/service.js'
import { WechatNotify, type NotifyKind } from './notify.js'
import { WechatWorkers } from './worker.js'
import type { LinkRow, LinkView, LoginView } from './types.js'
import { WechatError } from './types.js'

export interface WechatDeps {
  outbound: Outbound
  config: ApiConfig
  db: Db
  crypto: ConnectorCrypto
  log: EventLog
  onboardingFinished?: (userId: string) => void
  changed?: (userId: string) => void
}

type LinkError = { category: WechatError['category']; message: string; status: 'expired' | 'error' }

export class WechatService {
  readonly #deps: WechatDeps
  readonly #logins: WechatLogins
  readonly #workers: WechatWorkers
  readonly #out: Outbound
  readonly #notify: WechatNotify
  /** One error slot per writer; expired outranks outbound, which outranks worker. */
  readonly #errors = new Map<string, { worker?: LinkError; outbound?: LinkError }>()
  /** Whole start/stop transitions, per user and globally, never interleave. */
  readonly #lifecycle = new Map<string, Promise<void>>()
  #stopped = false
  #tasks: TaskManager | undefined
  #voice: VoiceService | undefined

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
      changed: (userId) => this.#deps.changed?.(userId),
    })
    this.#workers = new WechatWorkers({
      db: deps.db,
      stagingRoot: path.join(deps.config.storageRoot, 'staging'),
      mediaLoopback: deps.config.wechatMediaLoopback,
      row: (userId) => this.row(userId),
      token: (row) => this.token(row),
      apiFor: (baseUrl) => new WechatApi(baseUrl),
      tasks: () => {
        if (!this.#tasks) throw new Error('wechat workers started before tasks')
        return this.#tasks
      },
      voice: () => {
        if (!this.#voice) throw new Error('wechat workers started before voice')
        return this.#voice
      },
      send: (link, to, context, text) => this.send(link, to, context, text),
      saveContext: (userId, value) => this.saveContext(userId, value),
      note: (userId, message) => this.note(userId, message),
      setError: (userId, category, message, status) => this.setError(userId, category, message, status),
      clearError: (userId) => this.clearError(userId),
      stopped: () => this.#stopped,
    })
    this.#out = deps.outbound
    this.#notify = new WechatNotify({
      link: (userId) => this.row(userId),
      notice: (userId, taskId, id, text, reuse) => {
        this.#out.notice(userId, taskId, id, text, reuse)
      },
    })
  }

  get notifier(): WechatNotify {
    return this.#notify
  }
  attachVoice(voice: VoiceService): void {
    this.#voice = voice
  }


  attachTasks(tasks: TaskManager): void {
    this.#tasks = tasks
  }

  row(userId: string): LinkRow | undefined {
    if (!this.#deps.db.open) return undefined
    return this.#deps.db.raw.prepare('SELECT * FROM wechat_links WHERE user_id = ?').get(userId) as unknown as LinkRow | undefined
  }

  token(row: LinkRow): string {
    return this.#deps.crypto.open({ iv: row.token_iv, tag: row.token_tag, ciphertext: row.token_ciphertext })
  }

  view(userId: string): LinkView | null {
    const row = this.row(userId)
    if (!row || row.status === 'disconnected') return null
    const fromMeta = (this.#deps.db.raw.prepare('SELECT value FROM meta WHERE key = ?').get(`wechat-greet-failed:${userId}`) as { value: string } | undefined)?.value ?? null
    const failed = row.error_message ?? fromMeta
    return {
      linked: true,
      hint: row.token_hint,
      status: row.status,
      error: failed ? { category: row.error_category ?? 'upstream_error', message: failed } : null,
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
    this.#deps.changed?.(userId)
  }

  async disconnect(userId: string): Promise<void> {
    this.#logins.cancelUser(userId)
    await this.#queue(userId, async () => {
      await this.#workers.stop(userId)
      this.#errors.delete(userId)
      if (this.#deps.db.open) this.#deps.db.raw.prepare('DELETE FROM wechat_links WHERE user_id = ?').run(userId)
    })
    this.#deps.changed?.(userId)
  }

  setNotify(userId: string, notify?: boolean, agent?: boolean): void {
    const row = this.row(userId)
    if (!row) throw new WechatError('not_linked', '还没连微信', 404)
    this.#deps.db.raw
      .prepare('UPDATE wechat_links SET notify = ?, notify_agent = ?, updated_at = ? WHERE user_id = ?')
      .run(notify === undefined ? row.notify : notify ? 1 : 0, agent === undefined ? row.notify_agent : agent ? 1 : 0, Date.now(), userId)
    this.#deps.changed?.(userId)
  }

  async #complete(userId: string, status: { botToken: string; botId: string; userId: string; baseUrl: string }): Promise<void> {
    await this.#queue(userId, async () => {
      await this.#workers.stop(userId)
      if (!this.#deps.db.open) return
      const sealed = this.#deps.crypto.seal(status.botToken, status.botToken)
      const now = Date.now()
      this.#deps.db.raw
        .prepare(
          `INSERT INTO wechat_links (user_id, ilink_user_id, ilink_bot_id, base_url, token_iv, token_tag, token_ciphertext, token_hint,
             context_token, sync_buf, status, error_category, error_message, notify, notify_agent, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'active', NULL, NULL, 1, 1, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET ilink_user_id = excluded.ilink_user_id, ilink_bot_id = excluded.ilink_bot_id,
             base_url = excluded.base_url, token_iv = excluded.token_iv, token_tag = excluded.token_tag,
             token_ciphertext = excluded.token_ciphertext, token_hint = excluded.token_hint, context_token = NULL, sync_buf = NULL,
             status = 'active', error_category = NULL, error_message = NULL, updated_at = excluded.updated_at`,
        )
        .run(userId, status.userId, status.botId, status.baseUrl, sealed.iv, sealed.tag, sealed.ciphertext, sealed.hint, now, now)
      this.#errors.delete(userId)
      if (this.#stopped) return
      await this.#workers.start(userId)
    })
    if (this.#stopped || !this.#deps.db.open) return
    const greeted = this.#deps.db.raw.prepare('SELECT 1 FROM meta WHERE key = ?').get(`wechat-greeted:${userId}`)
    if (!greeted) void this.greet(userId)
    const platform = platformConnected(this.#deps.db, userId, 'wechat')
    if (platform.resolved) {
      if (platform.finished) this.#deps.onboardingFinished?.(userId)
      const user = this.#deps.db.user(userId)
      if (user && this.#tasks) void this.#tasks.message(toSessionUser(user), this.#deps.db.ensureMainTask(userId).id, '连好了')
    }
    this.#deps.changed?.(userId)
  }

  /** The first message after binding, with no context token to reply to yet. */
  async greet(userId: string): Promise<void> {
    const link = this.row(userId)
    if (!link) return
    try {
      const api = new WechatApi(link.base_url)
      await api.sendMessage(this.token(link), WechatApi.text(link.ilink_user_id, '微信接上了。以后有事我会在这儿说，你也可以直接在网页里找我。'))
      this.#deps.db.raw
        .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(`wechat-greeted:${link.user_id}`, String(Date.now()))
      this.#deps.db.raw.prepare('DELETE FROM meta WHERE key = ?').run(`wechat-greet-failed:${link.user_id}`)
      this.#deps.changed?.(link.user_id)
    } catch (error) {
      if (!this.#deps.db.open) return
      const message = error instanceof WechatError ? `微信接上了，但第一条消息没发出去：${error.message}` : '微信接上了，但第一条消息没发出去'
      this.note(userId, message)
      this.#deps.db.raw
        .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(`wechat-greet-failed:${userId}`, message)
      this.#deps.changed?.(userId)
    }
  }

  setError(userId: string, category: WechatError['category'], message: string, status: 'expired' | 'error', source: 'worker' | 'outbound' = 'worker'): void {
    if (!this.#deps.db.open) return
    const slots = this.#errors.get(userId) ?? {}
    slots[source] = { category, message, status }
    this.#errors.set(userId, slots)
    this.#showError(userId, slots)
  }

  /** Clears only the caller's slot; another slot still shows its own error. */
  clearError(userId: string, source: 'worker' | 'outbound' = 'worker'): void {
    if (!this.#deps.db.open) return
    const slots = this.#errors.get(userId)
    // A worker success after a restart must not erase an error from before it;
    // an outbound success is proof the transport works and may.
    if (!slots?.[source] && source === 'worker') return
    if (slots) delete slots[source]
    if (slots?.worker || slots?.outbound) {
      this.#showError(userId, slots)
      return
    }
    this.#errors.delete(userId)
    this.#markActive(userId)
  }

  /** Writes the most severe slot: expired first, then whatever is left. */
  #showError(userId: string, slots: { worker?: LinkError; outbound?: LinkError }): void {
    const shown = slots.worker?.status === 'expired'
      ? slots.worker
      : slots.outbound?.status === 'expired'
        ? slots.outbound
        : (slots.outbound ?? slots.worker)
    if (!shown) return
    this.#deps.db.raw
      .prepare('UPDATE wechat_links SET status = ?, error_category = ?, error_message = ?, last_error_at = ?, updated_at = ? WHERE user_id = ?')
      .run(shown.status, shown.category, shown.message, Date.now(), Date.now(), userId)
    this.#deps.changed?.(userId)
  }

  #markActive(userId: string): void {
    if (!this.#deps.db.open) return
    this.#deps.db.raw
      .prepare("UPDATE wechat_links SET status = 'active', error_category = NULL, error_message = NULL, updated_at = ? WHERE user_id = ?")
      .run(Date.now(), userId)
    this.#deps.changed?.(userId)
  }

  send(link: LinkRow, to: string, contextToken: string | undefined, text: string): Promise<void> {
    const api = new WechatApi(link.base_url)
    return api.sendMessage(this.token(link), WechatApi.text(to, text, contextToken)).then(() => undefined).catch((error: unknown) => {
      // Group and stranger replies also fail here; only a dead login is the owner's state.
      if (error instanceof WechatError && (error.category === 'session_expired' || error.category === 'token_invalid')) this.fail(link.user_id, error)
      throw error
    })
  }

  /** Records why a message could not go out; the connect page shows it. */
  fail(userId: string, error: unknown): void {
    if (!this.#deps.db.open) return
    const failure = error instanceof WechatError ? error : undefined
    const category = failure?.category ?? 'upstream_error'
    const status = category === 'session_expired' || category === 'token_invalid' ? 'expired' : 'error'
    const message = category === 'connect_failed'
      ? '连不上微信'
      : category === 'egress_blocked'
        ? '出网代理拦住了微信'
        : category === 'session_expired' || category === 'token_invalid'
          ? '微信登录过期了'
          : category === 'context_expired'
            ? '微信会话未就绪，请先在微信发一条'
            : category === 'rate_limited'
              ? '微信限流，稍后自动重试'
              : category === 'rejected'
                ? '微信拒收了这条'
                : failure?.message ?? '微信那边报错'
    this.setError(userId, category, message, status, 'outbound')
  }

  /** One delivery: retries once without a stale conversation token. */
  async deliver(row: DeliveryRow): Promise<string | undefined> {
    const link = this.row(row.user_id)
    if (!link || link.status === 'disconnected') throw new WechatError('not_linked', '微信没连', 404)
    if (link.ilink_user_id !== row.target) throw new WechatError('not_linked', '微信已换绑', 409)
    if (link.last_message_at == null || Date.now() - link.last_message_at > WECHAT_WINDOW_MS) throw new WechatError('window_closed', '微信超过一天没收到主人的消息，先在微信里回一句再发', 409)
    const api = new WechatApi(link.base_url)
    const context = link.context_token ?? undefined
    const item = await this.#item(row, api, link)
    const send = (ctx: string | undefined) => api.sendMessage(this.token(link), item(row.target, ctx))
    try {
      return (await send(context)).message_id
    } catch (error) {
      const stale = error instanceof WechatError &&
        (error.category === 'context_expired' || (error.code === -2 && /prepare failed|unknown error/i.test(error.message)))
      if (stale && context) {
        try {
          return (await send(undefined)).message_id
        } catch (retryError) {
          const stillStale = retryError instanceof WechatError &&
            (retryError.category === 'context_expired' || (retryError.code === -2 && /prepare failed|unknown error/i.test(retryError.message)))
          if (stillStale) {
            if (retryError instanceof WechatError && retryError.code === -14) throw new WechatError('session_expired', '微信会话过期了，先在微信里回一句', 409, -14)
            throw new WechatError('limited', '微信限制了发送：这个窗口的条数用完或发得太快，过一会儿再试', 429, retryError.code)
          }
          if (retryError instanceof WechatError && retryError.code === -2) throw new WechatError('limited', '微信限制了发送：这个窗口的条数用完或发得太快，过一会儿再试', 429, -2)
          if (retryError instanceof WechatError && (retryError.category === 'invalid_input' || retryError.code === -1)) throw new WechatError('rejected', `${retryError.message}；过一会儿再发或先在微信里回一句`, retryError.statusCode, retryError.code)
          this.#deadLogin(row.user_id, retryError)
          throw retryError
        }
      }
      if (stale) {
        if (error instanceof WechatError && error.code === -14) throw new WechatError('session_expired', '微信会话过期了，先在微信里回一句', 409, -14)
        throw new WechatError('limited', '微信限制了发送：这个窗口的条数用完或发得太快，过一会儿再试', 429, -2)
      }
      if (error instanceof WechatError && error.code === -2) throw new WechatError('limited', '微信限制了发送：这个窗口的条数用完或发得太快，过一会儿再试', 429, -2)
      if (error instanceof WechatError && (error.category === 'invalid_input' || error.code === -1)) throw new WechatError('rejected', `${error.message}；过一会儿再发或先在微信里回一句`, error.statusCode, error.code)
      this.#deadLogin(row.user_id, error)
      throw error
    }
  }

  async #item(row: DeliveryRow, api: WechatApi, link: LinkRow): Promise<(to: string, ctx?: string) => ReturnType<typeof WechatApi.item>> {
    if (row.payload.kind === 'text') return (to, ctx) => WechatApi.text(to, row.payload.kind === 'text' ? row.payload.text : '', ctx, row.client_id)
    let bytes: Buffer
    try {
      bytes = await readFile(row.payload.path)
    } catch {
      throw new WechatError('invalid_input', '附件快照已失效，重新发送', 410)
    }
    const key = randomBytes(16)
    const encrypted = encryptUpload(bytes, key)
    const param = await api.getUploadUrl(this.token(link), {
      filekey: randomBytes(16).toString('hex'),
      media_type: row.payload.kind === 'image' ? 1 : 3,
      to_user_id: row.target,
      rawsize: bytes.length,
      rawfilemd5: createHash('md5').update(bytes).digest('hex'),
      filesize: encrypted.length,
      aeskey: key.toString('hex'),
    })
    const encryptedParam = await api.upload(param, encrypted, this.#deps.config.wechatMediaLoopback)
    const media = { encrypt_query_param: encryptedParam, aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1 }
    return (to, ctx) => row.payload.kind === 'image'
      ? WechatApi.item(to, { type: 2, image_item: { media, mid_size: encrypted.length } }, ctx, row.client_id)
      : WechatApi.item(to, { type: 4, file_item: { media, file_name: row.payload.kind === 'file' ? row.payload.name : '', len: String(bytes.length) } }, ctx, row.client_id)
  }

  /** A successful send proves transport; recover from error/expired. */
  delivered(userId: string): void {
    const link = this.row(userId)
    if (link?.status === 'expired') {
      this.#errors.delete(userId)
      this.#markActive(userId)
      this.#workers.stop(userId)
      this.#workers.start(userId)
      return
    }
    this.clearError(userId, 'outbound')
  }

  #deadLogin(userId: string, error: unknown): void {
    if (error instanceof WechatError && (error.category === 'session_expired' || error.category === 'token_invalid')) {
      this.setError(userId, error.category, '微信登录过期了', 'expired', 'outbound')
    }
  }

  saveContext(userId: string, value: string): void {
    this.#deps.db.raw.prepare('UPDATE wechat_links SET context_token = ?, last_message_at = ?, updated_at = ? WHERE user_id = ?').run(value, Date.now(), Date.now(), userId)
  }

  note(userId: string, message: string): void {
    this.#deps.db.raw.prepare('UPDATE wechat_links SET error_message = ?, last_error_at = ? WHERE user_id = ?').run(message, Date.now(), userId)
    this.#deps.changed?.(userId)
  }

  notify(userId: string, taskId: string | null, kind: NotifyKind, title: string, body: string): void {
    this.#notify.notify(userId, taskId, kind, title, body)
  }

  start(): Promise<void> {
    this.#stopped = false
    return this.#queue('all', async () => {
      this.#deps.db.raw.prepare('DELETE FROM wechat_seen WHERE at < ?').run(Date.now() - 7 * 24 * 60 * 60_000)
      await this.#workers.startAll()
    })
  }

  stop(): Promise<void> {
    this.#stopped = true
    return this.#queue('all', async () => {
      this.#logins.stop()
      await this.#workers.stopAll()
    })
  }

  #queue(userId: string, work: () => Promise<void>): Promise<void> {
    const key = `u:${userId}`
    const previous = this.#lifecycle.get(key) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(work)
    this.#lifecycle.set(key, next)
    void next.finally(() => {
      if (this.#lifecycle.get(key) === next) this.#lifecycle.delete(key)
    }).catch(() => undefined)
    return next
  }
}

