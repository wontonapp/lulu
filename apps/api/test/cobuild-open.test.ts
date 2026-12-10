import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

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
const fake = {
  sandboxHeaders: () => ({ 'x-sandbox-key': 'k' }),
  async destroy() {},
  async pause() {},
  async run(input: { taskId: string; userId: string; command: string; timeoutMs?: number }) {
    const command = input.command
      .replaceAll('/storage', built.config.storageRoot)
      .replaceAll('/task', built.tasks.deps.paths.task(input.userId, input.taskId))
    try {
      const result = await run('bash', ['-lc', command], { cwd: built.config.storageRoot, timeout: input.timeoutMs })
      return { exitCode: 0, stdout: result.stdout, stderr: result.stderr, mode: 'sandboxd', timedOut: false }
    } catch (error) {
      const failure = error as { code?: number; stdout?: string; stderr?: string; killed?: boolean }
      return { exitCode: failure.code ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', mode: 'sandboxd', timedOut: failure.killed === true }
    }
  },
} as unknown as import('../src/exec.js').ExecClient
const starter = path.join(import.meta.dirname, 'fixtures/cobuild-starter')

beforeAll(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cobuild-open-'))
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
})

afterAll(async () => {
  for (const app of apps) await app.app.close().catch(() => undefined)
  for (const dir of dirs) await rm(dir, { recursive: true, force: true })
})

async function stage(buildId: string): Promise<string> {
  const template = path.join(built.config.storageRoot, 'cobuild', buildId, 'template')
  await mkdir(path.dirname(template), { recursive: true })
  await cp(starter, template, { recursive: true })
  await run('git', ['init', '-q', '-b', 'main'], { cwd: template })
  await run('git', ['add', '.'], { cwd: template })
  await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'fixture'], { cwd: template })
  return template
}

describe('opening a build', () => {
  it('imports the starter, publishes v1 and creates an opening task', async () => {
    const cards = JSON.parse(await readFile(path.join(starter, 'cards.json'), 'utf8')) as Record<string, unknown>[]
    const buildId = 'b-open'
    await stage(buildId)
    const made = await built.cobuild.open({ title: '一起下棋', brief: '做棋', mode: 'timed', durationMinutes: 120, cards }, buildId)
    expect(made.buildId).toBe(buildId)
    const row = built.db.raw.prepare('SELECT * FROM cobuilds WHERE id = ?').get(buildId) as Record<string, unknown>
    expect(row.status).toBe('draft')
    expect(row.card_md).toContain('国际象棋')
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM cobuild_cards WHERE build_id = ?').get(buildId) as { n: number }).n).toBe(cards.length)
    const page = built.db.raw.prepare('SELECT * FROM pages WHERE task_id = ?').get(String(row.page_task_id)) as { current_version: number; id: string }
    expect(page.current_version).toBe(1)
    expect(built.db.activeShare(page.id)?.token).toBeTruthy()
    const task = built.db.task(String(row.open_task_id))!
    expect(task.toolset).toBe('cobuild-lead')
    expect(task.cobuild_role).toBe('open')
    expect(built.db.raw.prepare('SELECT * FROM cobuild_model_uses WHERE build_id = ?').get(buildId)).toBeTruthy()
    await built.cobuild.openCheck(task.id)
    expect((built.db.raw.prepare('SELECT status FROM cobuilds WHERE id = ?').get(buildId) as { status: string }).status).toBe('live')
  })

  it('refuses a template with too few core cards', async () => {
    const cards = JSON.parse(await readFile(path.join(starter, 'cards.json'), 'utf8')) as Record<string, unknown>[]
    const buildId = 'b-open2'
    await stage(buildId)
    await expect(built.cobuild.open({ title: '少卡', brief: '', mode: 'long', cards: cards.slice(0, 3) }, buildId)).rejects.toThrow(/核心卡/)
    void run
  })

  it('runs the template in a sandbox and leaves no draft on failure', async () => {
    const cards = JSON.parse(await readFile(path.join(starter, 'cards.json'), 'utf8')) as Record<string, unknown>[]
    const buildId = 'b-open3'
    const template = await stage(buildId)
    await writeFile(path.join(template, 'public/broken.test.js'), "import test from 'node:test'\ntest('x', () => { throw new Error('x') })\n")
    await run('git', ['-C', template, 'add', '.'], { cwd: template })
    await run('git', ['-C', template, '-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'broken'], { cwd: template })
    await expect(built.cobuild.open({ title: '坏模板', brief: '', mode: 'long', cards }, buildId)).rejects.toThrow(/模板测试没过/)
    expect(built.db.raw.prepare('SELECT id FROM cobuilds WHERE id = ?').get(buildId)).toBeUndefined()
    expect(built.db.raw.prepare('SELECT COUNT(*) AS n FROM projects WHERE name = ?').get('坏模板') as { n: number }).toEqual({ n: 0 })
  })
})
