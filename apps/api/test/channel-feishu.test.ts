import { describe, expect, it } from 'vitest'

import { LarkChannelError, type NormalizedMessage } from '@larksuiteoapi/node-sdk'

import { FeishuTransport, type FeishuPort } from '../src/feishu/client.js'
import { ChannelError, type ChannelState, type InboundMessage } from '../src/channels/types.js'

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error instanceof ChannelError ? error.kind : error
  }
  return 'ok'
}

class FakePort implements FeishuPort {
  events: { message: (event: NormalizedMessage) => void; state: (state: ChannelState, error: string | null) => void } | undefined
  replies: { chatId: string; messageId: string; text: string }[] = []
  texts: string[] = []
  images: Buffer[] = []
  files: { bytes: Buffer; name: string }[] = []
  downloadType: string | undefined

  async connect(message: (event: NormalizedMessage) => void, state: (state: ChannelState, error: string | null) => void): Promise<void> {
    this.events = { message, state }
  }

  disconnect(): void {}

  async reply(chatId: string, messageId: string, text: string): Promise<void> {
    this.replies.push({ chatId, messageId, text })
  }

  async sendText(_chatId: string, text: string): Promise<void> {
    this.texts.push(text)
  }

  async sendImage(_chatId: string, bytes: Buffer): Promise<void> {
    this.images.push(bytes)
  }

  async sendFile(_chatId: string, bytes: Buffer, name: string): Promise<void> {
    this.files.push({ bytes, name })
  }

  async download(_messageId: string, key: string, kind: 'image' | 'file' | 'voice' | 'video', _limit: number): Promise<Buffer> {
    this.downloadType = kind
    return Buffer.from(key === 'empty' ? '' : `bytes:${key}`)
  }
}



function event(overrides: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    chatType: 'p2p',
    messageId: 'om_1',
    chatId: 'oc_1',
    senderId: 'ou_1',
    content: '你好',
    rawContentType: 'text',
    resources: [],
    mentions: [],
    mentionAll: false,
    mentionedBot: false,
    createTime: Date.now(),
    ...overrides,
  }
}

function make(): { port: FakePort; seen: InboundMessage[]; states: { state: ChannelState; error: string | null }[]; transport: FeishuTransport } {
  const port = new FakePort()
  const seen: InboundMessage[] = []
  const states: { state: ChannelState; error: string | null }[] = []
  const transport = new FeishuTransport(port, (message) => seen.push(message), (state, error) => states.push({ state, error }), 0)
  return { port, seen, states, transport }
}

describe('feishu transport', () => {
  it('normalizes a p2p text event with its reply target', async () => {
    const { port, seen, transport } = make()
    await transport.start()
    port.events?.message(event())
    expect(seen[0]).toMatchObject({ messageId: 'om_1', externalUserId: 'ou_1', chatId: 'oc_1', text: '你好', reply: { messageId: 'om_1', chatId: 'oc_1' } })
  })

  it('ignores group events and carries resource metadata', async () => {
    const { port, seen, transport } = make()
    await transport.start()
    port.events?.message(event({ chatType: 'group' }))
    port.events?.message(event({ content: '', resources: [{ type: 'file', fileKey: 'file_1', fileName: 'a.pdf' }] }))
    expect(seen).toHaveLength(1)
    expect(seen[0]?.resources[0]).toMatchObject({ kind: 'file', key: 'file_1', name: 'a.pdf' })
  })

  it('replies into the source message', async () => {
    const { port, transport } = make()
    await transport.start()
    await transport.reply({ chatId: 'oc_1', messageId: 'om_1' }, '在')
    expect(port.replies[0]).toEqual({ chatId: 'oc_1', messageId: 'om_1', text: '在' })
  })

  it('downgrades an oversized image to a file and rejects a file over 30 MB', async () => {
    const { port, transport } = make()
    await transport.start()
    const bytes = Buffer.alloc(11 * 1024 * 1024)
    await transport.send({ externalUserId: 'ou_1', chatId: 'oc_1' }, { kind: 'image', bytes, name: 'big.png' })
    expect(port.images).toHaveLength(0)
    expect(port.files[0]?.name).toBe('big.png')
    expect(await failureOf(() => transport.send({ externalUserId: 'ou_1', chatId: 'oc_1' }, { kind: 'file', bytes: Buffer.alloc(31 * 1024 * 1024), name: 'huge.zip' }))).toBe('invalid_input')
  })

  it('rejects text above 150 KB and marks an empty download', async () => {
    const { port, transport } = make()
    await transport.start()
    expect(await failureOf(() => transport.send({ externalUserId: 'ou_1', chatId: null }, { kind: 'text', text: 'a'.repeat(160 * 1024) }))).toBe('invalid_input')
    expect(await failureOf(() => transport.reply({ chatId: 'oc_1', messageId: 'om_1' }, 'a'.repeat(160 * 1024)))).toBe('invalid_input')
    expect(await failureOf(() => transport.download('om_1', { kind: 'image', key: 'empty' }))).toBe('upstream')
    port.download = async () => Buffer.alloc(11 * 1024 * 1024)
    expect(await failureOf(() => transport.download('om_1', { kind: 'image', key: 'big' }))).toBe('invalid_input')
  })

  it('treats a format_error as one failed message', async () => {
    const { port, transport } = make()
    await transport.start()
    port.reply = async () => {
      throw new LarkChannelError('format_error', 'bad shape')
    }
    expect(await failureOf(() => transport.reply({ chatId: 'oc_1', messageId: 'om_1' }, '在'))).toBe('invalid_input')
  })

  it('ignores handlers from a previous start', async () => {
    const { port, seen, states, transport } = make()
    await transport.start()
    const old = port.events!
    await transport.start()
    const before = states.length
    old.state('error', 'old')
    old.message(event({ messageId: 'om_old' }))
    expect(states).toHaveLength(before)
    expect(seen).toHaveLength(0)
  })

  it('classifies a rejected handshake', async () => {
    const { port, transport } = make()
    port.connect = async () => {
      throw new LarkChannelError('permission_denied', 'bad secret')
    }
    const failure = await failureOf(() => transport.start())
    expect(failure).toBe('credentials')
  })

  it('reports the handshake result and later state changes', async () => {
    const { port, states, transport } = make()
    await transport.start()
    port.events?.state('reconnecting', null)
    port.events?.state('connected', null)
    expect(states.map((entry) => entry.state)).toEqual(['connected', 'reconnecting', 'connected'])
  })
})
