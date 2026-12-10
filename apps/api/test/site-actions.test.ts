import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { Db, SCHEMA_VERSION } from '../src/db.js'
import { ACTION_HELP } from '../src/site-actions/help-map.js'
import { executeTool } from '../src/tools.js'
import { actionCost } from '../src/site-actions/pricing.js'
import type { ApiConfig } from '../src/config.js'

function eventsOf(built: BuiltApp, taskId: string): { kind: string; payload: Record<string, unknown> }[] {
  const file = path.join(built.config.dataDir, 'events', `${taskId}.jsonl`)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { kind: string; payload: Record<string, unknown> })
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition timed out')
}

const dirs: string[] = []
const apps: BuiltApp[] = []

afterEach(async () => {
  for (const app of apps.splice(0)) await app.app.close().catch(() => undefined)
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function harness(): Promise<BuiltApp> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-site-actions-'))
  dirs.push(dir)
  const password = path.join(dir, 'admin-password')
  await writeFile(password, 'admin-password-1')
  const config: Partial<ApiConfig> = {
    dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'),
    dbPath: path.join(dir, 'test.db'), sessionSecret: 'secret', previewSecret: 'preview', apiKey: 'ops',
    adminPasswordFile: password, defaultQuota: { maxConcurrentTasks: 10, maxStorageBytes: 1024 ** 3, maxCpu: 2, maxMemoryMb: 1024 },
    modelApiKey: 'test', publicEgressOverride: '8.8.8.8', testDefaults: true, officeLoopback: true,
  }
  const built = await buildApp({ config, logger: false })
  await built.app.ready()
  const inject: typeof built.app.inject = built.app.inject.bind(built.app)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  built.app.inject = ((opts: any = {}) => inject({ ...opts, headers: { 'x-zing-source': 'lan', ...(opts.headers ?? {}) } })) as typeof built.app.inject
  apps.push(built)
  return built
}

async function signup(built: BuiltApp): Promise<string> {
  const response = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'carder', password: 'password-123', displayName: '卡卡' } })
  const raw = response.headers['set-cookie']
  return (Array.isArray(raw) ? raw : [raw ?? '']).map((line) => line.split(';')[0]).join('; ')
}

describe('site action catalog', () => {
  it('publishes the twelve tagged actions as OpenAPI 3.1', async () => {
    const built = await harness()
    const response = await built.app.inject({ method: 'GET', url: '/api/site-actions/openapi.json' })
    expect(response.statusCode).toBe(200)
    const document = response.json() as { openapi: string; paths: Record<string, Record<string, { tags?: string[]; summary?: string }>> }
    expect(document.openapi).toBe('3.1.0')
    const operations = Object.values(document.paths).flatMap((item) => Object.values(item))
    expect(operations).toHaveLength(12)
    expect(operations.every((operation) => operation.tags?.includes('站内动作') && operation.summary)).toBe(true)
  })

  it('maps every published action to an existing help page and back', async () => {
    const built = await harness()
    const document = (await built.app.inject({ method: 'GET', url: '/api/site-actions/openapi.json' })).json() as { paths: Record<string, Record<string, unknown>> }
    const published = new Set(Object.entries(document.paths).flatMap(([path, item]) => Object.keys(item).map((method) => `${method} ${path}`)))
    expect(JSON.stringify([...published].sort())).toBe(JSON.stringify(Object.keys(ACTION_HELP).sort()))
    const { readFile } = await import('node:fs/promises')
    for (const pages of Object.values(ACTION_HELP)) {
      for (const page of pages) await expect(readFile(path.join(process.cwd(), '..', 'web', 'public', `${page}.md`), 'utf8')).resolves.toContain('#')
    }
  })

  it('rejects a bad body as invalid_input', async () => {
    const built = await harness()
    const cookie = await signup(built)
    const response = await built.app.inject({ method: 'POST', url: '/api/mint/orders', headers: { cookie }, payload: { kind: 'nope', prompt: 'x' } })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'invalid_input', message: '输入不对' } })
  })
})


describe('card events', () => {
  it('emits the card bubble, current GET, history and state changes', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const card = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'message.bubble'))
    const events = eventsOf(built, main)
    const bubble = events.find((event) => event.kind === 'message.bubble')!
    expect((bubble.payload.cardView as { id: string }).id).toBe(card.id)
    const read = await built.app.inject({ method: 'GET', url: `/api/cards/${card.id}`, headers: { cookie } })
    expect(read.json()).toMatchObject({ id: card.id, status: 'pending' })

    await built.app.inject({ method: 'POST', url: `/api/cards/${card.id}/approve`, headers: { cookie } })
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'card.updated' && (event.payload.card as { status: string }).status === 'approved'))
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'card.updated' && (event.payload.card as { status: string }).status === 'done'))
    const history = await built.app.inject({ method: 'GET', url: `/api/tasks/${main}/history?limit=20`, headers: { cookie } })
    const found = (history.json().rounds as { bubbles: { type: string; cardView?: { id: string; status: string } }[] }[]).flatMap((round) => round.bubbles).find((item) => item.cardView?.id === card.id)
    expect(found).toMatchObject({ type: 'card', cardView: { status: 'done' } })
  })

  it('expires on read and hides the card from another user', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const card = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
    built.db.raw.prepare('UPDATE cards SET expires_at = ? WHERE id = ?').run(Date.now() - 1, card.id)
    expect((await built.app.inject({ method: 'GET', url: `/api/cards/${card.id}`, headers: { cookie } })).json()).toMatchObject({ status: 'expired' })
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'card.updated' && (event.payload.card as { status: string }).status === 'expired'))

    const rejected = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
    const refused = await built.app.inject({ method: 'POST', url: `/api/cards/${rejected.id}/reject`, headers: { cookie } })
    expect(refused.statusCode).toBe(200)
    expect(refused.json()).toMatchObject({ card: { id: rejected.id, status: 'rejected' }, body: null })
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'card.updated' && (event.payload.card as { status: string }).status === 'rejected'))

    const failing = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '不好' }, costCredits: 0 })
    await built.app.inject({ method: 'POST', url: `/api/cards/${failing.id}/approve`, headers: { cookie } })
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'card.updated' && (event.payload.card as { status: string }).status === 'failed'))

    const other = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'other', password: 'password-123' } })
    const otherCookie = (Array.isArray(other.headers['set-cookie']) ? other.headers['set-cookie'] : [other.headers['set-cookie'] ?? '']).map((line) => line.split(';')[0]).join('; ')
    expect((await built.app.inject({ method: 'GET', url: `/api/cards/${card.id}`, headers: { cookie: otherCookie } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${main}/history`, headers: { cookie: otherCookie } })).statusCode).toBe(404)
  })


  it('creates a main chat and a done round for a card born outside chat', async () => {
    const built = await harness()
    await signup(built)
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const groupTask = 'bare-group'
    built.db.createTask({ id: groupTask, userId: owner, title: 'g', prompt: 'p', status: 'done', kind: 'group' })
    built.db.raw.prepare("INSERT INTO groups (id, task_id, name, owner_id, created_at) VALUES ('g2', ?, '群', ?, ?)").run(groupTask, owner, Date.now())
    const card = built.cards.propose(owner, { taskId: groupTask, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
    const main = built.db.mainTask(owner)!
    const bubble = built.db.raw.prepare('SELECT task_id, round_id FROM bubbles WHERE id = ?').get(card.id) as { task_id: string; round_id: string }
    expect(bubble.task_id).toBe(main.id)
    expect(built.db.round(bubble.round_id)?.status).toBe('done')
    await waitFor(() => eventsOf(built, main.id).some((event) => event.kind === 'message.bubble'))
    expect(eventsOf(built, groupTask)).toHaveLength(0)
  })

  it('expires a card when history is read and hides it from another user', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const card = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
    built.db.raw.prepare('UPDATE cards SET expires_at = ? WHERE id = ?').run(Date.now() - 1, card.id)
    const history = await built.app.inject({ method: 'GET', url: `/api/tasks/${main}/history?limit=20`, headers: { cookie } })
    const found = (history.json().rounds as { bubbles: { cardView?: { id: string; status: string } }[] }[]).flatMap((round) => round.bubbles).find((item) => item.cardView?.id === card.id)
    expect(found?.cardView?.status).toBe('expired')
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'card.updated' && (event.payload.card as { status: string }).status === 'expired'))
    expect(built.cards.get(owner, card.id).status).toBe('expired')
  })

  it('does not expire an already approved or rejected card', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    for (const status of ['approved', 'rejected'] as const) {
      const card = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
      built.db.raw.prepare('UPDATE cards SET status = ?, expires_at = ? WHERE id = ?').run(status, Date.now() - 1, card.id)
      expect(built.cards.get(owner, card.id).status).toBe(status)
    }
  })

  it('puts a card born in a private chat into main with a dm source', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    built.db.createTask({ id: 'dm-task', userId: owner, title: 'dm', prompt: 'p', status: 'done', kind: 'friend' })
    built.db.raw.prepare("INSERT INTO dms (id, task_id, created_at) VALUES ('dm1', 'dm-task', ?)").run(Date.now())
    built.cards.propose(owner, { taskId: 'dm-task', title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'message.bubble'))
    expect(eventsOf(built, main).find((event) => event.kind === 'message.bubble')!.payload.source).toEqual({ type: 'dm', id: 'dm1', taskId: 'dm-task' })
    expect(eventsOf(built, 'dm-task')).toHaveLength(0)
  })

  it('puts a card born in a group into the owner main chat with a source', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const other = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'member', password: 'password-123' } })
    const memberCookie = (Array.isArray(other.headers['set-cookie']) ? other.headers['set-cookie'] : [other.headers['set-cookie'] ?? '']).map((line) => line.split(';')[0]).join('; ')
    const memberId = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'member'").get() as { id: string }).id
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const groupTask = 'group-task'
    built.db.createTask({ id: groupTask, userId: owner, title: 'g', prompt: 'p', status: 'done', kind: 'group' })
    built.db.raw.prepare("INSERT INTO groups (id, task_id, name, owner_id, created_at) VALUES ('g1', ?, '群', ?, ?)").run(groupTask, owner, Date.now())
    built.db.raw.prepare("INSERT INTO group_members (group_id, user_id, role, joined, joined_at, created_at) VALUES ('g1', ?, 'member', 1, 1, 1)").run(memberId)
    built.cards.propose(owner, { taskId: groupTask, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
    await waitFor(() => eventsOf(built, main).some((event) => event.kind === 'message.bubble'))
    const bubble = eventsOf(built, main).find((event) => event.kind === 'message.bubble')!
    expect(bubble.payload.source).toEqual({ type: 'group', id: 'g1' })
    expect(bubble.payload.messageId).toBe((bubble.payload.cardView as { id: string }).id)
    expect(eventsOf(built, groupTask)).toHaveLength(0)
    const memberHistory = await built.app.inject({ method: 'GET', url: `/api/tasks/${groupTask}/history?limit=20`, headers: { cookie: memberCookie } })
    expect((memberHistory.json().rounds as { bubbles: { cardView?: unknown }[] }[]).flatMap((round) => round.bubbles).some((bubble) => bubble.cardView)).toBe(false)
  })
})

describe('action proposals', () => {
  it('executes a parameterised buy card at the shown price and refuses a changed price', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    built.mint.credits.grant(owner, 100, 'grant', null, Date.now())
    const item = (id: string, authorPrice: number): void => {
      built.db.raw.prepare(`INSERT INTO item_definitions (id, kind, creator_id, operator_id, operator_since, edition_size, issued, content_hash, manifest, clips, price, author_price, listed, status, version, created_at)
        VALUES (?, 'character', ?, ?, ?, 10, 1, 'h', ?, '[]', ?, ?, 1, 'active', 0, ?)`).run(id, 'seller', 'seller', Date.now(), JSON.stringify({ name: id, actions: [], taxDurations: [3, 3, 3] }), authorPrice + 3, authorPrice, Date.now())
    }
    item('buy-1', 5)
    const document = (await built.app.inject({ method: 'GET', url: '/api/site-actions/openapi.json' })).json() as { paths: Record<string, unknown> }
    const made = await executeTool('site_propose', { path: '/api/mint/items/{id}/buy', query: { params: { id: 'buy-1' } } }, {
      userId: owner, taskId: main, db: built.db, cards: built.cards, siteActions: () => document,
    } as never) as { cardId: string }
    const card = built.cards.get(owner, made.cardId)
    expect(card.action.costCredits).toBe(actionCost(built.db, '/api/mint/items/buy-1/buy', undefined))
    expect(card.action.costCredits).toBeGreaterThan(0)
    expect(card.action.body).toMatchObject({ expectedPrice: card.action.costCredits })
    const before = built.mint.credits.userBalance(owner)
    const bought = await built.app.inject({ method: 'POST', url: `/api/cards/${card.id}/approve`, headers: { cookie } })
    expect(built.cards.get(owner, card.id).status).toBe('done')
    expect(built.mint.credits.userBalance(owner)).toBe(before - card.action.costCredits)

    item('buy-2', 5)
    const changed = await executeTool('site_propose', { path: '/api/mint/items/{id}/buy', query: { params: { id: 'buy-2' } } }, {
      userId: owner, taskId: main, db: built.db, cards: built.cards, siteActions: () => document,
    } as never) as { cardId: string }
    built.db.raw.prepare('UPDATE item_definitions SET author_price = 7, price = 10 WHERE id = ?').run('buy-2')
    const balance = built.mint.credits.userBalance(owner)
    const refused = await built.app.inject({ method: 'POST', url: `/api/cards/${changed.cardId}/approve`, headers: { cookie } })
    expect(refused.json()).toMatchObject({ error: { code: 'price_changed' } })
    expect(built.mint.credits.userBalance(owner)).toBe(balance)
  }, 120_000)

  it('approves a parameterised schedule patch', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const created = await built.app.inject({ method: 'POST', url: '/api/schedules', headers: { cookie }, payload: { prompt: 'x', cron: '0 9 * * *' } })
    const id = (created.json() as { schedule: { id: string } }).schedule.id
    const main = built.db.mainTask(owner)!.id
    const document = (await built.app.inject({ method: 'GET', url: '/api/site-actions/openapi.json' })).json() as { paths: Record<string, unknown> }
    const made = await executeTool('site_propose', { path: '/api/schedules/{id}', query: { method: 'PATCH', params: { id }, body: { title: '新名字' } } }, {
      userId: owner, taskId: main, db: built.db, cards: built.cards, siteActions: () => document,
    } as never) as { cardId: string }
    expect((await built.app.inject({ method: 'POST', url: `/api/cards/${made.cardId}/approve`, headers: { cookie } })).statusCode).toBe(200)
    expect(built.db.schedule(id)?.title).toBe('新名字')
  })

  it('approves concurrently exactly once and survives an HTTPS cookie', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const card = built.cards.propose(owner, { taskId: main, title: '并发', text: '只建一次', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'x', cron: '0 9 * * *' }, costCredits: 0 })
    const secure = cookie.replace('atelier.session_token=', '__Host-atelier.session_token=')
    const results = await Promise.all([1, 2].map(() => built.app.inject({ method: 'POST', url: `/api/cards/${card.id}/approve`, headers: { cookie: secure, 'x-forwarded-proto': 'https' } })))
    expect(results.filter((result) => result.statusCode === 200)).toHaveLength(1)
    expect(results.filter((result) => result.statusCode === 409)).toHaveLength(1)
    expect(built.db.schedulesByUser(owner)).toHaveLength(1)
  })

  it('lists the filtered catalog to the agent', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const document = (await built.app.inject({ method: 'GET', url: '/api/site-actions/openapi.json' })).json() as { paths: Record<string, unknown> }
    const result = await executeTool('site_propose', {}, { userId: owner, taskId: main, db: built.db, cards: built.cards, siteActions: () => document } as never) as { actions: { path: string }[] }
    expect(result.actions).toHaveLength(12)
    expect(result.actions.every((action) => action.path.startsWith('/api/'))).toBe(true)
    const one = await executeTool('site_propose', { path: '/api/mint/orders' }, { userId: owner, taskId: main, db: built.db, cards: built.cards, siteActions: () => document } as never) as { actions: unknown[] }
    expect(one.actions).toHaveLength(1)
    const error = await executeTool('site_propose', { path: '/api/nope' }, { userId: owner, taskId: main, db: built.db, cards: built.cards, siteActions: () => document } as never).then(() => '', (failure: Error) => failure.message)
    expect(error).toContain('清单里没有')
  })

  it('refuses a non-catalog card and another user reading the task list', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const card = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/tasks', template: '/api/tasks', params: {}, body: { prompt: 'x' }, costCredits: 0 })
    expect((await built.app.inject({ method: 'POST', url: `/api/cards/${card.id}/approve`, headers: { cookie } })).statusCode).toBe(409)

    const other = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'other', password: 'password-123' } })
    const otherCookie = (Array.isArray(other.headers['set-cookie']) ? other.headers['set-cookie'] : [other.headers['set-cookie'] ?? '']).map((line) => line.split(';')[0]).join('; ')
    expect((await built.app.inject({ method: 'GET', url: `/api/tasks/${main}/cards`, headers: { cookie: otherCookie } })).statusCode).toBe(404)
  })

  it('proposes from the catalog through the generic tool', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const document = (await built.app.inject({ method: 'GET', url: '/api/site-actions/openapi.json' })).json() as { paths: Record<string, unknown> }
    const result = await executeTool('site_propose', { path: '/api/schedules', query: { body: { prompt: '喝水', cron: '0 9 * * *' } } }, {
      userId: owner, taskId: main, db: built.db, cards: built.cards, siteActions: () => document,
    } as never) as { cardId: string }
    expect(result.cardId).toBeTruthy()
    expect(built.cards.get(owner, result.cardId).action.costCredits).toBe(0)
    expect(built.cards.list(owner, main)).toHaveLength(1)
  })

  it('refuses tampered or expired cards', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const card = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'a', cron: '0 9 * * *' }, costCredits: 0 })
    const payload = JSON.parse((built.db.raw.prepare('SELECT payload FROM cards WHERE id = ?').get(card.id) as { payload: string }).payload) as Record<string, unknown>
    payload.body = { prompt: 'b' }
    built.db.raw.prepare('UPDATE cards SET payload = ? WHERE id = ?').run(JSON.stringify(payload), card.id)
    expect((await built.app.inject({ method: 'POST', url: `/api/cards/${card.id}/approve`, headers: { cookie } })).statusCode).toBe(409)

    const old = built.cards.propose(owner, { taskId: main, title: 'x', text: 'y', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: 'a', cron: '0 9 * * *' }, costCredits: 0 })
    built.db.raw.prepare('UPDATE cards SET expires_at = ? WHERE id = ?').run(Date.now() - 1, old.id)
    const expired = await built.app.inject({ method: 'POST', url: `/api/cards/${old.id}/approve`, headers: { cookie } })
    expect(expired.json()).toMatchObject({ error: { code: 'expired' } })
  })

  it('executes only after approval, once, and rejects without side effect', async () => {
    const built = await harness()
    const cookie = await signup(built)
    await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })
    const owner = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'carder'").get() as { id: string }).id
    const main = built.db.mainTask(owner)!.id
    const card = built.cards.propose(owner, { taskId: main, title: '建一个任务', text: '帮你做测试', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: '做测试', cron: '0 9 * * *' }, costCredits: 0 })
    expect(built.db.schedulesByUser(owner).length).toBe(0)

    const approved = await built.app.inject({ method: 'POST', url: `/api/cards/${card.id}/approve`, headers: { cookie } })
    expect(approved.statusCode).toBe(200)
    expect(built.db.schedulesByUser(owner).length).toBe(1)
    const again = await built.app.inject({ method: 'POST', url: `/api/cards/${card.id}/approve`, headers: { cookie } })
    expect(again.statusCode).toBe(200)
    expect(built.db.schedulesByUser(owner).length).toBe(1)

    const rejected = built.cards.propose(owner, { taskId: main, title: '不要', text: '不执行', method: 'POST', path: '/api/schedules', template: '/api/schedules', params: {}, body: { prompt: '不该出现', cron: '0 9 * * *' }, costCredits: 0 })
    const refused = await built.app.inject({ method: 'POST', url: `/api/cards/${rejected.id}/reject`, headers: { cookie } })
    expect(refused.statusCode).toBe(200)
    expect(refused.json()).toMatchObject({ card: { id: rejected.id, status: 'rejected' }, body: null })
    expect(built.db.schedulesByUser(owner).length).toBe(1)
  })
})
