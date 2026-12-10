import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import type { ChannelState, ChannelTransport, InboundMessage } from '../src/channels/types.js'
import { ChannelError } from '../src/channels/types.js'
import { ToolError } from '../src/tools.js'
import { FakeTransport } from './fixtures/fake-channel.js'

const closers: (() => Promise<void>)[] = []

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('timed out')
}

async function harness(): Promise<{ built: BuiltApp; feishu: FakeTransport; wecom: FakeTransport; wechatCalls: () => number }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-channel-delivery-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  let feishu!: FakeTransport
  let wecom!: FakeTransport
  let calls = 0
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      execUrl: 'http://127.0.0.1:1',
      feishuAppId: 'cli_a',
      feishuAppSecret: 'secret',
      wecomBotId: 'bot_a',
      wecomBotSecret: 'secret',
      appPublicOrigin: 'https://z.example',
      previewPublicOrigin: 'https://z.example',
    },
    channelFactory: (channel: 'feishu' | 'wecom', onMessage: (message: InboundMessage) => void, onState: (state: ChannelState, error: string | null) => void) => {
      const transport = new FakeTransport(onMessage, onState)
      if (channel === 'feishu') feishu = transport
      else wecom = transport
      return transport as ChannelTransport
    },
    logger: false,
  })
  await built.app.ready()
  await built.channels.start()
  built.wechat.deliver = async () => {
    calls += 1
    return 'wechat-message'
  }
  built.deliveryWorker.start()
  closers.push(async () => {
    await built.deliveryWorker.settle()
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  return { built, feishu, wecom, wechatCalls: () => calls }
}

function setup(built: BuiltApp, channel: 'feishu' | 'wecom'): { userId: string; taskId: string; origin: { channel: string; accountId: string; target: string } } {
  const userId = randomUUID()
  built.db.raw.prepare("INSERT INTO users (id, username, display_name, email, created_at) VALUES (?, ?, 'u', ?, ?)").run(userId, userId.slice(0, 8), `${userId}@x`, Date.now())
  built.db.raw
    .prepare('INSERT INTO channel_bindings (channel, app_key, external_user_id, dm_chat_id, user_id, bound_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(channel, channel === 'feishu' ? 'cli_a' : 'bot_a', 'peer-1', 'peer-1', userId, Date.now())
  const task = built.db.ensureMainTask(userId)
  return { userId, taskId: task.id, origin: { channel, accountId: channel === 'feishu' ? 'cli_a' : 'bot_a', target: 'peer-1' } }
}

/** A user message with the same shape the inbound hub writes, without running an agent. */
function userRound(built: BuiltApp, taskId: string, origin: { channel: string; accountId: string; target: string }, text: string): string {
  const roundId = randomUUID()
  built.db.createRound(roundId, taskId)
  built.db.addMessage({ id: randomUUID(), taskId, role: 'user', text, roundId, seq: built.db.nextMessageSeq(taskId), origin })
  return roundId
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('channel delivery dispatch', () => {
  it('rounds, failures and asks go back to the source channel, never to WeChat', async () => {
    const { built, feishu, wecom, wechatCalls } = await harness()
    const a = setup(built, 'feishu')
    const b = setup(built, 'wecom')

    const normal = userRound(built, a.taskId, a.origin, '在吗')
    built.outbound.round(a.taskId, normal, '在的')
    const failed = userRound(built, b.taskId, b.origin, '帮个忙')
    built.outbound.fail(b.taskId, failed, '没做完')
    const asked = userRound(built, b.taskId, b.origin, '继续')
    built.outbound.ask(b.taskId, asked, '选哪个？', 'q1')

    await until(() => feishu.sent.length === 1 && wecom.sent.length === 2)
    await until(() => (built.outboundStore.nextDue() ?? 0) === 0 && built.outboundStore.claim(Date.now()) === undefined)

    expect(feishu.sent[0]?.payload).toEqual({ kind: 'text', text: '在的' })
    expect(wecom.sent.map((row) => row.payload)).toEqual([
      { kind: 'text', text: '没做完' },
      { kind: 'text', text: '选哪个？' },
    ])
    expect(wechatCalls()).toBe(0)

    const rows = built.db.raw.prepare("SELECT channel, status, error_category FROM outbound_deliveries ORDER BY created_at").all() as { channel: string; status: string; error_category: string | null }[]
    expect(rows.map((row) => row.channel)).toEqual(['feishu', 'wecom', 'wecom'])
    expect(rows.every((row) => row.status === 'sent' && row.error_category === null)).toBe(true)
  })

  it('keeps the source mark on the user bubble and the delivery row', async () => {
    const { built, feishu } = await harness()
    const a = setup(built, 'feishu')
    const round = userRound(built, a.taskId, a.origin, '看这个')
    built.outbound.round(a.taskId, round, '收到')
    await until(() => feishu.sent.length === 1)

    const origin = built.db.raw.prepare("SELECT origin_channel, origin_target FROM messages WHERE round_id = ? AND role = 'user'").get(round) as { origin_channel: string; origin_target: string }
    expect(origin).toEqual({ origin_channel: 'feishu', origin_target: 'peer-1' })
    const row = built.db.raw.prepare("SELECT channel FROM outbound_deliveries WHERE round_id = ?").get(round) as { channel: string }
    expect(row.channel).toBe('feishu')
  })

  it('reads a snapped media payload and sends it on the channel', async () => {
    const { built, feishu } = await harness()
    const a = setup(built, 'feishu')
    const file = path.join(built.config.dataDir, 'media.bin')
    await writeFile(file, 'bytes')
    built.outboundStore.enqueue({ userId: a.userId, taskId: a.taskId, roundId: null, groupKey: 'media:1', channel: 'feishu', target: 'peer-1', payload: { kind: 'image', path: file, name: 'a.png' } })
    built.deliveryWorker.wake()
    await until(() => feishu.sent.length === 1)
    const payload = feishu.sent[0]!.payload
    expect(payload.kind).toBe('image')
    if (payload.kind !== 'text') expect(payload.bytes.toString()).toBe('bytes')
  })

  it('uses the turn origin for channel_send even when WeChat is also bound', async () => {
    const { built } = await harness()
    const a = setup(built, 'feishu')
    built.db.raw
      .prepare("INSERT INTO wechat_links (user_id, ilink_user_id, ilink_bot_id, base_url, token_iv, token_tag, token_ciphertext, status, created_at, updated_at) VALUES (?, 'wx', 'bot', 'http://w', 'iv', 'tag', 'c', 'active', 0, 0)")
      .run(a.userId)
    const round = userRound(built, a.taskId, a.origin, '发个图')
    expect(built.tasks.resolveChannel(a.userId, a.taskId, round, undefined)).toBe('feishu')

    const web = userRound(built, a.taskId, { channel: '', accountId: '', target: '' }, '网页说话')
    built.db.raw.prepare('UPDATE messages SET origin_channel = NULL WHERE round_id = ?').run(web)
    let failure: unknown
    try {
      built.tasks.resolveChannel(a.userId, a.taskId, web, undefined)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(ToolError)
    expect((failure as ToolError).category).toBe('invalid_input')
  })

  it('retries a channel connect failure instead of failing the group', async () => {
    const { built, feishu } = await harness()
    const a = setup(built, 'feishu')
    feishu.send = async () => {
      throw new ChannelError('connect_failed', '还没连上')
    }
    built.outboundStore.enqueue({ userId: a.userId, taskId: a.taskId, roundId: null, groupKey: 'g', channel: 'feishu', target: 'peer-1', payload: { kind: 'text', text: 'x' } })
    built.deliveryWorker.wake()
    await until(() => (built.db.raw.prepare('SELECT status FROM outbound_deliveries LIMIT 1').get() as { status: string }).status === 'queued' && (built.db.raw.prepare('SELECT attempts FROM outbound_deliveries LIMIT 1').get() as { attempts: number }).attempts === 1)
    const row = built.db.raw.prepare('SELECT status, error_category, next_retry_at FROM outbound_deliveries LIMIT 1').get() as { status: string; error_category: string; next_retry_at: number }
    expect(row.status).toBe('queued')
    expect(row.error_category).toBe('connect_failed')
    expect(row.next_retry_at).toBeGreaterThan(Date.now())
  })

  it('fails a delivery when the bound account changed', async () => {
    const { built } = await harness()
    const a = setup(built, 'feishu')
    built.outboundStore.enqueue({ userId: a.userId, taskId: a.taskId, roundId: null, groupKey: 'g', channel: 'feishu', target: 'old-peer', payload: { kind: 'text', text: 'x' } })
    built.deliveryWorker.wake()
    await until(() => (built.db.raw.prepare('SELECT status FROM outbound_deliveries LIMIT 1').get() as { status: string }).status === 'failed')
    expect(built.db.raw.prepare('SELECT error_category FROM outbound_deliveries LIMIT 1').get()).toEqual({ error_category: 'not_linked' })
  })

  it('marks in-flight channel rows as restart-unknown, keeping WeChat retryable', async () => {
    const { built } = await harness()
    const a = setup(built, 'feishu')
    const at = Date.now()
    built.db.raw.prepare("INSERT INTO outbound_deliveries (id, user_id, channel, target, group_key, payload, idempotency_key, client_id, chunk_index, chunk_count, status, recovered, attempts, created_at, updated_at) VALUES ('r1', ?, 'feishu', 'peer-1', 'g', '{\"kind\":\"text\",\"text\":\"x\"}', 'k1', 'c1', 0, 1, 'sending', 0, 1, ?, ?)").run(a.userId, at, at)
    built.db.raw.prepare("INSERT INTO outbound_deliveries (id, user_id, channel, target, group_key, payload, idempotency_key, client_id, chunk_index, chunk_count, status, recovered, attempts, created_at, updated_at) VALUES ('r2', ?, 'wechat', 'peer-1', 'g2', '{\"kind\":\"text\",\"text\":\"x\"}', 'k2', 'c2', 0, 1, 'sending', 0, 1, ?, ?)").run(a.userId, at, at)
    built.outboundStore.recoverSending(at)
    expect(built.outboundStore.get('r1')?.status).toBe('failed')
    expect(built.outboundStore.get('r1')?.error_category).toBe('restart_unknown')
    expect(built.outboundStore.get('r2')?.status).toBe('queued')
  })

  it('pauses only the rate-limited channel of a user', async () => {
    const { built, feishu, wecom } = await harness()
    const a = setup(built, 'feishu')
    built.db.raw
      .prepare('INSERT INTO channel_bindings (channel, app_key, external_user_id, dm_chat_id, user_id, bound_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('wecom', 'bot_a', 'peer-1', 'peer-1', a.userId, Date.now())
    feishu.send = async () => {
      throw new ChannelError('rate_limited', '限流')
    }
    for (let index = 0; index < 3; index += 1) {
      built.outboundStore.enqueue({ userId: a.userId, taskId: a.taskId, roundId: null, groupKey: `f${index}`, channel: 'feishu', target: 'peer-1', payload: { kind: 'text', text: 'x' } })
    }
    built.deliveryWorker.wake()
    await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM outbound_deliveries WHERE channel = 'feishu' AND attempts = 1").get() as { n: number }).n === 3)
    built.outboundStore.enqueue({ userId: a.userId, taskId: a.taskId, roundId: null, groupKey: 'w1', channel: 'wecom', target: 'peer-1', payload: { kind: 'text', text: '先到' } })
    built.deliveryWorker.wake()
    await until(() => wecom.sent.length === 1)
    expect(wecom.sent[0]?.payload).toEqual({ kind: 'text', text: '先到' })
  })

  it('fails one row with a clear category on an unknown channel', async () => {
    const { built, wechatCalls } = await harness()
    const a = setup(built, 'feishu')
    built.outboundStore.enqueue({ userId: a.userId, taskId: a.taskId, roundId: null, groupKey: 'x', channel: 'signal', target: 'p', payload: { kind: 'text', text: 'x' } })
    built.deliveryWorker.wake()
    await until(() => (built.db.raw.prepare("SELECT status, error_category FROM outbound_deliveries LIMIT 1").get() as { status: string; error_category: string | null }).status === 'failed')
    const row = built.db.raw.prepare('SELECT channel, status, error_category FROM outbound_deliveries LIMIT 1').get() as { channel: string; status: string; error_category: string }
    expect(row).toEqual({ channel: 'signal', status: 'failed', error_category: 'unknown_channel' })
    expect(wechatCalls()).toBe(0)
  })
})
