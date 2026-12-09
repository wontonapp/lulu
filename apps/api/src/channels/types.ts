import type { Db } from '../db.js'

export interface ChannelLog {
  warn(fields: Record<string, unknown>, message: string): void
}

export type ChannelName = 'feishu' | 'wecom'

export const CHANNELS: readonly ChannelName[] = ['feishu', 'wecom']

export type ChannelState = 'unconfigured' | 'connecting' | 'connected' | 'reconnecting' | 'kicked' | 'credentials' | 'quota' | 'error'

export type ChannelErrorKind = 'invalid_input' | 'conflict' | 'not_bound' | 'unconfigured' | 'rate_limited' | 'credentials' | 'quota' | 'upstream' | 'connect_failed' | 'kicked' | 'send_timeout'

/** Platform-facing failure. `kind` sets the retry and display category; the message is user-readable. */
export class ChannelError extends Error {
  readonly kind: ChannelErrorKind
  override readonly cause?: unknown
  readonly code?: string

  constructor(kind: ChannelErrorKind, message: string, cause?: unknown, code?: string) {
    super(message)
    this.name = 'ChannelError'
    this.kind = kind
    this.cause = cause
    this.code = code
  }
}

export interface InboundResource {
  kind: 'image' | 'file' | 'voice' | 'video'
  key: string
  name?: string
  aeskey?: string
  ext?: string
}

export type ReplyRef = Record<string, unknown>

export interface InboundMessage {
  messageId: string
  externalUserId: string
  chatId: string
  text: string
  resources: InboundResource[]
  reply: ReplyRef
  receivedAt: number
}

export interface BoundTarget {
  externalUserId: string
  chatId: string | null
}

export type SendPayload =
  | { kind: 'text'; text: string }
  | { kind: 'image'; bytes: Buffer; name: string }
  | { kind: 'file'; bytes: Buffer; name: string }

export interface ChannelTransport {
  start(): Promise<void>
  stop(): Promise<void>
  disconnect(): void
  reply(ref: ReplyRef, text: string): Promise<void>
  ack(ref: ReplyRef): Promise<void>
  send(target: BoundTarget, payload: SendPayload): Promise<void>
  download(messageId: string, resource: InboundResource): Promise<{ bytes: Buffer; name?: string }>
}

export interface ChannelDeps {
  db: Db
  /** Staging root; inbound media lands in `staging/<user>/<token>/`. */
  stagingRoot: string
  appKey: Record<ChannelName, string>
  transports: Partial<Record<ChannelName, ChannelTransport>>
  deliver: (input: DeliveryInput) => Promise<void>
  log?: ChannelLog
  changed?: (channel: ChannelName, userId?: string) => void
}

export interface DeliveryInput {
  userId: string
  channel: ChannelName
  externalUserId: string
  text: string
  attachments: string[]
  messageId: string
}

export interface BindingRow {
  channel: ChannelName
  app_key: string
  external_user_id: string
  dm_chat_id: string | null
  user_id: string
  bound_at: number
}

export interface CodeRow {
  code: string
  user_id: string
  channel: ChannelName
  created_at: number
  expires_at: number
  used_at: number | null
}
