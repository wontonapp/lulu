import { describe, expect, it } from 'vitest'

import { EventType, WSAuthFailureError, type BaseMessage, type EventMessage } from '@wecom/aibot-node-sdk'

import { WecomTransport, type WecomHandlers, type WecomPort } from '../src/wecom/client.js'
import { ChannelError, type ChannelState, type InboundMessage } from '../src/channels/types.js'

async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error instanceof ChannelError ? error.kind : error
  }
  return 'ok'
}

interface Frame<T> {
  headers: { req_id: string }
  body: T
}

class FakePort implements WecomPort {
  handlers: WecomHandlers | undefined
  streams: { reqId: string; content: string; finish: boolean }[] = []
  texts: string[] = []
  uploads: { type: string; name: string; size: number }[] = []
  sentMedia: { type: string; mediaId: string }[] = []
  downloadKey: string | undefined
  disconnects = 0

  connect(handlers: WecomHandlers): void {
    this.handlers = handlers
  }

  disconnect(): void {
    this.disconnects += 1
  }

  async replyStream(frame: Frame<unknown>, _streamId: string, content: string, finish: boolean): Promise<unknown> {
    this.streams.push({ reqId: frame.headers.req_id, content, finish })
    return {}
  }

  async sendMessage(_chatId: string, body: Record<string, unknown>): Promise<unknown> {
    this.texts.push((body.markdown as { content: string }).content)
    return {}
  }

  async uploadMedia(bytes: Buffer, type: 'image' | 'file', name: string): Promise<{ media_id: string }> {
    this.uploads.push({ type, name, size: bytes.length })
    return { media_id: 'media-1' }
  }

  async sendMediaMessage(_chatId: string, type: 'image' | 'file', mediaId: string): Promise<unknown> {
    this.sentMedia.push({ type, mediaId })
    return {}
  }

  async downloadFile(_url: string, aesKey?: string): Promise<{ buffer: Buffer; filename?: string }> {
    this.downloadKey = aesKey
    return { buffer: Buffer.from('media'), filename: 'a.jpg' }
  }
}

function textFrame(id: string, text: string, overrides: Partial<BaseMessage> = {}): Frame<BaseMessage> {
  return {
    headers: { req_id: `req-${id}` },
    body: {
      msgid: id,
      aibotid: 'bot_a',
      chattype: 'single',
      from: { userid: 'user-a' },
      msgtype: 'text',
      text: { content: text },
      ...overrides,
    },
  }
}

function make(): { port: FakePort; seen: InboundMessage[]; states: { state: ChannelState; error: string | null }[]; transport: WecomTransport } {
  const port = new FakePort()
  const seen: InboundMessage[] = []
  const states: { state: ChannelState; error: string | null }[] = []
  const transport = new WecomTransport(port, (message) => seen.push(message), (state, error) => states.push({ state, error }), 0)
  return { port, seen, states, transport }
}

describe('wecom transport', () => {
  it('normalizes a single-chat text frame', async () => {
    const { port, seen, transport } = make()
    await transport.start()
    port.handlers?.message(textFrame('m1', '你好'))
    expect(seen[0]).toMatchObject({ messageId: 'm1', externalUserId: 'user-a', chatId: 'user-a', text: '你好', resources: [] })
    expect(seen[0]?.reply).toMatchObject({ reqId: 'req-m1' })
  })

  it('keeps group frames out and reads voice transcription', async () => {
    const { port, seen, transport } = make()
    await transport.start()
    port.handlers?.message(textFrame('m1', '', { chattype: 'group' }))
    port.handlers?.message({ headers: { req_id: 'req-2' }, body: { ...textFrame('m2', '').body, msgtype: 'voice', voice: { content: '语音转出来的' } } })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.text).toBe('语音转出来的')
  })

  it('passes the media AES key to the SDK decrypt', async () => {
    const { port, seen, transport } = make()
    await transport.start()
    port.handlers?.message({ headers: { req_id: 'req-1' }, body: { ...textFrame('m1', '').body, msgtype: 'image', image: { url: 'https://example.test/a', aeskey: 'k1' } } })
    expect(seen[0]?.resources[0]).toMatchObject({ kind: 'image', key: 'https://example.test/a', aeskey: 'k1' })
    const answer = await transport.download('m1', seen[0]!.resources[0]!)
    expect(port.downloadKey).toBe('k1')
    expect(answer.name).toBe('a.jpg')
  })

  it('replies with a finished stream and splits long markdown', async () => {
    const { port, transport } = make()
    await transport.start()
    await transport.reply({ reqId: 'req-1', streamId: 's1', userId: 'user-a' }, 'x'.repeat(21_000))
    expect(port.streams[0]?.finish).toBe(true)
    expect(port.texts).toHaveLength(1)
  })
  it('serializes the ack frame before the reply', async () => {
    const { port, transport } = make()
    await transport.start()
    const gate = Promise.withResolvers<void>()
    const calls: string[] = []
    port.replyStream = async (_frame, _streamId, _content, finish) => {
      calls.push(finish ? 'reply' : 'ack')
      if (!finish) await gate.promise
      return {}
    }
    const ack = transport.ack({ reqId: 'req-1', streamId: 's1', userId: 'user-a' })
    const reply = transport.reply({ reqId: 'req-1', streamId: 's1', userId: 'user-a' }, '好')
    await Promise.resolve()
    await Promise.resolve()
    expect(calls).toEqual(['ack'])
    gate.resolve()
    await Promise.all([ack, reply])
    expect(calls).toEqual(['ack', 'reply'])
  })

  it('reads mixed text and image items', async () => {
    const { port, seen, transport } = make()
    await transport.start()
    port.handlers?.message({
      headers: { req_id: 'req-m' },
      body: {
        ...textFrame('m1', '').body,
        msgtype: 'mixed',
        mixed: { msg_item: [{ msgtype: 'text', text: { content: '看图' } }, { msgtype: 'image', image: { url: 'https://example.test/i', aeskey: 'k2' } }] },
      },
    })
    expect(seen[0]?.text).toBe('看图')
    expect(seen[0]?.resources[0]).toMatchObject({ kind: 'image', key: 'https://example.test/i', aeskey: 'k2' })
  })

  it('downgrades an oversized image to a file and rejects a file over 20 MB', async () => {
    const { port, transport } = make()
    await transport.start()
    await transport.send({ externalUserId: 'user-a', chatId: null }, { kind: 'image', bytes: Buffer.alloc(11 * 1024 * 1024), name: 'big.png' })
    expect(port.uploads[0]?.type).toBe('file')
    expect(await failureOf(() => transport.send({ externalUserId: 'user-a', chatId: null }, { kind: 'file', bytes: Buffer.alloc(21 * 1024 * 1024), name: 'huge.zip' }))).toBe('invalid_input')
  })

  it('ignores handlers from a previous start', async () => {
    const { port, seen, states, transport } = make()
    await transport.start()
    const old = port.handlers!
    await transport.start()
    const before = states.length
    old.connected()
    old.error(new WSAuthFailureError(5))
    old.message(textFrame('m-old', '旧'))
    expect(states).toHaveLength(before)
    expect(seen).toHaveLength(0)
  })

  it('waits for authentication before reporting connected', async () => {
    const { port, states, transport } = make()
    await transport.start()
    expect(states).toHaveLength(0)
    port.handlers?.connected()
    expect(states.at(-1)?.state).toBe('connected')
  })

  it('disconnects when kicked and ignores the old socket afterwards', async () => {
    const { port, states, transport } = make()
    await transport.start()
    port.handlers?.event({ headers: { req_id: 'req-e' }, body: { msgid: 'e1', create_time: 0, aibotid: 'bot_a', from: { userid: 'user-a' }, msgtype: 'event', event: { eventtype: EventType.Disconnected } } })
    expect(port.disconnects).toBe(1)
    expect(states.at(-1)?.state).toBe('kicked')
    port.handlers?.reconnecting()
    port.handlers?.connected()
    port.handlers?.error(new WSAuthFailureError(5))
    expect(states.at(-1)?.state).toBe('kicked')
    expect(states).toHaveLength(1)
  })

  it('maps a bad credential and a quota error', async () => {
    const { port, states, transport } = make()
    await transport.start()
    port.handlers?.error(new WSAuthFailureError(5))
    port.handlers?.error(new Error('额度用完了'))
    expect(states.map((entry) => entry.state)).toEqual(['credentials', 'quota'])
  })
})
