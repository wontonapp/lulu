import { WSAuthFailureError, WSClient, WSReconnectExhaustedError, type BaseMessage, type EventMessage } from '@wecom/aibot-node-sdk'

import { ChannelError, type ChannelState, type InboundMessage, type InboundResource, type SendPayload } from '../channels/types.js'

const IMAGE_LIMIT = 10 * 1024 * 1024
const FILE_LIMIT = 20 * 1024 * 1024
const VOICE_LIMIT = 2 * 1024 * 1024
const VIDEO_LIMIT = 10 * 1024 * 1024
const GAP_MS = 2_000
const CHUNK_BYTES = 20_000

interface Frame<T> {
  headers: { req_id: string }
  body?: T
}

export interface WecomPort {
  connect(handlers: WecomHandlers): void
  disconnect(): void
  replyStream(frame: Frame<unknown>, streamId: string, content: string, finish: boolean): Promise<unknown>
  sendMessage(chatId: string, body: Record<string, unknown>): Promise<unknown>
  uploadMedia(bytes: Buffer, type: 'image' | 'file', name: string): Promise<{ media_id: string }>
  sendMediaMessage(chatId: string, type: 'image' | 'file', mediaId: string): Promise<unknown>
  downloadFile(url: string, aesKey?: string): Promise<{ buffer: Buffer; filename?: string }>
}

export interface WecomHandlers {
  message(frame: Frame<BaseMessage>): void
  event(frame: Frame<EventMessage>): void
  connected(): void
  reconnecting(): void
  error(error: Error): void
}

const replyRef = (frame: Frame<BaseMessage>) => ({ reqId: frame.headers.req_id, streamId: `atelier-${frame.headers.req_id}` })

/** WSClient's frame generic is looser than ours; the wires match. */
function asFrame<T>(frame: unknown): Frame<T> {
  return frame as Frame<T>
}

export function aibotPort(botId: string, secret: string): WecomPort {
  let client: WSClient | undefined
  return {
    connect(handlers) {
      client = new WSClient({ botId, secret })
      client.on('authenticated', handlers.connected)
      client.on('reconnecting', handlers.reconnecting)
      client.on('error', handlers.error)
      client.on('message', (frame) => handlers.message(asFrame(frame)))
      client.on('event', (frame) => handlers.event(asFrame(frame)))
      client.connect()
    },
    disconnect() {
      client?.disconnect()
    },
    async replyStream(frame, streamId, content, finish) {
      if (!client) throw new ChannelError('connect_failed', '企业微信连接没建起来')
      return client.replyStream(asFrame(frame), streamId, content, finish)
    },
    async sendMessage(chatId, body) {
      if (!client) throw new ChannelError('connect_failed', '企业微信连接没建起来')
      return client.sendMessage(chatId, body as unknown as Parameters<WSClient['sendMessage']>[1])
    },
    async uploadMedia(bytes, type, name) {
      if (!client) throw new ChannelError('connect_failed', '企业微信连接没建起来')
      const result = await client.uploadMedia(bytes, { type, filename: name })
      return { media_id: result.media_id }
    },
    async sendMediaMessage(chatId, type, mediaId) {
      if (!client) throw new ChannelError('connect_failed', '企业微信连接没建起来')
      return client.sendMediaMessage(chatId, type, mediaId)
    },
    async downloadFile(url, aesKey) {
      if (!client) throw new ChannelError('connect_failed', '企业微信连接没建起来')
      return client.downloadFile(url, aesKey)
    },
  }
}

function classify(error: unknown): ChannelError {
  if (error instanceof ChannelError) return error
  if (error instanceof WSAuthFailureError) return new ChannelError('credentials', '企业微信凭据不对', error)
  if (error instanceof WSReconnectExhaustedError) return new ChannelError('connect_failed', '企业微信连不上', error)
  const frame = error as { errcode?: number; errmsg?: string }
  const code = Number(frame?.errcode ?? 0)
  const message = frame?.errmsg ?? (error instanceof Error ? error.message : String(error))
  if (/额度|quota|api.*count/i.test(message)) return new ChannelError('quota', '企业微信额度用完了', error)
  if (/timeout|超时/i.test(message)) return new ChannelError('send_timeout', '企业微信没响应', error)
  if (code === 45009 || /limit|频繁/i.test(message)) return new ChannelError('rate_limited', '企业微信限流了，过一会儿再发', error, code ? String(code) : undefined)
  if (code === 40001 || code === 40013 || code === 42001 || /auth|secret/i.test(message)) return new ChannelError('credentials', '企业微信凭据不对', error, code ? String(code) : undefined)
  if (/new connection|顶掉/i.test(message)) return new ChannelError('kicked', '被别处顶掉了', error)
  return new ChannelError('upstream', message || '企业微信出错了', error, code ? String(code) : undefined)
}

/** Splits on UTF-8 bytes without cutting a code point. */
function chunks(text: string): string[] {
  const out: string[] = []
  let current = ''
  let size = 0
  for (const char of text) {
    const bytes = Buffer.byteLength(char)
    if (size + bytes > CHUNK_BYTES && current !== '') {
      out.push(current)
      current = ''
      size = 0
    }
    current += char
    size += bytes
  }
  if (current !== '') out.push(current)
  return out
}

/** Single long connection per bot; a kicked socket stays down until the hub asks again. */
export class WecomTransport {
  readonly #port: WecomPort
  readonly #onMessage: (message: InboundMessage) => void
  readonly #onState: (state: ChannelState, error: string | null) => void
  readonly #queues = new Map<string, Promise<void>>()
  readonly #last = new Map<string, number>()
  #kicked = false
  readonly #gapMs: number
  #generation = 0

  constructor(port: WecomPort, onMessage: (message: InboundMessage) => void, onState: (state: ChannelState, error: string | null) => void, gapMs = GAP_MS) {
    this.#port = port
    this.#onMessage = onMessage
    this.#onState = onState
    this.#gapMs = gapMs
  }

  async start(): Promise<void> {
    const generation = ++this.#generation
    this.#kicked = false
    this.#port.connect({
      message: (frame) => {
        if (generation === this.#generation) this.#accept(frame)
      },
      event: (frame) => {
        if (generation !== this.#generation || frame.body?.event.eventtype !== 'disconnected_event') return
        this.#kicked = true
        this.#port.disconnect()
        this.#onState('kicked', '被别处顶掉了')
      },
      connected: () => {
        if (generation === this.#generation && !this.#kicked) this.#onState('connected', null)
      },
      reconnecting: () => {
        if (generation === this.#generation && !this.#kicked) this.#onState('reconnecting', null)
      },
      error: (error) => {
        if (generation !== this.#generation || this.#kicked) return
        const failure = classify(error)
        this.#onState(failure.kind === 'credentials' || failure.kind === 'quota' || failure.kind === 'kicked' ? failure.kind : 'error', failure.message)
      },
    })
  }

  async stop(): Promise<void> {
    this.#generation += 1
    this.#port.disconnect()
  }

  disconnect(): void {
    this.#generation += 1
    this.#port.disconnect()
  }

  #accept(frame: Frame<BaseMessage>): void {
    if (frame.body?.chattype !== 'single') return
    const body = frame.body as BaseMessage & {
      text?: { content: string }
      voice?: { content?: string }
      image?: { url: string; aeskey?: string }
      file?: { url: string; aeskey?: string; filename?: string }
      video?: { url: string; aeskey?: string }
      mixed?: { msg_item?: { msgtype: 'text' | 'image'; text?: { content: string }; image?: { url: string; aeskey?: string } }[] }
    }
    const resources: InboundResource[] = []
    const mixedText: string[] = []
    for (const item of body.mixed?.msg_item ?? []) {
      if (item.msgtype === 'text' && item.text) mixedText.push(item.text.content)
      if (item.msgtype === 'image' && item.image?.url) resources.push({ kind: 'image', key: item.image.url, ...(item.image.aeskey ? { aeskey: item.image.aeskey } : {}) })
    }
    if (body.image?.url) resources.push({ kind: 'image', key: body.image.url, ...(body.image.aeskey ? { aeskey: body.image.aeskey } : {}) })
    if (body.file?.url) resources.push({ kind: 'file', key: body.file.url, ...(body.file.aeskey ? { aeskey: body.file.aeskey } : {}), ...(body.file.filename ? { name: body.file.filename } : {}) })
    if (body.video?.url) resources.push({ kind: 'video', key: body.video.url, ...(body.video.aeskey ? { aeskey: body.video.aeskey } : {}) })
    this.#onMessage({
      messageId: body.msgid,
      externalUserId: body.from.userid,
      chatId: body.from.userid,
      text: body.voice?.content || body.text?.content || mixedText.join('\n'),
      resources,
      reply: { ...replyRef(frame), userId: body.from.userid },
      receivedAt: Date.now(),
    })
  }

  async ack(ref: Record<string, unknown>): Promise<void> {
    const userId = String(ref.userId ?? ref.reqId)
    await this.#exclusive(userId, () => this.#port.replyStream({ headers: { req_id: String(ref.reqId) } }, String(ref.streamId), '正在看…', false).catch(() => undefined))
  }

  async reply(ref: Record<string, unknown>, text: string): Promise<void> {
    const userId = String(ref.userId ?? ref.reqId)
    const parts = chunks(text)
    const frame = { headers: { req_id: String(ref.reqId) } }
    await this.#exclusive(userId, () => this.#call(() => this.#port.replyStream(frame, String(ref.streamId), parts[0] ?? '', true)))
    for (const part of parts.slice(1)) {
      await this.#exclusive(userId, () => this.#call(() => this.#port.sendMessage(userId, { msgtype: 'markdown', markdown: { content: part } })))
    }
  }

  async send(target: { externalUserId: string; chatId: string | null }, payload: SendPayload): Promise<void> {
    const userId = target.chatId ?? target.externalUserId
    if (payload.kind === 'text') {
      for (const part of chunks(payload.text)) {
        await this.#exclusive(userId, () => this.#call(() => this.#port.sendMessage(userId, { msgtype: 'markdown', markdown: { content: part } })))
      }
      return
    }
    if (payload.kind === 'image' && payload.bytes.length > IMAGE_LIMIT) {
      await this.send(target, { kind: 'file', bytes: payload.bytes, name: payload.name })
      return
    }
    if (payload.bytes.length > FILE_LIMIT) throw new ChannelError('invalid_input', '文件超过 20 MB')
    await this.#exclusive(userId, async () => {
      const type = payload.kind === 'image' ? 'image' : 'file'
      const uploaded = await this.#call(() => this.#port.uploadMedia(payload.bytes, type, payload.name))
      await this.#call(() => this.#port.sendMediaMessage(userId, type, uploaded.media_id))
    })
  }

  async download(_messageId: string, resource: InboundResource): Promise<{ bytes: Buffer; name?: string }> {
    const answer = await this.#call(() => this.#port.downloadFile(resource.key, resource.aeskey))
    const limit = resource.kind === 'image' ? IMAGE_LIMIT : resource.kind === 'voice' ? VOICE_LIMIT : resource.kind === 'video' ? VIDEO_LIMIT : FILE_LIMIT
    if (answer.buffer.length > limit) throw new ChannelError('invalid_input', `文件超过 ${Math.round(limit / 1024 / 1024)} MB`)
    if (answer.buffer.length === 0) throw new ChannelError('upstream', '企业微信文件是空的')
    return { bytes: answer.buffer, ...(answer.filename ? { name: answer.filename } : {}) }
  }

  async #call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      throw classify(error)
    }
  }

  #exclusive(userId: string, run: () => Promise<unknown>): Promise<void> {
    const tail = this.#queues.get(userId) ?? Promise.resolve()
    const next = tail.then(async () => {
      const wait = (this.#last.get(userId) ?? 0) + this.#gapMs - Date.now()
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      await run()
      this.#last.set(userId, Date.now())
    })
    this.#queues.set(userId, next.catch(() => undefined))
    return next
  }

}
