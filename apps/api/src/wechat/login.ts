import { randomUUID } from 'node:crypto'

import QRCode from 'qrcode'

import type { Db } from '../db.js'
import type { WechatApi } from './api.js'
import type { LoginStatus, LoginView } from './types.js'
import { WechatError } from './types.js'

const SESSION_TTL_MS = 5 * 60_000
const POLL_MS = 1_000
const MAX_REFRESH = 3

interface Session {
  id: string
  userId: string
  qrcode: string
  baseUrl: string
  status: LoginStatus
  pin: string | null
  qr: string
  startedAt: number
  expiresAt: number
  timer?: NodeJS.Timeout
  stopped: boolean
  scanned: boolean
  refreshes: number
}

export interface LoginDeps {
  db: Db
  apiFor: (baseUrl?: string) => WechatApi
  localTokens: (userId: string) => string[]
  onConfirmed: (userId: string, status: { botToken: string; botId: string; userId: string; baseUrl: string }) => Promise<void>
  changed: (userId: string) => void
}

function dataUri(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
}

export class WechatLogins {
  readonly #deps: LoginDeps
  readonly #sessions = new Map<string, Session>()

  constructor(deps: LoginDeps) {
    this.#deps = deps
    deps.db.raw.prepare("UPDATE wechat_logins SET status = 'expired', error = '二维码过期了' WHERE status IN ('wait', 'scaned')").run()
  }

  #row(session: Session): void {
    this.#deps.db.raw
      .prepare(
        `INSERT INTO wechat_logins (id, user_id, qrcode, base_url, status, pin_code, error, qr_svg, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET qrcode = excluded.qrcode, base_url = excluded.base_url, status = excluded.status,
           pin_code = excluded.pin_code, qr_svg = excluded.qr_svg, expires_at = excluded.expires_at`,
      )
      .run(session.id, session.userId, session.qrcode, session.baseUrl, session.status, session.pin, session.qr, session.startedAt, session.expiresAt)
    this.#deps.changed(session.userId)
  }

  #view(session: Session): LoginView {
    return { id: session.id, status: session.status, qr: session.qr, expiresAt: session.expiresAt, error: null }
  }

  async #refresh(session: Session, api: WechatApi): Promise<void> {
    const response = await api.getQrCode(this.#deps.localTokens(session.userId))
    if (!response.qrcode || !response.qrcode_img_content) throw new WechatError('upstream_error', '微信没给二维码', 502)
    session.qrcode = response.qrcode
    session.qr = dataUri(await QRCode.toString(response.qrcode_img_content, { type: 'svg', margin: 1, width: 360 }))
    session.baseUrl = api.baseUrl
    session.expiresAt = Date.now() + SESSION_TTL_MS
    session.scanned = false
    session.pin = null
    this.#row(session)
  }

  async start(userId: string): Promise<LoginView> {
    this.cancelUser(userId)
    this.#deps.db.raw.prepare('DELETE FROM wechat_logins WHERE user_id = ? AND created_at < ?').run(userId, Date.now() - 3_600_000)
    const api = this.#deps.apiFor()
    const response = await api.getQrCode(this.#deps.localTokens(userId))
    if (!response.qrcode || !response.qrcode_img_content) throw new WechatError('upstream_error', '微信没给二维码', 502)
    const now = Date.now()
    const session: Session = {
      id: randomUUID(),
      userId,
      qrcode: response.qrcode,
      baseUrl: api.baseUrl,
      status: 'wait',
      pin: null,
      qr: dataUri(await QRCode.toString(response.qrcode_img_content, { type: 'svg', margin: 1, width: 360 })),
      startedAt: now,
      expiresAt: now + SESSION_TTL_MS,
      stopped: false,
      scanned: false,
      refreshes: 0,
    }
    this.#sessions.set(session.id, session)
    this.#row(session)
    this.#poll(session)
    return this.#view(session)
  }

  get(userId: string, id: string): LoginView | null {
    const session = this.#sessions.get(id)
    if (!session || session.userId !== userId) return null
    return this.#view(session)
  }

  /** Latest QR for a user, so a reload does not lose the dialog or its error. */
  current(userId: string): LoginView | null {
    const row = this.#deps.db.raw
      .prepare("SELECT * FROM wechat_logins WHERE user_id = ? AND status != 'confirmed' AND created_at > ? ORDER BY created_at DESC LIMIT 1")
      .get(userId, Date.now() - SESSION_TTL_MS) as unknown as { id: string; status: LoginStatus; qr_svg: string; expires_at: number; error: string | null } | undefined
    if (!row) return null
    return { id: row.id, status: row.status, qr: row.qr_svg, expiresAt: row.expires_at, error: row.error }
  }

  submitPin(userId: string, id: string, pin: string): LoginView {
    const session = this.#sessions.get(id)
    if (!session || session.userId !== userId) throw new WechatError('not_linked', '没有这个登录', 404)
    session.pin = pin
    this.#row(session)
    return this.#view(session)
  }

  cancel(id: string): void {
    const session = this.#sessions.get(id)
    if (session) this.#stop(session)
    this.#deps.db.raw.prepare('DELETE FROM wechat_logins WHERE id = ?').run(id)
    if (session) this.#deps.changed(session.userId)
  }

  cancelUser(userId: string): void {
    for (const session of this.#sessions.values()) {
      if (session.userId === userId) this.#stop(session)
    }
    this.#deps.db.raw.prepare('DELETE FROM wechat_logins WHERE user_id = ?').run(userId)
    this.#deps.changed(userId)
  }

  stop(): void {
    for (const session of this.#sessions.values()) this.#stop(session)
  }

  #stop(session: Session): void {
    session.stopped = true
    clearTimeout(session.timer)
    this.#sessions.delete(session.id)
  }

  #finish(session: Session, status: LoginStatus, error?: string): void {
    session.status = status
    this.#stop(session)
    this.#deps.db.raw
      .prepare('UPDATE wechat_logins SET status = ?, error = ? WHERE id = ?')
      .run(status, error ?? null, session.id)
    this.#deps.changed(session.userId)
  }

  #poll(session: Session): void {
    if (session.stopped) return
    session.timer = setTimeout(() => void this.#tick(session), POLL_MS)
  }

  async #tick(session: Session): Promise<void> {
    if (session.stopped) return
    if (Date.now() >= session.expiresAt) {
      this.#finish(session, 'expired', '二维码过期了')
      return
    }
    try {
      const api = this.#deps.apiFor(session.baseUrl)
      const response = await api.getQrStatus(session.qrcode, session.pin ?? undefined)
      if (session.stopped) return
      switch (response.status) {
        case 'wait':
          break
        case 'scaned':
          session.status = 'scaned'
          session.scanned = true
          session.pin = null
          this.#row(session)
          break
        case 'need_verifycode':
          session.status = 'need_verifycode'
          this.#row(session)
          break
        case 'verify_code_blocked':
          session.pin = null
          session.refreshes += 1
          if (session.refreshes > MAX_REFRESH) {
            this.#finish(session, 'blocked', '数字错太多次，重新连一次')
            return
          }
          await this.#refresh(session, api)
          session.status = 'verify_code_blocked'
          this.#row(session)
          break
        case 'expired':
          session.refreshes += 1
          if (session.refreshes > MAX_REFRESH) {
            this.#finish(session, 'expired', '二维码多次过期')
            return
          }
          await this.#refresh(session, api)
          break
        case 'scaned_but_redirect':
          if (response.redirect_host) {
            session.baseUrl = `https://${response.redirect_host}`
            this.#row(session)
          }
          break
        case 'binded_redirect':
          this.#finish(session, 'blocked', '这个微信已经连过别的噜噜')
          return
        case 'confirmed': {
          if (!response.bot_token || !response.ilink_bot_id || !response.ilink_user_id || !response.baseurl) {
            this.#finish(session, 'error', '微信没有返回完整凭据')
            return
          }
          await this.#deps.onConfirmed(session.userId, {
            botToken: response.bot_token,
            botId: response.ilink_bot_id,
            userId: response.ilink_user_id,
            baseUrl: response.baseurl,
          })
          this.#finish(session, 'confirmed')
          return
        }
      }
    } catch (error) {
      if (session.stopped) return
      if (error instanceof WechatError && (error.category === 'connect_failed' || error.category === 'egress_blocked')) {
        // Keep polling: the next tick retries the same QR.
      } else if (error instanceof WechatError) {
        this.#finish(session, 'error', error.message)
        return
      } else {
        this.#finish(session, 'error', '连接微信失败')
        return
      }
    }
    this.#poll(session)
  }
}
