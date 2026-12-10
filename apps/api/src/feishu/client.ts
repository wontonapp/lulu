import type { Readable } from 'node:stream'

import { createLarkChannel, LarkChannelError, type LarkChannel, type NormalizedMessage } from '@larksuiteoapi/node-sdk'

import { ChannelError, type ChannelState, type InboundMessage, type InboundResource, type SendPayload } from '../channels/types.js'

const TEXT_LIMIT = 150 * 1024
const IMAGE_LIMIT = 10 * 1024 * 1024
const FILE_LIMIT = 30 * 1024 * 1024
const GAP_MS = 220

export interface FeishuPort {
  connect(message: (event: NormalizedMessage) => void, state: (state: ChannelState, error: string | null) => void): Promise<void>
  disconnect(): void
  reply(chatId: string, messageId: string, text: string): Promise<void>
  sendText(chatId: string, text: string): Promise<void>
  sendImage(chatId: string, bytes: Buffer): Promise<void>
  sendFile(chatId: string, bytes: Buffer, name: string): Promise<void>
  download(messageId: string, key: string, kind: InboundResource['kind'], limit: number): Promise<Buffer>
}

function platformCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown }).code
  return typeof code === 'number' ? String(code) : typeof code === 'string' && /^\d+$/.test(code) ? code : undefined
}

function classify(error: unknown): ChannelError {
  if (error instanceof ChannelError) return error
  const text = error instanceof Error ? error.message : String(error)
  if (/99991403|额度|api.*count/i.test(text)) return new ChannelError('quota', '飞书接口额度用完了', error, text.match(/99991403/)?.[0])
  if (/99991400|x-ogw-ratelimit/i.test(text)) return new ChannelError('rate_limited', '飞书限流了，过一会儿再发', error)
  if (error instanceof LarkChannelError) {
    if (error.code === 'rate_limited') return new ChannelError('rate_limited', '飞书限流了，过一会儿再发', error, platformCode(error.cause ?? error) ?? text.match(/99991400/)?.[0])
    if (error.code === 'permission_denied') return new ChannelError('credentials', '飞书凭据或权限不对', error)
    if (error.code === 'format_error') return new ChannelError('invalid_input', error.message, error, platformCode(error.cause ?? error))
    if (error.code === 'not_connected') return new ChannelError('connect_failed', '飞书连接没建起来', error)
    if (error.code === 'send_timeout') return new ChannelError('send_timeout', '飞书没响应', error)
    if (error.code === 'upload_failed') return new ChannelError('invalid_input', error.message, error)
  }
  return new ChannelError('upstream', text, error)
}

const DOWNLOAD_TIMEOUT_MS = 60_000

function streamToBuffer(stream: Readable, limit: number): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>()
  const chunks: Buffer[] = []
  let size = 0
  const timer = setTimeout(() => {
    stream.destroy()
    reject(new ChannelError('connect_failed', '飞书文件下载超时'))
  }, DOWNLOAD_TIMEOUT_MS)
  timer.unref()
  stream.on('data', (chunk: Buffer | string) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += bytes.length
    if (size > limit) {
      clearTimeout(timer)
      stream.destroy()
      reject(new ChannelError('invalid_input', `文件超过 ${Math.round(limit / 1024 / 1024)} MB`))
      return
    }
    chunks.push(bytes)
  })
  stream.on('end', () => {
    clearTimeout(timer)
    resolve(Buffer.concat(chunks))
  })
  stream.on('error', (error) => {
    clearTimeout(timer)
    reject(error)
  })
  return promise
}

/** The SDK port, kept thin so tests swap it for a fake with the same methods. */
export function larkPort(appId: string, appSecret: string): FeishuPort {
  let channel: LarkChannel | undefined
  const live = (): LarkChannel => {
    if (!channel) throw new ChannelError('connect_failed', '飞书连接没建起来')
    return channel
  }
  return {
    async connect(message, state) {
      channel = createLarkChannel({ appId, appSecret, outbound: { retry: { maxAttempts: 3 } } })
      channel.on({
        message: (event) => message(event),
        error: (error) => {
          const failure = classify(error)
          state(failure.kind === 'credentials' || failure.kind === 'quota' || failure.kind === 'kicked' ? failure.kind : 'error', failure.message)
        },
        reconnecting: () => state('reconnecting', null),
        reconnected: () => state('connected', null),
      })
      await channel.connect()
    },
    disconnect() {
      void channel?.disconnect()
    },
    async reply(chatId, messageId, text) {
      await live().send(chatId, { markdown: text }, { replyTo: messageId })
    },
    async sendText(chatId, text) {
      await live().send(chatId, { markdown: text })
    },
    async sendImage(chatId, bytes) {
      await live().send(chatId, { image: { source: bytes } })
    },
    async sendFile(chatId, bytes, name) {
      await live().send(chatId, { file: { source: bytes, fileName: name } })
    },
    async download(messageId, key, kind, limit) {
      const response = await live().rawClient.im.v1.messageResource.get({
        params: { type: kind === 'image' ? 'image' : 'file' },
        path: { message_id: messageId, file_key: key },
      })
      return streamToBuffer(response.getReadableStream() as Readable, limit)
    },
  }
}

/** Maps SDK events into hub messages; one serial queue per chat keeps the 5 QPS cap. */
export class FeishuTransport {
  readonly #port: FeishuPort
  readonly #onMessage: (message: InboundMessage) => void
  readonly #onState: (state: ChannelState, error: string | null) => void
  readonly #queues = new Map<string, Promise<void>>()
  readonly #last = new Map<string, number>()
  readonly #gapMs: number
  #generation = 0

  constructor(port: FeishuPort, onMessage: (message: InboundMessage) => void, onState: (state: ChannelState, error: string | null) => void, gapMs = GAP_MS) {
    this.#port = port
    this.#onMessage = onMessage
    this.#onState = onState
    this.#gapMs = gapMs
  }

  async start(): Promise<void> {
    const generation = ++this.#generation
    try {
      await this.#port.connect(
        (event) => {
          if (generation === this.#generation) this.#accept(event)
        },
        (state, error) => {
          if (generation === this.#generation) this.#onState(state, error)
        },
      )
      if (generation === this.#generation) this.#onState('connected', null)
    } catch (error) {
      if (generation !== this.#generation) return
      throw classify(error)
    }
  }

  async stop(): Promise<void> {
    this.#generation += 1
    this.#port.disconnect()
  }

  disconnect(): void {
    this.#generation += 1
    this.#port.disconnect()
  }

  #accept(event: NormalizedMessage): void {
    if (event.chatType !== 'p2p') return
    const resources: InboundResource[] = event.resources.map((resource) => ({
      kind: resource.type === 'image' ? 'image' : resource.type === 'audio' ? 'voice' : resource.type === 'video' ? 'video' : 'file',
      key: resource.fileKey,
      ...(resource.fileName ? { name: resource.fileName } : {}),
      ...(resource.type === 'audio' ? { ext: '.opus' } : {}),
    }))
    this.#onMessage({
      messageId: event.messageId,
      externalUserId: event.senderId,
      chatId: event.chatId,
      text: event.content,
      resources,
      reply: { messageId: event.messageId, chatId: event.chatId },
      receivedAt: Date.now(),
    })
  }

  async ack(): Promise<void> {}

  async reply(ref: Record<string, unknown>, text: string): Promise<void> {
    if (Buffer.byteLength(text) > TEXT_LIMIT) throw new ChannelError('invalid_input', '文字超过 150 KB')
    const chatId = String(ref.chatId)
    const messageId = String(ref.messageId)
    await this.#exclusive(chatId, () => this.#port.reply(chatId, messageId, text))
  }

  async send(target: { externalUserId: string; chatId: string | null }, payload: SendPayload): Promise<void> {
    const chatId = target.chatId ?? target.externalUserId
    if (payload.kind === 'text') {
      if (Buffer.byteLength(payload.text) > TEXT_LIMIT) throw new ChannelError('invalid_input', '文字超过 150 KB')
      await this.#exclusive(chatId, () => this.#port.sendText(chatId, payload.text))
      return
    }
    if (payload.kind === 'image' && payload.bytes.length > IMAGE_LIMIT) {
      await this.send(target, { kind: 'file', bytes: payload.bytes, name: payload.name })
      return
    }
    if (payload.bytes.length > FILE_LIMIT) throw new ChannelError('invalid_input', '文件超过 30 MB')
    await this.#exclusive(chatId, () =>
      payload.kind === 'image' ? this.#port.sendImage(chatId, payload.bytes) : this.#port.sendFile(chatId, payload.bytes, payload.name),
    )
  }

  async download(messageId: string, resource: InboundResource): Promise<{ bytes: Buffer }> {
    const limit = resource.kind === 'image' ? IMAGE_LIMIT : FILE_LIMIT
    let bytes: Buffer
    try {
      bytes = await this.#port.download(messageId, resource.key, resource.kind, limit)
    } catch (error) {
      throw classify(error)
    }
    if (bytes.length > limit) throw new ChannelError('invalid_input', `文件超过 ${Math.round(limit / 1024 / 1024)} MB`)
    if (bytes.length === 0) throw new ChannelError('upstream', '飞书文件是空的')
    return { bytes }
  }

  #exclusive(chatId: string, run: () => Promise<void>): Promise<void> {
    const tail = this.#queues.get(chatId) ?? Promise.resolve()
    const next = tail.then(async () => {
      const wait = (this.#last.get(chatId) ?? 0) + this.#gapMs - Date.now()
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      try {
        await run()
      } catch (error) {
        throw classify(error)
      }
      this.#last.set(chatId, Date.now())
    })
    this.#queues.set(chatId, next.catch(() => undefined))
    return next
  }
}
