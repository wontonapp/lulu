import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { DatabaseSync } from 'node:sqlite'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'

vi.mock('../src/agent.js', () => ({
  buildTools: () => ({}),
  classifyError: () => 'tool_failed',
  runTurn: async () => ({ status: 'done', hitLimit: false, usage: { inputTokens: 1, outputTokens: 1 } }),
}))

const closers: (() => Promise<void>)[] = []

async function harness(): Promise<{ built: BuiltApp; userId: string; main: string; dbPath: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'notify-batch-real-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const dbPath = path.join(dir, 'test.db')
  const built = await buildApp({
    config: { dataDir: path.join(dir, 'data'), storageRoot: path.join(dir, 'storage'), artifactsDir: path.join(dir, 'artifacts'), dbPath, sessionSecret: 's', previewSecret: 'p', adminPasswordFile: passwordFile, modelApiKey: 'test', appPublicOrigin: 'https://z.example', previewPublicOrigin: 'https://z.example' },
    logger: false,
  })
  await built.app.ready()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  })
  const res = await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'alice', password: 'password-123' } })
  const userId = res.json().user.id as string
  built.db.ensureAgent(userId)
  built.db.raw.prepare("INSERT INTO wechat_links (user_id, ilink_user_id, ilink_bot_id, base_url, token_iv, token_tag, token_ciphertext, status, created_at, updated_at) VALUES (?, 'wx', 'bot', 'http://w', 'iv', 'tag', 'c', 'active', 0, 0)").run(userId)
  return { built, userId, main: built.db.ensureMainTask(userId).id, dbPath }
}

function addCard(built: BuiltApp, userId: string, main: string, kind: 'side' | 'task', title: string): string {
  const id = `c-${title}`
  built.db.createTask({ id, userId, kind, parentId: main, depth: 1, title, prompt: title, status: 'done' })
  return id
}

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('finish notice batches on the real queue', () => {
  it('writes one queued push with every conclusion and one main card', async () => {
    const { built, userId, main } = await harness()
    const a = addCard(built, userId, main, 'task', '甲')
    const b = addCard(built, userId, main, 'side', '乙')
    const c = addCard(built, userId, main, 'task', '丙')
    for (const [id, line] of [[a, '甲做成了'], [b, '乙做成了'], [c, '丙做成了']] as const) {
      built.db.addMessage({ id: crypto.randomUUID(), taskId: id, role: 'assistant', text: line, seq: 1 })
    }
    for (const id of [a, b, c]) built.notifier.notifyTask(built.db.task(id)!, 'done')
    built.notifier.flush()
    const deliveries = built.db.raw.prepare('SELECT payload FROM outbound_deliveries').all() as { payload: string }[]
    expect(deliveries).toHaveLength(1)
    for (const title of ['甲', '乙', '丙']) expect(deliveries[0]!.payload).toContain(title)
    for (const line of ['甲做成了', '乙做成了', '丙做成了']) expect(deliveries[0]!.payload).toContain(line)
    expect(deliveries[0]!.payload).toContain('https://z.example/')
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND channel = 'wechat'").get(main) as { n: number }).n).toBe(1)
    const events = (await built.log.history(main, 0)).filter((event) => event.kind === 'message.bubble' && event.payload.type === 'text')
    expect(events).toHaveLength(1)
    expect(events[0]!.payload).toMatchObject({ type: 'text' })
  })

  it('does not add a second card when the real report also runs', async () => {
    const { built, userId, main } = await harness()
    const id = addCard(built, userId, main, 'side', '带文件')
    const card = built.db.task(id)!
    built.db.addDeliverable({ id: 'd1', taskId: id, path: 'out.txt', name: '报告.txt', size: 3, mime: 'text/plain' })
    const roundId = crypto.randomUUID()
    built.db.createRound(roundId, id)
    built.db.addBubble({ id: 'b1', roundId, taskId: id, type: 'page', pageId: 'p1', text: '网页甲' })
    built.db.raw.prepare('INSERT INTO pages (id, owner_id, task_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, 0)').run('p1', userId, id, '网页甲')
    built.db.raw.prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, round_id, kind, status) VALUES (?, 1, 0, 1, ?, \'agent\', \'final\')').run('p1', roundId)

    built.notifier.notifyTask(card, 'done')
    await built.tasks.reportDelivered(card, roundId, Date.now() - 1_000)
    built.notifier.flush()
    const deliveries = built.db.raw.prepare('SELECT payload FROM outbound_deliveries').all() as { payload: string }[]
    expect(deliveries).toHaveLength(1)
    expect(deliveries[0]!.payload).toContain('报告.txt')
    expect(deliveries[0]!.payload).toContain('网页甲')
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND channel = 'wechat'").get(main) as { n: number }).n).toBe(1)
    const events = (await built.log.history(main, 0)).filter((event) => event.kind === 'message.bubble' && event.payload.type === 'text')
    expect(events).toHaveLength(1)
    expect(events[0]!.payload).toMatchObject({ type: 'text' })
  })

  it('notifies again after a failed task is continued and finishes', async () => {
    const { built, userId, main } = await harness()
    const id = 'retry-task'
    built.db.createTask({ id, userId, kind: 'task', parentId: main, depth: 1, title: '重试', prompt: '重试', status: 'failed' })
    built.db.setTaskStatus(id, 'failed', { errorCategory: 'tool_failed', errorMessage: '第一次失败' })
    built.notifier.notifyTask(built.db.task(id)!, 'failed')
    built.notifier.flush()
    built.db.setTaskStatus(id, 'running')
    built.tasks.setStatus(built.db.task(id)!, 'done')
    built.notifier.flush()
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_deliveries').get() as { n: number }).n).toBe(2)
  })

  it('keeps both deliverables when a batch card settles after the first window', async () => {
    const { built, userId, main } = await harness()
    const batch = 'b-late'
    for (const [id, name] of [['c1', 'a.html'], ['c2', 'b.html']] as const) {
      built.db.createTask({ id, userId, kind: 'task', parentId: main, depth: 1, batchId: batch, title: id, prompt: id, status: 'done' })
      built.db.addDeliverable({ id: `d-${id}`, taskId: id, path: name, name, size: 1, mime: 'text/html' })
    }
    built.notifier.notifyTask(built.db.task('c1')!, 'done')
    built.notifier.flush()
    built.notifier.notifyTask(built.db.task('c2')!, 'done')
    await built.tasks.reportChild(built.db.task('c2')!)
    built.notifier.flush()
    const names = (built.db.raw.prepare("SELECT text FROM bubbles WHERE task_id = ? AND type = 'deliverable' ORDER BY text").all(main) as { text: string }[]).map((row) => row.text)
    expect(names).toEqual(['a.html', 'b.html'])
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_deliveries').get() as { n: number }).n).toBe(2)
  })

  it('honours the WeChat notification switch', async () => {
    const { built, userId, main } = await harness()
    built.db.raw.prepare('UPDATE wechat_links SET notify = 0 WHERE user_id = ?').run(userId)
    const id = addCard(built, userId, main, 'side', '关推送')
    built.notifier.notifyTask(built.db.task(id)!, 'done')
    built.notifier.flush()
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_deliveries').get() as { n: number }).n).toBe(0)
  })

  it('keeps the main card but queues nothing while the chat is being watched', async () => {
    const { built, userId, main } = await harness()
    const id = addCard(built, userId, main, 'side', '看着')
    built.notifier.addDetail(id, { deliverables: [{ id: 'd', name: '成品.txt', size: 1, mime: 'text/plain' }], pages: [] })
    built.notifier.notifyTask(built.db.task(id)!, 'done', true)
    built.notifier.flush()
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_deliveries').get() as { n: number }).n).toBe(0)
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND type = 'text'").get(main) as { n: number }).n).toBe(1)
  })

  it('uses the prompt when the title is the default', async () => {
    const { built, userId, main } = await harness()
    const id = 'c-default'
    built.db.createTask({ id, userId, kind: 'side', parentId: main, depth: 1, title: '临时会话', prompt: '把这段很长的提示词只截取前面二十个字剩下的都不要了', status: 'done' })
    built.notifier.notifyTask(built.db.task(id)!, 'done')
    built.notifier.flush()
    const row = built.db.raw.prepare('SELECT payload FROM outbound_deliveries').get() as { payload: string }
    expect(row.payload).toContain('把这段很长的提示词只截取前面二十')
  })

  it('splits different failure reasons into different pushes', async () => {
    const { built, userId, main } = await harness()
    for (const [id, reason] of [['f1', 'upstream_timeout'], ['f2', 'tool_failed']] as const) {
      built.db.createTask({ id, userId, kind: 'task', parentId: main, depth: 1, title: id, prompt: id, status: 'running' })
      built.tasks.fail(built.db.task(id)!, new Error(`原因 ${reason}`), reason)
    }
    built.notifier.flush()
    const rows = built.db.raw.prepare('SELECT payload FROM outbound_deliveries').all() as { payload: string }[]
    expect(rows).toHaveLength(2)
  })

  it('does not list a page again when a later round did not change it', async () => {
    const { built, userId, main } = await harness()
    const id = addCard(built, userId, main, 'side', '网页活')
    const card = built.db.task(id)!
    const first = crypto.randomUUID()
    built.db.createRound(first, id)
    built.db.raw.prepare('INSERT INTO pages (id, owner_id, task_id, title, current_version, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, 0)').run('page-1', userId, id, '改了')
    built.db.raw.prepare('INSERT INTO page_versions (page_id, version, created_at, bytes, round_id, kind, status) VALUES (?, 1, 0, 1, ?, \'agent\', \'final\')').run('page-1', first)
    built.db.addBubble({ id: 'p-old', roundId: first, taskId: id, type: 'page', pageId: 'page-1', text: '改了' })
    built.notifier.notifyTask(card, 'done')
    await built.tasks.reportDelivered(card, first, Date.now() - 1_000)
    built.notifier.flush()
    const second = crypto.randomUUID()
    built.db.createRound(second, id)
    built.db.addBubble({ id: 'p-new', roundId: second, taskId: id, type: 'page', pageId: 'page-1', text: '改了' })
    built.notifier.notifyTask(card, 'done', false)
    await built.tasks.reportDelivered(card, second, Date.now() - 1_000)
    built.notifier.flush()
    const rows = built.db.raw.prepare('SELECT payload FROM outbound_deliveries ORDER BY rowid').all() as { payload: string }[]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.payload).toContain('改了')
    expect(rows[1]!.payload).not.toContain('改了')
  })

  it('keeps users in separate batches', async () => {
    const { built, userId, main } = await harness()
    const other = (await built.app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'bob', password: 'password-123' } })).json().user.id as string
    const otherMain = built.db.ensureMainTask(other).id
    built.db.raw.prepare("INSERT INTO wechat_links (user_id, ilink_user_id, ilink_bot_id, base_url, token_iv, token_tag, token_ciphertext, status, created_at, updated_at) VALUES (?, 'wx2', 'bot', 'http://w', 'iv', 'tag', 'c', 'active', 0, 0)").run(other)
    built.notifier.notifyTask(built.db.task(addCard(built, userId, main, 'task', '甲'))!, 'done')
    built.notifier.notifyTask(built.db.task(addCard(built, other, otherMain, 'task', '乙'))!, 'done')
    built.notifier.flush()
    const rows = built.db.raw.prepare('SELECT user_id, payload FROM outbound_deliveries ORDER BY user_id').all() as { user_id: string; payload: string }[]
    expect(rows).toHaveLength(2)
    expect(rows.some((row) => row.user_id === userId && row.payload.includes('甲') && !row.payload.includes('乙'))).toBe(true)
    expect(rows.some((row) => row.user_id === other && row.payload.includes('乙') && !row.payload.includes('甲'))).toBe(true)
  })

  it('keeps web activity per person and drops it after five minutes', async () => {
    const { ViewingMap } = await import('../src/viewing.js')
    const seen = new ViewingMap()
    const now = Date.now()
    seen.mark('t', 'alice', now)
    expect(seen.active('t', 'alice', true, now)).toBe(true)
    expect(seen.active('t', 'bob', true, now)).toBe(false)
    expect(seen.active('t', 'alice', false, now)).toBe(false)
    expect(seen.active('t', 'alice', true, now + 6 * 60_000)).toBe(false)
  })

  it('flushes a pending batch on app close', async () => {
    const { built, userId, main, dbPath } = await harness()
    built.notifier.notifyTask(built.db.task(addCard(built, userId, main, 'task', '关机前'))!, 'done')
    await built.app.close()
    const raw = new DatabaseSync(dbPath)
    expect((raw.prepare('SELECT COUNT(*) AS n FROM outbound_deliveries').get() as { n: number }).n).toBe(1)
    raw.close()
  })

  it('carries the asked question into the waiting push', async () => {
    const { built, userId, main } = await harness()
    const id = addCard(built, userId, main, 'task', '月度总结')
    const roundId = crypto.randomUUID()
    built.db.createRound(roundId, id)
    built.db.addBubble({ id: 'q1', roundId, taskId: id, type: 'ask', questionId: 'q-1', text: '导成 PDF 还是 Word？' })
    built.notifier.notifyTask(built.db.task(id)!, 'waiting_user')
    const row = built.db.raw.prepare('SELECT payload FROM outbound_deliveries').get() as { payload: string }
    expect(row.payload).toContain('导成 PDF 还是 Word？')
    expect(row.payload).toContain('月度总结')
  })

  it('pushes every new question on the same card and repeats no question', async () => {
    const { built, userId, main } = await harness()
    const id = addCard(built, userId, main, 'task', '导出')
    const ask = (questionId: string, text: string): void => {
      const roundId = crypto.randomUUID()
      built.db.createRound(roundId, id)
      built.db.addBubble({ id: crypto.randomUUID(), roundId, taskId: id, type: 'ask', questionId, text })
      built.notifier.notifyTask(built.db.task(id)!, 'waiting_user')
    }
    ask('q1', '导成 PDF 还是 Word？')
    await new Promise((resolve) => setTimeout(resolve, 2))
    ask('q2', '文件名叫什么？')
    ask('q2', '文件名叫什么？')
    const rows = built.db.raw.prepare('SELECT payload FROM outbound_deliveries ORDER BY rowid').all() as { payload: string }[]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.payload).toContain('导成 PDF 还是 Word？')
    expect(rows[1]!.payload).toContain('文件名叫什么？')
  })

  it('keeps the count tail and the whole link when the body is too long', async () => {
    const { built, userId, main } = await harness()
    for (let index = 0; index < 12; index += 1) {
      const id = addCard(built, userId, main, 'task', `题${index}`)
      built.db.addMessage({ id: crypto.randomUUID(), taskId: id, role: 'assistant', text: '长'.repeat(200), seq: 1 })
      built.notifier.notifyTask(built.db.task(id)!, 'done')
    }
    built.notifier.flush()
    const notification = (built.db.raw.prepare("SELECT body FROM notifications WHERE kind = 'task_done' ORDER BY created_at DESC LIMIT 1").get() as { body: string }).body
    const card = (built.db.raw.prepare("SELECT text FROM bubbles WHERE task_id = ? AND type = 'text' ORDER BY created_at DESC LIMIT 1").get(main) as { text: string }).text
    for (const text of [notification, card]) {
      expect(text.length).toBeLessThanOrEqual(1_800)
      expect(text).toContain('等共 12 件')
    }
    expect(card.endsWith('https://z.example/')).toBe(true)
    expect(notification.endsWith('等共 12 件')).toBe(true)
  })

  it('ignores an empty or already answered question', async () => {
    const { built, userId, main } = await harness()
    const id = addCard(built, userId, main, 'task', '甲')
    const roundId = crypto.randomUUID()
    built.db.createRound(roundId, id)
    built.db.addBubble({ id: 'old', roundId, taskId: id, type: 'ask', questionId: 'old', text: '旧问题？' })
    await new Promise((resolve) => setTimeout(resolve, 2))
    built.db.addMessage({ id: crypto.randomUUID(), taskId: id, role: 'user', text: '答过了', seq: 1 })
    built.notifier.notifyTask(built.db.task(id)!, 'waiting_user')
    let row = built.db.raw.prepare('SELECT payload FROM outbound_deliveries ORDER BY rowid DESC LIMIT 1').get() as { payload: string }
    expect(row.payload).toContain('等你回一句')
    expect(row.payload).not.toContain('旧问题？')

    const emptyRound = crypto.randomUUID()
    built.db.createRound(emptyRound, id)
    built.db.addBubble({ id: 'empty', roundId: emptyRound, taskId: id, type: 'ask', questionId: 'empty', text: '  ' })
    built.notifier.notifyTask(built.db.task(id)!, 'waiting_user')
    row = built.db.raw.prepare('SELECT payload FROM outbound_deliveries ORDER BY rowid DESC LIMIT 1').get() as { payload: string }
    expect(row.payload).toContain('等你回一句')
  })
})

