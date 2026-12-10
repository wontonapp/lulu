import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import type { ApiConfig } from '../src/config.js'
import { hashPassword } from '../src/auth.js'
import { backfillActivePets } from '../src/mint/pets.js'

import { PNG } from './mint-helpers.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { signal: AbortSignal; assistantToken(text: string): Promise<void>; setFinished(summary: string): void } }) => {
    if (hooks.signal.aborted) throw new Error('aborted')
    hooks.setFinished('done')
    await hooks.assistantToken('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

interface Harness {
  built: BuiltApp
  config: Partial<ApiConfig>
  dir: string
  reopen: () => Promise<BuiltApp>
}

const closers: (() => Promise<void>)[] = []
const apps: BuiltApp[] = []

async function harness(extra: Partial<ApiConfig> = {}): Promise<Harness> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-api-accounts-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const config = {
    dataDir: path.join(dir, 'data'),
    storageRoot: path.join(dir, 'storage'),
    artifactsDir: path.join(dir, 'artifacts'),
    dbPath: path.join(dir, 'test.db'),
    sessionSecret: 'test-session-secret',
    previewSecret: 'test-preview-secret',
    apiKey: 'test-ops-key',
    adminPasswordFile: passwordFile,
    defaultQuota: { maxConcurrentTasks: 10, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
    modelApiKey: 'test',
    appPublicOrigin: 'https://zing.atelier.test:8888',
    previewPublicOrigin: 'https://page.atelier.test:8889',
    publicEgressOverride: '8.8.8.8',
    testDefaults: true,
    officeLoopback: true,
    ...extra,
  }
  const open = async (): Promise<BuiltApp> => {
    const built = await buildApp({ config, logger: false })
    await built.app.ready()
    // Plain inject has no nginx header; local calls are LAN by default.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inject: any = built.app.inject.bind(built.app)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    built.app.inject = ((opts: any = {}) => inject({ ...opts, headers: { 'x-zing-source': 'lan', ...(built.config.edgeSecret ? { 'x-zing-edge': built.config.edgeSecret } : {}), ...(opts.headers ?? {}) } })) as unknown as typeof built.app.inject
    apps.push(built)
    return built
  }
  const built = await open()
  closers.push(async () => {
    for (const app of apps.splice(0)) await app.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const reopen = async (): Promise<BuiltApp> => {
    await built.app.close()
    apps.length = 0
    return open()
  }
  return { built, config, dir, reopen }
}

function cookiesOf(header: string | string[] | undefined): string {
  const list = Array.isArray(header) ? header : [header ?? '']
  const pairs = new Map<string, string>()
  for (const line of list) {
    // Skip the deletion headers; a later Set-Cookie for the same name wins.
    if (/;\s*max-age=0(?:;|$)/i.test(line)) continue
    const pair = line.split(';')[0] ?? ''
    const name = pair.split('=')[0]
    if (name) pairs.set(name, pair)
  }
  return [...pairs.values()].join('; ')
}
// A minimal browser jar: keys are name|path, Max-Age=0 deletes, and only
// cookies whose path prefixes the request are sent (longest path first).
type Jar = Map<string, string>

function applyCookies(jar: Jar, header: string | string[] | undefined): void {
  for (const line of [header ?? []].flat()) {
    const [pair, ...attrs] = line.split(';')
    const [name, ...rest] = (pair ?? '').split('=')
    if (!name) continue
    const pathAttr = attrs.find((attr) => /^\s*path=/i.test(attr))?.split('=')[1] || '/'
    // Cookies scoped to a real domain do not come back to 127.0.0.1.
    const domain = attrs.find((attr) => /^\s*domain=/i.test(attr))?.split('=')[1]?.toLowerCase()
    if (domain && domain !== '127.0.0.1') continue
    const maxAge = attrs.find((attr) => /^\s*max-age=/i.test(attr))
    const key = `${name}|${pathAttr}`
    if (maxAge && Number(maxAge.split('=')[1]) === 0) jar.delete(key)
    else jar.set(key, rest.join('='))
  }
}

function jarHeader(jar: Jar, urlPath: string): string {
  const matches = (cookiePath: string): boolean =>
    urlPath === cookiePath || urlPath.startsWith(cookiePath.endsWith('/') ? cookiePath : `${cookiePath}/`)
  return [...jar.entries()]
    .filter(([key]) => matches(key.split('|')[1] ?? '/'))
    .sort(([left], [right]) => (right.split('|')[1] ?? '').length - (left.split('|')[1] ?? '').length)
    .map(([key, value]) => `${key.split('|')[0]}=${value}`)
    .join('; ')
}

let visitors = 0

async function guest(built: BuiltApp): Promise<string> {
  visitors += 1
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: `visitor${visitors}`, password: 'password-123' } })
  expect(response.statusCode, response.body).toBe(201)
  return cookiesOf(response.headers['set-cookie'])
}

async function login(built: BuiltApp, guest: { cookie: string; marker: string } | null, username: string, password: string) {
  const base = guest ? guest.cookie.split('; ').filter((pair) => !pair.startsWith('zing-guest=')).join('; ') : ''
  const cookie = guest ? `${base}; zing-guest=${guest.marker}` : undefined
  return built.app.inject({ method: 'POST', url: '/api/auth/login', headers: cookie ? { cookie } : {}, payload: { username, password } })
}

async function register(built: BuiltApp, cookie: string, body: Record<string, unknown>): Promise<{ status: number; cookie: string; body: unknown }> {
  const response = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: cookie ? { cookie } : {},
    payload: { password: 'password-123', ...body },
  })
  return { status: response.statusCode, cookie: cookiesOf(response.headers['set-cookie']) || cookie, body: response.body === '' ? null : JSON.parse(response.body) }
}

async function ticketFor(built: BuiltApp, cookie: string): Promise<string> {
  const task = await createTask(built, cookie)
  const res = await built.app.inject({ method: 'POST', url: '/api/direct/ticket', headers: { cookie }, payload: { taskId: task } })
  expect(res.statusCode).toBe(200)
  return res.json().ticket as string
}

async function createTask(built: BuiltApp, cookie: string, prompt = 'do the thing'): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt } })
  expect(response.statusCode).toBe(201)
  return response.json().task.id
}

async function waitDone(built: BuiltApp, taskId: string): Promise<void> {
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const status = built.db.task(taskId)?.status
    if (status === 'done' || status === 'failed') return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('task did not settle')
}

async function ids(built: BuiltApp, cookie: string): Promise<string[]> {
  const response = await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie } })
  return (response.json().tasks ?? []).map((task: { id: string }) => task.id)
}

async function me(built: BuiltApp, cookie: string): Promise<{ id: string; username: string } | null> {
  const response = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  return response.statusCode === 200 ? response.json().user : null
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

beforeEach(() => {
  vi.restoreAllMocks()
})

describe('accounts', () => {

  it('backfills the only pet for accounts that never set one', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'atelier-backfill-pet-'))
    const defaults = path.join(root, 'characters')
    await mkdir(path.join(defaults, 'cat'), { recursive: true })
    await writeFile(path.join(defaults, 'cat', 'portrait.png'), PNG)
    await writeFile(path.join(defaults, 'cat', 'manifest.json'), JSON.stringify({ id: 'cat', name: '灰猫', animal: 'cat', portrait: 'portrait.png', clips: {}, source: 'test' }))
    await writeFile(path.join(defaults, 'index.json'), JSON.stringify({ characters: [{ id: 'cat', name: '灰猫', order: 0 }] }))
    const { built } = await harness({ defaultsDir: defaults })
    const registered = await register(built, '', { username: 'Dora' })
    const userId = (await me(built, registered.cookie))!.id
    const petId = ((await built.app.inject({ method: 'POST', url: '/api/mint/starter/cat', headers: { cookie: registered.cookie } })).json().pet as { id: string }).id
    const active = (): string | null => (built.db.raw.prepare('SELECT active_pet_id FROM agents WHERE user_id = ?').get(userId) as { active_pet_id: string | null }).active_pet_id

    built.db.raw.prepare('UPDATE agents SET active_pet_id = NULL WHERE user_id = ?').run(userId)
    expect(backfillActivePets(built.db)).toBe(1)
    expect(active()).toBe(petId)
    expect(backfillActivePets(built.db)).toBe(0)

    built.db.raw.prepare("INSERT INTO pets (id, owner_id, character_id, name, via, status, created_at) VALUES ('pet-2', ?, 'cat', '二猫', 'gift', 'active', 1)").run(userId)
    built.db.raw.prepare('UPDATE agents SET active_pet_id = NULL WHERE user_id = ?').run(userId)
    expect(backfillActivePets(built.db)).toBe(0)
    expect(active()).toBeNull()
  })

  it('serves the contact book with the caller on it', async () => {
    const { built } = await harness()
    const registered = await register(built, '', { username: 'book' })
    expect(registered.status).toBe(201)
    const response = await built.app.inject({ method: 'GET', url: '/api/contacts', headers: { cookie: registered.cookie } })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().me.username).toBe('book')
  })

  it('answers optional me without a session instead of 401', async () => {
    const { built } = await harness()
    const response = await built.app.inject({ method: 'GET', url: '/api/auth/me?optional=1' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ user: null })
  })

  it('answers forgot with a hint and mints no token', async () => {
    const { built } = await harness()
    expect((await register(built, '', { username: 'bea' })).status).toBe(201)
    for (const username of ['bea', 'nobody']) {
      const forgot = await built.app.inject({ method: 'POST', url: '/api/auth/forgot', payload: { username } })
      expect(forgot.statusCode).toBe(200)
      expect(forgot.json().resetUrl).toBeUndefined()
      expect(forgot.json().hint).toContain('管理员')
    }
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM reset_tokens').get() as { n: number }).n).toBe(0)
  })

  it('lets an admin mint a one-time link that revokes every session', async () => {
    const { built, config } = await harness()
    expect((await register(built, '', { username: 'bea' })).status).toBe(201)
    const bea = built.db.userByUsername('bea')!
    const first = cookiesOf((await login(built, null, 'bea', 'password-123')).headers['set-cookie'])
    const second = cookiesOf((await login(built, null, 'bea', 'password-123')).headers['set-cookie'])
    const ops = { 'x-api-key': config.apiKey }

    expect((await built.app.inject({ method: 'POST', url: `/api/admin/users/${bea.id}/reset-link` })).statusCode).toBe(401)
    const made = await built.app.inject({ method: 'POST', url: `/api/admin/users/${bea.id}/reset-link`, headers: ops })
    expect(made.statusCode).toBe(200)
    const token = (made.json().resetUrl as string).split('/').pop()!
    expect((await built.app.inject({ method: 'GET', url: `/api/auth/forgot/${token}` })).json().username).toBe('bea')
    expect((await built.app.inject({ method: 'POST', url: `/api/auth/forgot/${token}`, payload: { password: 'new-password-123' } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'POST', url: `/api/auth/forgot/${token}`, payload: { password: 'another-password' } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: first } })).statusCode).toBe(401)
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: second } })).statusCode).toBe(401)
    expect((await login(built, null, 'bea', 'new-password-123')).statusCode).toBe(200)
  })

  it('keeps the changing session and ends the others', async () => {
    const { built } = await harness()
    expect((await register(built, '', { username: 'bea' })).status).toBe(201)
    const here = cookiesOf((await login(built, null, 'bea', 'password-123')).headers['set-cookie'])
    const elsewhere = cookiesOf((await login(built, null, 'bea', 'password-123')).headers['set-cookie'])
    const changed = await built.app.inject({ method: 'PATCH', url: '/api/auth/me', headers: { cookie: here }, payload: { currentPassword: 'password-123', password: 'new-password-123' } })
    expect(changed.statusCode, changed.body).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: here } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: elsewhere } })).statusCode).toBe(401)
    expect((await login(built, null, 'bea', 'password-123')).statusCode).toBe(401)
    expect((await login(built, null, 'bea', 'new-password-123')).statusCode).toBe(200)
  })

  it('ends every session when an admin sets the password', async () => {
    const { built, config } = await harness()
    expect((await register(built, '', { username: 'bea' })).status).toBe(201)
    const bea = built.db.userByUsername('bea')!
    const cookie = cookiesOf((await login(built, null, 'bea', 'password-123')).headers['set-cookie'])
    const res = await built.app.inject({ method: 'POST', url: `/api/admin/users/${bea.id}/password`, headers: { 'x-api-key': config.apiKey }, payload: { password: 'new-password-123' } })
    expect(res.statusCode, res.body).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).statusCode).toBe(401)
    expect((await login(built, null, 'bea', 'new-password-123')).statusCode).toBe(200)
  })

  it('keeps live reset links when the server starts and drops expired ones', async () => {
    const { built, reopen } = await harness()
    expect((await register(built, '', { username: 'bea' })).status).toBe(201)
    const bea = built.db.userByUsername('bea')!
    built.db.createResetToken('live-token', bea.id, Date.now() + 60_000)
    built.db.createResetToken('stale-token', bea.id, Date.now() - 1)
    const again = await reopen()
    expect((await again.app.inject({ method: 'GET', url: '/api/auth/forgot/stale-token' })).statusCode).toBe(404)
    expect((await again.app.inject({ method: 'GET', url: '/api/auth/forgot/live-token' })).statusCode).toBe(200)
  })

  it('lets only admins change another user profile', async () => {
    const { built, config } = await harness()
    const member = (await register(built, '', { username: 'bea' })).cookie
    await register(built, '', { username: 'carl' })
    const carl = built.db.userByUsername('carl')!
    const guestCookie = await guest(built)
    for (const [who, headers] of [['member', { cookie: member }], ['guest', { cookie: guestCookie }]] as const) {
      const res = await built.app.inject({ method: 'PATCH', url: `/api/admin/users/${carl.id}/profile`, headers, payload: { displayName: '卡尔' } })
      expect(res.statusCode, who).toBe(403)
    }
    const ok = await built.app.inject({ method: 'PATCH', url: `/api/admin/users/${carl.id}/profile`, headers: { 'x-api-key': config.apiKey }, payload: { displayName: '卡尔' } })
    expect(ok.statusCode, ok.body).toBe(200)
    expect(built.db.user(carl.id)?.display_name).toBe('卡尔')
  })

  it('lets an admin rename a user and rejects a taken username', async () => {
    const { built, config } = await harness()
    await register(built, '', { username: 'bea' })
    await register(built, '', { username: 'carl' })
    const bea = built.db.userByUsername('bea')!
    const ops = { 'x-api-key': config.apiKey }
    expect((await built.app.inject({ method: 'POST', url: '/api/admin/session' })).statusCode).toBe(401)
    expect((await built.app.inject({ method: 'POST', url: '/api/admin/session', headers: ops })).statusCode).toBe(200)
    { const res = await built.app.inject({ method: 'PATCH', url: `/api/admin/users/${bea.id}/profile`, headers: ops, payload: { username: 'bea-2', displayName: '小贝' } }); expect(res.statusCode, res.body).toBe(200) }
    expect(built.db.user(bea.id)?.username).toBe('bea-2')
    expect((await built.app.inject({ method: 'PATCH', url: `/api/admin/users/${bea.id}/profile`, headers: ops, payload: { username: 'carl' } })).statusCode).toBe(409)
  })

  it('does not return the password hash in session JSON', async () => {
    const { built } = await harness()
    const registered = await register(built, '', { username: 'hashy' })
    const session = await built.app.inject({ method: 'GET', url: '/api/auth/get-session', headers: { cookie: registered.cookie } })
    expect(session.statusCode).toBe(200)
    expect(session.body).not.toContain('passwordHash')
    const meBody = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: registered.cookie } })
    expect(meBody.body).not.toContain('passwordHash')
  })

  it('writes host-only session cookies, not a fixed domain', async () => {
    const { built } = await harness()
    const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'cookie', password: 'password-123' } })
    expect(response.statusCode).toBe(201)
    const cookies = [response.headers['set-cookie'] ?? []].flat().join('\n')
    expect(cookies).toMatch(/atelier\.session_token=/)
    expect(cookies).not.toMatch(/Domain=/i)
  })

  it('gives new accounts the default quota from config', async () => {
    const { built } = await harness()
    const registered = await register(built, '', { username: 'quota' })
    const row = built.db.user((await me(built, registered.cookie))!.id)!
    expect(JSON.parse(row.quota).maxConcurrentTasks).toBe(10)
  })

  it('purges guests whose sessions expired 30 days ago', async () => {
    const { built } = await harness()
    const browser = await guest(built)
    const guestUser = (await me(built, browser))!
    const taskId = await createTask(built, browser)
    await waitDone(built, taskId)
    const project = built.db.createProject({ id: 'proj-1', ownerId: guestUser.id, name: 'P', description: '', requirements: '', icon: 'folder', color: 'seal' })
    expect(project.id).toBe('proj-1')
    await mkdir(path.join(built.config.storageRoot, 'projects', project.id), { recursive: true })
    await mkdir(path.join(built.config.storageRoot, 'deliverables', taskId), { recursive: true })
    built.db.raw.prepare('UPDATE users SET is_anonymous = 1 WHERE id = ?').run(guestUser.id)
    built.db.raw.prepare('DELETE FROM ba_session WHERE user_id = ?').run(guestUser.id)

    expect(await built.app.atelier.accounts.purgeStaleGuests()).toBe(1)
    expect(built.db.user(guestUser.id)).toBeUndefined()
    expect(built.db.task(taskId)).toBeUndefined()
    await expect(stat(path.join(built.config.storageRoot, 'users', guestUser.id))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(path.join(built.config.storageRoot, 'projects', project.id))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(path.join(built.config.storageRoot, 'deliverables', taskId))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('registration', () => {
  it('normalizes case and rejects duplicates', async () => {
    const { built } = await harness()
    expect((await register(built, '', { username: 'Cara' })).status).toBe(201)
    expect((await register(built, '', { username: 'CARA' })).status).toBe(409)
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'cara', password: 'password-123' } })
    expect(login.statusCode).toBe(200)
  })

  it('validates username and password shapes', async () => {
    const { built } = await harness()
    expect((await register(built, '', { username: '张三' })).status).toBe(400)
    expect((await register(built, '', { username: 'ab' })).status).toBe(400)
    expect((await register(built, '', { username: 'ok-name', password: 'short' })).status).toBe(400)
    expect((await register(built, '', { username: 'a'.repeat(41) })).status).toBe(400)
  })

  it('reports whether any alert channel can reach the user', async () => {
    const { built } = await harness()
    const registered = await register(built, '', { username: 'alerts' })
    const id = (await me(built, registered.cookie))!.id
    const read = async (): Promise<boolean> => {
      const response = await built.app.inject({ method: 'GET', url: '/api/push', headers: { cookie: registered.cookie } })
      return (response.json() as { any: boolean }).any
    }
    expect(await read()).toBe(false)
    built.db.raw.prepare('UPDATE users SET notify_webhook = ? WHERE id = ?').run('{}', id)
    expect(await read()).toBe(false)
    built.db.raw.prepare('UPDATE users SET notify_webhook = ? WHERE id = ?').run(JSON.stringify({ other: 'https://example.com/hook' }), id)
    expect(await read()).toBe(true)
  })
})

describe('sessions', () => {
  it('survives a restart and ends on logout', async () => {
    const { built, reopen } = await harness()
    const registered = await register(built, '', { username: 'dora' })
    const next = await reopen()
    expect((await me(next, registered.cookie))?.username).toBe('dora')
    const out = await next.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: registered.cookie } })
    expect(out.headers['clear-site-data']).toBe('"cache"')
    expect(await me(next, registered.cookie)).toBeNull()
  })

  it('still accepts pre-existing scrypt passwords', async () => {
    const { built } = await harness()
    built.db.createUser({
      id: 'legacy-user',
      username: 'demo-legacy',
      displayName: '老账号',
      passwordHash: hashPassword('old-password-123'),
      role: 'member',
      quota: { maxConcurrentTasks: 10, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
    })
    const response = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'demo-legacy', password: 'old-password-123' },
    })
    expect(response.statusCode).toBe(200)
    expect((await me(built, cookiesOf(response.headers['set-cookie'])))?.id).toBe('legacy-user')
  })
})

describe('public relay vs LAN', () => {
  const publicHeader = { 'x-zing-source': 'relay', 'x-real-ip': '203.0.113.9' }
  const officeHeader = { 'x-zing-source': 'relay', 'x-real-ip': '8.8.8.8' }

  it('registers from every source', async () => {
    const { built } = await harness()
    const publicRegister = await built.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: publicHeader,
      payload: { username: 'ezra', password: 'password-123' },
    })
    expect(publicRegister.statusCode, publicRegister.body).toBe(201)
    const office = await built.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: officeHeader,
      payload: { username: 'gray', password: 'password-123' },
    })
    expect(office.statusCode).toBe(201)
  })

  it('closes the native Better Auth sign-up and sign-in endpoints', async () => {
    const { built } = await harness()
    const signup = await built.app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: publicHeader,
      payload: { email: 'x@example.test', name: 'x', username: 'evil01', password: 'password-123' },
    })
    expect(signup.statusCode).toBe(404)
    expect(signup.json().error.code).toBe('auth_native_endpoint')
    expect((await built.app.inject({ method: 'POST', url: '/api/auth/sign-in/username', headers: publicHeader, payload: { username: 'admin', password: 'x' } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'POST', url: '/api/auth/sign-in/email', headers: publicHeader, payload: { email: 'admin@atelier.local', password: 'x' } })).statusCode).toBe(404)
    // The read-only session endpoint stays for tooling and direct clients.
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/get-session', headers: publicHeader })).statusCode).toBe(200)
  // Custom registration accepts every source; nothing to deny here.
  })

  it('answers 401 without a session and sets no guest cookie', async () => {
    const { built } = await harness()
    const response = await built.app.inject({ method: 'GET', url: '/api/tasks', headers: publicHeader })
    expect(response.statusCode).toBe(401)
    expect([response.headers['set-cookie'] ?? []].flat().join('\n')).not.toContain('guest')
  })

  it('closes the removed guest and native anonymous routes', async () => {
    const { built } = await harness()
    for (const url of ['/api/auth/guest', '/api/auth/sign-in/anonymous']) {
      const response = await built.app.inject({ method: 'POST', url, headers: publicHeader, payload: {} })
      expect(response.statusCode).toBe(404)
      expect(response.json().error.code).toBe('auth_native_endpoint')
    }
  })

  it('locks one account and network pair after five consecutive failures', async () => {
    const { built } = await harness()
    await register(built, '', { username: 'finn' })
    for (let i = 0; i < 5; i += 1) {
      const attempt = await built.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: publicHeader,
        payload: { username: 'finn', password: 'wrong-password' },
      })
      expect(attempt.statusCode).toBe(i < 4 ? 401 : 429)
    }
    const locked = await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: publicHeader, payload: { username: 'finn', password: 'password-123' } })
    expect(locked.statusCode).toBe(429)
    expect(locked.json().error.code).toBe('rate_limited')
  })

  it('rate limits one network across accounts and ignores a spoofed X-Forwarded-For', async () => {
    const { built } = await harness()
    for (let i = 0; i < 10; i += 1) {
      const attempt = await built.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-zing-source': 'relay', 'x-real-ip': '203.0.113.50', 'x-forwarded-for': `198.51.100.${i}` },
        payload: { username: `nobody${i}`, password: 'wrong-password' },
      })
      expect(attempt.statusCode).toBe(401)
    }
    const blocked = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-zing-source': 'relay', 'x-real-ip': '203.0.113.50', 'x-forwarded-for': '192.0.2.200' },
      payload: { username: 'another', password: 'wrong-password' },
    })
    expect(blocked.statusCode).toBe(429)
    expect(blocked.json().error.code).toBe('rate_limited')
  })

  it('keeps the network counter after a successful login', async () => {
    const { built } = await harness()
    const ip = { 'x-zing-source': 'relay', 'x-real-ip': '203.0.113.70' }
    await register(built, '', { username: 'hunter' })
    for (let i = 0; i < 9; i += 1) {
      await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: ip, payload: { username: `nobody${i}`, password: 'wrong-password' } })
    }
    expect((await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: ip, payload: { username: 'hunter', password: 'password-123' } })).statusCode).toBe(200)
    for (let i = 0; i < 9; i += 1) {
      await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: ip, payload: { username: `other${i}`, password: 'wrong-password' } })
    }
    const blocked = await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: ip, payload: { username: 'hunter', password: 'password-123' } })
    expect(blocked.statusCode).toBe(429)
  })

  it('does not apply the tight network lock to the shared office egress IP', async () => {
    const { built } = await harness()
    // The harness overrides the egress IP with 8.8.8.8.
    const office = { 'x-zing-source': 'relay', 'x-real-ip': '8.8.8.8' }
    for (let i = 0; i < 110; i += 1) {
      await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: office, payload: { username: `person${i}`, password: 'wrong-password' } })
    }
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: office, payload: { username: 'admin', password: 'admin-password-1' } })
    expect(login.statusCode, login.body).toBe(200)
  })

  it('disables an account: old session, login and schedules stop; restore brings them back', async () => {
    const { built } = await harness()
    const admin = cookiesOf((await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })).headers['set-cookie'])
    const registered = await register(built, '', { username: 'gone' })
    expect(registered.status).toBe(201)
    const id = built.db.userByUsername('gone')!.id
    built.db.createSchedule({ id: 'sched-gone', userId: id, title: 'cron', prompt: 'x', attachments: [], cron: '0 9 * * *', timezone: 'Asia/Shanghai', nextRunAt: Date.now() + 60_000 })

    expect((await built.app.inject({ method: 'PATCH', url: `/api/admin/users/${id}`, headers: { cookie: admin }, payload: { disabled: true } })).statusCode).toBe(200)
    expect((await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie: registered.cookie } })).statusCode).toBe(401)
    expect(built.db.schedulesByUser(id)[0]?.status).toBe('paused')
    const list = await built.app.inject({ method: 'GET', url: '/api/admin/users', headers: { cookie: admin } })
    expect(list.json().users[0].username).toBe('gone')
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'gone', password: 'password-123' } })
    expect(login.statusCode).toBe(403)
    expect(login.json().error.code).toBe('account_disabled')
    expect(login.headers['set-cookie']).toBeUndefined()

    expect((await built.app.inject({ method: 'PATCH', url: `/api/admin/users/${id}`, headers: { cookie: admin }, payload: { disabled: false } })).statusCode).toBe(200)
    expect(built.db.schedulesByUser(id)[0]?.status).toBe('active')
    expect(built.db.schedulesByUser(id)[0]?.next_run_at).not.toBeNull()
  })

  it('does not let another network lock the admin out from home', async () => {
    const { built } = await harness()
    for (let i = 0; i < 5; i += 1) {
      const attempt = await built.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'x-zing-source': 'relay', 'x-real-ip': '203.0.113.77' },
        payload: { username: 'admin', password: 'wrong-password' },
      })
      expect(attempt.statusCode).toBe(i < 4 ? 401 : 429)
    }
    const home = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-zing-source': 'relay', 'x-real-ip': '198.51.100.7' },
      payload: { username: 'admin', password: 'admin-password-1' },
    })
    expect(home.statusCode, home.body).toBe(200)
    const attacker = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'x-zing-source': 'relay', 'x-real-ip': '203.0.113.77' },
      payload: { username: 'admin', password: 'admin-password-1' },
    })
    expect(attacker.statusCode).toBe(429)
  })
})

describe('cross-site requests', () => {
  async function signedIn() {
    const { built } = await harness()
    const cookie = await guest(built)
    return { built, cookie }
  }

  it('rejects state-changing calls from other sites', async () => {
    const { built, cookie } = await signedIn()
    const post = (headers: Record<string, string>) =>
      built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie, ...headers }, payload: { prompt: 'x' } })
    const cross = await post({ 'sec-fetch-site': 'cross-site' })
    expect(cross.statusCode).toBe(403)
    expect(cross.json().error.code).toBe('cross_site')
    expect((await post({ 'sec-fetch-site': 'same-site' })).statusCode).toBe(403)
    expect((await post({ 'sec-fetch-site': 'same-origin' })).statusCode).toBe(201)
  })

  it('falls back to the Origin allowlist when Sec-Fetch-Site is absent', async () => {
    const { built, cookie } = await signedIn()
    const post = (origin?: string) =>
      built.app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: { cookie, ...(origin === undefined ? {} : { origin }) },
        payload: { prompt: 'x' },
      })
    expect((await post('https://evil.example')).statusCode).toBe(403)
    expect((await post('https://page.atelier.test:8889')).statusCode).toBe(403)
    expect((await post('https://zing.atelier.test:8888')).statusCode).toBe(201)
    expect((await post('http://atelier.local:3020')).statusCode).toBe(201)
    // No browser headers at all: scripts and curl keep working.
    expect((await post()).statusCode).toBe(201)
  })

  it('still accepts the direct lane with a ticket', async () => {
    const { built, cookie } = await signedIn()
    const task = await createTask(built, cookie)
    const ticket = await built.app.inject({ method: 'POST', url: '/api/direct/ticket', headers: { cookie }, payload: { taskId: task } })
    expect(ticket.statusCode).toBe(200)
    const files = await built.app.inject({
      method: 'GET',
      url: `/api/tasks/${task}/files`,
      headers: { 'x-zing-lane': 'direct', 'x-zing-ticket': ticket.json().ticket, 'sec-fetch-site': 'cross-site' },
    })
    expect(files.statusCode, files.body).toBe(200)
  })
})

describe('preview origins are not trusted cross-origin', () => {
  it('serves no CORS headers to a preview origin', async () => {
    const { built, cookie } = await (async () => {
      const { built } = await harness()
      return { built, cookie: await guest(built) }
    })()
    const preview = await built.app.inject({ method: 'GET', url: '/api/tasks', headers: { cookie, origin: 'https://page.atelier.test:8889' } })
    expect(preview.statusCode).toBe(200)
    expect(preview.headers['access-control-allow-origin']).toBeUndefined()
    expect(preview.headers['access-control-allow-credentials']).toBeUndefined()

    const ticket = await ticketFor(built, cookie)
    const direct = await built.app.inject({
      method: 'GET',
      url: '/api/tasks',
      headers: { cookie, origin: 'https://zing.atelier.test:8888', 'x-zing-lane': 'direct', 'x-zing-ticket': ticket },
    })
    // nginx owns CORS on the lane; the API itself stays header-free.
    expect(direct.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('answers preflights with 204 but no CORS headers of its own', async () => {
    const { built } = await harness()
    for (const origin of ['https://page.atelier.test:8889', 'https://zing.atelier.test:8888']) {
      const res = await built.app.inject({
        method: 'OPTIONS',
        url: '/api/tasks',
        headers: { origin, 'access-control-request-method': 'POST' },
      })
      expect(res.statusCode).toBe(204)
      expect(res.headers['access-control-allow-origin']).toBeUndefined()
    }
  })

  it('does not let a bare ?ticket= skip CSRF', async () => {
    const { built, cookie } = await (async () => {
      const { built } = await harness()
      return { built, cookie: await guest(built) }
    })()
    const post = (url: string) =>
      built.app.inject({ method: 'POST', url, headers: { cookie, 'sec-fetch-site': 'same-site' }, payload: { prompt: 'x' } })
    expect((await post('/api/tasks')).statusCode).toBe(403)
    const bare = await post('/api/tasks?ticket=x')
    expect(bare.statusCode).toBe(400)
    expect(bare.json().error.code).toBe('bad_ticket')
  })

  it('never falls back to the cookie on the direct lane', async () => {
    const { built, cookie } = await (async () => {
      const { built } = await harness()
      return { built, cookie: await guest(built) }
    })()
    const res = await built.app.inject({
      method: 'GET',
      url: '/api/tasks',
      headers: { cookie, 'x-zing-lane': 'direct', 'x-zing-ticket': 'garbage' },
    })
    expect(res.statusCode).toBe(401)
    expect(res.json().error.code).toBe('bad_ticket')
  })
})

describe('cookie conflict', () => {
  it('counts only the cookie name the protocol reads', async () => {
    const { built } = await harness()
    const both = { cookie: '__Host-atelier.session_token=a; atelier.session_token=b' }
    // https ignores the plain name, so a planted one is not a conflict.
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { ...both, 'x-forwarded-proto': 'https' } })).statusCode).toBe(401)
    // http ignores the __Host- name.
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: both })).statusCode).toBe(401)
    // Two of the same name stay a conflict.
    const tls = { cookie: '__Host-atelier.session_token=a; __Host-atelier.session_token=b', 'x-forwarded-proto': 'https' }
    const res = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: tls })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('cookie_conflict')
    // The error itself hands back clearing cookies so the page can recover.
    expect(String(res.headers['set-cookie'])).toContain('Domain=atelier.test')
  })

  it('lets login and logout through and clears the stale family', async () => {
    const { built } = await harness()
    await register(built, '', { username: 'gina' })
    const dup = { cookie: '__Host-atelier.session_token=a; __Host-atelier.session_token=b', 'x-forwarded-proto': 'https' }
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: dup, payload: { username: 'gina', password: 'password-123' } })
    expect(login.statusCode, login.body).toBe(200)
    const cleared = String(login.headers['set-cookie'])
    expect(cleared).toContain('Path=/api; Max-Age=0')
    expect(cleared).toContain('__Host-atelier.session_token=; Path=/')
    expect(cleared).toContain('Domain=atelier.test')
    // A fresh __Host- cookie for the new session is still issued.
    expect((cleared.match(/__Host-atelier\.session_token=/g) ?? []).length).toBeGreaterThan(1)
    const logout = await built.app.inject({ method: 'POST', url: '/api/auth/logout', headers: dup })
    expect(logout.statusCode, logout.body).toBe(200)
  })

  it('clears cached media when a business call finds a dead cookie', async () => {
    const { built } = await harness()
    const dead = await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie: 'atelier.session_token=dead' } })
    expect(dead.statusCode, dead.body).toBe(401)
    expect(dead.headers['clear-site-data']).toBe('"cache"')
    const anonymous = await built.app.inject({ method: 'GET', url: '/api/agent' })
    expect(anonymous.statusCode).toBe(401)
    expect(anonymous.headers['clear-site-data']).toBeUndefined()
  })

  it('clears cached media on login and logout, including a dead-cookie logout', async () => {
    const { built } = await harness()
    const reg = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'iris', password: 'password-123' } })
    expect(reg.statusCode, reg.body).toBe(201)
    expect(reg.headers['clear-site-data']).toBe('"cache"')
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'iris', password: 'password-123' } })
    expect(login.statusCode, login.body).toBe(200)
    expect(login.headers['clear-site-data']).toBe('"cache"')
    const cookie = cookiesOf(login.headers['set-cookie']) || ''
    const logout = await built.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } })
    expect(logout.statusCode, logout.body).toBe(200)
    expect(logout.headers['clear-site-data']).toBe('"cache"')
    const stale = await built.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: 'atelier.session_token=dead' } })
    expect(stale.statusCode, stale.body).toBe(401)
    expect(stale.headers['clear-site-data']).toBe('"cache"')
  })

  it('keeps the new session when a stale cookie sits on another http path', async () => {
    const { built } = await harness()
    await register(built, '', { username: 'hana' })
    const first = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'hana', password: 'password-123' } })
    const jar: Jar = new Map()
    applyCookies(jar, first.headers['set-cookie'])
    expect(jar.size).toBe(1)
    // A preview page on the same host planted a second cookie on /api.
    jar.set('atelier.session_token|/api', 'planted')
    const login = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { cookie: jarHeader(jar, '/api/auth/login') },
      payload: { username: 'hana', password: 'password-123' },
    })
    expect(login.statusCode, login.body).toBe(200)
    applyCookies(jar, login.headers['set-cookie'])
    const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: jarHeader(jar, '/api/auth/me') } })
    expect(me.statusCode, me.body).toBe(200)
    expect(me.json().user.username).toBe('hana')
  })

  it('keeps the new session when an https account meets a planted plain cookie', async () => {
    const { built } = await harness()
    await register(built, '', { username: 'ines' })
    const tls = { 'x-forwarded-proto': 'https' }
    const first = await built.app.inject({ method: 'POST', url: '/api/auth/login', headers: tls, payload: { username: 'ines', password: 'password-123' } })
    const jar: Jar = new Map()
    applyCookies(jar, first.headers['set-cookie'])
    expect([...jar.keys()]).toEqual(['__Host-atelier.session_token|/'])
    jar.set('atelier.session_token|/api', 'planted')
    const login = await built.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { ...tls, cookie: jarHeader(jar, '/api/auth/login') },
      payload: { username: 'ines', password: 'password-123' },
    })
    expect(login.statusCode, login.body).toBe(200)
    applyCookies(jar, login.headers['set-cookie'])
    const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { ...tls, cookie: jarHeader(jar, '/api/auth/me') } })
    expect(me.statusCode, me.body).toBe(200)
    expect(me.json().user.username).toBe('ines')
  })
})

describe('encoded request paths', () => {
  it('rejects percent-encoded paths instead of letting them skip hooks', async () => {
    const { built, cookie } = await (async () => {
      const { built } = await harness()
      return { built, cookie: await guest(built) }
    })()
    for (const url of ['/%61pi/auth/logout', '/api%2fauth/logout', '/api/auth%2flogout']) {
      const res = await built.app.inject({ method: 'POST', url, headers: { cookie, 'sec-fetch-site': 'same-site' } })
      expect(res.statusCode, url).toBe(400)
      expect(res.json().error.code).toBe('encoded_path')
    }
    // The session must survive all of them.
    const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
    expect(me.statusCode).toBe(200)
  })

  it('keeps plain-path CSRF and lookup working', async () => {
    const { built, cookie } = await (async () => {
      const { built } = await harness()
      return { built, cookie: await guest(built) }
    })()
    const cross = await built.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, 'sec-fetch-site': 'same-site' } })
    expect(cross.statusCode).toBe(403)
    expect(cross.json().error.code).toBe('cross_site')
  })
})

describe('account JSON shape', () => {
  it('never returns the password hash on session endpoints', async () => {
    const { built } = await harness()
    for (const username of ['shape-a', 'shape-b', 'shape-c']) {
      const created = await register(built, '', { username })
      expect(created.status).toBe(201)
      for (const url of ['/api/auth/me', '/api/auth/get-session']) {
        const response = await built.app.inject({ method: 'GET', url, headers: { cookie: created.cookie } })
        expect(response.statusCode).toBe(200)
        expect(response.body).not.toContain('passwordHash')
        expect(response.body).not.toContain('password_hash')
      }
    }
  })

  it('a disabled account cannot sign in and is told why', async () => {
    const { built } = await harness()
    const created = await register(built, '', { username: 'shape-off' })
    const id = (created.body as { user: { id: string } }).user.id
    built.db.updateUser(id, { disabled: true })
    const loginAgain = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'shape-off', password: 'password-123' } })
    expect(loginAgain.statusCode).toBe(403)
    expect(loginAgain.json().error.code).toBe('account_disabled')
  })
})

describe('duplicate session cookies', () => {
  it('two host-only session cookies are a 400 with a recovery message', async () => {
    const { built } = await harness()
    const response = await built.app.inject({
      method: 'GET',
      url: '/api/tasks',
      headers: { cookie: '__Host-atelier.session_token=a; __Host-atelier.session_token=b', 'x-forwarded-proto': 'https' },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.code).toBe('cookie_conflict')
    const setCookie = [response.headers['set-cookie'] ?? []].flat().join('\n')
    expect(setCookie).toContain('__Host-atelier.session_token=;')
    expect(setCookie).toContain('Max-Age=0')
  })

  it('one session cookie passes', async () => {
    const { built } = await harness()
    const response = await built.app.inject({
      method: 'GET',
      url: '/api/config',
      headers: { cookie: '__Host-atelier.session_token=a', 'x-forwarded-proto': 'https' },
    })
    expect(response.statusCode).toBe(200)
  })
})

describe('preview origin host validation', () => {
  it('answers 400 for an unparseable Host instead of 500', async () => {
    const { built, config } = await harness()
    const res = await built.app.inject({ method: 'GET', url: '/api/preview-origin', headers: { 'x-api-key': config.apiKey, host: 'xn--.example' } })
    expect(res.statusCode, res.body).toBe(400)
    expect(res.json().error.code).toBe('invalid_host')
  })
})
