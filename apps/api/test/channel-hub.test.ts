import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ChannelHub } from '../src/channels/service.js'
import { ChannelError, type ChannelName, type ChannelState, type DeliveryInput } from '../src/channels/types.js'
import { Db } from '../src/db.js'
import { FakeTransport } from './fixtures/fake-channel.js'

interface Harness {
  db: Db
  hub: ChannelHub
  feishu: FakeTransport
  wecom: FakeTransport
  delivered: DeliveryInput[]
  dir: string
}

const closers: (() => Promise<void>)[] = []

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('timed out')
}

async function kindOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run()
  } catch (error) {
    if (error instanceof ChannelError) return error.kind
    throw error
  }
  return 'ok'
}

async function harness(existing?: { db: Db; dir: string }): Promise<Harness> {
  const dir = existing?.dir ?? (await mkdtemp(path.join(os.tmpdir(), 'atelier-channel-')))
  const db = existing?.db ?? new Db(path.join(dir, 'test.db'))
  if (!existing) {
    db.raw.prepare("INSERT INTO users (id, username, display_name, email, created_at) VALUES ('u1', 'one', '一', 'one@example.test', ?)").run(Date.now())
    db.raw.prepare("INSERT INTO users (id, username, display_name, email, created_at) VALUES ('u2', 'two', '二', 'two@example.test', ?)").run(Date.now())
  }
  const delivered: DeliveryInput[] = []
  const feishu = new FakeTransport(() => undefined, () => undefined)
  const wecom = new FakeTransport(() => undefined, () => undefined)
  const hub = new ChannelHub({
    db,
    stagingRoot: path.join(dir, 'staging'),
    appKey: { feishu: 'cli_a', wecom: 'bot_a' },
    transports: {},
    deliver: async (input) => {
      delivered.push(input)
    },
  })
  hub.configureTransports({ feishu, wecom })
  const bind = (transport: FakeTransport, channel: ChannelName): void => {
    transport.onMessage = (message) => hub.receive(channel, message)
    transport.onState = (state, error) => hub.setState(channel, state, error)
  }
  bind(feishu, 'feishu')
  bind(wecom, 'wecom')
  await hub.start()
  closers.push(async () => {
    await hub.stop()
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { db, hub, feishu, wecom, delivered, dir }
}

function bound(db: Db, channel: ChannelName, external: string, userId: string): void {
  db.raw
    .prepare('INSERT INTO channel_bindings (channel, app_key, external_user_id, dm_chat_id, user_id, bound_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(channel, channel === 'feishu' ? 'cli_a' : 'bot_a', external, external, userId, Date.now())
}

const bindingOf = (hub: ChannelHub, userId: string, channel: ChannelName) => hub.status(userId).find((row) => row.channel === channel)?.bound ?? null

beforeEach(() => {
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('channel hub', () => {
  it('answers an unbound stranger without downloading', async () => {
    const { feishu, delivered } = await harness()
    feishu.emit({ messageId: 'm1', externalUserId: 'ou_stranger', text: '在吗', resources: [{ kind: 'image', key: 'i1' }] })
    await until(() => feishu.replies.length === 1)
    expect(feishu.downloads).toBe(0)
    expect(delivered).toHaveLength(0)
  })

  it('binds with the web code and keeps a second account per user out', async () => {
    const { hub, db, feishu, delivered } = await harness()
    const code = await hub.createCode('u1', 'feishu')
    expect(code.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{6}$/)
    feishu.emit({ messageId: 'm1', externalUserId: 'ou_a', text: code.code.toLowerCase() })
    await until(() => bindingOf(hub, 'u1', 'feishu') !== null)
    expect(feishu.replies).toHaveLength(1)

    feishu.emit({ messageId: 'm2', externalUserId: 'ou_a', text: '你好' })
    await until(() => delivered.length === 1)
    expect(delivered[0]).toMatchObject({ userId: 'u1', channel: 'feishu', text: '你好' })

    const second = await hub.createCode('u1', 'feishu')
    feishu.emit({ messageId: 'm3', externalUserId: 'ou_b', text: second.code })
    await until(() => feishu.replies.length === 2)
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM channel_bindings').get()).toEqual({ n: 1 })
    expect(bindingOf(hub, 'u1', 'feishu')?.externalUserId).toBe('ou_a')
  })

  it('expires a code and refuses its replay', async () => {
    const { hub, db, feishu } = await harness()
    const code = await hub.createCode('u1', 'feishu')
    db.raw.prepare('UPDATE channel_codes SET expires_at = ?').run(Date.now() - 1)
    feishu.emit({ messageId: 'm1', externalUserId: 'ou_a', text: code.code })
    await until(() => feishu.replies.length === 1)
    expect(bindingOf(hub, 'u1', 'feishu')).toBeNull()

    const fresh = await hub.createCode('u2', 'feishu')
    feishu.emit({ messageId: 'm2', externalUserId: 'ou_b', text: fresh.code })
    await until(() => bindingOf(hub, 'u2', 'feishu') !== null)
    feishu.emit({ messageId: 'm3', externalUserId: 'ou_c', text: fresh.code })
    await until(() => feishu.replies.length >= 3)
    expect(bindingOf(hub, 'u2', 'feishu')?.externalUserId).toBe('ou_b')
    expect(feishu.replies[2]).toBeTruthy()
  })

  it('locks a sender after five wrong codes', async () => {
    const { hub, db, feishu } = await harness()
    const code = await hub.createCode('u1', 'feishu')
    for (let index = 0; index < 5; index += 1) {
      feishu.emit({ messageId: `bad-${index}`, externalUserId: 'ou_a', text: 'ZZZZZZ' })
    }
    await until(() => feishu.replies.length === 5)
    feishu.emit({ messageId: 'right', externalUserId: 'ou_a', text: code.code })
    await until(() => feishu.replies.length === 6)
    expect(bindingOf(hub, 'u1', 'feishu')).toBeNull()

    db.raw.prepare('UPDATE channel_attempts SET locked_until = ?').run(Date.now() - 1)
    feishu.emit({ messageId: 'right-2', externalUserId: 'ou_a', text: code.code })
    await until(() => bindingOf(hub, 'u1', 'feishu') !== null)
  })

  it('claims a platform message id once and acks only a fresh delivery', async () => {
    const { db, hub, wecom, delivered } = await harness()
    bound(db, 'wecom', 'user-a', 'u1')
    wecom.emit({ messageId: 'dup', externalUserId: 'user-a', text: '只说一次' })
    wecom.emit({ messageId: 'dup', externalUserId: 'user-a', text: '只说一次' })
    await until(() => delivered.length > 0)
    await until(() => wecom.acks.length > 0)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(delivered).toHaveLength(1)
    expect(wecom.acks).toHaveLength(1)
    expect(hub.status('u1').find((row) => row.channel === 'wecom')?.bound?.externalUserId).toBe('user-a')
  })

  it('keeps dedupe across a hub restart', async () => {
    const first = await harness()
    const { db, dir } = first
    closers.pop()
    bound(db, 'wecom', 'user-a', 'u1')
    first.wecom.emit({ messageId: 'once', externalUserId: 'user-a', text: '一' })
    await until(() => first.delivered.length === 1)
    await first.hub.stop()
    const second = await harness({ db, dir })
    second.wecom.emit({ messageId: 'once', externalUserId: 'user-a', text: '一' })
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(second.delivered).toHaveLength(0)
  })

  it('does not download media for a disabled user', async () => {
    const { db, feishu } = await harness()
    bound(db, 'feishu', 'ou_a', 'u1')
    db.raw.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run('u1')
    feishu.emit({ messageId: 'm1', externalUserId: 'ou_a', resources: [{ kind: 'image', key: 'i1' }] })
    await until(() => feishu.replies.length === 1)
    expect(feishu.downloads).toBe(0)
  })

  it('answers an unsupported format without an ack frame', async () => {
    const { db, wecom } = await harness()
    bound(db, 'wecom', 'user-a', 'u1')
    wecom.emit({ messageId: 'm1', externalUserId: 'user-a', text: '' })
    await until(() => wecom.replies.length === 1)
    expect(wecom.acks).toHaveLength(0)
  })

  it('saves attachments and flags a download over the platform limit', async () => {
    const { db, hub, feishu, delivered } = await harness()
    bound(db, 'feishu', 'ou_a', 'u1')
    feishu.files.set('img-ok', Buffer.from('image-bytes'))
    feishu.files.set('img-big', Buffer.from('big'))
    const original = feishu.download.bind(feishu)
    feishu.download = async (messageId, resource) => {
      if (resource.key === 'img-big') throw new ChannelError('invalid_input', '图片超过 10 MB')
      return original(messageId, resource)
    }
    feishu.emit({
      messageId: 'm1',
      externalUserId: 'ou_a',
      text: '看这两张',
      resources: [
        { kind: 'image', key: 'img-ok' },
        { kind: 'image', key: 'img-big' },
      ],
    })
    await until(() => delivered.length === 1)
    expect(delivered[0]?.attachments).toHaveLength(1)
    expect(feishu.downloads).toBe(1)
  })

  it('sends proactively to the bound chat', async () => {
    const { db, hub, wecom } = await harness()
    bound(db, 'wecom', 'user-a', 'u1')
    await hub.send('u1', 'wecom', { kind: 'text', text: '提醒你一下' })
    expect(wecom.sent[0]).toMatchObject({ target: { externalUserId: 'user-a', chatId: 'user-a' }, payload: { kind: 'text', text: '提醒你一下' } })
  })

  it('marks the channel when a send hits the quota', async () => {
    const { db, hub, wecom } = await harness()
    bound(db, 'wecom', 'user-a', 'u1')
    wecom.send = async () => {
      throw new ChannelError('quota', '平台额度用完了')
    }
    expect(await kindOf(() => hub.send('u1', 'wecom', { kind: 'text', text: 'x' }))).toBe('quota')
    expect(hub.stateOf('wecom')).toBe('quota')
  })

  it('leaves the channel connected when one send is malformed', async () => {
    const { db, hub, feishu } = await harness()
    bound(db, 'feishu', 'ou_a', 'u1')
    feishu.send = async () => {
      throw new ChannelError('invalid_input', '飞书返回格式错误')
    }
    expect(await kindOf(() => hub.send('u1', 'feishu', { kind: 'text', text: 'x' }))).toBe('invalid_input')
    expect(hub.stateOf('feishu')).toBe('connected')
  })

  it('reconnects only from an abnormal state', async () => {
    const { hub, wecom } = await harness()
    expect(wecom.started).toBe(1)
    expect(await kindOf(() => hub.reconnect('wecom'))).toBe('conflict')
    wecom.onState('kicked', null)
    await hub.reconnect('wecom')
    expect(hub.stateOf('wecom')).toBe('connected')
    expect(wecom.started).toBe(2)
  })

  it('turns a start failure into the matching state', async () => {
    const { hub, feishu } = await harness()
    feishu.startError = new ChannelError('credentials', '凭据不对')
    feishu.onState('error', null)
    await hub.reconnect('feishu')
    const state: ChannelState = hub.stateOf('feishu')
    expect(state).toBe('credentials')
    expect(hub.status('u1').find((row) => row.channel === 'feishu')?.error).toBeTruthy()
  })
})

describe('channel status', () => {
  it('stays connecting until the transport reports a connection', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-channel-'))
    const db = new Db(path.join(dir, 'test.db'))
    const feishu = new FakeTransport(() => undefined, () => undefined)
    feishu.start = async () => undefined
    const hub = new ChannelHub({ db, stagingRoot: dir, appKey: { feishu: 'cli', wecom: '' }, transports: { feishu }, deliver: async () => undefined })
    hub.configureTransports({ feishu })
    await hub.start()
    expect(hub.stateOf('feishu')).toBe('connecting')
    await hub.stop()
    db.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('says unconfigured when the platform has no transport', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-channel-'))
    const db = new Db(path.join(dir, 'test.db'))
    const hub = new ChannelHub({ db, stagingRoot: dir, appKey: { feishu: '', wecom: '' }, transports: {}, deliver: async () => undefined })
    hub.configureTransports({})
    const row = hub.status('u1').find((channel) => channel.channel === 'feishu')
    expect(row?.configured).toBe(false)
    expect(row?.state).toBe('unconfigured')
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
})
