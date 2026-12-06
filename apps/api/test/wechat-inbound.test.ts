import { createCipheriv, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { FakeIlink, FAKE_OWNER } from './fixtures/fake-ilink.js'

const closers: (() => Promise<void>)[] = []

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  throw new Error('timed out')
}

interface Harness {
  built: BuiltApp
  cookie: string
  fake: FakeIlink
  userId: string
}

async function harness(): Promise<Harness> {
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
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const userId = (me.json() as { user: { id: string } }).user.id
  const started = await built.app.inject({ method: 'POST', url: '/api/wechat/link', headers: { cookie } })
  expect(started.statusCode).toBe(201)
  fake.confirm()
  await until(async () => (await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })).json().link?.status === 'active')
  return { built, cookie, fake, userId }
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
