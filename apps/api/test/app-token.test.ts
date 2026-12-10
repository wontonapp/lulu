import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createLocalJWKSet, jwtVerify } from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.setConfig({ testTimeout: 20_000 })

import { buildApp, type BuiltApp } from '../src/app.js'
import { loadConfig, type ApiConfig } from '../src/config.js'

const closers: (() => Promise<void>)[] = []

const APPS: ApiConfig['officialApps'] = [
  { id: 'gen-studio', name: '创作工坊', icon: 'sparkles', url: 'https://gen.example.com', audiences: ['gen-studio'] },
  { id: 'media-shelf', name: '媒体架', icon: 'film', url: null, audiences: ['media-shelf'] },
]

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function harness(apps: ApiConfig['officialApps'] | null = APPS): Promise<{ built: BuiltApp; cookie: string; userId: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-app-token-'))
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
      defaultQuota: { maxConcurrentTasks: 2, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
      modelApiKey: 'test',
      appTokenIssuer: 'lulu',
      ...(apps === null ? {} : { officialApps: apps }),
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-zing-source': 'lan' },
    payload: { username: 'admin', password: 'admin-password-1' },
  })
  const cookie = cookieOf(login.headers['set-cookie'])
  const userId = built.db.userByUsername('admin')!.id
  return { built, cookie, userId }
}

async function tokenFor(built: BuiltApp, cookie: string, audience = 'gen-studio', theme = 'dark'): Promise<string> {
  const answer = await built.app.inject({
    method: 'POST',
    url: '/api/auth/app-token',
    headers: { cookie, 'x-zing-source': 'lan' },
    payload: { audience, theme, locale: 'zh-CN' },
  })
  expect(answer.statusCode, answer.body).toBe(200)
  return (answer.json() as { token: string }).token
}

async function verifier(built: BuiltApp) {
  const answer = await built.app.inject({ method: 'GET', url: '/.well-known/jwks.json' })
  expect(answer.statusCode, answer.body).toBe(200)
  expect(answer.headers['access-control-allow-origin']).toBe('*')
  const keys = (answer.json() as { keys: Array<Record<string, unknown>> }).keys
  return { verify: createLocalJWKSet({ keys }), keys }
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('official app tokens', () => {
  it('signs a minimal token the app verifies against the public key set', async () => {
    const { built, cookie, userId } = await harness()
    const token = await tokenFor(built, cookie)
    const { verify, keys } = await verifier(built)

    // Public keys carry no private material.
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatchObject({ kty: 'OKP', alg: 'EdDSA', crv: 'Ed25519', use: 'sig' })
    expect(keys[0]).not.toHaveProperty('d')

    const { payload, protectedHeader } = await jwtVerify(token, verify, { issuer: 'lulu', audience: 'gen-studio' })
    expect(protectedHeader.alg).toBe('EdDSA')
    expect(payload).toMatchObject({ sub: userId, name: '管理员', locale: 'zh-CN', theme: 'dark' })
    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'jti', 'locale', 'name', 'sub', 'theme'])
    expect(payload).not.toHaveProperty('email')
    expect(payload).not.toHaveProperty('role')
    expect(payload.exp! - payload.iat!).toBe(600)
  })

  it('carries the pet portrait path', async () => {
    const { built, cookie, userId } = await harness()
    built.db.raw
      .prepare("INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, clips, created_at) VALUES ('ZING-C-000001', 'character', ?, ?, 1, 10, 1, 'h', '{}', ?, 1)")
      .run(userId, userId, JSON.stringify([{ portrait: { smallUrl: '/media/items/x.webp' } }]))
    built.db.ensureAgent(userId)
    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, created_at) VALUES ('pet-1', ?, 'ZING-C-000001', '灰猫', 'mint', 1)").run(userId)
    built.db.raw.prepare("UPDATE agents SET active_pet_id = 'pet-1' WHERE user_id = ?").run(userId)

    const token = await tokenFor(built, cookie)
    const { verify } = await verifier(built)
    const { payload } = await jwtVerify(token, verify, { audience: 'gen-studio' })
    expect(payload.picture).toBe('/media/items/x.webp')
  })

  it('rejects a token at another app', async () => {
    const { built, cookie } = await harness()
    const token = await tokenFor(built, cookie)
    const { verify } = await verifier(built)
    await expect(jwtVerify(token, verify, { audience: 'media-shelf' })).rejects.toThrow(/aud/)
  })

  it('rejects an expired token', async () => {
    const { built, userId } = await harness()
    const { verify } = await verifier(built)
    const { token } = await built.auth.auth.api.signJWT({
      body: { payload: { sub: userId, aud: 'gen-studio', exp: Math.floor(Date.now() / 1000) - 5 } },
    })
    await expect(jwtVerify(token, verify, { audience: 'gen-studio' })).rejects.toThrow(/exp/)
  })

  it('rejects a token signed by someone else', async () => {
    const { built, cookie } = await harness()
    const token = await tokenFor(built, cookie)
    const { verify } = await verifier(built)
    const [header, body, signature] = token.split('.')
    const flipped = `${signature![0] === 'A' ? 'B' : 'A'}${signature!.slice(1)}`
    await expect(jwtVerify(`${header}.${body}.${flipped}`, verify)).rejects.toThrow()
  })

  it('needs a browser session, not an ops key', async () => {
    const { built } = await harness()
    const anonymous = await built.app.inject({
      method: 'POST',
      url: '/api/auth/app-token',
      headers: { 'x-zing-source': 'lan' },
      payload: { audience: 'gen-studio', theme: 'light' },
    })
    expect(anonymous.statusCode, anonymous.body).toBe(401)
    expect(anonymous.json()).toMatchObject({ error: { code: 'app_token_login_required' } })

    const ops = await built.app.inject({
      method: 'POST',
      url: '/api/auth/app-token',
      headers: { 'x-zing-source': 'lan', 'x-api-key': 'test-ops-key' },
      payload: { audience: 'gen-studio', theme: 'light' },
    })
    expect(ops.statusCode, ops.body).toBe(401)
  })

  it('refuses an unregistered audience and a bad theme', async () => {
    const { built, cookie } = await harness()
    const unknown = await built.app.inject({
      method: 'POST',
      url: '/api/auth/app-token',
      headers: { cookie, 'x-zing-source': 'lan' },
      payload: { audience: 'unregistered', theme: 'light' },
    })
    expect(unknown.statusCode, unknown.body).toBe(400)
    expect(unknown.json()).toMatchObject({ error: { code: 'unknown_audience' } })

    const theme = await built.app.inject({
      method: 'POST',
      url: '/api/auth/app-token',
      headers: { cookie, 'x-zing-source': 'lan' },
      payload: { audience: 'gen-studio', theme: 'sepia' },
    })
    expect(theme.statusCode, theme.body).toBe(400)
    expect(theme.json()).toMatchObject({ error: { code: 'invalid_input' } })
  })

  it('lists the register and keeps an app without a URL visible', async () => {
    const { built, cookie } = await harness()
    const answer = await built.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie, 'x-zing-source': 'lan' } })
    expect(answer.statusCode, answer.body).toBe(200)
    expect(answer.json()).toEqual({
      apps: [
        { id: 'gen-studio', name: '创作工坊', icon: 'sparkles', url: 'https://gen.example.com' },
        { id: 'media-shelf', name: '媒体架', icon: 'film', url: null },
      ],
    })
  })
})

describe('official app config', () => {
  it('starts with an empty register even when old app URLs are set', () => {
    const config = loadConfig({ NODE_ENV: 'test', DATA_DIR: '/tmp/r59-config', APP_GEN_STUDIO_URL: 'https://gen.example.com/' })
    expect(config.officialApps).toEqual([])
  })

  it('says an app is not registered instead of pretending it is installed', async () => {
    const { built, cookie } = await harness(null)
    const list = await built.app.inject({ method: 'GET', url: '/api/apps', headers: { cookie, 'x-zing-source': 'lan' } })
    expect(list.json()).toEqual({ apps: [] })
    const token = await built.app.inject({
      method: 'POST',
      url: '/api/auth/app-token',
      headers: { cookie, 'x-zing-source': 'lan' },
      payload: { audience: 'gen-studio', theme: 'dark' },
    })
    expect(token.statusCode, token.body).toBe(400)
    expect(token.json()).toMatchObject({ error: { code: 'unknown_audience' } })
  })
})
