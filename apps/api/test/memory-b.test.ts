import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { Db } from '../src/db.js'
import { applyFromSummary } from '../src/memory-summary.js'
import { containsSecret, looksSimilar, mergeAutoMemories, rememberFact } from '../src/memory.js'

vi.mock('../src/agent.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/agent.js')>()),
  runTurn: async (input: { hooks: { setFinished(summary: string): void } }) => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    input.hooks.setFinished('done')
    return { status: 'done', hitLimit: false, usage: { inputTokens: 10, outputTokens: 2 } }
  },
}))

function cookieOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header
  return (raw ?? '').split(';')[0] ?? ''
}

const dirs: string[] = []
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function build(): Promise<Db> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-memory-b-'))
  dirs.push(dir)
  const db = new Db(path.join(dir, 'test.db'))
  db.createUser({ id: 'u', username: 'u', displayName: 'u', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
  db.raw.prepare('UPDATE users SET memory_enabled = 1 WHERE id = ?').run('u')
  db.createTask({ id: 't', userId: 'u', kind: 'main', title: '', prompt: '', status: 'done' })
  return db
}

describe('sensitive facts', () => {
  it('spots keys, ids, phones and passwords', () => {
    expect(containsSecret('我的身份证号是 11010519491231002X')).toBe(true)
    expect(containsSecret('key 是 sk-abc123456789')).toBe(true)
    expect(containsSecret('手机号 13800138000')).toBe(true)
    expect(containsSecret('银行卡 4111111111111111')).toBe(true)
    expect(containsSecret('密码是 hunter2')).toBe(true)
    expect(containsSecret('每周四交周报')).toBe(false)
  })

  it('does not store a user-asked fact that carries a secret', async () => {
    const db = await build()
    expect(rememberFact(db, { userId: 'u', taskId: 't', messageId: null, text: '我的身份证号是 11010519491231002X', scope: 'about_me' })).toBeNull()
    expect(rememberFact(db, { userId: 'u', taskId: 't', messageId: null, text: 'key 是 sk-abc123456789', scope: 'about_me' })).toBeNull()
    expect(rememberFact(db, { userId: 'u', taskId: 't', messageId: null, text: '每周四交周报', scope: 'about_me' })?.row.text).toBe('每周四交周报')
  })

  it('filters summary facts with secrets', async () => {
    const db = await build()
    const text = ['1. 用户明确说过的约定和边界', '- 身份证 11010519491231002X', '- 每周四交周报', '4. 称呼和说话方式', '- key 是 sk-abc123456789'].join('\n')
    const saved = applyFromSummary(db, { id: 't', user_id: 'u', kind: 'main', project_id: null, cobuild_claim_id: null, cobuild_role: null, memory_off: 0 }, text, { userId: 'u', visitor: false, agentCheck: false })
    expect(saved).toBe(1)
    expect(db.memories('u').map((row) => row.text)).toEqual(['每周四交周报'])
  })
})

describe('cursor', () => {
  it('never moves backwards', async () => {
    const db = await build()
    db.memoryExtractedTo('t', 6)
    db.memoryExtractedTo('t', 5)
    expect(db.task('t')?.memory_extracted_seq).toBe(6)
  })
})

describe('merge dedupe', () => {
  it('keeps one of two near-identical auto facts and never touches user_said', async () => {
    const db = await build()
    db.addMemory({ id: 'a', userId: 'u', text: '每周四要交周报给组长', origin: 'auto', scope: 'about_me' })
    db.addMemory({ id: 'b', userId: 'u', text: '每周四要交周报给组长。', origin: 'auto', scope: 'about_me' })
    db.addMemory({ id: 'c', userId: 'u', text: '天天喝咖啡', origin: 'user_said', scope: 'about_me' })
    db.addMemory({ id: 'd', userId: 'u', text: '天天喝咖啡。', origin: 'auto', scope: 'about_me' })
    expect(looksSimilar('每周四要交周报给组长', '每周四要交周报给组长。')).toBe(true)
    const removed = mergeAutoMemories(db, 'u')
    expect(removed).toBe(2)
    expect(db.memories('u').map((row) => row.text).sort()).toEqual(['天天喝咖啡', '每周四要交周报给组长。'].sort())
  })
})

describe('idle extraction', () => {
  it('mines only the owner, once per batch, and filters secrets', async () => {
    const { mkdtemp: mk } = await import('node:fs/promises')
    const { writeFile: wf } = await import('node:fs/promises')
    const { buildApp } = await import('../src/app.js')
    const dir = await mk(path.join(os.tmpdir(), 'atelier-memory-idle-'))
    dirs.push(dir)
    const passwordFile = path.join(dir, 'admin-password')
    await wf(passwordFile, 'admin-password-1')
    let replies = 0
    const built = await buildApp({
      config: {
        dataDir: path.join(dir, 'data'),
        storageRoot: path.join(dir, 'storage'),
        artifactsDir: path.join(dir, 'artifacts'),
        dbPath: path.join(dir, 'test.db'),
        sessionSecret: 's',
        previewSecret: 'p',
        apiKey: 'k',
        adminPasswordFile: passwordFile,
        modelApiKey: 'x',
        memoryIdleMs: 100,
      },
      logger: false,
      memoryExtractor: async () => {
        replies += 1
        return JSON.stringify(['每周四交周报', '身份证 11010519491231002X', '天天喝咖啡'])
      },
    })
    await built.app.ready()
    closers.push(async () => { await built.app.close().catch(() => undefined) })
    const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
    const admin = cookieOf(login.headers['set-cookie'])
    const reg = await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username: 'alice', password: 'password-123' } })
    expect(reg.statusCode).toBe(201)
    const al = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'password-123' } })
    const alice = cookieOf(al.headers['set-cookie'])
    const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: alice } })).json() as { user: { id: string } }
    built.db.raw.prepare('UPDATE users SET memory_enabled = 1 WHERE id = ?').run(me.user.id)
    const task = built.db.ensureMainTask(me.user.id)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie: alice }, payload: { text: '记住这些' } })
    const until = async (check: () => boolean): Promise<void> => {
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline) { if (check()) return; await new Promise((r) => setTimeout(r, 20)) }
      throw new Error('condition not reached')
    }
    await until(() => built.db.memories(me.user.id).length === 2)
    expect(built.db.memories(me.user.id).map((row) => row.text).sort()).toEqual(['天天喝咖啡', '每周四交周报'].sort())
    expect(built.db.task(task.id)?.memory_extracted_seq).toBeGreaterThan(0)
    // 再等一轮不会重复抽同一批。
    await new Promise((r) => setTimeout(r, 300))
    expect(built.db.memories(me.user.id)).toHaveLength(2)
    expect(replies).toBe(1)
  })
})

describe('extractor replies', () => {
  it('keeps numeric starts, unwraps fences and tolerates a trailing comma', async () => {
    const { factsFromReply } = await import('../src/memory-extract.js')
    expect(factsFromReply('```json\n[]\n```')).toEqual([])
    expect(factsFromReply('```json\n["1995年出生","3D打印爱好者","10点前睡觉"]\n```')).toEqual(['1995年出生', '3D打印爱好者', '10点前睡觉'])
    expect(factsFromReply('[\n  "每周四交周报",\n]')).toEqual(['每周四交周报'])
    expect(factsFromReply('```json\n["a1","a2","a3","a4","a5","a6","a7","a8","a9"]\n```')).toHaveLength(8)
    expect(factsFromReply('```\n- 无\n- 每周三开会\n```')).toEqual(['每周三开会'])
  })
})

describe('similarity guards', () => {
  it('does not merge negation or a short fact into a long one', async () => {
    expect(looksSimilar('喜欢喝咖啡', '不喜欢喝咖啡')).toBe(false)
    expect(looksSimilar('用 Mac', '在 Mac 上用 VS Code 写 Rust')).toBe(false)
    expect(looksSimilar('每周四交周报', '每周四交周报。')).toBe(true)
  })

  it('keeps long opposite and different-day facts apart', () => {
    expect(looksSimilar('每天早上在公司食堂吃早饭的时候喜欢喝无糖热美式', '每天早上在公司食堂吃早饭的时候不喜欢喝无糖热美式')).toBe(false)
    expect(looksSimilar('I like drinking coffee every morning before work starts', 'I do not like drinking coffee every morning before work starts')).toBe(false)
    expect(looksSimilar('每周四下午三点在三号会议室参加产品研发技术架构评审周例会', '每周五下午三点在三号会议室参加产品研发技术架构评审周例会')).toBe(false)
  })

  it('still merges after a user_said fact is older than a new auto fact', async () => {
    const db = await build()
    db.addMemory({ id: 'a', userId: 'u', text: '每周四交周报', origin: 'user_said' })
    db.addMemory({ id: 'b', userId: 'u', text: '每周四交周报。', origin: 'auto' })
    db.raw.prepare('UPDATE memories SET updated_at = updated_at - 3600000 WHERE id = ?').run('a')
    expect(mergeAutoMemories(db, 'u')).toBe(1)
    expect(db.memories('u').map((row) => row.id)).toEqual(['a'])
  })

  it('never merges across scopes and keeps permanent over temporary', async () => {
    const db = await build()
    db.addMemory({ id: 'a', userId: 'u', text: '喜欢手冲咖啡', origin: 'auto', scope: 'about_me' })
    db.addMemory({ id: 'h', userId: 'u', text: '喜欢手冲咖啡', origin: 'user_said', scope: 'heard' })
    db.addMemory({ id: 'tmp', userId: 'u', text: '喜欢手冲咖啡', origin: 'auto', scope: 'about_me', expiresAt: Date.now() + 86_400_000 })
    mergeAutoMemories(db, 'u')
    expect(db.memories('u').map((row) => row.id).sort()).toEqual(['a', 'h', 'tmp'])
  })
})

async function chatApp(options: { idle?: number; extractor?: (prompt: string) => Promise<string> } = {}) {
  const { mkdtemp: mk } = await import('node:fs/promises')
  const { writeFile: wf } = await import('node:fs/promises')
  const { buildApp } = await import('../src/app.js')
  const dir = await mk(path.join(os.tmpdir(), 'atelier-memory-chat-'))
  dirs.push(dir)
  const passwordFile = path.join(dir, 'admin-password')
  await wf(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'), sessionSecret: 's', previewSecret: 'p', apiKey: 'k', adminPasswordFile: passwordFile,
      modelApiKey: 'x', memoryIdleMs: options.idle ?? 150,
    },
    logger: false,
    memoryExtractor: options.extractor ?? (async () => '[]'),
  })
  await built.app.ready()
  closers.push(async () => { await built.app.close().catch(() => undefined) })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const admin = cookieOf(login.headers['set-cookie'])
  await built.app.inject({ method: 'POST', url: '/api/auth/register', headers: { cookie: admin }, payload: { username: 'alice', password: 'password-123' } })
  const al = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'alice', password: 'password-123' } })
  const cookie = cookieOf(al.headers['set-cookie'])
  const me = (await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })).json() as { user: { id: string } }
  built.db.raw.prepare('UPDATE users SET memory_enabled = 1 WHERE id = ?').run(me.user.id)
  return { built, cookie, userId: me.user.id }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('write paths', () => {
  it('rejects sensitive manual edits and onboarding needs', async () => {
    const { built, cookie, userId } = await chatApp()
    built.db.addMemory({ id: 'm1', userId, text: '旧内容' })
    const bad = await built.app.inject({ method: 'PATCH', url: '/api/memories/m1', headers: { cookie }, payload: { text: '身份证 11010519491231002X' } })
    expect(bad.statusCode).toBe(400)
    expect(built.db.memory(userId, 'm1')?.text).toBe('旧内容')
    const good = await built.app.inject({ method: 'PATCH', url: '/api/memories/m1', headers: { cookie }, payload: { text: '每周四交周报' } })
    expect(good.statusCode).toBe(200)
    const { save } = await import('../src/onboarding/checklist.js')
    save(built.db, userId, { need: 'key 是 sk-abc123456789' })
    expect(built.db.memories(userId).some((row) => row.text.includes('sk-'))).toBe(false)
  })
})

describe('extraction timing and admission', () => {
  it('skips project side chats', async () => {
    let calls = 0
    const { built, cookie, userId } = await chatApp({ extractor: async () => { calls += 1; return '[]' } })
    const project = await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie }, payload: { name: '周报' } })
    const projectId = (project.json() as { project: { id: string } }).project.id
    const sideId = randomUUID()
    built.db.createTask({ id: sideId, userId, kind: 'side', title: '', prompt: '', status: 'done', projectId })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${sideId}/messages`, headers: { cookie }, payload: { text: '在项目里聊聊' } })
    await sleep(400)
    expect(calls).toBe(0)
  })

  it('drops a pending idle run when memory is switched off', async () => {
    let calls = 0
    const { built, cookie, userId } = await chatApp({ idle: 300, extractor: async () => { calls += 1; return '[]' } })
    const task = built.db.ensureMainTask(userId)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie }, payload: { text: '先说话' } })
    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie }, payload: { memoryEnabled: false } })
    await sleep(450)
    expect(calls).toBe(0)
  })

  it('does not backfill messages said while this chat was opted out', async () => {
    const prompts: string[] = []
    const { built, cookie, userId } = await chatApp({ idle: 100, extractor: async (prompt) => { prompts.push(prompt); return '[]' } })
    const task = built.db.ensureMainTask(userId)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie }, payload: { text: '不记之前甲' } })
    await sleep(250)
    await built.app.inject({ method: 'PATCH', url: `/api/tasks/${task.id}`, headers: { cookie }, payload: { memoryOff: true } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie }, payload: { text: '关闭期间乙' } })
    await sleep(200)
    const before = prompts.length
    await built.app.inject({ method: 'PATCH', url: `/api/tasks/${task.id}`, headers: { cookie }, payload: { memoryOff: false } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie }, payload: { text: '恢复之后丙' } })
    const deadline = Date.now() + 5_000
    while (prompts.length === before && Date.now() < deadline) await sleep(20)
    expect(prompts.at(-1)).toContain('恢复之后丙')
    expect(prompts.at(-1)).not.toContain('关闭期间乙')
  })

  it('does not backfill while the global switch was off', async () => {
    const prompts: string[] = []
    const { built, cookie, userId } = await chatApp({ idle: 100, extractor: async (prompt) => { prompts.push(prompt); return '[]' } })
    const task = built.db.ensureMainTask(userId)
    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie }, payload: { memoryEnabled: false } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie }, payload: { text: '关着时说的甲' } })
    const before = prompts.length
    await built.app.inject({ method: 'PATCH', url: '/api/profile', headers: { cookie }, payload: { memoryEnabled: true } })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${task.id}/messages`, headers: { cookie }, payload: { text: '打开后说的乙' } })
    const deadline = Date.now() + 5_000
    while (prompts.length === before && Date.now() < deadline) await sleep(20)
    expect(prompts.at(-1)).toContain('打开后说的乙')
    expect(prompts.at(-1)).not.toContain('关着时说的甲')
  })

  it('batches side chats instead of extracting every turn', async () => {
    let calls = 0
    const { built, cookie, userId } = await chatApp({ idle: 250, extractor: async () => { calls += 1; return '[]' } })
    const sideId = randomUUID()
    built.db.createTask({ id: sideId, userId, kind: 'side', title: '', prompt: '', status: 'done' })
    await built.app.inject({ method: 'POST', url: `/api/tasks/${sideId}/messages`, headers: { cookie }, payload: { text: '第一句' } })
    await sleep(80)
    await built.app.inject({ method: 'POST', url: `/api/tasks/${sideId}/messages`, headers: { cookie }, payload: { text: '第二句' } })
    await sleep(1500)
    expect(calls).toBe(1)
  })
})
