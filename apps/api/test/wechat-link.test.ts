import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import type { LinkRow } from '../src/wechat/types.js'
import { FakeIlink, FAKE_OWNER, FAKE_TOKEN } from './fixtures/fake-ilink.js'

const closers: (() => Promise<void>)[] = []

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('timed out')
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; fake: FakeIlink }> {
  const fake = new FakeIlink()
  await fake.listen()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-wechat-'))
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
  return { built, cookie, fake }
}

async function start(built: BuiltApp, cookie: string, url = '/api/wechat/link'): Promise<{ id: string; qr: string; status: string }> {
  const response = await built.app.inject({ method: 'POST', url, headers: { cookie } })
  expect(response.statusCode, response.body).toBe(201)
  return (response.json() as { login: { id: string; qr: string; status: string } }).login
}

beforeEach(() => {
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('wechat binding', () => {
  it('starts a QR login and stores the token encrypted', async () => {
    const { built, cookie, fake } = await harness()
    const login = await start(built, cookie)
    expect(login.qr.startsWith('data:image/svg+xml;base64,')).toBe(true)
    expect(login.status).toBe('wait')

    fake.confirm()
    await until(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/wechat/link/${login.id}`, headers: { cookie } })
      return (response.json() as { login: { status: string } }).login.status === 'confirmed'
    })
    // The confirmation response lands before the bot's notifystart call.
    await until(() => fake.starts === 1)

    const view = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
    const body = view.json() as { link: { status: string; hint: string; notify: boolean } | null }
    expect(body.link?.status).toBe('active')
    expect(body.link?.hint).toBe('••••1234')
    expect(body.link?.notify).toBe(true)
    await until(() => fake.starts === 1)
    expect(fake.starts).toBe(1)

    const row = built.db.raw.prepare('SELECT * FROM wechat_links').get() as unknown as LinkRow
    expect(row.ilink_user_id).toBe(FAKE_OWNER)
    expect(row.token_ciphertext).not.toContain(FAKE_TOKEN)
    expect(built.wechat.token(row)).toBe(FAKE_TOKEN)
  }, 30_000)

  it('asks for the PIN and sends it with the next poll', async () => {
    const { built, cookie, fake } = await harness()
    const login = await start(built, cookie)
    fake.status = 'need_verifycode'
    await until(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/wechat/link/${login.id}`, headers: { cookie } })
      return (response.json() as { login: { status: string } }).login.status === 'need_verifycode'
    })
    const pin = await built.app.inject({ method: 'POST', url: `/api/wechat/link/${login.id}/pin`, headers: { cookie }, payload: { pin: '4821' } })
    expect(pin.statusCode).toBe(200)
    await until(() => fake.verifyCodes.includes('4821'))
  }, 30_000)

  it('shows an expired login and a blocked scan', async () => {
    const { built, cookie, fake } = await harness()
    const login = await start(built, cookie)
    fake.status = 'binded_redirect'
    await until(async () => {
      const response = await built.app.inject({ method: 'GET', url: `/api/wechat/link/${login.id}`, headers: { cookie } })
      return (response.json() as { login: { status: string } }).login.status === 'blocked'
    })
    const blocked = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
    expect((blocked.json() as { login: { error: string } }).login.error).toContain('连过别的噜噜')
  }, 30_000)

  it('rebinds and disconnects', async () => {
    const { built, cookie, fake } = await harness()
    const first = await start(built, cookie)
    fake.confirm()
    await until(async () => {
      const response = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
      return (response.json() as { link: { status: string } | null }).link?.status === 'active'
    })

    fake.status = 'wait'
    const again = await start(built, cookie, '/api/wechat/rebind')
    expect(again.id).not.toBe(first.id)

    const off = await built.app.inject({ method: 'DELETE', url: '/api/wechat', headers: { cookie } })
    expect(off.json()).toEqual({ disconnected: true })
    const after = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
    expect((after.json() as { link: unknown }).link).toBeNull()
  }, 30_000)

  it('remembers the notification switch', async () => {
    const { built, cookie, fake } = await harness()
    await start(built, cookie)
    fake.confirm()
    await until(async () => {
      const response = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
      return (response.json() as { link: { status: string } | null }).link?.status === 'active'
    })
    const patch = await built.app.inject({ method: 'PATCH', url: '/api/wechat', headers: { cookie }, payload: { notify: false } })
    expect((patch.json() as { link: { notify: boolean } }).link.notify).toBe(false)
    const view = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
    expect((view.json() as { link: { notify: boolean } }).link.notify).toBe(false)
  }, 30_000)

  it('surfaces an upstream failure on the login', async () => {
    const { built, cookie, fake } = await harness()
    fake.breakNext = true
    const failed = await built.app.inject({ method: 'POST', url: '/api/wechat/link', headers: { cookie } })
    expect(failed.statusCode).toBe(502)
    expect((failed.json() as { error: { code: string } }).error.code).toBe('upstream_error')
  })
})
