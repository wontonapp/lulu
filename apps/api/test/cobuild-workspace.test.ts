import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.setConfig({ testTimeout: 60_000 })

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const run = promisify(execFile)
const fake = {
  sandboxHeaders: () => ({ 'x-sandbox-key': 'k' }),
  async destroy() {},
  async pause() {},
  async run(input: { taskId: string; userId: string; command: string; env?: Record<string, string>; timeoutMs?: number }) {
    const dir = built.tasks.deps.paths.task(input.userId, input.taskId)
    const command = input.command.replaceAll('/task', dir)
    try {
      const result = await run('bash', ['-lc', command], { cwd: dir, env: { ...process.env, ...input.env }, timeout: input.timeoutMs })
      return { exitCode: 0, stdout: result.stdout, stderr: result.stderr, mode: 'sandboxd', timedOut: false }
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string; killed?: boolean }
      return { exitCode: failure.code ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', mode: 'sandboxd', timedOut: failure.killed === true }
    }
  },
} as unknown as import('../src/exec.js').ExecClient
const apps: BuiltApp[] = []
const dirs: string[] = []
let built: BuiltApp
let cookie: string
let userId: string
let buildId: string
let hookRan: string
let fsRan: string
let cardA: string
let cardB: string

async function git(dir: string, ...args: string[]): Promise<void> {
  await run('git', ['-C', dir, ...args])
}

async function waitStatus(taskId: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const status = built.db.task(taskId)?.status
    if (status === 'done' || status === 'failed') return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('task did not settle')
}

beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-workspace-'))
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
      cobuildMaxAttempts: 10,
    },
    exec: fake,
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
  for (const id of ['c1', 'c2']) {
    built.db.raw
      .prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES (?, ?, ?, 'feature', '改棋盘', '改一格', '能走', '[\"public/**\",\"tests/**\",\"package.json\"]', 'open', 0)")
      .run(id, buildId, userId)
  }
  cardA = 'c1'
  cardB = 'c2'
  const template = path.join(built.config.storageRoot, 'cobuild', buildId, 'template')
  hookRan = path.join(dir, 'hook-ran')
  fsRan = path.join(dir, 'fsmonitor-ran')
  await mkdir(path.join(template, 'public'), { recursive: true })
  await mkdir(path.join(template, 'tests'), { recursive: true })
  await writeFile(path.join(template, 'public/index.html'), '<html><body>棋盘</body></html>')
  await writeFile(path.join(template, 'package.json'), '{"type":"module"}')
  await writeFile(path.join(template, 'tests/a.test.js'), '// old')
  await writeFile(path.join(template, 'README.md'), 'readme')
  await git(template, 'init', '-q')
  await git(template, 'config', 'user.email', 'a@b')
  await git(template, 'config', 'user.name', 'a')
  await git(template, 'add', '-A')
  await git(template, 'commit', '-qm', 'base')
  await writeFile(path.join(template, '.git/hooks/pre-commit'), `#!/bin/sh\ntouch ${hookRan}\n`)
  await run('chmod', ['+x', path.join(template, '.git/hooks/pre-commit')])
  await git(template, 'config', 'core.fsmonitor', `/bin/sh -c "touch ${fsRan}"`)
  await rm(hookRan, { force: true })
  await rm(fsRan, { force: true })
})

afterAll(async () => {
  for (const app of apps) await app.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('cobuild workspace', () => {
  let sideTask: string
  let claimId: string

  it('claims a card into a real repository and opens one per build', async () => {
    const claimed = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards/${cardA}/claim`, headers: { cookie } })
    expect(claimed.statusCode, claimed.body).toBe(201)
    sideTask = claimed.json().sideTaskId as string
    claimId = claimed.json().claimId as string
    const task = built.db.task(sideTask)!
    expect(task.cobuild_claim_id).toBe(claimId)
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    expect((await stat(path.join(dir, 'public/index.html'))).isFile()).toBe(true)
    expect(await readFile(path.join(dir, '.git/HEAD'), 'utf8')).toContain('sub/')
    await waitStatus(sideTask)
    expect(await stat(hookRan).then(() => true, () => false)).toBe(false)
    expect(await stat(fsRan).then(() => true, () => false)).toBe(false)
    const second = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards/${cardB}/claim`, headers: { cookie } })
    expect(second.statusCode).toBe(409)
  })

  it('rejects an outside path and keeps the change staged', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await writeFile(path.join(dir, 'notes.txt'), 'x')
    const res = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '加笔记' } })
    expect(res.statusCode, res.body).toBe(403)
    expect(res.json().error.code).toBe('outside_scope')
    const head = await run('git', ['-C', dir, 'rev-parse', 'HEAD'])
    const base = (built.db.raw.prepare('SELECT base_commit FROM cobuild_claims WHERE id = ?').get(claimId) as { base_commit: string }).base_commit
    expect(head.stdout.trim()).toBe(base)
  })

  it('accepts a scoped change and records the diff', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await rm(path.join(dir, 'notes.txt'))
    await writeFile(path.join(dir, 'public/index.html'), '<html><body>新棋盘</body></html>')
    const res = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '改了棋盘' } })
    expect(res.statusCode, res.body).toBe(202)
    const row = built.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(res.json().submissionId) as { changed_files: number; status: string; diff_path: string }
    expect(row.changed_files).toBe(1)
    expect(row.status).toBe('checking')
    expect(await readFile(row.diff_path, 'utf8')).toContain('新棋盘')
    expect(await stat(hookRan).then(() => true, () => false)).toBe(false)
    expect(await stat(fsRan).then(() => true, () => false)).toBe(false)
  })

  it('protects existing tests and package files', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await writeFile(path.join(dir, 'tests/a.test.js'), '// changed')
    const test = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '改测试' } })
    expect(test.statusCode, test.body).toBe(403)
    expect(test.json().error.code).toBe('protected')
    await git(dir, 'checkout', 'HEAD', '--', 'tests/a.test.js')
    await writeFile(path.join(dir, 'package.json'), '{"type":"module","x":1}')
    const dep = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '改包' } })
    expect(dep.statusCode, dep.body).toBe(403)
    expect(dep.json().error.code).toBe('protected')
  })

  it('releases without deleting the side chat and clears the claim', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await git(dir, 'checkout', 'HEAD', '--', 'public/index.html')
    // The background checker may already have finished; force the state this
    // test is about instead of relying on its timing.
    built.db.raw.prepare("UPDATE cobuild_submissions SET status = 'checking' WHERE claim_id = ?").run(claimId)
    const blocked = await built.app.inject({ method: 'POST', url: `/api/cobuild/claims/${claimId}/release`, headers: { cookie } })
    expect(blocked.statusCode).toBe(409)
    built.db.raw.prepare("UPDATE cobuild_submissions SET status = 'check_failed' WHERE claim_id = ?").run(claimId)
    const res = await built.app.inject({ method: 'POST', url: `/api/cobuild/claims/${claimId}/release`, headers: { cookie } })
    expect(res.statusCode, res.body).toBe(200)
    expect(built.db.task(sideTask)?.cobuild_claim_id).toBeNull()
    expect(built.db.task(sideTask)?.status).not.toBe('queued')
    expect((built.db.raw.prepare('SELECT status FROM cobuild_cards WHERE id = ?').get(cardA) as { status: string }).status).toBe('open')
    expect((await stat(path.join(dir, 'public/index.html'))).isFile()).toBe(true)
    const again = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards/${cardA}/claim`, headers: { cookie } })
    expect(again.statusCode, again.body).toBe(201)
  })
})
