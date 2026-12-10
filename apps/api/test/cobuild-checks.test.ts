import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import type { ExecClient } from '../src/exec.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  createToolRegistry: () => ({ build: () => ({}), register: () => ({}), replace: () => ({}), chars: () => 4_500, wrapProvider: () => ({}) }),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const run = promisify(execFile)
const apps: BuiltApp[] = []
const dirs: string[] = []
let built: BuiltApp
let cookie: string
let userId: string
let sideTask: string
let claimId: string
let testFails = false
let testHangs = false

const fake = {
  sandboxHeaders: () => ({ 'x-sandbox-key': 'k' }),
  async destroy() {},
  async pause() {},
  async run(input: { taskId: string; userId: string; command: string; cwd?: string; timeoutMs?: number; signal?: AbortSignal }) {
    if (testFails && input.command.includes('node --test')) return { exitCode: 1, stdout: 'not ok 1', stderr: '', mode: 'sandboxd', timedOut: false }
    if (testHangs && input.command.includes('node --test')) {
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ exitCode: 1, stdout: 'hung', stderr: '', mode: 'sandboxd', timedOut: true }), 5_000)
        input.signal?.addEventListener('abort', () => {
          clearTimeout(timer)
          resolve({ exitCode: 1, stdout: 'hung', stderr: '', mode: 'sandboxd', timedOut: true })
        }, { once: true })
      })
    }
    const dir = built.tasks.deps.paths.task(input.userId, input.taskId)
    const command = input.command.replaceAll('/task', dir)
    try {
      const result = await run('bash', ['-lc', command], { cwd: input.cwd ? path.join(dir, input.cwd) : dir, timeout: input.timeoutMs })
      return { exitCode: 0, stdout: result.stdout, stderr: result.stderr, mode: 'sandboxd', timedOut: false }
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; killed?: boolean }
      return { exitCode: failure.code ?? 1, stdout: failure.stdout ?? '', stderr: '', mode: 'sandboxd', timedOut: failure.killed === true }
    }
  },
  async browserAction(_taskId: string, _userId: string, action: string) {
    if (action === 'open') return { status: 200, title: '棋', url: 'http://x' }
    if (action === 'metrics') return { title: '棋', text: '棋盘 e2', scrollWidth: 390 }
    return { png: 'iVBORw0KGgo=' }
  },
} as unknown as ExecClient

async function waitStatus(id: string, wanted: string[]): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    const status = (built.db.raw.prepare('SELECT status FROM cobuild_submissions WHERE id = ?').get(id) as { status: string } | undefined)?.status
    if (status && wanted.includes(status)) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('submission did not settle')
}

beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-checks-'))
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
      cobuildMaxAttempts: 20,
    },
    exec: fake,
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  const registered = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'alice', password: 'password-123' } })
  cookie = String(registered.headers['set-cookie']).split(';')[0]!
  userId = registered.json().user.id as string
  const buildId = 'b1'
  built.db.raw
    .prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, card_md, created_at, updated_at) VALUES (?, '一起下棋', '', 'long', 0, 'live', '目标：做棋', 0, 0)")
    .run(buildId)
  built.db.raw
    .prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES ('c1', ?, ?, 'bugfix', '加提示', '提示可走格', '高亮正确', '[\"public/**\",\"tests/**\",\"package.json\"]', 'open', 0)")
    .run(buildId, userId)
  const template = path.join(built.config.storageRoot, 'cobuild', buildId, 'template')
  await mkdir(path.join(template, 'public'), { recursive: true })
  await mkdir(path.join(template, 'tests'), { recursive: true })
  await writeFile(path.join(template, 'public/index.html'), '<html><body>棋盘</body></html>')
  await writeFile(path.join(template, 'tests/a.test.js'), "import test from 'node:test'\ntest('x', () => {})\n")
  await writeFile(path.join(template, 'package.json'), '{"type":"module"}')
  await run('git', ['init', '-q', '-b', 'main'], { cwd: template })
  await run('git', ['config', 'user.email', 'a@b'], { cwd: template })
  await run('git', ['config', 'user.name', 'a'], { cwd: template })
  await run('git', ['add', '-A'], { cwd: template })
  await run('git', ['commit', '-qm', 'base'], { cwd: template })
  const claimed = await built.app.inject({ method: 'POST', url: `/api/cobuild/${buildId}/cards/c1/claim`, headers: { cookie } })
  expect(claimed.statusCode, claimed.body).toBe(201)
  sideTask = claimed.json().sideTaskId as string
  claimId = claimed.json().claimId as string
})

afterAll(async () => {
  for (const app of apps) await app.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('checks', () => {
  it('runs the checks, mints a candidate and opens a restricted review', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await writeFile(path.join(dir, 'public/index.html'), '<html><body>棋盘 e2</body></html>')
    const res = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '加了提示' } })
    expect(res.statusCode, res.body).toBe(202)
    const id = res.json().submissionId as string
    await waitStatus(id, ['reviewing', 'check_failed'])
    const row = built.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(id) as Record<string, unknown>
    expect(row.status, JSON.stringify(built.db.raw.prepare('SELECT * FROM cobuild_checks WHERE submission_id = ?').all(id))).toBe('reviewing')
    expect(String(row.preview_key)).toMatch(/^c-/)
    const map = JSON.parse(await readFile(built.config.previewMapPath, 'utf8')) as Record<string, { upstream: string }>
    expect(map[String(row.preview_key)]!.upstream).toContain('archive:')
    const review = built.db.task(String(row.review_task_id))!
    expect(review.toolset).toBe('cobuild-review')
    expect(review.cobuild_role).toBe('review')
    expect(JSON.parse(review.model_snapshot!)).toMatchObject({ kind: 'config' })
    const detail = await built.app.inject({ method: 'GET', url: `/api/cobuild/submissions/${id}`, headers: { cookie } })
    expect(detail.json().diff).toContain('棋盘 e2')
    expect(claimId).toBeTruthy()
  })

  it('keeps existing tests and package files read-only', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await writeFile(path.join(dir, 'tests/a.test.js'), "import test from 'node:test'\ntest('y', () => {})\n")
    const modified = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '改测试' } })
    expect(modified.statusCode, modified.body).toBe(403)
    expect(modified.json().error.code).toBe('protected')
    await writeFile(path.join(dir, 'tests/a.test.js'), "import test from 'node:test'\ntest('x', () => {})\n")
    await writeFile(path.join(dir, 'package.json'), '{"type":"module","x":1}')
    const pkg = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '改包' } })
    expect(pkg.statusCode, pkg.body).toBe(403)
    expect(pkg.json().error.code).toBe('protected')
    await writeFile(path.join(dir, 'package.json'), '{"type":"module"}')
  })

  it('requires IP hosts and rejects reserved ports', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await writeFile(path.join(dir, 'public/.artifact.json'), JSON.stringify({ capabilities: { network: { origins: ['http://example.com'] } } }))
    const host = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '域名' } })
    expect(host.statusCode, host.body).toBe(202)
    const first = host.json().submissionId as string
    await waitStatus(first, ['reviewing', 'check_failed'])
    const firstStep = built.db.raw.prepare("SELECT status FROM cobuild_checks WHERE submission_id = ? AND step = 'network'").get(first) as { status: string }
    expect(firstStep.status).toBe('fail')

    await writeFile(path.join(dir, 'public/.artifact.json'), JSON.stringify({ capabilities: { network: { origins: ['http://192.0.2.10:3020'] } } }))
    const port = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '保留端口' } })
    const second = port.json().submissionId as string
    await waitStatus(second, ['reviewing', 'check_failed'])
    const secondStep = built.db.raw.prepare("SELECT status FROM cobuild_checks WHERE submission_id = ? AND step = 'network'").get(second) as { status: string }
    expect(secondStep.status).toBe('fail')

    await writeFile(path.join(dir, 'public/.artifact.json'), JSON.stringify({ capabilities: { network: { origins: ['https://192.0.2.10:3999'] } } }))
    const ok = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '合法地址' } })
    expect(ok.statusCode, ok.body).toBe(202)
    await waitStatus(ok.json().submissionId as string, ['reviewing', 'check_failed'])
    const okRow = built.db.raw.prepare('SELECT status FROM cobuild_submissions WHERE id = ?').get(ok.json().submissionId as string) as { status: string }
    expect(okRow.status).toBe('reviewing')
  })

  it('times out a hanging test without publishing', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await writeFile(path.join(dir, 'public/index.html'), '<html><body>超时</body></html>')
    testHangs = true
    const before = built.config.cobuildTestTimeoutMs
    built.config.cobuildTestTimeoutMs = 500
    try {
      const res = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '卡住' } })
      expect(res.statusCode, res.body).toBe(202)
      await waitStatus(res.json().submissionId as string, ['reviewing', 'check_failed'])
      const row = built.db.raw.prepare('SELECT status, preview_key FROM cobuild_submissions WHERE id = ?').get(res.json().submissionId as string) as { status: string; preview_key: string | null }
      expect(row.status).toBe('check_failed')
      expect(row.preview_key).toBeNull()
    } finally {
      testHangs = false
      built.config.cobuildTestTimeoutMs = before
    }
  })

  it('rejects an outside path before queuing a check', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await writeFile(path.join(dir, 'outside.txt'), 'x')
    const res = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '越界' } })
    expect(res.statusCode, res.body).toBe(403)
    expect(res.json().error.code).toBe('outside_scope')
    await rm(path.join(dir, 'outside.txt'))
  })


  it('does not mint a preview when the tests fail', async () => {
    const dir = built.tasks.deps.paths.task(userId, sideTask)
    await writeFile(path.join(dir, 'public/fail.test.js'), "import test from 'node:test'\ntest('x', () => { throw new Error('x') })\n")
    testFails = true
    try {
      const res = await built.app.inject({ method: 'POST', url: '/api/cobuild/submissions', headers: { cookie }, payload: { sideTaskId: sideTask, description: '测试挂了' } })
      expect(res.statusCode, res.body).toBe(202)
      const id = res.json().submissionId as string
      await waitStatus(id, ['reviewing', 'check_failed'])
      const row = built.db.raw.prepare('SELECT * FROM cobuild_submissions WHERE id = ?').get(id) as { status: string; preview_key: string | null }
      expect(row.status).toBe('check_failed')
      expect(row.preview_key).toBeNull()
      const step = built.db.raw.prepare("SELECT status FROM cobuild_checks WHERE submission_id = ? AND step = 'test'").get(id) as { status: string }
      expect(step.status).toBe('fail')
      const notice = built.db.raw.prepare("SELECT title FROM notifications WHERE user_id = ? AND kind = 'cobuild_check_failed'").get(userId) as { title: string }
      expect(notice.title).toBe('共建提交检查没过')
      expect(row).toHaveProperty('status')
    } finally {
      testFails = false
    }
  })
})
