import { createCipheriv, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { FakeIlink, FAKE_OWNER } from './fixtures/fake-ilink.js'

const closers: (() => Promise<void>)[] = []

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  throw new Error('timed out')
}

async function removeDir(dir: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rm(dir, { recursive: true, force: true })
      return
    } catch (error) {
      // Background writes can land while rm walks the tree.
      if (attempt >= 10) throw error
      const { promise, resolve } = Promise.withResolvers<void>()
      setTimeout(resolve, 100)
      await promise
    }
  }
}

interface Harness {
  built: BuiltApp
  cookie: string
  fake: FakeIlink
  userId: string
  dir: string
}

async function harness(extra: Record<string, unknown> = {}): Promise<Harness> {
  const fake = new FakeIlink()
  await fake.listen()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-wechat-in-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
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
      wechatIlinkBaseUrl: fake.url,
      wechatMediaLoopback: true,
      ...extra,
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await removeDir(dir)
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const userId = (me.json() as { user: { id: string } }).user.id
  const started = await built.app.inject({ method: 'POST', url: '/api/wechat/link', headers: { cookie } })
  expect(started.statusCode).toBe(201)
  fake.confirm()
  await until(async () => (await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })).json().link?.status === 'active')
  // The bind greeting is one message; cases start from zero.
  await until(() => fake.sent.length > 0)
  fake.sent.length = 0
  return { built, cookie, fake, userId, dir }
}

function textMessage(id: number, text: string, from = FAKE_OWNER): Record<string, unknown> {
  return { message_id: id, message_type: 1, from_user_id: from, context_token: `ctx-${id}`, item_list: [{ type: 1, text_item: { text } }] }
}

function userMessages(built: BuiltApp, userId: string): { text: string; attachments: string }[] {
  const main = built.db.mainTask(userId)
  if (!main) return []
  return built.db.messages(main.id).filter((row) => row.role === 'user').map((row) => ({ text: row.text, attachments: row.attachments }))
}

beforeEach(() => {
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('wechat inbound', () => {
  it('puts an owner text into the main chat exactly once', async () => {
    const { built, fake, userId } = await harness()
    fake.updates.push(textMessage(1, '帮我看一下'), textMessage(1, '帮我看一下'))
    await until(() => userMessages(built, userId).length > 0)
    const rows = userMessages(built, userId)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.text).toBe('帮我看一下')
    const origin = built.db.raw.prepare("SELECT origin_channel, origin_target FROM messages WHERE role = 'user' ORDER BY seq DESC LIMIT 1").get() as { origin_channel: string; origin_target: string }
    expect(origin.origin_channel).toBe('wechat')
    expect(origin.origin_target).toBe(FAKE_OWNER)
  }, 30_000)

  it('waits for an in-flight inbound item when stopping', async () => {
    const { built, fake, userId, dir } = await harness()
    fake.holdDownloads()
    fake.media.set('slow', Buffer.from('slow jpeg'))
    fake.updates.push({
      message_id: 5,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-5',
      item_list: [{ type: 2, image_item: { media: { full_url: `${fake.url}/download?encrypted_query_param=slow` } } }],
    })
    await until(() => fake.downloadCalls === 1)
    let stopped = false
    const stopping = built.wechat.stop().then(() => {
      stopped = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(stopped).toBe(false)
    fake.releaseDownloads()
    await stopping
    expect(userMessages(built, userId).length).toBeGreaterThan(0)
    await built.app.close()
    await expect(rm(dir, { recursive: true, force: true })).resolves.toBeUndefined()
  }, 30_000)

  it('cuts off a stuck download and leaves the message for the next run', async () => {
    const { built, fake, userId } = await harness()
    fake.holdDownloads()
    fake.media.set('stuck', Buffer.from('stuck jpeg'))
    fake.updates.push({
      message_id: 6,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-6',
      item_list: [{ type: 2, image_item: { media: { full_url: `${fake.url}/download?encrypted_query_param=stuck` } } }],
    })
    await until(() => fake.downloadCalls === 1)
    const syncBefore = (built.db.raw.prepare('SELECT sync_buf FROM wechat_links WHERE user_id = ?').get(userId) as { sync_buf: string | null }).sync_buf
    const started = Date.now()
    await built.wechat.stop()
    expect(Date.now() - started).toBeLessThan(7_000)
    expect(userMessages(built, userId)).toHaveLength(0)
    const seen = built.db.raw.prepare('SELECT COUNT(*) AS n FROM wechat_seen WHERE message_id = ?').get('6') as { n: number }
    expect(seen.n).toBe(0)
    const link = built.db.raw.prepare('SELECT sync_buf FROM wechat_links WHERE user_id = ?').get(userId) as { sync_buf: string | null }
    expect(link.sync_buf).toBe(syncBefore)
    const again = Date.now()
    await built.wechat.stop()
    expect(Date.now() - again).toBeLessThan(1_000)
    fake.releaseDownloads()
  }, 30_000)

  it('redelivers only the cut message and keeps the earlier one deduplicated', async () => {
    const { built, fake, userId } = await harness()
    fake.holdDownloads()
    fake.media.set('second', Buffer.from('second jpeg'))
    fake.updates.push(textMessage(7, '先到的'), {
      message_id: 8,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-8',
      item_list: [{ type: 2, image_item: { media: { full_url: `${fake.url}/download?encrypted_query_param=second` } } }],
    })
    await until(() => fake.downloadCalls === 1)
    await built.wechat.stop()
    expect(userMessages(built, userId).map((row) => row.text)).toEqual(['先到的'])
    fake.releaseDownloads()
    fake.updates.push(textMessage(7, '先到的'), {
      message_id: 8,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-8',
      item_list: [{ type: 2, image_item: { media: { full_url: `${fake.url}/download?encrypted_query_param=second` } } }],
    })
    await built.wechat.start()
    await until(() => userMessages(built, userId).length === 2)
    expect(userMessages(built, userId).map((row) => row.text)).toEqual(['先到的', '[图片]'])
    const seen = built.db.raw.prepare('SELECT message_id FROM wechat_seen WHERE message_id IN (?, ?) ORDER BY message_id').all('7', '8') as { message_id: string }[]
    expect(seen.map((row) => row.message_id)).toEqual(['7', '8'])
  }, 30_000)

  it('keeps a rebind that races with disconnect', async () => {
    const { built, fake, cookie, userId } = await harness()
    fake.holdDownloads()
    fake.media.set('race', Buffer.from('race jpeg'))
    fake.updates.push({
      message_id: 9,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-9',
      item_list: [{ type: 2, image_item: { media: { full_url: `${fake.url}/download?encrypted_query_param=race` } } }],
    })
    await until(() => fake.downloadCalls === 1)
    const before = (built.db.raw.prepare('SELECT updated_at FROM wechat_links WHERE user_id = ?').get(userId) as { updated_at: number }).updated_at
    const inject = (method: string, url: string, payload?: Record<string, unknown>) => built.app.inject({ method: method as 'GET', url, headers: { cookie }, ...(payload ? { payload } : {}) })
    const disconnecting = inject('DELETE', '/api/wechat')
    await until(() => fake.stops >= 1)
    const started = await inject('POST', '/api/wechat/link')
    expect(started.statusCode).toBe(201)
    fake.confirm()
    await until(() => ((built.db.raw.prepare('SELECT updated_at FROM wechat_links WHERE user_id = ?').get(userId) as { updated_at: number } | undefined)?.updated_at ?? 0) > before)
    fake.releaseDownloads()
    await disconnecting
    await until(async () => (await inject('GET', '/api/wechat')).json().link?.status === 'active')
    const link = built.db.raw.prepare('SELECT status FROM wechat_links WHERE user_id = ?').get(userId) as { status: string }
    expect(link.status).toBe('active')
  }, 30_000)

  it('decrypts an image into uploads and attaches it', async () => {
    const { built, fake, userId } = await harness()
    const key = randomBytes(16)
    const plain = Buffer.from('fake jpeg bytes')
    const cipher = createCipheriv('aes-128-ecb', key, null)
    const encrypted = Buffer.concat([cipher.update(plain), cipher.final()])
    fake.media.set('img-1', encrypted)
    fake.updates.push({
      message_id: 2,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-2',
      item_list: [{ type: 2, image_item: { media: { full_url: `${fake.url}/download?encrypted_query_param=img-1`, aes_key: key.toString('base64') }, aeskey: key.toString('hex') } }],
    })
    await until(() => userMessages(built, userId).length > 0)
    const row = userMessages(built, userId)[0]!
    expect(row.text).toBe('[图片]')
    const name = (JSON.parse(row.attachments) as string[])[0]!
    expect(name).toMatch(/uploads\/wechat-.*\.jpg/)
    const main = built.db.mainTask(userId)!
    const bytes = await readFile(path.join(built.config.storageRoot, 'users', userId, 'tasks', main.id, name))
    expect(bytes.toString()).toBe('fake jpeg bytes')
  }, 30_000)

  it('polishes the transcript WeChat already attached to a voice message', async () => {
    const server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { stream?: boolean }
        if (body.stream !== true) {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: '明天下午三点开会。' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }))
          return
        }
        response.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const char of '明天下午三点开会。') response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: char }, finish_reason: null }] })}\n\n`)
        response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`)
        response.end('data: [DONE]\n\n')
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closers.push(() => new Promise((resolve) => server.close(() => resolve())))
    const port = (server.address() as { port: number }).port
    const { built, fake, userId } = await harness({ deepseekApiKey: 'sk-test', modelBaseUrl: `http://127.0.0.1:${port}/v1` })
    fake.updates.push({
      message_id: 20,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-20',
      item_list: [{ type: 3, voice_item: { media: { full_url: `${fake.url}/download?encrypted_query_param=none` }, text: '嗯，那个，明天下午三点开会' } }],
    })
    await until(() => userMessages(built, userId).length > 0)
    expect(userMessages(built, userId)[0]?.text).toBe('明天下午三点开会。')
  }, 30_000)

  it('rejects a stranger without touching the main chat', async () => {
    const { built, fake, userId } = await harness()
    fake.updates.push(textMessage(3, '你好', 'stranger-1@im.wechat'))
    await until(() => fake.sent.some((row) => row.text.includes('别人的微信')))
    expect(userMessages(built, userId)).toHaveLength(0)
    expect(fake.sent[0]?.to).toBe('stranger-1@im.wechat')
  }, 30_000)

  it('rejects a group message', async () => {
    const { fake } = await harness()
    fake.updates.push({ ...textMessage(4, '大家好'), group_id: 'group-1' })
    await until(() => fake.sent.some((row) => row.text.includes('单聊')))
  }, 30_000)

  it('stops polling after disconnect', async () => {
    const { built, cookie, fake, userId } = await harness()
    await built.app.inject({ method: 'DELETE', url: '/api/wechat', headers: { cookie } })
    await new Promise((resolve) => setTimeout(resolve, 400))
    const calls = fake.updateCalls
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(fake.updateCalls).toBe(calls)
    fake.updates.push(textMessage(9, '解绑后'))
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(userMessages(built, userId)).toHaveLength(0)
  }, 30_000)

  it('refuses a loopback media URL when the loopback switch is off', async () => {
    const { built, fake, userId } = await harness({ wechatMediaLoopback: false })
    const key = randomBytes(16)
    fake.media.set('img-loop', Buffer.from('bytes'))
    fake.updates.push({
      message_id: 40,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-40',
      item_list: [{ type: 2, image_item: { media: { full_url: `${fake.url}/download?encrypted_query_param=img-loop`, aes_key: key.toString('base64') } } }],
    })
    await until(() => userMessages(built, userId).some((row) => row.text === '[附件没取下来]'))
    const link = built.db.raw.prepare('SELECT error_message FROM wechat_links WHERE user_id = ?').get(userId) as { error_message: string }
    expect(link.error_message).toContain('回环')
  }, 30_000)

  it('shows the media error for a voice clip that cannot be downloaded', async () => {
    const { built, fake, userId } = await harness()
    fake.updates.push({
      message_id: 41,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-41',
      item_list: [{ type: 3, voice_item: { media: { full_url: 'http://192.168.1.5/missing' } } }],
    })
    await until(() => userMessages(built, userId).some((row) => row.text === '[语音没取下来]'))
    const link = built.db.raw.prepare('SELECT error_message FROM wechat_links WHERE user_id = ?').get(userId) as { error_message: string }
    expect(link.error_message).toContain('不是微信的')
  }, 30_000)

  it('refuses a media URL outside the WeChat CDN', async () => {
    const { built, fake, userId } = await harness()
    fake.updates.push({
      message_id: 30,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-30',
      item_list: [{ type: 2, image_item: { media: { full_url: 'http://192.168.1.5/download?encrypted_query_param=x' } } }],
    })
    await until(() => userMessages(built, userId).some((row) => row.text === '[附件没取下来]'))
    const link = built.db.raw.prepare('SELECT error_message FROM wechat_links WHERE user_id = ?').get(userId) as { error_message: string }
    expect(link.error_message).toContain('不是微信的')
  }, 30_000)

  it('refuses a metadata address too', async () => {
    const { built, fake, userId } = await harness()
    fake.updates.push({
      message_id: 31,
      message_type: 1,
      from_user_id: FAKE_OWNER,
      context_token: 'ctx-31',
      item_list: [{ type: 4, file_item: { file_name: 'meta.bin', media: { full_url: 'http://169.254.169.254/latest/meta-data' } } }],
    })
    await until(() => userMessages(built, userId).length > 0)
    expect(userMessages(built, userId)[0]?.text).toBe('[文件没取下来]')
    const link = built.db.raw.prepare('SELECT error_message FROM wechat_links WHERE user_id = ?').get(userId) as { error_message: string }
    expect(link.error_message).toContain('不是微信的')
  }, 30_000)

  it('marks the link expired on -14 and stops polling', async () => {
    const { built, cookie, fake } = await harness()
    fake.updatesErrcode = -14
    await until(async () => {
      const view = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
      return (view.json() as { link: { status: string } | null }).link?.status === 'expired'
    })
    const marker = fake.qrCount
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(fake.qrCount).toBe(marker)
  }, 30_000)
})
