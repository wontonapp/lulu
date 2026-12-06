import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const run = promisify(execFile)
const apps: BuiltApp[] = []
const dirs: string[] = []
let built: BuiltApp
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
  await run('git', ['init', '-q'], { cwd: template })
  await run('git', ['add', '.'], { cwd: template })
  await run('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'fixture'], { cwd: template })
  return template
}

describe('opening a build', () => {
  it('imports the starter, publishes v1 and creates an opening task', async () => {
    const admin = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id
    const cards = JSON.parse(await readFile(path.join(starter, 'cards.json'), 'utf8')) as Record<string, unknown>[]
    const buildId = 'b-open'
    await stage(buildId)
    const made = await built.cobuild.open(admin, { title: '一起下棋', brief: '做棋', mode: 'timed', durationMinutes: 120, cards }, buildId)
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
    const admin = (built.db.raw.prepare("SELECT id FROM users WHERE username = 'admin'").get() as { id: string }).id
    const cards = JSON.parse(await readFile(path.join(starter, 'cards.json'), 'utf8')) as Record<string, unknown>[]
    const buildId = 'b-open2'
    await stage(buildId)
    await expect(built.cobuild.open(admin, { title: '少卡', brief: '', mode: 'long', cards: cards.slice(0, 3) }, buildId)).rejects.toThrow(/核心卡/)
    void run
  })
})
