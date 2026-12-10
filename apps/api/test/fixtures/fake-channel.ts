import type { BoundTarget, ChannelState, ChannelTransport, InboundMessage, InboundResource, SendPayload } from '../../src/channels/types.js'

export class FakeTransport implements ChannelTransport {
  replies: { ref: Record<string, unknown>; text: string }[] = []
  acks: Record<string, unknown>[] = []
  sent: { target: BoundTarget; payload: SendPayload }[] = []
  files = new Map<string, Buffer>()
  downloads = 0
  startError: unknown
  started = 0
  stopped = 0
  onMessage: (message: InboundMessage) => void
  onState: (state: ChannelState, error: string | null) => void

  constructor(onMessage: (message: InboundMessage) => void, onState: (state: ChannelState, error: string | null) => void) {
    this.onMessage = onMessage
    this.onState = onState
  }

  async start(): Promise<void> {
    this.started += 1
    if (this.startError) throw this.startError
    this.onState('connected', null)
  }

  async stop(): Promise<void> {
    this.stopped += 1
  }

  disconnect(): void {}

  emit(message: Partial<InboundMessage> & { messageId: string; externalUserId: string }): void {
    this.onMessage({
      chatId: message.externalUserId,
      text: '',
      resources: [],
      reply: { reqId: `req-${message.messageId}`, messageId: message.messageId },
      receivedAt: Date.now(),
      ...message,
    })
  }

  async reply(ref: Record<string, unknown>, text: string): Promise<void> {
    this.replies.push({ ref, text })
  }

  async ack(ref: Record<string, unknown>): Promise<void> {
    this.acks.push(ref)
  }

  async send(target: BoundTarget, payload: SendPayload): Promise<void> {
    this.sent.push({ target, payload })
  }

  async download(_messageId: string, resource: InboundResource): Promise<{ bytes: Buffer }> {
    this.downloads += 1
    return { bytes: this.files.get(resource.key) ?? Buffer.from('file') }
  }
}
