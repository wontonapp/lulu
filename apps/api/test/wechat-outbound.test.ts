import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { httpStatusCategory } from '../src/wechat/api.js'
import { buildApp, type BuiltApp } from '../src/app.js'
import { buildTools } from '../src/agent.js'
import { toSessionUser } from '../src/auth.js'
import { FakeIlink, FAKE_OWNER } from './fixtures/fake-ilink.js'

const closers: (() => Promise<void>)[] = []

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 6_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  throw new Error('timed out')
}

/** The fake server and the worker run on real timers; this crosses a poll cycle. */
function wait(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

function deliveryRow(built: BuiltApp, text: string): { status: string; error_category: string | null } | undefined {
  return built.db.raw.prepare('SELECT status, error_category FROM outbound_deliveries WHERE payload LIKE ? ORDER BY created_at DESC LIMIT 1').get(`%${text}%`) as { status: string; error_category: string | null } | undefined
}

async function linkError(built: BuiltApp, cookie: string): Promise<string | null> {
  const view = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
  return (view.json() as { link: { error: { category: string } | null } | null }).link?.error?.category ?? null
}
function chunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({
    id: 'chunk',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'fake',
    choices: [{ index: 0, delta, finish_reason: finish }],
  })}\n\n`
}

function toolCall(id: string, name: string, args: unknown): Record<string, unknown> {
  return { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
}

type ModelMode = 'stop' | 'answer' | 'finish' | 'both' | 'preview' | 'emoji' | 'emoji-only' | 'empty' | 'loop' | 'stall' | 'slow-answer' | 'answer-link' | 'send-link' | 'send' | 'send-long' | 'send-media' | 'send-file' | 'send-deliverable' | 'send-escape' | 'send-only'

/** Calls the plan tool first; `mode` picks what the second step writes. */
let modelBodies: { messages?: { role: string; content?: unknown }[]; tools?: { function?: { name?: string } }[] }[] = []
let modelArgs: Record<string, unknown> = {}

async function fakeModel(mode: ModelMode = 'answer'): Promise<string> {
  modelBodies = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => {
      body += part
    })
    request.on('end', () => {
      const parsed = JSON.parse(body || '{}') as { system?: string; messages?: { role: string; content?: unknown }[]; tools?: { function?: { name?: string } }[] }
      modelBodies.push(parsed)
      const messages = parsed.messages ?? []
      // Heartbeat turns run without ask_user; normal turns always carry it.
      const names = (parsed.tools ?? []).map((tool) => tool.function?.name)
      const heartbeat = names.length > 0 && !names.includes('ask_user')
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      response.flushHeaders()
      const second = messages.some((message) => message.role === 'tool')
      if (heartbeat && mode !== 'slow-answer') {
        response.write(chunk({ content: 'taffy 在等你回答' }))
        response.write(chunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
        return
      }
      if (mode === 'slow-answer') {
        setTimeout(() => {
          response.write(chunk({ content: heartbeat ? 'taffy 还在等你回答' : '网页回合的回答' }))
          response.write(chunk({}, 'stop'))
          response.end('data: [DONE]\n\n')
        }, 2_000)
        return
      }
      if (mode === 'stall') {
        setTimeout(() => {
          response.write(chunk({ content: '终于回话' }))
          response.write(chunk({}, 'stop'))
          response.end('data: [DONE]\n\n')
        }, 6_500)
        return
      }
      if (mode === 'emoji') {
        response.write(chunk({ content: '👍\n收到了' }))
        response.write(chunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
        return
      }
      if (mode === 'emoji-only') {
        response.write(chunk({ content: '👍' }))
        response.write(chunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
        return
      }
      if (mode === 'empty') {
        response.write(chunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
        return
      }
      if (mode === 'loop') {
        response.write(chunk(toolCall(`call_${messages.length}`, 'plan_update', { steps: ['还来'] })))
        response.write(chunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
        return
      }
      const firstText = mode === 'answer' || mode === 'send-only' ? '' : mode === 'preview' ? '看这里 https://z.example/p/t1/index.html?exp=1&sig=abc' : '先看一眼'
      if (!second && firstText !== '') response.write(chunk({ content: firstText }))
      if (!second) {
        response.write(chunk(toolCall('call_plan', 'plan_update', { steps: ['查一下'] })))
      } else if (['send', 'send-link', 'send-long', 'send-media', 'send-file', 'send-deliverable', 'send-escape', 'send-only'].includes(mode) && !messages.some((message) => message.role === 'tool' && messages.filter((one) => one.role === 'tool').length > 1)) {
        const args = mode === 'send-long' ? { kind: 'text', text: '长'.repeat(2_500) } : mode === 'send' || mode === 'send-only' ? { kind: 'text', text: '给微信的话' } : mode === 'send-link' ? { kind: 'text', text: '看 [文件](/api/deliverables/d1/download)' } : mode === 'send-media' ? { kind: 'image', path: 'pic.png', name: '图.png' } : mode === 'send-file' ? { kind: 'file', path: 'doc.pdf' } : mode === 'send-deliverable' ? { kind: 'file', deliverable_id: modelArgs.id } : { kind: 'image', path: 'link.png' }
        response.write(chunk(toolCall('call_send', 'channel_send', args)))
      } else if (mode === 'stop' && messages.filter((message) => message.role === 'tool').length === 1) {
        response.write(chunk(toolCall('call_stop', 'task_stop', { task_id: modelArgs.id })))
      } else if (mode === 'finish') {
        response.write(chunk(toolCall('call_finish', 'task_finish', { summary: '做好了' })))
      } else if (mode === 'send-only' && messages.filter((message) => message.role === 'tool').length >= 2) {
        // No extra prose after the tool: the sent text is the only result.
      } else {
        response.write(chunk({ content: mode === 'both' ? '后续结论' : mode === 'preview' ? '完成' : mode === 'answer-link' ? '看 [文件](/api/deliverables/d1/download)' : '最终答案' }))
      }
      response.write(chunk({}, 'stop'))
      response.end('data: [DONE]\n\n')
    })
  })
  closers.push(async () => {
    server.closeAllConnections()
    const { promise, resolve } = Promise.withResolvers<void>()
    server.close(() => resolve())
    await promise
  })
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', resolve)
  await promise
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fake model did not listen')
  return `http://127.0.0.1:${address.port}/v1`
}

async function harness(extra: Record<string, unknown> = {}): Promise<{ built: BuiltApp; cookie: string; fake: FakeIlink; userId: string }> {
  const fake = new FakeIlink()
  await fake.listen()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-wechat-out-'))
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const sendWaitMs = typeof extra.sendWaitMs === 'number' ? extra.sendWaitMs : undefined
  delete extra.sendWaitMs
  const built = await buildApp({
    ...(sendWaitMs === undefined ? {} : { sendWaitMs }),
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
      appPublicOrigin: 'https://z.example',
      previewPublicOrigin: 'https://z.example',
      wechatMediaLoopback: true,
      ...extra
    },
    logger: false,
  })
  await built.app.ready()
  built.deliveryWorker.start()
  closers.push(async () => {
    await built.deliveryWorker.settle().catch(() => undefined)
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
  // The bind greeting is one message; later cases start from zero.
  await until(() => fake.sent.length > 0)
  fake.sent.length = 0
  fake.sendCalls = 0
  built.db.raw.prepare('UPDATE wechat_links SET context_token = ?, last_message_at = ?').run('ctx', Date.now())
  return { built, cookie, fake, userId }
}

function textUpdate(id: number, text: string): Record<string, unknown> {
  return { message_id: id, message_type: 1, from_user_id: FAKE_OWNER, context_token: `ctx-${id}`, item_list: [{ type: 1, text_item: { text } }] }
}

async function say(built: BuiltApp, userId: string, text: string): Promise<void> {
  const main = built.db.mainTask(userId)!
  const id = randomUUID()
  const roundId = randomUUID()
  const link = built.db.raw.prepare('SELECT ilink_bot_id, ilink_user_id FROM wechat_links WHERE user_id = ?').get(userId) as { ilink_bot_id: string; ilink_user_id: string }
  built.db.createRound(roundId, main.id)
  built.db.addMessage({ id: roundId, taskId: main.id, role: 'user', text: '问', roundId, seq: built.db.nextMessageSeq(main.id), origin: { channel: 'wechat', accountId: link.ilink_bot_id, target: link.ilink_user_id } })
  built.db.addMessage({ id, taskId: main.id, role: 'assistant', text, roundId, seq: built.db.nextMessageSeq(main.id) })
  built.outbound.round(main.id, roundId, text)
  void built.outbound.announce(main.id, roundId)
}

beforeEach(() => {
  closers.length = 0
})

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})


/** Posts a user line and lets the real turn run against the fake model. */
async function runTurn(built: BuiltApp, cookie: string, userId: string, mark = true): Promise<void> {
  const main = built.db.mainTask(userId)!
  const posted = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '查一下' } })
  expect(posted.statusCode).toBe(202)
  if (!mark) return
  built.db.raw.prepare(`UPDATE messages SET origin_channel = 'wechat',
    origin_account_id = (SELECT ilink_bot_id FROM wechat_links),
    origin_target = (SELECT ilink_user_id FROM wechat_links)
    WHERE id = (SELECT id FROM messages WHERE task_id = ? AND role = 'user' ORDER BY seq DESC LIMIT 1)`).run(main.id)
}

describe('wechat outbound', () => {
  it('sends the answer written after a tool call', async () => {
    const model = await fakeModel()
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId)
    await wait(500)
    await until(() => fake.sent.some((row) => row.text.includes('最终答案')), 15_000)
  }, 30_000)

  it('sends the text before a tool when the next step only finishes', async () => {
    const model = await fakeModel('finish')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.some((row) => row.text === '先看一眼'), 15_000)
    expect(fake.sent.map((row) => row.text)).toEqual(['先看一眼'])
  }, 30_000)

  it('pushes a waiting reminder once and stops it for good', async () => {
    const model = await fakeModel('stop')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    built.heartbeat.stop()
    built.db.ensureAgent(userId)
    built.db.raw.prepare('UPDATE agents SET heartbeat_list = \'\', heartbeat_enabled = 1 WHERE user_id = ?').run(userId)
    built.db.raw.prepare('UPDATE users SET onboarded_at = ? WHERE id = ?').run(Date.now(), userId)
    const main = built.db.mainTask(userId)!
    built.db.createTask({ id: 'taffy', userId, kind: 'task', parentId: main.id, depth: 1, title: 'taffy', prompt: 'x', status: 'waiting_user' })
    modelArgs.id = 'taffy'
    await built.heartbeat.tick(Date.parse('2026-12-09T20:00:00+08:00'))
    await until(() => fake.sent.some((row) => row.text.includes('taffy')), 15_000)
    // Saying it in the main chat lets the real task_stop executor cancel the card.
    const posted = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/messages`, headers: { cookie }, payload: { text: '把 taffy 停了' } })
    expect(posted.statusCode).toBe(202)
    await until(() => built.db.task('taffy')?.status === 'cancelled', 15_000)
    await until(() => fake.sent.some((row) => row.text.includes('停下了')), 15_000)
    const pushed = fake.sent.length
    await built.heartbeat.tick(Date.parse('2026-12-09T21:00:00+08:00'))
    await wait(500)
    expect(fake.sent.length).toBe(pushed)
  }, 30_000)

  it('drops an in-flight reminder once the card is stopped from a real tool', async () => {
    const model = await fakeModel('slow-answer')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    built.heartbeat.stop()
    built.db.ensureAgent(userId)
    built.db.raw.prepare('UPDATE agents SET heartbeat_list = \'\', heartbeat_enabled = 1 WHERE user_id = ?').run(userId)
    built.db.raw.prepare('UPDATE users SET onboarded_at = ? WHERE id = ?').run(Date.now(), userId)
    const main = built.db.mainTask(userId)!
    built.db.createTask({ id: 'race', userId, kind: 'task', parentId: main.id, depth: 1, title: 'race', prompt: 'x', status: 'waiting_user' })
    await built.heartbeat.tick(Date.parse('2026-12-09T19:00:00+08:00'))
    await wait(500)
    const owner = built.db.user(userId)!
    const session = { id: owner.id, username: owner.username, display_name: owner.display_name, role: owner.role } as never
    const tools = buildTools({ config: { toolTimeoutMs: 1_000 }, stopTask: (id: string) => built.tasks.stopTask(session, id, main.id) } as never, async () => undefined, new AbortController().signal)
    await (tools['task_stop'] as unknown as { execute(args: Record<string, unknown>, options: { toolCallId: string }): Promise<unknown> }).execute({ task_id: 'race' }, { toolCallId: 'race' })
    await until(() => built.db.task('race')?.status === 'cancelled')
    const cards = (): number => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM tasks WHERE agent_check = 1 AND user_id = ?").get(userId) as { n: number }).n
    await until(() => cards() === 0, 10_000)
    await until(() => fake.sent.some((row) => row.text.includes('停下了')), 10_000)
    expect(built.db.notifications(userId, 20).filter((row) => row.kind === 'agent_check')).toHaveLength(0)
    expect(fake.sent.filter((row) => row.text.includes('还在等'))).toHaveLength(0)
    expect(built.db.raw.prepare("SELECT COUNT(*) AS n FROM outbound_deliveries WHERE payload LIKE '%还在等%'").get() as { n: number }).toEqual({ n: 0 })
  }, 30_000)

  it('sends the text before and after a tool in order', async () => {
    const model = await fakeModel('both')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.some((row) => row.text.includes('后续结论')), 15_000)
    expect(fake.sent.map((row) => row.text)).toEqual(['先看一眼\n\n后续结论'])
  }, 30_000)

  it('humanizes a preview link in an earlier segment too', async () => {
    const model = await fakeModel('preview')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.some((row) => row.text.includes('完成')), 15_000)
    const sent = fake.sent.map((row) => row.text).join('\n')
    expect(sent).toContain('结果在上面的卡片里')
    expect(sent).not.toContain('sig=')
  }, 30_000)

  it('sends a foreground reply once', async () => {
    const { built, fake, userId } = await harness()
    await say(built, userId, '前台回答')
    await wait(500)
    await until(() => fake.sent.length > 0)
    await wait(300)
    expect(fake.sent.map((row) => row.text)).toEqual(['前台回答'])
  })

  it('keeps an outbound error while polling fails and recovers', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.sendErrcode = 5
    await say(built, userId, '发送失败')
    await until(() => deliveryRow(built, '发送失败')?.error_category === 'upstream_error')
    fake.updatesErrcode = 5
    await until(async () => (await linkError(built, cookie)) === 'upstream_error')
    fake.updatesErrcode = null
    const afterFail = fake.updateCalls
    await until(() => fake.updateCalls > afterFail, 8_000)
    await wait(200)
    expect(deliveryRow(built, '发送失败')?.status).toBe('queued')
    fake.sendErrcode = null
    await say(built, userId, '发得出了')
    await until(() => fake.sent.some((row) => row.text === '发得出了'))
  })

  it('restarts polling when a send succeeds after an expired poll', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.updatesErrcode = -14
    await until(async () => (await linkError(built, cookie)) === 'session_expired')
    fake.updatesErrcode = null
    const polls = fake.updateCalls
    await say(built, userId, '又活了')
    await until(() => fake.sent.some((row) => row.text === '又活了'))
    await until(async () => (await linkError(built, cookie)) === null)
    await until(() => fake.updateCalls > polls)
  })
  it('records a failed send on the link and keeps it across polls', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.sendErrcode = 5
    await say(built, userId, '发不出去')
    await until(() => deliveryRow(built, '发不出去')?.error_category === 'upstream_error')
    await wait(800)
    expect(deliveryRow(built, '发不出去')?.status).toBe('queued')
  })
  it('treats an errcode without ret as a failed send', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.sendPayload = { errcode: 5, errmsg: 'bad' }
    await say(built, userId, 'errcode 也要算失败')
    await until(() => deliveryRow(built, 'errcode 也要算失败')?.error_category === 'upstream_error')
  })

  it('treats an empty 200 as a failed send', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.sendRaw = ''
    await say(built, userId, '空响应也要算失败')
    await until(() => deliveryRow(built, '空响应也要算失败')?.error_category === 'upstream_error')
  })

  it('records a failed notification as well', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.sendErrcode = 5
    built.wechat.notify(userId, null, 'task_done', '做好了', '')
    await until(() => deliveryRow(built, '做好了') !== undefined)
  })

  it('classifies a 407 rejected by fetch as connect failed', async () => {
    // undici rejects 407 before a Response exists, so this lands in classify();
    // httpStatusCategory covers the case where a 407 body reaches us.
    const { built, cookie, fake, userId } = await harness()
    fake.sendRaw = ''
    fake.sendStatus = 407
    await say(built, userId, '代理拦住了')
    await until(() => deliveryRow(built, '代理拦住了')?.error_category === 'connect_failed')
  })

  it('leaves web rounds without a delivery section', async () => {
    const { built, cookie } = await harness()
    const created = await built.app.inject({ method: 'POST', url: '/api/tasks', headers: { cookie }, payload: { prompt: '网页任务' } })
    const id = created.json().task.id as string
    const history = await built.app.inject({ method: 'GET', url: `/api/tasks/${id}/history`, headers: { cookie } })
    const rounds = (history.json() as { rounds: { delivery: unknown }[] }).rounds
    expect(rounds.length).toBeGreaterThan(0)
    expect(rounds.every((round) => round.delivery === null)).toBe(true)
  })

  it('maps auth and proxy status codes', () => {
    expect(httpStatusCategory(401)).toBe('token_invalid')
    expect(httpStatusCategory(403)).toBe('token_invalid')
    expect(httpStatusCategory(407)).toBe('egress_blocked')
    expect(httpStatusCategory(500)).toBe('upstream_error')
  })

  it('classifies an empty 401 as an expired login', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.sendRaw = ''
    fake.sendStatus = 401
    await say(built, userId, '登录过期')
    await until(async () => (await linkError(built, cookie)) === 'token_invalid')
    const view = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
    expect((view.json() as { link: { status: string } }).link.status).toBe('expired')
  })


  it('retries once without the token on a stale session', async () => {
    const { built, fake, userId } = await harness()
    fake.sendSequence = [{ ret: -2, errmsg: 'prepare failed' }]
    await say(built, userId, '会话过期')
    await until(() => fake.sent.some((row) => row.text === '会话过期'))
    expect(fake.sent.find((row) => row.text === '会话过期')?.context).toBeUndefined()
  })

  it('queues a limited retry when the tokenless retry is also stale', async () => {
    const { built, fake, userId } = await harness()
    fake.sendSequence = [{ ret: -2, errmsg: 'prepare failed' }, { ret: -2, errmsg: 'prepare failed' }]
    await say(built, userId, '都不行')
    await until(() => deliveryRow(built, '都不行')?.error_category === 'limited')
    expect(['queued', 'sending']).toContain(deliveryRow(built, '都不行')?.status)
    expect(fake.sent).toHaveLength(0)
  })

  it('fails a delivery after the WeChat account was rebound', async () => {
    const { built, fake, userId } = await harness()
    const link = built.db.raw.prepare('SELECT ilink_bot_id, ilink_user_id FROM wechat_links WHERE user_id = ?').get(userId) as { ilink_bot_id: string; ilink_user_id: string }
    const main = built.db.mainTask(userId)!
    const roundId = randomUUID()
    built.db.createRound(roundId, main.id)
    built.db.raw.prepare("UPDATE wechat_links SET ilink_user_id = 'other@im.wechat'").run()
    built.outbound.round(main.id, roundId, '发错人', undefined, { channel: 'wechat', accountId: link.ilink_bot_id, target: link.ilink_user_id })
    void built.outbound.announce(main.id, roundId)
    await until(() => deliveryRow(built, '发错人')?.status === 'failed')
    expect(fake.sent).toHaveLength(0)
  })

  it('fails a queued notification with window_closed when the window closed meanwhile', async () => {
    const { built, fake, userId } = await harness()
    built.db.raw.prepare('UPDATE wechat_links SET last_message_at = ?').run(Date.now() - 25 * 3_600_000)
    await say(built, userId, '窗口过了')
    await until(() => deliveryRow(built, '窗口过了')?.status === 'failed')
    expect(deliveryRow(built, '窗口过了')?.error_category).toBe('window_closed')
    expect(fake.sent).toHaveLength(0)
  })

  it('records a refused message as rejected', async () => {
    const { built, fake, userId } = await harness()
    fake.sendSequence = [{ ret: -1, errmsg: 'bad message' }]
    await say(built, userId, '被拒了')
    await until(() => deliveryRow(built, '被拒了')?.status === 'failed')
    expect(deliveryRow(built, '被拒了')?.error_category).toBe('rejected')
  })

  it('fails a timed-out send once as send_timeout without retrying', async () => {
    const { built, fake, userId } = await harness()
    fake.sendDelayMs = 8_500
    await say(built, userId, '超时了')
    await until(() => deliveryRow(built, '超时了')?.status === 'failed', 15_000)
    const row = deliveryRow(built, '超时了')!
    expect(row.error_category).toBe('send_timeout')
    expect(fake.sendCalls).toBe(1)
  }, 30_000)

  it('backs off on a real rate limit instead of dropping', async () => {
    const { built, fake, userId } = await harness()
    fake.sendSequence = Array.from({ length: 5 }, () => ({ ret: -2, errmsg: 'too many requests' }))
    await say(built, userId, '限流了')
    await until(() => {
      const row = built.db.raw.prepare("SELECT status, error_category FROM outbound_deliveries WHERE payload LIKE '%限流了%'").get() as { status: string; error_category: string | null } | undefined
      return row?.status === 'queued' && row.error_category === 'limited'
    }, 10_000)
    expect(fake.sent).toHaveLength(0)
  })

  it('sends without a context token instead of dropping the reply', async () => {
    const { built, fake, userId } = await harness()
    built.db.raw.prepare('UPDATE wechat_links SET context_token = NULL').run()
    await say(built, userId, '还没有会话凭据')
    await until(() => fake.sent.some((row) => row.text === '还没有会话凭据'))
    expect(fake.sent.find((row) => row.text === '还没有会话凭据')?.context).toBeUndefined()
  })

  it('sends again once the failure clears', async () => {
    const { built, fake, userId } = await harness()
    fake.sendErrcode = 5
    await say(built, userId, '第一次失败')
    await until(() => deliveryRow(built, '第一次失败')?.error_category === 'upstream_error')
    fake.sendErrcode = null
    await say(built, userId, '恢复了吗')
    await until(() => fake.sent.some((row) => row.text === '恢复了吗'))
    expect(deliveryRow(built, '第一次失败')).toBeDefined()
  })

  it('keeps a polling error when a send succeeds', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.updatesErrcode = 5
    await until(async () => (await linkError(built, cookie)) === 'upstream_error')
    await say(built, userId, '还能发')
    await until(() => fake.sent.some((row) => row.text === '还能发'))
    await wait(800)
    expect(await linkError(built, cookie)).toBe('upstream_error')
    fake.updatesErrcode = null
    await until(async () => (await linkError(built, cookie)) === null)
  })

  it('moves the subscription when the main chat changes', async () => {
    const { built, fake, userId } = await harness()
    const old = built.db.mainTask(userId)!
    built.db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(old.id)
    fake.updates.push(textUpdate(9, '还在吗'))
    await until(() => built.db.mainTask(userId) !== undefined && built.db.mainTask(userId)!.id !== old.id)
    await say(built, userId, '换了主对话也能发')
    await until(() => fake.sent.some((row) => row.text === '换了主对话也能发'))
  })

  it('subscribes again after a restart', async () => {
    const { built, fake, userId } = await harness()
    void built.wechat.stop()
    await built.wechat.start()
    await say(built, userId, '重启以后还能发')
    await until(() => fake.sent.some((row) => row.text === '重启以后还能发'))
  })

  it('sends a finished assistant message as plain text with absolute links', async () => {
    const { built, fake, userId } = await harness()
    await say(built, userId, '**好了**，看 [报告](/api/deliverables/d1/download)')
    await until(() => fake.sent.length > 0)
    expect(fake.sent[0]?.text).toBe('好了，看 报告 https://z.example/api/deliverables/d1/download')
    expect(fake.sent[0]?.context).toBe('ctx')
  })

  it('never lets fail, notice or card links throw with no public origin', async () => {
    const { built, userId } = await harness({ appPublicOrigin: '' })
    const main = built.db.mainTask(userId)!
    const origin = { channel: 'wechat', accountId: 'a', target: 'a' }
    expect(() => built.outbound.fail(main.id, 'r-fail', '没做成 [看](/t/one)', origin)).not.toThrow()
    expect(() => built.outbound.notice(userId, null, 'n1', '心跳 [看](/t/one)')).not.toThrow()
    built.db.createTask({ id: 'side-card', userId, kind: 'side', parentId: main.id, depth: 0, title: '侧卡', prompt: 'x', status: 'done' })
    const side = built.db.task('side-card')!
    built.notifier.addDetail(side.id, { pages: [{ id: 'p1', title: '页' }], deliverables: [] })
    expect(() => built.notifier.notifyTask(side, 'done')).not.toThrow()
    built.notifier.flush()
    const rows = built.db.raw.prepare('SELECT payload FROM outbound_deliveries').all() as { payload: string }[]
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((row) => /\/t\/one|\/t\//.test(row.payload))).toBe(false)
    expect(() => built.tasks.noticeMain(built.db.task(main.id)!, '通知 [看](/t/one)')).not.toThrow()
    const card = built.db.raw.prepare("SELECT text FROM bubbles WHERE type = 'text'").all() as { text: string }[]
    expect(card.length).toBeGreaterThan(0)
    expect(card.some((row) => /\/t\//.test(row.text))).toBe(false)
  })

  it('leaves out the truncation tail when no origin can build it', async () => {
    const { built, userId } = await harness({ appPublicOrigin: '' })
    const main = built.db.mainTask(userId)!
    expect(built.outbound.text(main.id, 'r-long', { channel: 'wechat', accountId: 'a', target: 'a' }, '甲'.repeat(17_000))).toBe(true)
    const rows = built.db.raw.prepare('SELECT payload FROM outbound_deliveries').all() as { payload: string }[]
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((row) => /\/t\//.test(row.payload))).toBe(false)
  })

  it('keeps an intranet or credential origin out of the WeChat fallback', async () => {
    for (const [origin, secret] of [['http://192.168.0.20:3020', '192.168.0.20'], ['https://user:pass@app.example.com', 'pass@app.example.com']] as const) {
      const model = await fakeModel('answer-link')
      const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model, appPublicOrigin: origin })
      await runTurn(built, cookie, userId)
      const main = built.db.mainTask(userId)!
      await until(() => fake.sent.length > 0, 15_000)
      expect(fake.sent.every((row) => !row.text.includes(secret))).toBe(true)
      await until(() => built.db.raw.prepare("SELECT 1 FROM rounds WHERE task_id = ? AND status <> 'running'").get(main.id) !== undefined, 15_000)
      expect(built.db.raw.prepare("SELECT 1 FROM rounds WHERE task_id = ? AND status = 'done'").get(main.id)).toBeDefined()
    }
  }, 60_000)

  it('turns a blocked channel_send link into a file-or-tell-owner error', async () => {
    const model = await fakeModel('send-link')
    const { built, cookie, userId } = await harness({ modelBaseUrl: model, appPublicOrigin: 'http://192.168.0.20:3020' })
    await runTurn(built, cookie, userId)
    await until(() => modelBodies.some((one) => JSON.stringify(one.messages ?? []).includes('kind=file')))
    const result = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool' && JSON.stringify(one.content).includes('kind=file')).at(-1)!
    expect(JSON.stringify(result.content)).toContain('kind=file')
    expect(JSON.stringify(result.content)).not.toContain('192.168.0.20')
  }, 30_000)

  it('settles the round and explains a blocked link when the outside origin is empty', async () => {
    const model = await fakeModel('answer-link')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model, appPublicOrigin: '' })
    await runTurn(built, cookie, userId)
    const main = built.db.mainTask(userId)!
    await until(() => built.db.raw.prepare("SELECT 1 FROM rounds WHERE task_id = ? AND status = 'done'").get(main.id) !== undefined)
    expect(built.db.raw.prepare("SELECT 1 FROM rounds WHERE task_id = ? AND status = 'running'").get(main.id)).toBeUndefined()
    await until(() => fake.sent.length > 0, 15_000)
    expect(fake.sent.some((row) => /\/api\/|127\.0\.0\.1|192\.168\./.test(row.text))).toBe(false)
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_context WHERE task_id = ? AND consumed_at IS NULL').get(main.id) as { n: number }).n).toBe(1)
    const before = fake.sent.length
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.length > before, 15_000)
  }, 30_000)

  it('sends task notices and skips NO_REPLY', async () => {
    const { built, fake, userId } = await harness()
    await say(built, userId, 'NO_REPLY')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(fake.sent).toHaveLength(0)
    const main = built.db.mainTask(userId)!
    await built.tasks.emit(main.id, 'task.notice', { taskId: main.id, text: '临时会话「整理」做好了' })
    await until(() => fake.sent.some((row) => row.text.includes('临时会话')))
  })

  it('splits a long reply and appends the web link', async () => {
    const { built, fake, userId } = await harness()
    await say(built, userId, '长'.repeat(18_000))
    await until(() => fake.sent.length >= 9, 20_000)
    expect(fake.sent.slice(0, -1).every((row) => row.text.length <= 2_000)).toBe(true)
    expect(fake.sent.at(-1)?.text).toContain('看网页')
  })

  it('sends heartbeat alerts by default, honors the switch and skips the outbound copy', async () => {
    const { built, cookie, fake, userId } = await harness()
    const id = randomUUID()
    built.db.createTask({ id, userId, kind: 'task', title: '周报', prompt: '写周报', status: 'done' })
    const task = built.db.task(id)!
    built.notifier.notifyHeartbeat(task, '看了看，有新情况', 'k1')
    await until(() => fake.sent.some((row) => row.text.includes('新情况')))
    built.notifier.notifyHeartbeat(task, '十分钟后另一件事', 'k2')
    await until(() => fake.sent.some((row) => row.text.includes('另一件事')))

    const patch = await built.app.inject({ method: 'PATCH', url: '/api/wechat', headers: { cookie }, payload: { notifyAgent: false } })
    expect(patch.statusCode).toBe(200)
    const before = fake.sent.length
    const second = randomUUID()
    built.db.createTask({ id: second, userId, kind: 'task', title: '第二件', prompt: '写', status: 'done' })
    built.notifier.notifyHeartbeat(built.db.task(second)!, '关掉以后不发', 'k2')
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(fake.sent).toHaveLength(before)

    const main = built.db.ensureMainTask(userId)
    await built.tasks.emit(main.id, 'task.notice', { taskId: main.id, text: '心跳自己的副本', heartbeat: true })
    const afterHeartbeatCopy = fake.sent.length
    await built.tasks.emit(main.id, 'task.notice', { taskId: main.id, text: '普通任务通知' })
    await until(() => fake.sent.some((row) => row.text.includes('普通任务通知')))
    expect(fake.sent).toHaveLength(afterHeartbeatCopy + 1)
  })

  it('forwards an emoji-only reply as the emoji itself', async () => {
    const { built, fake, userId } = await harness()
    const main = built.db.mainTask(userId)!
    const id = randomUUID()
    const roundId = randomUUID()
    built.db.createRound(roundId, main.id)
    const link = built.db.raw.prepare('SELECT ilink_bot_id, ilink_user_id FROM wechat_links WHERE user_id = ?').get(userId) as { ilink_bot_id: string; ilink_user_id: string }
    built.db.addMessage({ id: 'u1', taskId: main.id, role: 'user', text: '在吗', roundId, seq: built.db.nextMessageSeq(main.id), origin: { channel: 'wechat', accountId: link.ilink_bot_id, target: link.ilink_user_id } })
    built.db.addMessage({ id, taskId: main.id, role: 'assistant', text: '', roundId, seq: built.db.nextMessageSeq(main.id) })
    built.db.react('u1', userId, '👍')
    built.outbound.round(main.id, roundId, '', '👍')
    void built.outbound.announce(main.id, roundId)
    await until(() => fake.sent.length > 0, 20_000)
    expect(fake.sent[0]?.text).toBe('👍')
  })

  it('does not repeat the emoji when the reply has text', async () => {
    const { built, fake, userId } = await harness()
    const main = built.db.mainTask(userId)!
    const id = randomUUID()
    const roundId = randomUUID()
    built.db.createRound(roundId, main.id)
    const link = built.db.raw.prepare('SELECT ilink_bot_id, ilink_user_id FROM wechat_links WHERE user_id = ?').get(userId) as { ilink_bot_id: string; ilink_user_id: string }
    built.db.addMessage({ id: 'u2', taskId: main.id, role: 'user', text: '收到没', roundId, seq: built.db.nextMessageSeq(main.id), origin: { channel: 'wechat', accountId: link.ilink_bot_id, target: link.ilink_user_id } })
    built.db.addMessage({ id, taskId: main.id, role: 'assistant', text: '收到了', roundId, seq: built.db.nextMessageSeq(main.id) })
    built.db.react('u2', userId, '👍')
    built.outbound.round(main.id, roundId, '收到了', '👍')
    void built.outbound.announce(main.id, roundId)
    await until(() => fake.sent.length > 0, 20_000)
    expect(fake.sent[0]?.text).toBe('收到了')
  })

  it('fails the delivery on send -14 without expiring the link', async () => {
    const { built, cookie, fake, userId } = await harness()
    fake.sendErrcode = -14
    await say(built, userId, '发不出去')
    await until(() => (built.db.raw.prepare('SELECT error_category FROM outbound_deliveries WHERE payload LIKE ?').get('%发不出去%') as { error_category: string } | undefined)?.error_category === 'session_expired')
    const view = await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })
    expect((view.json() as { link: { status: string } | null }).link?.status).toBe('active')
  })
  it('strips an emoji first line on a real turn', async () => {
    const model = await fakeModel('emoji')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.some((row) => row.text === '收到了'), 15_000)
    expect(fake.sent.map((row) => row.text)).toEqual(['收到了'])
  }, 30_000)

  it('sends a real emoji-only turn as the emoji', async () => {
    const model = await fakeModel('emoji-only')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.some((row) => row.text === '👍'), 15_000)
    expect(fake.sent.map((row) => row.text)).toEqual(['👍'])
  }, 30_000)

  it('reports the step limit on a real turn', async () => {
    const model = await fakeModel('loop')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model, modelMaxSteps: 2 })
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.length > 0, 15_000)
    expect(fake.sent.map((row) => row.text).join('\n')).toContain('步数用完')
  }, 30_000)

  it('reports an empty answer on a real turn', async () => {
    const model = await fakeModel('empty')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.length > 0, 15_000)
    expect(fake.sent.map((row) => row.text).join('\n')).toContain('没拿到结果')
  }, 30_000)

  it('reports an idle timeout on a real turn', async () => {
    const model = await fakeModel('stall')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model, modelTimeoutMs: 5_000 })
    await runTurn(built, cookie, userId)
    await until(() => fake.sent.length > 0, 20_000)
    expect(fake.sent.map((row) => row.text).join('\n')).toContain('太久没回话')
  }, 30_000)

  it('reuses the queued client_id when a send is retried', async () => {
    const model = await fakeModel()
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    fake.sendSequence = [{ ret: 5, errmsg: 'boom' }]
    await runTurn(built, cookie, userId)
    await until(() => deliveryRow(built, '最终答案') !== undefined)
    const row = built.db.raw.prepare("SELECT client_id FROM outbound_deliveries WHERE payload LIKE '%最终答案%'").get() as { client_id: string }
    await until(() => fake.sent.some((sent) => sent.text === '最终答案'), 15_000)
    expect(fake.sent.find((sent) => sent.text === '最终答案')?.clientId).toBe(row.client_id)
  }, 30_000)


  it('routes the reply to WeChat after a WeChat interjection', async () => {
    const model = await fakeModel('slow-answer')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId, false)
    await wait(500)
    fake.updates.push(textUpdate(77, '插一句'))
    await until(() => fake.sent.some((row) => row.text.includes('网页回合的回答')), 12_000)
    expect(fake.sent.find((row) => row.text.includes('网页回合的回答'))?.to).toBe(FAKE_OWNER)
  }, 30_000)
})

async function workspaceFile(built: BuiltApp, userId: string, name: string, bytes: Buffer): Promise<void> {
  const main = built.db.mainTask(userId)!
  const dir = path.join(built.config.storageRoot, 'users', userId, 'tasks', main.id)
  await mkdir(dir, { recursive: true })
  await writeFile(path.join(dir, name), bytes)
}

function fakeRows(built: BuiltApp): boolean { return (built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_deliveries').get() as { n: number }).n > 0 }

async function historyRound(built: BuiltApp, cookie: string, userId: string) {
  const main = built.db.mainTask(userId)!
  const history = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}/history`, headers: { cookie } })
  return (history.json() as { rounds: { round: { id: string; status: string }; delivery?: { status: string; channel: string }; bubbles: { text: string | null; channel?: string; delivery?: { status: string } }[] }[] }).rounds.at(-1)!
}

describe('active channel send', () => {
  it('sends tool text to WeChat and keeps one web bubble with its state', async () => {
    const model = await fakeModel('send')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId, false)
    await until(() => fake.sent.some((row) => row.text === '给微信的话'), 15_000)
    expect(fake.sent.some((row) => row.text === '最终答案')).toBe(false)
    const round = await historyRound(built, cookie, userId)
    const bubble = round.bubbles.find((one) => one.text === '给微信的话')!
    expect(bubble.channel).toBe('wechat')
    expect(round.delivery).toBeFalsy()
    await until(async () => (await historyRound(built, cookie, userId)).bubbles.find((one) => one.text === '给微信的话')?.delivery?.status === 'sent')
    expect(fake.sent.filter((row) => row.text === '给微信的话')).toHaveLength(1)
  }, 30_000)

  it('uploads an image, shows its bubble, and is not duplicated as text', async () => {
    const model = await fakeModel('send-media')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await workspaceFile(built, userId, 'pic.png', Buffer.from('89504e470d0a1a0a', 'hex'))
    await runTurn(built, cookie, userId, false)
    await until(() => fake.sent.some((row) => row.kind === 2), 15_000)
    expect(fake.uploads).toBe(1)
    const main = built.db.mainTask(userId)!
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie } })
    const bubble = (detail.json() as { bubbles: { text: string; channel: string; deliverable?: { id: string } }[] }).bubbles.find((one) => one.text === '图.png')!
    expect(bubble.channel).toBe('wechat')
    expect(bubble.deliverable?.id).toBeTruthy()
    expect((bubble.deliverable as { path?: string }).path).toBeUndefined()
    await until(async () => (await historyRound(built, cookie, userId)).bubbles.find((one) => one.text === '图.png')?.delivery?.status === 'sent')
  }, 30_000)

  it('does not fail a round that only sent tool text', async () => {
    const model = await fakeModel('send-only')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId, false)
    await until(() => fake.sent.some((row) => row.text === '给微信的话'), 15_000)
    await until(() => built.db.raw.prepare('SELECT 1 FROM rounds WHERE task_id = ? AND status = ?').get(built.db.mainTask(userId)!.id, 'done') !== undefined)
    expect(built.db.raw.prepare('SELECT 1 FROM rounds WHERE task_id = ? AND status = ?').get(built.db.mainTask(userId)!.id, 'failed')).toBeUndefined()
  }, 30_000)

  it('sends a workspace file', async () => {
    const model = await fakeModel('send-file')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await workspaceFile(built, userId, 'doc.pdf', Buffer.from('%PDF-1.4 test'))
    await runTurn(built, cookie, userId, false)
    await until(() => fake.sent.some((row) => row.kind === 4), 15_000)
    expect(fake.sent.find((row) => row.kind === 4)?.fileName).toBe('doc.pdf')
  }, 30_000)

  it('accepts a deliverable from the same owner, not a stranger', async () => {
    const model = await fakeModel('send-deliverable')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    await workspaceFile(built, userId, 'doc.pdf', Buffer.from('%PDF-1.4 test'))
    const main = built.db.mainTask(userId)!
    const filePath = path.join(built.config.storageRoot, 'users', userId, 'tasks', main.id, 'doc.pdf')
    const otherId = randomUUID()
    built.db.createTask({ id: otherId, userId, kind: 'side', title: '自己的别处', prompt: 'x', status: 'done' })
    const strangerId = randomUUID()
    built.db.createUser({ id: strangerId, username: 'stranger', displayName: '别人', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    const strangerTask = randomUUID()
    built.db.createTask({ id: strangerTask, userId: strangerId, kind: 'side', title: '别人的', prompt: 'x', status: 'done' })
    const foreign = randomUUID()
    built.db.addDeliverable({ id: foreign, taskId: strangerTask, path: filePath, name: 'doc.pdf', size: 13, mime: 'application/pdf' })
    modelArgs.id = foreign
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.flatMap((one) => one.messages ?? []).some((one) => one.role === 'tool'))
    const rejected = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool').at(-1)!
    expect(JSON.stringify(rejected.content)).toContain('Error')
    expect(fake.sent).toHaveLength(0)
    const id = randomUUID()
    built.db.addDeliverable({ id, taskId: otherId, path: filePath, name: 'doc.pdf', size: 13, mime: 'application/pdf' })
    modelArgs.id = id
    await runTurn(built, cookie, userId, false)
    await until(() => fake.sent.some((row) => row.kind === 4), 15_000)
  }, 30_000)

  it('lets a side chat and a real background card send a file', async () => {
    for (const kind of ['side', 'task'] as const) {
      const model = await fakeModel('send-file')
      const { built, fake, userId } = await harness({ modelBaseUrl: model })
      const owner = toSessionUser(built.db.user(userId)!)
      const main = built.db.mainTask(userId)!
      const marker = `真实发送 ${kind} ${randomUUID()}`
      const child = await built.tasks.create(owner, { kind, parentId: main.id, depth: kind === 'task' ? 1 : 0, prompt: marker }, {
        prepare: async (id, taskId) => {
          const dir = path.join(built.config.storageRoot, 'users', id, 'tasks', taskId)
          await mkdir(dir, { recursive: true })
          await writeFile(path.join(dir, 'doc.pdf'), Buffer.from('%PDF-1.4 test'))
        },
      })
      await until(() => modelBodies.some((body) => JSON.stringify(body).includes(marker)))
      await until(() => fake.sent.some((row) => row.kind === 4), 15_000)
      expect(fake.sent.find((row) => row.kind === 4)?.fileName).toBe('doc.pdf')
    }
  }, 60_000)

  it('keeps channel_send out of shared, cobuild and toolset chats', async () => {
    const model = await fakeModel()
    const { built, userId } = await harness({ modelBaseUrl: model })
    const owner = toSessionUser(built.db.user(userId)!)
    const peer = randomUUID()
    built.db.createUser({ id: peer, username: 'peer', displayName: '朋友', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    const toolsFor = async (marker: string, start: () => Promise<unknown>): Promise<string[]> => {
      await start()
      await until(() => modelBodies.some((body) => JSON.stringify(body).includes(marker)))
      const body = modelBodies.find((one) => JSON.stringify(one).includes(marker))!
      return (body.tools ?? []).map((one) => one.function?.name).filter((name): name is string => typeof name === 'string')
    }
    const settle = async (taskId: string): Promise<void> => {
      await until(() => !built.tasks.busy(taskId) && ['done', 'failed', 'cancelled', 'waiting_user'].includes(built.db.task(taskId)?.status ?? ''))
    }
    const group = built.tasks.createGroup(owner, '群', [{ id: peer }])
    built.db.markGroupJoined(group.groupId, peer)
    const groupMark = `群 ${randomUUID()}`
    expect(await toolsFor(groupMark, () => built.tasks.groupSay(built.db.groupById(group.groupId)!, owner, `@[lulu:${userId}] ${groupMark}`, [userId]))).not.toContain('channel_send')
    await settle(group.taskId)
    expect(JSON.stringify(modelBodies.find((body) => JSON.stringify(body).includes(groupMark)))).not.toContain('## 微信窗口')

    built.db.putContact(userId, peer, 'accepted')
    built.db.putContact(peer, userId, 'accepted')
    const dm = built.tasks.createDm(owner, toSessionUser(built.db.user(peer)!))
    const dmMark = `私聊 ${randomUUID()}`
    expect(await toolsFor(dmMark, () => built.tasks.dmSay(built.db.dmById(dm.dmId)!, toSessionUser(built.db.user(peer)!), dmMark))).not.toContain('channel_send')
    await settle(dm.taskId)

    const cobuildMark = `共建 ${randomUUID()}`
    const cobuild = await built.tasks.create(owner, { prompt: cobuildMark, cobuildClaimId: 'claim', cobuildRole: 'worker' })
    expect(await toolsFor(cobuildMark, async () => built.tasks.message(owner, cobuild.id, cobuildMark))).not.toContain('channel_send')
    await settle(cobuild.id)
    const childMark = `共建子卡 ${randomUUID()}`
    const child = await built.tasks.create(owner, { kind: 'task', depth: 1, parentId: cobuild.id, prompt: childMark })
    expect(await toolsFor(childMark, async () => built.tasks.message(owner, child.id, childMark))).not.toContain('channel_send')
    await settle(child.id)
    const claimMark = `只有 claim ${randomUUID()}`
    const claimOnly = await built.tasks.create(owner, { prompt: claimMark, cobuildClaimId: 'claim-only' })
    expect(await toolsFor(claimMark, async () => built.tasks.message(owner, claimOnly.id, claimMark))).not.toContain('channel_send')
    await settle(claimOnly.id)
    const toolsetMark = `工具集 ${randomUUID()}`
    const toolset = await built.tasks.create(owner, { prompt: toolsetMark, toolset: 'doc' })
    expect(await toolsFor(toolsetMark, async () => built.tasks.message(owner, toolset.id, toolsetMark))).not.toContain('channel_send')
    await settle(toolset.id)

    const admin = (await built.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: 'admin-password-1' } })).headers['set-cookie'] as string
    const project = (await built.app.inject({ method: 'POST', url: '/api/projects', headers: { cookie: admin }, payload: { name: '共享' } })).json().project.id as string
    const sharedMark = `项目旁聊 ${randomUUID()}`
    const shared = await built.tasks.create(owner, { prompt: sharedMark, projectId: project })
    expect(await toolsFor(sharedMark, async () => built.tasks.message(owner, shared.id, sharedMark))).not.toContain('channel_send')
    await settle(shared.id)
    const sharedChildMark = `项目子卡 ${randomUUID()}`
    const sharedChild = await built.tasks.create(owner, { kind: 'task', depth: 1, parentId: shared.id, prompt: sharedChildMark })
    expect(await toolsFor(sharedChildMark, async () => built.tasks.message(owner, sharedChild.id, sharedChildMark))).not.toContain('channel_send')
    await settle(sharedChild.id)

    const parent = await built.tasks.create(owner, { prompt: '父任务' })
    const orphanMark = `父没了 ${randomUUID()}`
    const orphan = await built.tasks.create(owner, { kind: 'task', depth: 1, parentId: parent.id, prompt: orphanMark })
    built.db.raw.exec('PRAGMA foreign_keys = OFF')
    built.db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(parent.id)
    built.db.raw.exec('PRAGMA foreign_keys = ON')
    expect(await toolsFor(orphanMark, async () => built.tasks.message(owner, orphan.id, orphanMark))).not.toContain('channel_send')
    await settle(orphan.id)
  }, 90_000)

  it('rejects a symlink pointing outside the workspace', async () => {
    const model = await fakeModel('send-escape')
    const { built, cookie, fake, userId } = await harness({ modelBaseUrl: model })
    const outside = path.join(built.config.storageRoot, 'outside.png')
    await mkdir(built.config.storageRoot, { recursive: true })
    await writeFile(outside, Buffer.from('89504e470d0a1a0a', 'hex'))
    const main = built.db.mainTask(userId)!
    const dir = path.join(built.config.storageRoot, 'users', userId, 'tasks', main.id)
    await mkdir(dir, { recursive: true })
    await symlink(outside, path.join(dir, 'link.png'))
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.some((one) => JSON.stringify(one.messages ?? []).includes('link.png')))
    expect(fake.sent).toHaveLength(0)
  }, 30_000)

  it('returns sent only after the delivery confirms', async () => {
    const model = await fakeModel('send')
    const { built, cookie, userId, fake } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.some((one) => (one.messages ?? []).some((message) => message.role === 'tool' && JSON.stringify(message.content).includes('deliveryId'))))
    const toolResult = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool').find((one) => JSON.stringify(one.content).includes('deliveryId'))!
    expect(JSON.parse(String(toolResult.content)).status).toBe('sent')
    expect(fake.sent.some((row) => row.text === '给微信的话')).toBe(true)
  }, 30_000)

  it('returns the failure category instead of pretending it queued', async () => {
    const model = await fakeModel('send')
    const { built, cookie, userId, fake } = await harness({ modelBaseUrl: model })
    fake.sendSequence = [{ ret: -1, errmsg: 'bad message' }]
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.some((one) => (one.messages ?? []).some((message) => message.role === 'tool' && JSON.stringify(message.content).includes('deliveryId'))))
    const toolResult = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool').find((one) => JSON.stringify(one.content).includes('deliveryId'))!
    expect(JSON.parse(String(toolResult.content)).status).toBe('failed')
    expect(JSON.parse(String(toolResult.content)).category).toBe('rejected')
  }, 30_000)

  it('reports a limited retry without calling it delivered', async () => {
    const model = await fakeModel('send')
    const { built, cookie, userId, fake } = await harness({ modelBaseUrl: model })
    fake.sendSequence = [{ ret: -2, errmsg: 'too many requests' }, { ret: -2, errmsg: 'too many requests' }]
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.some((one) => (one.messages ?? []).some((message) => message.role === 'tool' && JSON.stringify(message.content).includes('deliveryId'))))
    const toolResult = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool').find((one) => JSON.stringify(one.content).includes('deliveryId'))!
    const answer = JSON.parse(String(toolResult.content)) as { status: string; category: string }
    expect(answer.status).toBe('retrying')
    expect(answer.category).toBe('limited')
  }, 30_000)

  it('returns the first failed chunk of a long text immediately and leaves no watcher', async () => {
    const model = await fakeModel('send-long')
    const { built, cookie, userId, fake } = await harness({ modelBaseUrl: model })
    fake.sendSequence = [{ ret: -1, errmsg: 'bad message' }]
    const started = Date.now()
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.some((one) => (one.messages ?? []).some((message) => message.role === 'tool' && JSON.stringify(message.content).includes('deliveryId'))))
    const toolResult = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool').find((one) => JSON.stringify(one.content).includes('deliveryId'))!
    const answer = JSON.parse(String(toolResult.content)) as { status: string; category: string }
    expect(answer.status).toBe('failed')
    expect(answer.category).toBe('rejected')
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(built.outboundStore.watcherCount).toBe(0)
  }, 30_000)

  it('answers sending on timeout and records the late failure for the next turn', async () => {
    const model = await fakeModel('send')
    const { built, cookie, userId, fake } = await harness({ modelBaseUrl: model, sendWaitMs: 50 })
    fake.sendDelayMs = 200
    fake.sendSequence = [{ ret: -1, errmsg: 'bad message' }]
    const events: { status: string; category?: string }[] = []
    built.log.subscribeAll((_taskId, event) => {
      if (event.kind === 'delivery.updated') events.push(event.payload as { status: string; category?: string })
    })
    const main = built.db.mainTask(userId)!
    await runTurn(built, cookie, userId, true)
    await until(() => modelBodies.some((one) => (one.messages ?? []).some((message) => message.role === 'tool' && JSON.stringify(message.content).includes('deliveryId'))))
    const toolResult = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool').find((one) => JSON.stringify(one.content).includes('deliveryId'))!
    const answer = JSON.parse(String(toolResult.content)) as { status: string; deliveryId: string }
    expect(answer.status).toBe('sending')
    expect(['queued', 'sending']).toContain(built.outboundStore.get(answer.deliveryId)?.status)
    const assistantsAtAnswer = (built.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'assistant'").get(main.id) as { n: number }).n

    // 状态先落库、事件随后异步追加；等事件本身，才不会在两者之间抢先断言。
    await until(() => events.some((event) => event.status === 'failed'))
    expect(built.outboundStore.get(answer.deliveryId)?.status).toBe('failed')
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'assistant'").get(main.id) as { n: number }).n).toBe(assistantsAtAnswer)

    const bubbles = (built.db.raw.prepare('SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ?').get(main.id) as { n: number }).n
    const assistants = (built.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'assistant'").get(main.id) as { n: number }).n
    await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM rounds WHERE task_id = ? AND status = 'running'").get(main.id) as { n: number }).n === 0)
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.some((one) => JSON.stringify(one.messages ?? []).includes('没送到微信')))
    const pending = (built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_context WHERE task_id = ?').get(main.id) as { n: number }).n
    const consumed = (built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_context WHERE task_id = ? AND consumed_at IS NOT NULL').get(main.id) as { n: number }).n
    expect(pending).toBeGreaterThan(0)
    expect(consumed).toBe(pending)
    expect(bubbles).toBeGreaterThan(0)
  }, 30_000)

  it('refuses a tool send when the 24h window is closed and queues nothing', async () => {
    const model = await fakeModel('send')
    const { built, cookie, userId, fake } = await harness({ modelBaseUrl: model })
    built.db.raw.prepare('UPDATE wechat_links SET last_message_at = ? WHERE user_id = ?').run(Date.now() - 25 * 3_600_000, userId)
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.some((one) => (one.messages ?? []).some((message) => message.role === 'tool' && JSON.stringify(message.content).includes('window_closed'))))
    const toolResult = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool' && JSON.stringify(one.content).includes('window_closed')).at(-1)!
    expect(JSON.stringify(toolResult.content)).toContain('window_closed')
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM outbound_deliveries').get() as { n: number }).n).toBe(0)
    expect(fake.sent).toHaveLength(0)
  }, 30_000)

  it('reports a session that is not ready and sends no text', async () => {
    const model = await fakeModel('send')
    const { built, cookie, userId, fake } = await harness({ modelBaseUrl: model })
    built.db.raw.prepare('UPDATE wechat_links SET context_token = NULL WHERE user_id = ?').run(userId)
    await runTurn(built, cookie, userId, false)
    await until(() => modelBodies.some((one) => (one.messages ?? []).some((message) => message.role === 'tool')))
    const toolResult = modelBodies.flatMap((one) => one.messages ?? []).filter((one) => one.role === 'tool').at(-1)!
    expect(JSON.stringify(toolResult.content)).toContain('Error')
    expect(fake.sent.some((row) => row.text === '给微信的话')).toBe(false)
  }, 30_000)

  it('does not offer the tool when WeChat is not connected', async () => {
    const model = await fakeModel('send')
    const { built, cookie, userId } = await harness({ modelBaseUrl: model })
    built.db.raw.prepare("UPDATE wechat_links SET status = 'disconnected' WHERE user_id = ?").run(userId)
    await runTurn(built, cookie, userId)
    await until(() => modelBodies.length > 0)
    const names = (modelBodies[0]?.tools ?? []).map((one) => one.function?.name)
    expect(names).not.toContain('channel_send')
  }, 30_000)
})

describe('origins and notices on the web', () => {
  it('puts the origin channel on message.user and in history', async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.mainTask(userId)!
    const seen: Record<string, unknown>[] = []
    const off = built.log.subscribe(main.id, (event) => { if (event.kind === 'message.user') seen.push(event.payload) })
    const user = toSessionUser(built.db.user(userId)!)
    const link = built.db.raw.prepare('SELECT ilink_bot_id, ilink_user_id FROM wechat_links WHERE user_id = ?').get(userId) as { ilink_bot_id: string; ilink_user_id: string }
    await built.tasks.message(user, main.id, '微信来的一句', undefined, undefined, undefined, { channel: 'wechat', accountId: link.ilink_bot_id, target: link.ilink_user_id })
    off()
    expect(seen.at(-1)?.originChannel).toBe('wechat')
    const round = await historyRound(built, cookie, userId)
    expect((round as { user?: { originChannel?: string } }).user?.originChannel).toBe('wechat')
  })

  it('shows a notice bubble and its delivery state', async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.mainTask(userId)!
    built.outbound.notice(userId, main.id, 'n1', '做好了')
    built.outbound.notice(userId, main.id, 'n2', '做好了')
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie } })
    const bubbles = (detail.json() as { bubbles: { text: string; channel: string }[] }).bubbles.filter((one) => one.text === '做好了')
    expect(bubbles).toHaveLength(1)
    expect(bubbles[0]!.channel).toBe('wechat')
    const round = await historyRound(built, cookie, userId)
    expect(round.round.status).toBe('done')
    await until(async () => (await historyRound(built, cookie, userId)).bubbles.find((one) => one.text === '做好了')?.delivery?.status === 'sent')
  })

  it('reuses the heartbeat bubble instead of writing a second one', async () => {
    const { built, userId } = await harness()
    const main = built.db.mainTask(userId)!
    const round = randomUUID()
    const bubble = randomUUID()
    built.db.createRound(round, main.id)
    const original = `有新情况${'长'.repeat(350)}`
    built.db.addBubble({ id: bubble, taskId: main.id, roundId: round, type: 'text', text: original })
    const before = (built.db.raw.prepare('SELECT COUNT(*) AS n FROM rounds WHERE task_id = ?').get(main.id) as { n: number }).n
    built.notifier.notifyHeartbeat(main, original, 'hb1', { roundId: round, bubbleId: bubble })
    const rows = built.db.raw.prepare('SELECT text, channel FROM bubbles WHERE task_id = ?').all(main.id) as unknown as { text: string; channel: string | null }[]
    expect(rows.filter((one) => one.text?.startsWith('有新情况'))).toHaveLength(1)
    expect(rows.find((one) => one.text?.startsWith('有新情况'))?.text).toBe(original)
    expect(rows.find((one) => one.text?.startsWith('有新情况'))?.channel).toBe('wechat')
    expect((built.db.raw.prepare('SELECT COUNT(*) AS n FROM rounds WHERE task_id = ?').get(main.id) as { n: number }).n).toBe(before)
    await until(() => fakeRows(built))
  })

  it('puts a task-less schedule notice in the main chat', async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.mainTask(userId)!
    built.outbound.notice(userId, null, 'skip1', '定时被跳过')
    const detail = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}`, headers: { cookie } })
    const bubble = (detail.json() as { bubbles: { text: string; channel: string }[] }).bubbles.find((one) => one.text === '定时被跳过')
    expect(bubble?.channel).toBe('wechat')
  })

  it('returns a WeChat interjection to WeChat and still answers in the web round', async () => {
    const model = await fakeModel('slow-answer')
    const { built, fake, cookie, userId } = await harness({ modelBaseUrl: model })
    await runTurn(built, cookie, userId, false)
    await wait(400)
    fake.updates.push(textUpdate(9, '微信插一句'))
    await until(() => fake.sent.some((row) => row.text.includes('网页回合的回答')), 15_000)
  }, 30_000)
})

describe('retry and visitor', () => {
  it('retries only failed deliveries and refuses while one is queued', async () => {
    const { built, fake, cookie, userId } = await harness()
    const main = built.db.mainTask(userId)!
    await say(built, userId, '第一段')
    await until(() => deliveryRow(built, '第一段') !== undefined)
    built.db.raw.prepare("UPDATE outbound_deliveries SET status = 'failed', error_category = 'rejected' WHERE payload LIKE '%第一段%'").run()
    const round = built.db.raw.prepare('SELECT round_id FROM outbound_deliveries WHERE payload LIKE ? ORDER BY created_at DESC LIMIT 1').get('%第一段%') as { round_id: string }
    fake.holdSends()
    const retried = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/rounds/${round.round_id}/retry`, headers: { cookie } })
    expect(retried.statusCode).toBe(200)
    await until(() => ['queued', 'sending'].includes((built.db.raw.prepare("SELECT status FROM outbound_deliveries WHERE round_id = ?").get(round.round_id) as { status: string }).status))
    const busy = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/rounds/${round.round_id}/retry`, headers: { cookie } })
    expect(busy.statusCode).toBe(409)
    fake.releaseSends()
  })

  it('hides the tool from a heartbeat check', async () => {
    const model = await fakeModel()
    const { built, userId } = await harness({ modelBaseUrl: model })
    await built.tasks.create(toSessionUser(built.db.user(userId)!), { prompt: '看一眼', kind: 'side', agentCheck: true })
    await until(() => modelBodies.length > 0)
    const names = (modelBodies[0]?.tools ?? []).map((one) => one.function?.name)
    expect(names).not.toContain('channel_send')
  }, 30_000)

  it('hides the tool from a visitor', async () => {
    const model = await fakeModel()
    const { built, userId } = await harness({ modelBaseUrl: model })
    const peerId = randomUUID()
    built.db.createUser({ id: peerId, username: 'peer', displayName: '朋友', passwordHash: 'x', role: 'member', quota: { maxConcurrentTasks: 1, maxStorageBytes: 1, maxCpu: 1, maxMemoryMb: 1 } })
    const taskId = randomUUID()
    built.db.createTask({ id: taskId, userId, kind: 'friend', title: '私聊', prompt: 'x', status: 'queued' })
    const dm = built.db.addDm(randomUUID(), taskId)
    built.db.addDmMember(dm.id, userId, peerId)
    built.db.addDmMember(dm.id, peerId, userId)
    await built.tasks.dmSay(dm, toSessionUser(built.db.user(peerId)!), '你好')
    await until(() => modelBodies.length > 0)
    const names = (modelBodies[0]?.tools ?? []).map((one) => one.function?.name)
    expect(names).not.toContain('channel_send')
  }, 30_000)
})

describe('upload address guard', () => {
  it('stops after three redirects instead of looping forever', async () => {
    const fake = new FakeIlink()
    await fake.listen()
    try {
      fake.uploadRedirects = 100
      const { WechatApi } = await import('../src/wechat/api.js')
      await expect(new WechatApi(fake.url).upload(`${fake.url}/upload`, Buffer.from('x'), true)).rejects.toThrow('跳转')
      expect(fake.uploadRedirects).toBe(96)
    } finally {
      await fake.close()
    }
  })

  it('rejects a plain http CDN address unless loopback is allowed', async () => {
    const { WechatApi } = await import('../src/wechat/api.js')
    const api = new WechatApi('http://127.0.0.1:1')
    await expect(api.upload('http://novac2c.cdn.weixin.qq.com/x', Buffer.from('x'), false)).rejects.toThrow('https')
  })
})

describe('sendText and single retry', () => {
  it('cleans markdown and splits long tool text with delivery events', async () => {
    const { built, userId } = await harness()
    const main = built.db.mainTask(userId)!
    const round = randomUUID()
    const bubble = randomUUID()
    built.db.createRound(round, main.id)
    built.db.addBubble({ id: bubble, taskId: main.id, roundId: round, type: 'text', text: 'x', channel: 'wechat' })
    const events: { messageId?: string; status: string }[] = []
    const off = built.log.subscribe(main.id, (event) => { if (event.kind === 'delivery.updated') events.push(event.payload) })
    built.outbound.sendText(main.id, round, { channel: 'wechat', accountId: 'a', target: 'owner@im.wechat' }, { id: randomUUID(), messageId: bubble, text: `**粗体** ${'字'.repeat(2_100)}` })
    const rows = built.db.raw.prepare('SELECT payload FROM outbound_deliveries WHERE message_id = ?').all(bubble) as unknown as { payload: string }[]
    expect(rows.length).toBeGreaterThan(1)
    expect(rows[0]!.payload).not.toContain('**')
    await until(() => events.some((one) => one.messageId === bubble))
    off()
  })

  it('announces the queued state after retrying a single bubble', async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.mainTask(userId)!
    const round = randomUUID()
    const bubble = randomUUID()
    built.db.createRound(round, main.id)
    built.db.addBubble({ id: bubble, taskId: main.id, roundId: round, type: 'text', text: 'x', channel: 'wechat' })
    built.db.raw.prepare("INSERT INTO outbound_deliveries (id, user_id, task_id, round_id, message_id, group_key, channel, target, payload, idempotency_key, client_id, status, error_category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'g', 'wechat', 'owner@im.wechat', '{\"kind\":\"text\",\"text\":\"x\"}', 'k', 'c', 'failed', 'rejected', 1, 1)").run(randomUUID(), userId, main.id, round, bubble)
    const events: { messageId?: string; status: string }[] = []
    const off = built.log.subscribe(main.id, (event) => { if (event.kind === 'delivery.updated') events.push(event.payload) })
    const retried = await built.app.inject({ method: 'POST', url: `/api/tasks/${main.id}/rounds/${round}/retry`, headers: { cookie } })
    expect(retried.statusCode).toBe(200)
    await until(() => events.some((one) => one.messageId === bubble && one.status === 'queued'))
    off()
  })
})

describe('followups', () => {
  it('does not reuse a non-main notice bubble', async () => {
    const { built, userId } = await harness()
    const main = built.db.mainTask(userId)!
    const side = randomUUID()
    built.db.createTask({ id: side, userId, kind: 'side', parentId: main.id, title: '临时会话', prompt: 'x', status: 'done' })
    const round = randomUUID()
    built.db.createRound(round, side)
    built.db.addBubble({ id: randomUUID(), taskId: side, roundId: round, type: 'text', text: '临时会话带回' })
    await built.tasks.emit(side, 'task.notice', { taskId: side, roundId: round, text: '临时会话带回' })
    const mainBubbles = built.db.raw.prepare("SELECT 1 FROM bubbles WHERE task_id = ? AND text = '临时会话带回'").all(main.id)
    const sideBubbles = built.db.raw.prepare("SELECT 1 FROM bubbles WHERE task_id = ? AND text = '临时会话带回'").all(side)
    expect(mainBubbles).toHaveLength(1)
    expect(sideBubbles).toHaveLength(1)
  })

  it('returns only the bubbles of the requested older page', async () => {
    const { built, cookie, userId } = await harness()
    const main = built.db.mainTask(userId)!
    const make = (seq: number, at: number, bubble: boolean): void => {
      const round = randomUUID()
      const id = randomUUID()
      built.db.createRound(round, main.id)
      built.db.addMessage({ id, taskId: main.id, role: 'user', text: `m${seq}`, roundId: round, seq, senderId: userId })
      built.db.raw.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(at, id)
      if (bubble) built.db.addBubble({ id: randomUUID(), taskId: main.id, roundId: round, type: 'text', text: `b${seq}`, channel: 'wechat' })
    }
    make(1, 1_000, true)
    make(2, 2_000, true)
    make(3, 3_000, false)
    for (const bubble of built.db.raw.prepare('SELECT id, text FROM bubbles WHERE task_id = ?').all(main.id) as unknown as { id: string; text: string }[]) {
      built.db.raw.prepare('UPDATE bubbles SET created_at = ? WHERE id = ?').run(Number(bubble.text.slice(1)) * 1_000, bubble.id)
    }
    const page = await built.app.inject({ method: 'GET', url: `/api/tasks/${main.id}?before=3`, headers: { cookie } })
    const bubbles = (page.json() as { bubbles: { text: string }[] }).bubbles.map((one) => one.text)
    expect(bubbles).toEqual(['b1', 'b2'])
  })
})
