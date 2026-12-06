import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { FakeIlink } from './fixtures/fake-ilink.js'

const closers: (() => Promise<void>)[] = []

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 6_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  throw new Error('timed out')
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; fake: FakeIlink; userId: string }> {
  const fake = new FakeIlink()
  await fake.listen()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-wechat-out-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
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
      execUrl: 'http://127.0.0.1:1',
      wechatIlinkBaseUrl: fake.url,
      previewPublicOrigin: 'https://z.example',
    },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const login = await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })
  const cookie = ((Array.isArray(login.headers['set-cookie']) ? login.headers['set-cookie'][0] : login.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const me = await built.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } })
  const userId = (me.json() as { user: { id: string } }).user.id
  built.db.ensureMainTask(userId)
  await built.app.inject({ method: 'POST', url: '/api/wechat/link', headers: { cookie } })
  fake.confirm()
  await until(async () => (await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })).json().link?.status === 'active')
  built.db.raw.prepare('UPDATE wechat_links SET context_token = ?').run('ctx')
  return { built, cookie, fake, userId }
}

async function say(built: BuiltApp, userId: string, text: string): Promise<void> {
  const main = built.db.mainTask(userId)!
  const id = randomUUID()
  const roundId = randomUUID()
  built.db.createRound(roundId, main.id)
  built.db.addMessage({ id, taskId: main.id, role: 'assistant', text, roundId, seq: built.db.nextMessageSeq(main.id) })
  await built.tasks.emit(main.id, 'message.assistant', { taskId: main.id, messageId: id, state: 'start' })
  await built.tasks.emit(main.id, 'message.assistant', { taskId: main.id, messageId: id, state: 'end' })
}

beforeEach(() => {
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

describe('wechat outbound', () => {
  it('sends a finished assistant message as plain text with absolute links', async () => {
    const { built, fake, userId } = await harness()
    await say(built, userId, '**好了**，看 [报告](/api/deliverables/d1/download)')
    await until(() => fake.sent.length > 0)
    expect(fake.sent[0]?.text).toBe('好了，看 报告 https://z.example/api/deliverables/d1/download')
    expect(fake.sent[0]?.context).toBe('ctx')
  })

  it('sends task notices and skips NO_REPLY', async () => {
    const { built, fake, userId } = await harness()
    await say(built, userId, 'NO_REPLY')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(fake.sent).toHaveLength(0)
    const main = built.db.mainTask(userId)!
    await built.tasks.emit(main.id, 'task.notice', { taskId: main.id, text: '旁聊「整理」做好了' })
    await until(() => fake.sent.some((row) => row.text.includes('旁聊')))
  })

  it('splits a long reply and appends the web link', async () => {
    const { built, fake, userId } = await harness()
    await say(built, userId, '长'.repeat(18_000))
    await until(() => fake.sent.length >= 9)
    expect(fake.sent.slice(0, -1).every((row) => row.text.length <= 2_000)).toBe(true)
    expect(fake.sent.at(-1)?.text).toContain('看网页')
  })

  it('sends task notifications but not agent checks by default', async () => {
    const { built, cookie, fake, userId } = await harness()
    const id = randomUUID()
    built.db.createTask({ id, userId, kind: 'task', title: '周报', prompt: '写周报', status: 'done' })
    const task = built.db.task(id)!
    built.notifier.notifyTask(task, 'done')
    await until(() => fake.sent.some((row) => row.text.includes('任务完成了')))
    const before = fake.sent.length
    built.notifier.notifyAgentCheck(task, '看了看，有新情况', 'k1')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(fake.sent).toHaveLength(before)

    const patch = await built.app.inject({ method: 'PATCH', url: '/api/wechat', headers: { cookie }, payload: { notifyAgent: true } })
    expect(patch.statusCode).toBe(200)
    built.notifier.notifyAgentCheck(task, '第二次有新情况', 'k2')
    await until(() => fake.sent.some((row) => row.text.includes('第二次')))
  })

  it('marks the link expired when sending is rejected', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.sendErrcode = -14
    await say(built, userId, '发不出去')
    await until(async () => {
      const view = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
      return (view.json() as { link: { status: string } | null }).link?.status === 'expired'
    })
  })
})
