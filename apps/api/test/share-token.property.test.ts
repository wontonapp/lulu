import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import fc from 'fast-check'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

const RUNS = Number.isFinite(Number(process.env.FC_RUNS)) ? Math.max(1, Number(process.env.FC_RUNS)) : 100

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async ({ hooks }: { hooks: { signal: AbortSignal; setFinished(summary: string): void } }) => {
    if (hooks.signal.aborted) throw new Error('aborted')
    hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }
  },
}))

let built: BuiltApp
let dir: string
let owner: string
let editor: string
let viewer: string
let outsider: string
let projectId: string
let taskId: string

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

async function member(username: string, access: 'edit' | 'read'): Promise<string> {
  await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { cookie: owner },
    payload: { username, password: 'password-123' },
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })
  const cookie = cookieOf(login.headers['set-cookie'])
  expect((await built.app.inject({ method: 'POST', url: `/api/projects/${projectId}/members`, headers: { cookie: owner }, payload: { username, access } })).statusCode).toBe(201)
  return cookie
}

async function share(cookie: string): Promise<{ status: number; token?: string }> {
  const response = await built.app.inject({ method: 'POST', url: `/api/tasks/${taskId}/share`, headers: { cookie } })
  return { status: response.statusCode, ...(response.statusCode === 200 ? { token: response.json().token as string } : {}) }
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'r34-share-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  built = await buildApp({
    logger: false,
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
    },
  })
  await built.app.ready()
  const admin = cookieOf((await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })).headers['set-cookie'])
  for (const username of ['owner', 'editor', 'viewer', 'outsider']) {
    await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username, password: 'password-123' } })
  }
  const loginAs = async (username: string) => cookieOf((await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'password-123' } })).headers['set-cookie'])
  owner = await loginAs('owner')
  outsider = await loginAs('outsider')
  const created = await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: owner }, payload: { name: '分享项目' } })
  projectId = created.json().project.id as string
  editor = await member('editor', 'edit')
  viewer = await member('viewer', 'read')
  const task = await built.app.inject({ method: 'POST', url: `/api/projects/${projectId}/tasks`, headers: { cookie: owner }, payload: { prompt: '共享任务' } })
  taskId = task.json().task.id as string
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(async () => {
  await built.app.close()
  await rm(dir, { recursive: true, force: true })
})

describe('task share tokens', () => {
  it('only writers create one, each writer keeps their own, repeats are stable', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (rounds) => {
        const tokens = { owner: new Set<string>(), editor: new Set<string>() }
        for (let round = 0; round < rounds; round += 1) {
          for (const [name, cookie] of Object.entries({ owner, editor })) {
            const result = await share(cookie)
            expect(result.status).toBe(200)
            expect(result.token).toMatch(/^[0-9a-f]{24}$/)
            tokens[name as keyof typeof tokens].add(result.token!)
          }
        }
        expect((await share(viewer)).status).toBe(403)
        expect((await share(outsider)).status).toBe(404)
        expect(tokens.owner.size).toBe(1)
        expect(tokens.editor.size).toBe(1)
        expect([...tokens.owner][0]).not.toBe([...tokens.editor][0])
      }),
      { numRuns: 2 },
    )
  })

  it('tokens resolve for anonymous viewers and die when their creator leaves', async () => {
    const mine = (await share(editor)).token!
    const theirs = (await share(owner)).token!
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${mine}`, headers: { cookie: outsider } })).statusCode).toBe(200)

    const editorName = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: editor } })).json().user.id
    expect((await built.app.inject({ method: 'DELETE', url: `/api/projects/${projectId}/members/${editorName}`, headers: { cookie: owner } })).statusCode).toBe(200)

    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${mine}`, headers: { cookie: outsider } })).statusCode).toBe(404)
    expect((await built.app.inject({ method: 'GET', url: `/api/shared/${theirs}`, headers: { cookie: outsider } })).statusCode).toBe(200)
  })
})
