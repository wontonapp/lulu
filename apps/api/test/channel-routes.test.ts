import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { ChannelError, type ChannelState, type ChannelTransport, type InboundMessage } from '../src/channels/types.js'

async function kindOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error instanceof ChannelError ? error.kind : error
  }
  return 'ok'
}
import { FakeTransport } from './fixtures/fake-channel.js'

const closers: (() => Promise<void>)[] = []

async function until(check: () => boolean | Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw new Error('timed out')
}

interface Harness {
  built: BuiltApp
  cookie: string
  feishu: FakeTransport
  wecom: FakeTransport
  userId: string
}

async function harness(configured = true): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-channel-api-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  let feishu!: FakeTransport
  let wecom!: FakeTransport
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
      ...(configured ? { feishuAppId: 'cli_a', feishuAppSecret: 'secret', wecomBotId: 'bot_a', wecomBotSecret: 'secret' } : {}),
    },
    channelFactory: (channel: 'feishu' | 'wecom', onMessage: (message: InboundMessage) => void, onState: (state: ChannelState, error: string | null) => void) => {
      if (!configured) return undefined
      const transport = new FakeTransport(onMessage, onState)
      if (channel === 'feishu') feishu = transport
      else wecom = transport
      return transport as ChannelTransport
    },
    logger: false,
  })
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  await built.app.ready()
  await built.channels.start()
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = String((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return { built, cookie, feishu, wecom, userId: (me.json() as { user: { id: string } }).user.id }
}

const bindings = (built: BuiltApp): number => (built.db.raw.prepare('SELECT COUNT(*) AS n FROM channel_bindings').get() as { n: number }).n

async function member(built: BuiltApp): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `member-${Date.now()}`, password: 'password-123' } })
  const cookie = Array.isArray(response.headers['set-cookie']) ? response.headers['set-cookie'][0] : response.headers['set-cookie']
  return String(cookie ?? '').split(';')[0] ?? ''
}

beforeEach(() => {
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('channel routes', () => {
  it('requires a session', async () => {
    const { built } = await harness()
    const response = await built.app.inject({ method: 'GET', url: '/api/channels' })
    expect(response.statusCode).toBe(401)
  })

  it('shows unconfigured platforms with their state', async () => {
    const { built, cookie } = await harness(false)
    const response = await built.app.inject({ method: 'GET', url: '/api/channels', headers: { cookie } })
    const body = response.json() as { channels: { channel: string; configured: boolean; state: string }[] }
    expect(body.channels.every((channel) => !channel.configured)).toBe(true)
    expect(body.channels.every((channel) => channel.state === 'unconfigured')).toBe(true)
    const code = await built.app.inject({ method: 'POST', url: '/api/channels/feishu/code', headers: { cookie } })
    expect(code.statusCode).toBe(409)
  })

  it('binds through a web code and delivers with the platform origin', async () => {
    const { built, cookie, feishu, userId } = await harness()
    const code = await built.app.inject({ method: 'POST', url: '/api/channels/feishu/code', headers: { cookie } })
    expect(code.statusCode).toBe(201)
    const value = (code.json() as { code: string }).code
    feishu.emit({ messageId: 'm1', externalUserId: 'ou_a', text: value })
    await until(() => bindings(built) === 1)

    feishu.emit({ messageId: 'm2', externalUserId: 'ou_a', text: '帮我看下' })
    await until(() => {
      const main = built.db.mainTask(userId)
      return main !== undefined && built.db.messages(main.id).some((row) => row.role === 'user')
    })
    const main = built.db.mainTask(userId)!
    const origin = built.db.raw.prepare("SELECT origin_channel, origin_target FROM messages WHERE role = 'user' ORDER BY seq DESC LIMIT 1").get() as { origin_channel: string; origin_target: string }
    expect(origin).toEqual({ origin_channel: 'feishu', origin_target: 'ou_a' })

    feishu.emit({ messageId: 'm2', externalUserId: 'ou_a', text: '帮我看下' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(built.db.messages(main.id).filter((row) => row.role === 'user')).toHaveLength(1)
  })

  it('keeps one account per user and one user per account', async () => {
    const { built, cookie, feishu } = await harness()
    const first = (await built.app.inject({ method: 'POST', url: '/api/channels/feishu/code', headers: { cookie } })).json() as { code: string }
    feishu.emit({ messageId: 'm1', externalUserId: 'ou_a', text: first.code })
    await until(() => bindings(built) === 1)

    const again = (await built.app.inject({ method: 'POST', url: '/api/channels/feishu/code', headers: { cookie } })).json() as { code: string }
    feishu.emit({ messageId: 'm2', externalUserId: 'ou_b', text: again.code })
    await until(() => feishu.replies.length >= 2)
    expect(bindings(built)).toBe(1)

    const removed = await built.app.inject({ method: 'DELETE', url: '/api/channels/feishu', headers: { cookie } })
    expect(removed.statusCode).toBe(200)
    const third = (await built.app.inject({ method: 'POST', url: '/api/channels/feishu/code', headers: { cookie } })).json() as { code: string }
    feishu.emit({ messageId: 'm3', externalUserId: 'ou_b', text: third.code })
    const boundExternal = (): string | undefined => (built.db.raw.prepare('SELECT external_user_id AS ext FROM channel_bindings').get() as { ext: string } | undefined)?.ext
    await until(() => boundExternal() === 'ou_b')
    expect(boundExternal()).toBe('ou_b')
  })

  it('lets only admins reconnect, and only from an abnormal state', async () => {
    const { built, cookie } = await harness()
    const normal = await member(built)
    const connected = await built.app.inject({ method: 'POST', url: '/api/channels/feishu/reconnect', headers: { cookie } })
    expect(connected.statusCode).toBe(409)

    built.channels.setState('feishu', 'kicked', null)
    const denied = await built.app.inject({ method: 'POST', url: '/api/channels/feishu/reconnect', headers: { cookie: normal } })
    expect(denied.statusCode).toBe(403)
    expect((denied.json() as { error: { code: string } }).error.code).toBe('forbidden')

    built.channels.setState('feishu', 'kicked', null)
    const allowed = await built.app.inject({ method: 'POST', url: '/api/channels/feishu/reconnect', headers: { cookie } })
    expect(allowed.statusCode).toBe(200)
  })

  it('refuses a proactive send after unbind', async () => {
    const { built, cookie, wecom, userId } = await harness()
    const code = (await built.app.inject({ method: 'POST', url: '/api/channels/wecom/code', headers: { cookie } })).json() as { code: string }
    wecom.emit({ messageId: 'm1', externalUserId: 'user-a', text: code.code })
    await until(() => bindings(built) === 1)

    await built.channels.send(userId, 'wecom', { kind: 'text', text: '主动提醒' })
    expect(wecom.sent[0]?.payload).toEqual({ kind: 'text', text: '主动提醒' })

    await built.app.inject({ method: 'DELETE', url: '/api/channels/wecom', headers: { cookie } })
    expect(await kindOf(() => built.channels.send(userId, 'wecom', { kind: 'text', text: '再来' }))).toBe('not_bound')
  })
})
