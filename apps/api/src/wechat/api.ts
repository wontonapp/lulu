import { randomBytes, randomUUID } from 'node:crypto'

import { Agent } from 'undici'

import { targetOf } from './media.js'
import { WechatError, type MessageItem, type QrResponse, type QrStatus, type SendMessageBody, type UpdateResponse, type WeixinMessage } from './types.js'

const APP_ID = 'bot'
/** Plugin generation this client follows, with our own suffix. */
const CLIENT_VERSION = '2.4.10/atelier-1.0.0'
const CLIENT_VERSION_CODE = String((2 << 16) | (4 << 8) | 10)
const BOT_AGENT = 'Atelier/1.0'
const API_TIMEOUT_MS = 15_000
/** Sends must surface a result inside the tool's 10 s wait when possible. */
export const WECHAT_WINDOW_MS = 23.5 * 3_600_000
const SEND_TIMEOUT_MS = 8_000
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
/** The HTTP status sets the category even when the body cannot be parsed. */
export function httpStatusCategory(status: number): WechatError['category'] {
  if (status === 401 || status === 403) return 'token_invalid'
  if (status === 407) return 'egress_blocked'
  return 'upstream_error'
}

function upstreamMessage(body: { errmsg?: unknown }, fallback: string): string {
  return typeof body.errmsg === 'string' && body.errmsg.trim() !== '' ? body.errmsg.trim() : fallback
}

export class WechatApi {
  readonly baseUrl: string

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
  }

  #url(path: string, base = this.baseUrl): string {
    return `${base.replace(/\/$/, '')}/${path.replace(/^\//, '')}`
  }

  async #json<T>(url: string, init: RequestInit, timeoutMs = API_TIMEOUT_MS, send = false): Promise<T> {
    let response: Response
    let text = ''
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
      text = await response.text()
    } catch (error) {
      if (send && error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new WechatError('send_timeout', '微信没在时限内确认，可能已经送达，先别重发', 504)
      }
      throw classify(error)
    }
    let body: Record<string, unknown>
    try {
      body = parseJson(text)
    } catch (error) {
      if (!response.ok) throw new WechatError(httpStatusCategory(response.status), `微信返回 ${response.status}`, 502)
      if (text.trim() === '') throw new WechatError('upstream_error', '微信返回空响应', 502)
      throw error
    }
    if (body.errcode === -14 || body.ret === -14) throw new WechatError('session_expired', '微信登录已过期', 401, -14)
    if (!response.ok) throw new WechatError(httpStatusCategory(response.status), `微信返回 ${response.status}`, 502)
    if (typeof body.ret === 'number' && body.ret !== 0) {
      throw new WechatError('upstream_error', upstreamMessage(body, `微信返回 ${body.ret}`), 502, body.ret)
    }
    if (typeof body.errcode === 'number' && body.errcode !== 0) {
      throw new WechatError('upstream_error', upstreamMessage(body, `微信返回 ${body.errcode}`), 502, body.errcode)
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
    if (response.ok && text.trim() === '') throw new WechatError('upstream_error', '微信返回空响应', 502)
    let body: UpdateResponse
    try {
      body = parseJson(text) as UpdateResponse
    } catch (error) {
      if (!response.ok) throw new WechatError(httpStatusCategory(response.status), `微信返回 ${response.status}`, 502)
      throw error
    }
    if (body.errcode === -14 || body.ret === -14) throw new WechatError('session_expired', '微信登录已过期', 401, -14)
    if (!response.ok) throw new WechatError(httpStatusCategory(response.status), `微信返回 ${response.status}`, 502)
    if (typeof body.ret === 'number' && body.ret !== 0) throw new WechatError('upstream_error', upstreamMessage(body, `微信返回 ${body.ret}`), 502, body.ret)
    if (typeof body.errcode === 'number' && body.errcode !== 0) throw new WechatError('upstream_error', upstreamMessage(body, `微信返回 ${body.errcode}`), 502, body.errcode)
    return body
  }

  async sendMessage(token: string, body: SendMessageBody): Promise<{ ret?: number; errmsg?: string; message_id?: string }> {
    try {
      return await this.#json<{ ret?: number; errmsg?: string; message_id?: string }>(this.#url('ilink/bot/sendmessage'), {
        method: 'POST',
        headers: traceHeaders(token),
        body: JSON.stringify(body),
      }, SEND_TIMEOUT_MS, true)
    } catch (error) {
      // A send -14 is a stale conversation token, not a dead login.
      if (error instanceof WechatError && error.category === 'session_expired') {
        throw new WechatError('context_expired', '微信会话未就绪，请先在微信发一条', error.statusCode, error.code)
      }
      throw error
    }
  }

  async getUploadUrl(token: string, body: { filekey: string; media_type: number; to_user_id: string; rawsize: number; rawfilemd5: string; filesize: number; aeskey: string }): Promise<string> {
    const answer = await this.#json<{ upload_param?: string; upload_full_url?: string }>(this.#url('ilink/bot/getuploadurl'), {
      method: 'POST',
      headers: traceHeaders(token),
      body: JSON.stringify({ ...body, no_need_thumb: true, base_info: baseInfo() }),
    })
    if (answer.upload_full_url) return answer.upload_full_url
    if (answer.upload_param) return `${DEFAULT_CDN_BASE}/upload?encrypted_query_param=${encodeURIComponent(answer.upload_param)}&filekey=${encodeURIComponent(body.filekey)}`
    throw new WechatError('upstream_error', '微信没给上传地址', 502)
  }

  /** Encrypted upload; 4xx stops, everything else retries twice. */
  async upload(rawUrl: string, encrypted: Buffer, allowLoopback: boolean): Promise<string> {
    let url = new URL(rawUrl)
    const host = url.hostname.toLowerCase()
    const loopback = host === '127.0.0.1' || host === 'localhost'
    if (!(host === 'novac2c.cdn.weixin.qq.com' || host.endsWith('.cdn.weixin.qq.com') || (allowLoopback && loopback))) {
      throw new WechatError('upstream_error', `上传地址不是微信 CDN（${host}）`, 502)
    }
    if (url.protocol !== 'https:' && !(allowLoopback && loopback && url.protocol === 'http:')) {
      throw new WechatError('upstream_error', '上传地址不是 https', 502)
    }
    const deadline = Date.now() + 85_000
    let redirects = 0
    for (let attempt = 0; ;) {
      if (Date.now() > deadline) throw new WechatError('upstream_error', 'CDN 上传超时', 502)
      let response: Response
      try {
        const target = await targetOf(url, allowLoopback)
        const first = target.addresses[0]!
        const agent = new Agent({
          connect: {
            lookup: (_name, options, callback) => {
              if (options.all) callback(null, target.addresses)
              else callback(null, first.address, first.family)
            },
          },
        })
        try {
          response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(encrypted), redirect: 'manual', signal: AbortSignal.timeout(Math.min(40_000, Math.max(1_000, deadline - Date.now()))), dispatcher: agent } as RequestInit & { dispatcher: Agent })
        } finally {
          await agent.close().catch(() => undefined)
        }
      } catch (error) {
        if (attempt < 2) { attempt += 1; await new Promise((resolve) => setTimeout(resolve, 1_000 * 2 ** attempt)); continue }
        throw classify(error)
      }
      if (response.ok) {
        const param = response.headers.get('x-encrypted-param')
        await response.body?.cancel()
        if (!param) throw new WechatError('upstream_error', 'CDN 没返回加密参数', 502)
        return param
      }
      const location = response.headers.get('location')
      await response.body?.cancel()
      if (response.status >= 300 && response.status < 400 && location) {
        redirects += 1
        if (redirects > 3) throw new WechatError('upstream_error', 'CDN 上传跳转次数太多', 502)
        url = new URL(location, url)
        const next = url.hostname.toLowerCase()
        const nextLoopback = next === '127.0.0.1' || next === 'localhost'
        if ((url.protocol !== 'https:' && !(allowLoopback && nextLoopback && url.protocol === 'http:')) || !(next === 'novac2c.cdn.weixin.qq.com' || next.endsWith('.cdn.weixin.qq.com') || (allowLoopback && nextLoopback))) {
          throw new WechatError('upstream_error', `上传跳转地址不对（${next}）`, 502)
        }
        continue
      }
      if (response.status < 500 && response.status !== 429) throw new WechatError('rejected', `CDN 拒收（${response.status}）`, 422)
      if (attempt < 2) { attempt += 1; await new Promise((resolve) => setTimeout(resolve, 1_000 * 2 ** attempt)) }
      else throw new WechatError('upstream_error', `CDN 上传失败（${response.status}）`, 502)
    }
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
  static text(to: string, text: string, contextToken?: string, clientId?: string): SendMessageBody {
    return WechatApi.item(to, { type: 1, text_item: { text } }, contextToken, clientId)
  }

  static item(to: string, item: MessageItem, contextToken?: string, clientId?: string): SendMessageBody {
    return {
      msg: {
        from_user_id: '',
        to_user_id: to,
        client_id: clientId ?? randomUUID(),
        message_type: 2,
        message_state: 2,
        ...(contextToken ? { context_token: contextToken } : {}),
        item_list: [item],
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
