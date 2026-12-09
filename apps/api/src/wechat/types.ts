/** Wire types from the published iLink protocol document. */

export type LinkStatus = 'active' | 'expired' | 'error' | 'disconnected'

export type WechatErrorCategory =
  | 'connect_failed'
  | 'egress_blocked'
  | 'token_invalid'
  | 'session_expired'
  | 'context_expired'
  | 'rate_limited'
  | 'limited'
  | 'send_timeout'
  | 'window_closed'
  | 'rejected'
  | 'upstream_error'
  | 'invalid_input'
  | 'not_linked'

export class WechatError extends Error {
  readonly category: WechatErrorCategory
  readonly statusCode: number
  /** iLink ret/errcode, kept so delivery can tell a stale session from real rate limiting. */
  readonly code: number | undefined

  constructor(category: WechatErrorCategory, message: string, statusCode = 422, code?: number) {
    super(message)
    this.category = category
    this.code = code
    this.statusCode = statusCode
  }
}

export interface LinkRow {
  user_id: string
  ilink_user_id: string
  ilink_bot_id: string
  base_url: string
  token_iv: string
  token_tag: string
  token_ciphertext: string
  token_hint: string
  context_token: string | null
  sync_buf: string | null
  status: LinkStatus
  error_category: WechatErrorCategory | null
  error_message: string | null
  notify: number
  notify_agent: number
  created_at: number
  updated_at: number
  last_message_at: number | null
  last_error_at: number | null
}

export interface LinkView {
  linked: true
  hint: string
  status: LinkStatus
  error: { category: WechatErrorCategory; message: string } | null
  notify: boolean
  notifyAgent: boolean
  createdAt: number
  lastMessageAt: number | null
}

export type LoginStatus = 'wait' | 'scaned' | 'need_verifycode' | 'verify_code_blocked' | 'expired' | 'confirmed' | 'blocked' | 'error'

export interface LoginView {
  id: string
  status: LoginStatus
  qr: string | null
  expiresAt: number
  error: string | null
}

export interface QrResponse {
  qrcode: string
  qrcode_img_content: string
  ret?: number
  errmsg?: string
}

export interface QrStatus {
  status: 'wait' | 'scaned' | 'need_verifycode' | 'verify_code_blocked' | 'expired' | 'confirmed' | 'scaned_but_redirect' | 'binded_redirect'
  bot_token?: string
  ilink_bot_id?: string
  ilink_user_id?: string
  baseurl?: string
  redirect_host?: string
  ret?: number
  errcode?: number
  errmsg?: string
}

export interface UpdateResponse {
  ret?: number
  errcode?: number
  errmsg?: string
  msgs?: WeixinMessage[]
  get_updates_buf?: string
  longpolling_timeout_ms?: number
}

export interface WeixinMessage {
  seq?: number
  message_id?: number | string
  from_user_id?: string
  to_user_id?: string
  client_id?: string
  create_time_ms?: number
  session_id?: string
  group_id?: string
  message_type?: number
  message_state?: number
  context_token?: string
  item_list?: MessageItem[]
}

export interface MessageItem {
  type?: number
  text_item?: { text?: string }
  image_item?: MediaItem & { aeskey?: string; mid_size?: number }
  voice_item?: MediaItem & { text?: string; encode_type?: number; playtime?: number }
  file_item?: MediaItem & { file_name?: string; len?: string; md5?: string }
  video_item?: MediaItem & { video_size?: number }
}

export interface MediaItem {
  media?: CdnMedia
  thumb_media?: CdnMedia
}

export interface CdnMedia {
  encrypt_query_param?: string
  aes_key?: string
  encrypt_type?: number
  full_url?: string
}

export interface SendMessageBody {
  msg: {
    from_user_id: string
    to_user_id: string
    client_id: string
    message_type: number
    message_state: number
    context_token?: string
    item_list: MessageItem[]
  }
  base_info: BaseInfo
}

export interface BaseInfo {
  channel_version: string
  bot_agent: string
}
