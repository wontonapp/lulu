import { randomBytes, randomUUID } from 'node:crypto'

import { WechatError, type QrResponse, type QrStatus, type SendMessageBody, type UpdateResponse, type WeixinMessage } from './types.js'

const APP_ID = 'bot'
/** Plugin generation this client follows, with our own suffix. */
const CLIENT_VERSION = '2.4.10/atelier-1.0.0'
const CLIENT_VERSION_CODE = String((2 << 16) | (4 << 8) | 10)
const BOT_AGENT = 'Atelier/1.0'
const API_TIMEOUT_MS = 15_000
export const DEFAULT_CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c'

/** Identifiers arrive as uint64; quote the known ones before JSON.parse. */
function parseJson(text: string): Record<string, unknown> {
  const safe = text.replace(/("(?:message_id|msg_id|svr_id)"\s*:\s*)(-?\d+)/g, '$1"$2"')
  try {
    return JSON.parse(safe) as Record<string, unknown>
  } catch {
    throw new WechatError('upstream_error', '微信返回的不是 JSON', 502)
  }
}

function baseInfo(): { channel_version: string; bot_agent: string } {
  return { channel_version: CLIENT_VERSION, bot_agent: BOT_AGENT }
}

function traceHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'iLink-App-Id': APP_ID,
    'iLink-App-ClientVersion': CLIENT_VERSION_CODE,
  }
  if (token) {
    headers['Content-Type'] = 'application/json'
    headers.AuthorizationType = 'ilink_bot_token'
    headers.Authorization = `Bearer ${token}`
    headers['X-WECHAT-UIN'] = Buffer.from(String(randomBytes(4).readUInt32BE(0))).toString('base64')
  }
  return headers
}

function classify(error: unknown): WechatError {
  if (error instanceof WechatError) return error
  const message = error instanceof Error ? error.message : String(error)
  if (/407/.test(message)) return new WechatError('egress_blocked', '出网代理拦住了微信', 502)
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|fetch failed|socket|timeout|aborted/i.test(message)) {
    return new WechatError('connect_failed', '连不上微信', 502)
  }
  return new WechatError('upstream_error', '微信请求失败', 502)
}

export class WechatApi {
  readonly baseUrl: string

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
  }

  #url(path: string, base = this.baseUrl): string {
    return `${base.replace(/\/$/, '')}/${path.replace(/^\//, '')}`
  }

  async #json<T>(url: string, init: RequestInit, timeoutMs = API_TIMEOUT_MS): Promise<T> {
    let response: Response
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      throw classify(error)
    }
    const text = await response.text()
    let body: Record<string, unknown>
    try {
      body = parseJson(text)
    } catch (error) {
      if (!response.ok) throw new WechatError('upstream_error', `微信返回 ${response.status}`, 502)
      throw error
    }
    if (body.errcode === -14 || body.ret === -14) throw new WechatError('session_expired', '微信登录已过期', 401)
    if (!response.ok) {
      const status = response.status === 401 || response.status === 403 ? 'token_invalid' : response.status === 407 ? 'egress_blocked' : 'upstream_error'
      throw new WechatError(status, `微信返回 ${response.status}`, 502)
    }
    if (typeof body.ret === 'number' && body.ret !== 0) {
      throw new WechatError('upstream_error', String(body.errmsg ?? `微信返回 ${body.ret}`), 502)
    }
    return body as T
  }

  async getQrCode(localTokens: string[]): Promise<QrResponse> {
    return this.#json<QrResponse>(this.#url('ilink/bot/get_bot_qrcode?bot_type=3'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...traceHeaders() },
      body: JSON.stringify({ local_token_list: localTokens }),
    })
  }

  async getQrStatus(qrcode: string, verifyCode?: string): Promise<QrStatus> {
    const query = new URLSearchParams({ qrcode })
    if (verifyCode) query.set('verify_code', verifyCode)
    return this.#json<QrStatus>(this.#url(`ilink/bot/get_qrcode_status?${query}`), {
      method: 'GET',
      headers: traceHeaders(),
      signal: AbortSignal.timeout(35_000),
    }, 35_000)
  }

  async getUpdates(token: string, cursor: string, signal?: AbortSignal): Promise<UpdateResponse> {
    let response: Response
    try {
      response = await fetch(this.#url('ilink/bot/getupdates'), {
        method: 'POST',
        headers: traceHeaders(token),
        body: JSON.stringify({ get_updates_buf: cursor, base_info: baseInfo() }),
        signal: signal ?? AbortSignal.timeout(35_000),
      })
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return { ret: 0, msgs: [], get_updates_buf: cursor }
      throw classify(error)
    }
    const text = await response.text()
    const body = parseJson(text) as UpdateResponse
    if (body.errcode === -14 || body.ret === -14) throw new WechatError('session_expired', '微信登录已过期', 401)
    if (!response.ok) throw new WechatError(response.status === 407 ? 'egress_blocked' : 'upstream_error', `微信返回 ${response.status}`, 502)
    if (typeof body.ret === 'number' && body.ret !== 0) throw new WechatError('upstream_error', String(body.errmsg ?? `微信返回 ${body.ret}`), 502)
    return body
  }

  async sendMessage(token: string, body: SendMessageBody): Promise<{ ret?: number; errmsg?: string; message_id?: string }> {
    const result = await this.#json<{ ret?: number; errmsg?: string; message_id?: string }>(this.#url('ilink/bot/sendmessage'), {
      method: 'POST',
      headers: traceHeaders(token),
      body: JSON.stringify(body),
    })
    return result
  }

  async sendTyping(token: string, ilinkUserId: string, ticket: string, status: 1 | 2): Promise<void> {
    await this.#json(this.#url('ilink/bot/sendtyping'), {
      method: 'POST',
      headers: traceHeaders(token),
      body: JSON.stringify({ ilink_user_id: ilinkUserId, typing_ticket: ticket, status, base_info: baseInfo() }),
    }, 10_000)
  }

  async getTypingTicket(token: string, ilinkUserId: string, contextToken: string): Promise<string | undefined> {
    const body = await this.#json<{ typing_ticket?: string }>(this.#url('ilink/bot/getconfig'), {
      method: 'POST',
      headers: traceHeaders(token),
      body: JSON.stringify({ ilink_user_id: ilinkUserId, context_token: contextToken, base_info: baseInfo() }),
    }, 10_000)
    return body.typing_ticket
  }

  async notifyStart(token: string): Promise<void> {
    await this.#json(this.#url('ilink/bot/msg/notifystart'), {
      method: 'POST',
      headers: traceHeaders(token),
      body: JSON.stringify({ base_info: baseInfo() }),
    }, 10_000)
  }

  async notifyStop(token: string): Promise<void> {
    await this.#json(this.#url('ilink/bot/msg/notifystop'), {
      method: 'POST',
      headers: traceHeaders(token),
      body: JSON.stringify({ base_info: baseInfo() }),
    }, 10_000)
  }

  /** Text message body. */
  static text(to: string, text: string, contextToken?: string): SendMessageBody {
    return {
      msg: {
        from_user_id: '',
        to_user_id: to,
        client_id: randomUUID(),
        message_type: 2,
        message_state: 2,
        ...(contextToken ? { context_token: contextToken } : {}),
        item_list: [{ type: 1, text_item: { text } }],
      },
      base_info: baseInfo(),
    }
  }
}

/** One quote header value a test can assert on; production never reads it. */
export function versionHeaders(): Record<string, string> {
  return traceHeaders()
}

export function messageText(message: WeixinMessage): string {
  return message.item_list?.find((item) => item.type === 1)?.text_item?.text ?? ''
}
