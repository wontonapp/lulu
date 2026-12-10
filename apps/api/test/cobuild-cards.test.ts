import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { filterCobuildTools } from '../src/cobuild/toolsets.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const apps: BuiltApp[] = []
const dirs: string[] = []
let built: BuiltApp
let cookie: string
let buildId: string
let userId: string

beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-cards-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  built = await buildApp({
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
      testDefaults: true,
      cobuildNewCardsPerDay: 4,
    },
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const registered = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'alice', password: 'password-123' } })
  cookie = String(registered.headers['set-cookie']).split(';')[0]!
  userId = registered.json().user.id as string
  buildId = 'b1'
  built.db.raw
    .prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, created_at, updated_at) VALUES (?, '一起下棋', '', 'long', 0, 'live', 0, 0)")
    .run(buildId)
})

afterAll(async () => {
  for (const app of apps) await app.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

const card = (over: Record<string, unknown> = {}) => ({
  type: 'feature',
  title: '加悔棋',
  goal: '能撤回一步',
  acceptance: '按钮能用',
  paths: ['public/**'],
  size: 'S',
  ...over,
})

describe('cards', () => {
  it('proposes, likes and keeps paths', async () => {
    const created = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards`, headers: { cookie }, payload: card() })
    expect(created.statusCode, created.body).toBe(201)
    const id = created.json().card.id as string
    expect(created.json().card.status).toBe('proposed')
    const liked = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards/${id}/like`, headers: { cookie } })
    expect(liked.json().likes).toBe(1)
    await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards/${id}/like`, headers: { cookie } })
    expect((await built.app.inject({ method: 'GET', url: `/api/cobuild/${buildId}`, headers: { cookie } })).json().cards[0].likes).toBe(1)
  })

  it('rejects bad paths and stops at the daily cap', async () => {
    for (const bad of [['../x'], ['docs/*/x/**'], []]) {
      const res = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards`, headers: { cookie }, payload: card({ paths: bad }) })
      expect(res.statusCode, String(bad)).toBe(400)
    }
    for (let i = 0; i < 3; i += 1) {
      expect((await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards`, headers: { cookie }, payload: card() })).statusCode).toBe(201)
    }
    const cap = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards`, headers: { cookie }, payload: card() })
    expect(cap.statusCode, cap.body).toBe(429)
    expect(cap.json().error.code).toBe('daily_cap')
  })

  it('stores notes at 200 characters', async () => {
    built.db.raw.prepare('DELETE FROM cobuild_daily WHERE user_id = ?').run(userId)
    const created = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards`, headers: { cookie }, payload: card() })
    const id = created.json().card.id as string
    await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards/${id}/notes`, headers: { cookie }, payload: { text: 'x'.repeat(300) } })
    const notes = await built.app.inject({ method: 'GET', url: `/api/cobuild/cards/${id}/notes`, headers: { cookie } })
    expect(notes.json().notes[0].text).toHaveLength(200)
  })

  it('hides official tools from a participant task', () => {
    const all = ['shell_run', 'cobuild_merge', 'cobuild_submit', 'cobuild_sync', 'cobuild_status', 'cobuild_rollback']
    expect(filterCobuildTools(all, { cobuild_role: null, cobuild_claim_id: null, toolset: null })).toEqual(['shell_run'])
    expect(filterCobuildTools(all, { cobuild_role: null, cobuild_claim_id: 'c', toolset: null })).toEqual(['shell_run', 'cobuild_submit', 'cobuild_sync', 'cobuild_status'])
    expect(filterCobuildTools(all, { cobuild_role: 'lead', cobuild_claim_id: null, toolset: null })).toEqual(all)
    expect(filterCobuildTools(all, { cobuild_role: 'lead', cobuild_claim_id: null, toolset: 'cobuild-review' })).not.toContain('cobuild_rollback')
  })
})
