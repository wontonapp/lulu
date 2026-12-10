import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
let user: string
let official: string
let buildId: string
let pageTask: string
let card: string
let bob: string
let secondTask = ''
let secondSubmission = ''

const fake = {
  sandboxHeaders: () => ({ 'x-sandbox-key': 'k' }),
  async destroy() {},
  async pause() {},
  async run(input: { taskId: string; userId: string; command: string; cwd?: string; timeoutMs?: number; env?: Record<string, string> }) {
    const dir = built.tasks.deps.paths.task(input.userId, input.taskId)
    const command = input.command.replaceAll('/task', dir)
    try {
      const result = await run('bash', ['-lc', command], { cwd: input.cwd ? path.join(dir, input.cwd) : dir, env: { ...process.env, ...input.env }, timeout: input.timeoutMs })
      return { exitCode: 0, stdout: result.stdout, stderr: result.stderr, mode: 'sandboxd', timedOut: false }
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string; killed?: boolean }
      return { exitCode: failure.code ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', mode: 'sandboxd', timedOut: failure.killed === true }
    }
  },
  async browserAction(_t: string, _u: string, action: string) {
    if (action === 'open') return { status: 200, title: '棋', url: 'http://x' }
    if (action === 'metrics') return { title: '棋', text: '棋盘', scrollWidth: 390 }
    return { png: 'iVBORw0KGgo=' }
  },
} as unknown as ExecClient

async function waitStatus(id: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const status = built.db.task(id)?.status
    if (status === 'done' || status === 'failed') return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('task did not settle')
}

async function register(name: string): Promise<string> {
  const res = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: name, password: 'password-123' } })
  return res.json().user.id as string
}

async function submit(claimUser: string, taskId: string, body: string): Promise<string> {
  await writeFile(path.join(built.tasks.deps.paths.task(claimUser, taskId), 'public/index.html'), `<html><body>${body}</body></html>`)
  const res = await built.cobuild.submit({ id: claimUser }, taskId, { description: body })
  return (res as { submissionId: string }).submissionId
}

async function reviewing(submissionId: string): Promise<void> {
  built.db.raw.prepare("UPDATE cobuild_submissions SET status = 'reviewing', review_task_id = 'rv' WHERE id = ?").run(submissionId)
}

beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-merge-'))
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
    },
    exec: fake,
    logger: false,
  })
  await built.app.ready()
  apps.push(built)
  built.cobuild.deps.onSubmit = () => undefined
  user = await register('alice')
  bob = await register('bob')
  official = (built.db.raw.prepare("SELECT id FROM users WHERE system_kind = 'official_lulu'").get() as { id: string }).id
  buildId = 'b1'
  pageTask = 'ptask'
  built.db.raw
    .prepare("INSERT INTO cobuilds (id, title, brief, mode, opens_at, status, card_md, page_task_id, official_id, created_at, updated_at) VALUES (?, '一起下棋', '', 'long', 0, 'live', '目标：做棋', ?, ?, 0, 0)")
    .run(buildId, pageTask, official)
  built.db.raw.prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, core, points, created_at) VALUES ('c1', ?, ?, 'feature', '加提示', '提示', '能提示', '[\"public/**\"]', 'open', 1, 1, 0)").run(buildId, user)
  card = 'c1'
  const template = path.join(built.config.storageRoot, 'cobuild', buildId, 'template')
  await mkdir(path.join(template, 'public'), { recursive: true })
  await writeFile(path.join(template, 'public/index.html'), '<html><body>棋盘</body></html>')
  await run('git', ['init', '-q', '-b', 'main'], { cwd: template })
  await run('git', ['config', 'user.email', 'a@b'], { cwd: template })
  await run('git', ['config', 'user.name', 'a'], { cwd: template })
  await run('git', ['add', '-A'], { cwd: template })
  await run('git', ['commit', '-qm', 'base'], { cwd: template })
  built.db.createTask({ id: pageTask, userId: official, title: '共建页', prompt: '', status: 'done' })
  await built.tasks.deps.storage!.createTask(official, pageTask)
  built.db.createTask({ id: 'rtask', userId: official, title: '审核', prompt: '', status: 'done' })
  built.db.raw.prepare("UPDATE tasks SET cobuild_role = 'lead' WHERE id = 'rtask'").run()
  built.db.raw.prepare("UPDATE cobuilds SET lead_task_id = 'rtask' WHERE id = ?").run(buildId)
  built.db.createTask({ id: 'rv', userId: official, title: '审核', prompt: '', status: 'done' })
  built.db.raw.prepare("UPDATE tasks SET cobuild_role = 'review' WHERE id = 'rv'").run()
  await writeFile(path.join(built.tasks.deps.paths.task(official, pageTask), 'public/index.html'), '<html><body>开局</body></html>')
  await built.tasks.deps.storage!.snapshot(official, pageTask, 'x').catch(() => undefined)
  await built.tasks.deps.preview.publish(official, pageTask)
})

afterAll(async () => {
  for (const app of apps) await app.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

describe('merge/rollback/votes', () => {
  let firstMerge: string
  let firstSubmission: string
  let firstTask: string

  it('merges onto the shared page and marks the card done', async () => {
    built.db.raw.prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES ('c2', ?, ?, 'feature', '加悔棋', '悔棋', '能悔', '[\"public/**\"]', 'open', 0)").run(buildId, bob)
    const other = await built.cobuild.claim({ id: bob } as never, buildId, 'c2')
    secondTask = other.sideTaskId
    await waitStatus(secondTask)
    secondSubmission = await submit(bob, secondTask, '另一份')
    const claimed = await built.cobuild.claim({ id: user } as never, buildId, card)
    firstTask = claimed.sideTaskId
    await waitStatus(firstTask)
    firstSubmission = await submit(user, firstTask, '加了提示')
    await reviewing(firstSubmission)
    const submitted = built.db.raw.prepare('SELECT head_commit FROM cobuild_submissions WHERE id = ?').get(firstSubmission) as { head_commit: string }
    const taskDir = built.tasks.deps.paths.task(user, firstTask)
    await writeFile(path.join(taskDir, 'public/extra.html'), '<html>extra</html>')
    await run('git', ['-C', taskDir, 'add', 'public/extra.html'])
    await run('git', ['-C', taskDir, 'commit', '-qm', 'extra'])
    const merged = await built.cobuild.merge(firstSubmission, 'rv', '加提示') as { mergeId: string; pageVersion: number }
    const mergeRow = built.db.raw.prepare('SELECT commit_sha FROM cobuild_merges WHERE id = ?').get(merged.mergeId) as { commit_sha: string }
    const parents = (await run('git', ['-C', path.join(built.config.storageRoot, 'cobuild', buildId, 'template'), 'rev-list', '--parents', '-n', '1', mergeRow.commit_sha])).stdout.split(' ')
    expect(parents).toContain(submitted.head_commit)
    expect(merged.pageVersion).toBe(2)
    firstMerge = merged.mergeId
    const page = built.db.raw.prepare('SELECT current_version FROM pages WHERE task_id = ?').get(pageTask) as { current_version: number }
    expect(page.current_version).toBe(2)
    expect((built.db.raw.prepare('SELECT status FROM cobuild_cards WHERE id = ?').get(card) as { status: string }).status).toBe('done')
    expect((built.db.raw.prepare('SELECT progress_points FROM cobuilds WHERE id = ?').get(buildId) as { progress_points: number }).progress_points).toBe(1)
    expect(built.db.raw.prepare('SELECT kind FROM cobuild_titles WHERE user_id = ?').all(user)).toContainEqual({ kind: 'first' })
    await built.cobuild.nextStep(buildId, 'rtask', '下一步：加音效')
    expect((built.db.raw.prepare('SELECT hall_next FROM cobuilds WHERE id = ?').get(buildId) as { hall_next: string }).hall_next).toBe('下一步：加音效')
  })

  it('returns a conflict when the submission is based on an old version', async () => {
    await reviewing(secondSubmission)
    const result = await built.cobuild.merge(secondSubmission, 'rv') as { conflict?: boolean }
    expect(result.conflict).toBe(true)
    void secondTask
  })

  it('rolls a merge back and republishes', async () => {
    const result = await built.cobuild.rollback(firstMerge, '测试回滚') as { reverted: boolean; pageVersion: number }
    expect(result.reverted).toBe(true)
    expect(result.pageVersion).toBe(3)
    expect((built.db.raw.prepare('SELECT reverted_at FROM cobuild_merges WHERE id = ?').get(firstMerge) as { reverted_at: number }).reverted_at).toBeGreaterThan(0)
    expect((built.db.raw.prepare('SELECT status FROM cobuild_cards WHERE id = ?').get(card) as { status: string }).status).toBe('done')
    void firstTask
    void firstSubmission
  })

  it('reports auto-rollback and can restore after review', async () => {
    built.db.raw.prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES ('c5', ?, ?, 'feature', '加音效', '音效', '有声', '[\"public/**\"]', 'open', 0)").run(buildId, user)
    const claimed = await built.cobuild.claim({ id: user } as never, buildId, 'c5')
    await waitStatus(claimed.sideTaskId)
    const submission = await submit(user, claimed.sideTaskId, '加音效')
    await reviewing(submission)
    const merged = await built.cobuild.merge(submission, 'rv') as { mergeId: string }
    const reported = await built.cobuild.reportAbuse(bob, submission, '文件太大') as { rolledBack: boolean }
    expect(reported.rolledBack).toBe(true)
    const abuse = built.db.raw.prepare('SELECT * FROM cobuild_abuse WHERE submission_id = ?').get(submission) as { id: string; status: string }
    expect(abuse.status).toBe('reverted')
    const admin = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id
    await built.cobuild.deps.abuse!.resolve(admin, abuse.id, true, '核实后恢复')
    expect((built.db.raw.prepare('SELECT status FROM cobuild_submissions WHERE id = ?').get(submission) as { status: string }).status).toBe('merged')
    expect((built.db.raw.prepare('SELECT status FROM cobuild_abuse WHERE id = ?').get(abuse.id) as { status: string }).status).toBe('restored')
    void merged
  })

  it('applies a vote and awards the champion', async () => {
    built.db.raw.prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES ('c3', ?, ?, 'feature', '加计时', '计时', '能计时', '[\"public/**\"]', 'proposed', 0)").run(buildId, user)
    const vote = built.cobuild.openVote(buildId, { kind: 'next', options: [{ id: 'a', label: '加悔棋', description: '先做悔棋' }, { id: 'b', label: '加计时', description: '先做计时' }] }) as { id: string }
    for (let i = 0; i < 5; i += 1) {
      const voter = await register(`voter${i}`)
      built.cobuild.ballot(vote.id, voter, 'b')
    }
    const closed = await built.cobuild.closeVote(vote.id) as { winner: string; official: boolean }
    expect(closed.winner).toBe('b')
    expect(closed.official).toBe(false)
    const rows = built.db.raw.prepare('SELECT * FROM cobuild_ballots WHERE vote_id = ?').all(vote.id)
    expect(rows).toHaveLength(5)
  })

  it('reverts today’s merges on ban and closes with a finale title', async () => {
    built.db.raw.prepare("INSERT INTO cobuild_cards (id, build_id, proposer_id, type, title, goal, acceptance, paths, status, created_at) VALUES ('c4', ?, ?, 'feature', '加音效', '音效', '有声', '[\"public/**\"]', 'open', 0)").run(buildId, user)
    const claimed = await built.cobuild.claim({ id: user } as never, buildId, 'c4')
    await waitStatus(claimed.sideTaskId)
    const submission = await submit(user, claimed.sideTaskId, '合并后封号')
    await reviewing(submission)
    const merged = await built.cobuild.merge(submission, 'rv') as { mergeId: string }
    await built.cobuild.onBan(user)
    expect((built.db.raw.prepare('SELECT reverted_at FROM cobuild_merges WHERE id = ?').get(merged.mergeId) as { reverted_at: number }).reverted_at).toBeGreaterThan(0)
    await built.cobuild.close(buildId, '测试收官')
    expect((built.db.raw.prepare('SELECT status FROM cobuilds WHERE id = ?').get(buildId) as { status: string }).status).toBe('closed')
    expect(built.db.raw.prepare('SELECT kind FROM cobuild_titles WHERE user_id = ?').all(user)).toContainEqual({ kind: 'finale' })
  })
})
