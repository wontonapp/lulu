import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildApp, type BuiltApp } from '../src/app.js'
import { ask as askGuide, connected, items as guideItems, open as openGuide, recommend, mark as markGuide, recommendedItems, save as saveGuide, settleExhausted } from '../src/onboarding/checklist.js'
import { FakeIlink } from './fixtures/fake-ilink.js'
import { defaultsFixture } from './mint-helpers.js'

const closers: (() => Promise<void>)[] = []

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('timed out')
}

function chunk(delta: Record<string, unknown>, finish: string | null = null): string {
  return `data: ${JSON.stringify({ id: 'chunk', object: 'chat.completion.chunk', created: 0, model: 'fake', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
}

function call(index: number, id: string, name: string, args: unknown): Record<string, unknown> {
  return { index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}

interface FakeModel {
  url: string
  requests: () => number
  tools: () => string[]
  toolsFor: (text: string) => string[]
  userBlocks: () => string[]
  block(step?: string): void
  blocked(): boolean
  release(): void
  close(): Promise<void>
}

type WireMessage = { role: string; content: unknown; tool_calls?: { function?: { name?: string } }[] }

/** Scripted guide: save what the user says, do the first job, then ask the two cards. */
async function fakeModel(): Promise<FakeModel> {
  let requests = 0
  let tools: string[] = []
  const userBlocks: string[] = []
  const toolsByText = new Map<string, string[]>()
  let hold: Promise<void> | null = null
  let blocked = false
  let holdOn = 'onboarding_ask'
  let openHold: (() => void) | null = null
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (part) => {
      body += part
    })
    request.on('end', async () => {
      requests += 1
      const parsed = JSON.parse(body || '{}') as { messages?: WireMessage[]; tools?: { function?: { name?: string } }[] }
      const messages = parsed.messages ?? []
      if (parsed.tools) tools = parsed.tools.map((tool) => tool.function?.name ?? '')
      const textOf = (content: unknown): string => (typeof content === 'string' ? content : Array.isArray(content) ? content.flatMap((part) => (part && typeof part === 'object' && (part as { type?: string }).type === 'text' ? [String((part as { text?: unknown }).text ?? '')] : [])).join('\n') : '')
      const users = messages.flatMap((message, index) => (message.role === 'user' ? [{ index, text: (() => { const full = textOf(message.content); const split = full.lastIndexOf('\n\n'); return split >= 0 ? full.slice(split + 2) : full })() }] : []))
      const found = [...users].reverse().find((row) => ['阿泽', '行业新闻', '先不连', '就行', '以后再说', '谢谢', '再问安静'].some((key) => row.text.includes(key)))
      const said = found?.text ?? ''
      if (typeof found?.text === 'string') userBlocks.push(found.text)
      if (parsed.tools && found) toolsByText.set(found.text, parsed.tools.map((tool) => tool.function?.name ?? ''))
      const names = found ? messages.slice(found.index + 1).flatMap((message) => (message.tool_calls ?? []).map((entry) => entry.function?.name ?? '')) : []
      if (hold && names.includes(holdOn)) { blocked = true; await hold; blocked = false }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      response.flushHeaders()
      const done = (): void => {
        response.write(chunk({}, 'stop'))
        response.end('data: [DONE]\n\n')
      }
      if (!parsed.tools) {
        response.write(chunk({ content: '嗯。' }))
        done()
        return
      }
      if (said.includes('阿泽') && !names.includes('onboarding_save')) {
        response.write(chunk({ content: '记下了：阿泽，市场部。' }))
        response.write(chunk({ tool_calls: [call(0, 'c1', 'onboarding_save', { name: '阿泽', occupation: '市场部' })] }))
      } else if (said.includes('阿泽') && !names.includes('onboarding_ask')) {
        response.write(chunk({ content: '最想让我先替你做什么？' }))
        response.write(chunk({ tool_calls: [call(0, 'c2', 'onboarding_ask', { key: 'need' })] }))
      } else if (said.includes('行业新闻')) {
        // The main chat has no file tools; it hands the job to a card. The card
        // itself writes and delivers.
        const canDispatch = parsed.tools?.some((tool) => tool.function?.name === 'task_dispatch') === true
        if (canDispatch && !names.includes('onboarding_save')) response.write(chunk({ tool_calls: [call(0, 'c3', 'onboarding_save', { need: '整理今天的行业新闻' })] }))
        else if (canDispatch && !names.includes('task_dispatch')) response.write(chunk({ tool_calls: [call(0, 'c6', 'task_dispatch', { title: '整理行业新闻', prompt: '整理今天的行业新闻，写成一页 news.md 交付' })] }))
        else if (canDispatch) response.write(chunk({ content: '好，我这就去做。' }))
        else if (!names.includes('file_write')) response.write(chunk({ tool_calls: [call(0, 'c4', 'file_write', { path: 'news.md', content: '# 今天的行业新闻' })] }))
        else if (!names.includes('deliver')) response.write(chunk({ tool_calls: [call(0, 'c5', 'deliver', { path: 'news.md', name: '行业新闻.md' })] }))
        else response.write(chunk({ content: '做好了。' }))
      } else if (said.includes('先不连')) {
        response.write(chunk({ content: '好的，平台先不连。' }))
      } else if (said.includes('就行')) {
        if (!names.includes('onboarding_save')) response.write(chunk({ tool_calls: [call(0, 'c8', 'onboarding_save', { quiet: said.match(/(\d\d:\d\d) 到 (\d\d:\d\d)/)?.slice(1).join('-') ?? '22:00-08:00' })] }))
        else response.write(chunk({ content: '好，晚上不打扰你。' }))
      } else if (said.includes('再问安静')) {
        if (!names.includes('onboarding_ask')) {
          response.write(chunk({ content: '晚上几点到几点不打扰？' }))
          response.write(chunk({ tool_calls: [call(0, 'c10', 'onboarding_ask', { key: 'quiet' })] }))
        } else response.write(chunk({ content: '好。' }))
      } else if (said.includes('以后再说')) {
        response.write(chunk({ content: '好，这些先跳过。' }))
        response.write(chunk({ tool_calls: [call(0, 'c9', 'onboarding_skip', {})] }))
      } else response.write(chunk({ content: '嗯。' }))
      done()
    })
  })
  const { promise, resolve } = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', resolve)
  await promise
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('fake model did not listen')
  return {
    url: `http://127.0.0.1:${address.port}/v1`,
    requests: () => requests,
    tools: () => tools,
    toolsFor: (text: string) => [...toolsByText].find(([block]) => block.includes(text))?.[1] ?? [],
    blocked: () => blocked,
    userBlocks: () => userBlocks,
    block: (step = 'onboarding_ask') => {
      holdOn = step
      hold = new Promise((resolve) => { openHold = resolve })
    },
    release: () => {
      openHold?.()
      hold = null
      openHold = null
    },
    close: async () => {
      const { promise: closed, resolve: done } = Promise.withResolvers<void>()
      server.close(() => done())
      await closed
    },
  }
}

async function harness(): Promise<{ built: BuiltApp; cookie: string; userId: string; model: FakeModel; fake: FakeIlink }> {
  const model = await fakeModel()
  const fake = new FakeIlink()
  await fake.listen()
  const dir = await mkdtemp(path.join(os.tmpdir(), 'atelier-onboarding-'))
  const defaults = await defaultsFixture(dir, [{ id: 'calico', name: '小花' }])
  const passwordFile = path.join(dir, 'admin-password')
  await writeFile(passwordFile, 'admin-password-1')
  const built = await buildApp({
    config: {
      dataDir: path.join(dir, 'data'),
      storageRoot: path.join(dir, 'storage'),
      artifactsDir: path.join(dir, 'artifacts'),
      dbPath: path.join(dir, 'test.db'),
      defaultsDir: defaults,
      defaultPotionsDir: path.join(dir, 'potions'),
      sessionSecret: 'test-session-secret',
      previewSecret: 'test-preview-secret',
      apiKey: 'test-ops-key',
      adminPasswordFile: passwordFile,
      modelApiKey: 'test',
      modelBaseUrl: model.url,
      execUrl: 'http://127.0.0.1:1',
      wechatIlinkBaseUrl: fake.url,
    },
    logger: false,
  })
  await built.app.ready()
  await built.defaults.ensure()
  closers.push(async () => {
    await built.app.close().catch(() => undefined)
    await fake.close().catch(() => undefined)
    await model.close().catch(() => undefined)
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  const username = `onboard-${Math.random().toString(36).slice(2, 10)}`
  const register = await built.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username, password: 'password-123', displayName: '阿泽' },
  })
  expect(register.statusCode).toBe(201)
  const cookie = ((Array.isArray(register.headers['set-cookie']) ? register.headers['set-cookie'][0] : register.headers['set-cookie']) ?? '').split(';')[0] ?? ''
  const userId = ((register.json() as { user: { id: string } }).user).id
  return { built, cookie, userId, model, fake }
}

afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()))
})

function seedQuietAskedTwice(db: import('../src/db.js').Db, userId: string): void {
  const rows = guideItems(db, userId).map((row) => (row.key === 'quiet' ? { ...row, asked: 1, done: false, skipped: false } : { ...row, done: true, skipped: false }))
  db.saveOnboardingChecklist(userId, JSON.stringify(rows))
  askGuide(db, userId, 'quiet')
}

describe('onboarding in chat', () => {
  it('walks the guide through tools and cards', async () => {
    const { built, cookie, model } = await harness()
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      built.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })

    expect((await call('GET', '/api/onboarding')).json()).toMatchObject({ needed: true, quiet: '22:00-08:00' })
    const starter = await call('GET', '/api/mint/starter')
    const role = (starter.json() as { roles: { id: string; name: string }[] }).roles[0]!
    const picked = await call('POST', `/api/mint/starter/${role.id}`)
    expect(picked.statusCode).toBe(201)
    const pet = (picked.json() as { pet: { id: string; name: string } }).pet

    const agent = ((await call('GET', '/api/agent')).json() as { agent: { mainChatId: string; name: string; activePetId: string } }).agent
    expect(agent.activePetId).toBe(pet.id)
    expect(agent.name).toBe(pet.name)
    expect(model.requests()).toBe(0)

    const greeting = built.db.raw.prepare("SELECT text FROM messages WHERE task_id = ? AND role = 'assistant'").all(agent.mainChatId) as unknown as { text: string }[]
    expect(greeting).toHaveLength(1)
    expect(greeting[0]!.text.trim()).not.toBe('')
    expect(greeting[0]!.text).toContain(pet.name)
    expect(((await call('GET', '/api/onboarding')).json() as { items: { key: string; state: string }[] }).items.find((row) => row.key === 'name')?.state).toBe('asked')
    expect((await call('POST', `/api/mint/starter/${role.id}`)).statusCode).toBe(409)
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'assistant'").get(agent.mainChatId) as { n: number }).n).toBe(1)

    await call('POST', `/api/tasks/${agent.mainChatId}/messages`, { text: '阿泽，市场部' })
    await until(() => (built.db.raw.prepare('SELECT status FROM tasks WHERE id = ?').get(agent.mainChatId) as { status: string }).status === 'done')
    expect(model.requests()).toBe(2)
    expect(((await call('GET', '/api/profile')).json() as { profile: { name: string; occupation: string } }).profile).toMatchObject({ name: '阿泽', occupation: '市场部' })
    const firstText = built.db.messages(agent.mainChatId).filter((row) => row.role === 'assistant').map((row) => row.text).join('\n')
    expect(firstText).not.toContain('嗯。')
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND type = 'text'").get(agent.mainChatId) as { n: number }).n).toBe(2)

    const industry = await call('POST', `/api/tasks/${agent.mainChatId}/messages`, { text: '整理今天的行业新闻' })
    const industryRound = built.db.raw.prepare('SELECT round_id FROM messages WHERE id = ?').get((industry.json() as { messageId: string }).messageId) as { round_id: string }
    await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND card LIKE '%platforms%'").get(agent.mainChatId) as { n: number }).n > 0)
    const card = built.db.raw.prepare("SELECT card FROM bubbles WHERE task_id = ? AND card LIKE '%platforms%'").get(agent.mainChatId) as { card: string }
    const ids = (JSON.parse(card.card) as { ids: string[] }).ids
    expect(ids).toHaveLength(3)
    expect(new Set(ids).size).toBe(3)
    expect(ids).toContain('wechat')
    // The card's file comes back as a deliverable bubble on the main chat.
    await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND type = 'deliverable'").get(agent.mainChatId) as { n: number }).n === 1, 15_000)
    const memories = (await call('GET', '/api/memories?scope=about_me')).json() as { memories: { text: string; origin: string }[] }
    expect(memories.memories.find((row) => row.text.includes('整理今天的行业新闻'))?.origin).toBe('onboarding')

    const idle = async (): Promise<void> => {
      await until(() => (built.db.raw.prepare('SELECT status FROM tasks WHERE id = ?').get(agent.mainChatId) as { status: string }).status === 'done' && (built.db.raw.prepare("SELECT COUNT(*) AS n FROM rounds WHERE task_id = ? AND status = 'running'").get(agent.mainChatId) as { n: number }).n === 0, 15_000)
    }
    await idle()
    expect((await call('POST', '/api/onboarding/platforms/skip')).statusCode).toBe(200)
    await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND card LIKE '%quiet%'").get(agent.mainChatId) as { n: number }).n > 0)
    await idle()

    const wake = vi.spyOn(built.heartbeat, 'wake')
    const industryUser = built.db.messages(agent.mainChatId).filter((row) => row.role === 'user' && row.round_id === industryRound.round_id)
    expect(industryUser).toHaveLength(1)
    expect((await call('POST', '/api/onboarding/quiet', { from: '23:00', to: '07:00' })).statusCode).toBe(200)
    await until(() => ((built.app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie } }).then((reply) => reply.json())) as Promise<{ needed: boolean }>).then((body) => body.needed === false))
    expect(wake).toHaveBeenCalled()
    expect(((await call('GET', '/api/agent/heartbeat')).json() as { quietHours: string }).quietHours).toBe('23:00-07:00')
    const items = ((await call('GET', '/api/onboarding')).json() as { items: { state: string }[] }).items
    expect(items.every((row) => row.state === 'done' || row.state === 'skipped')).toBe(true)

    await idle()
    await call('POST', `/api/tasks/${agent.mainChatId}/messages`, { text: '谢谢' })
    await until(() => model.userBlocks().includes('谢谢') && model.toolsFor('谢谢').length > 0, 15_000)
    expect(model.toolsFor('谢谢')).not.toContain('onboarding_save')
    expect(model.toolsFor('谢谢')).not.toContain('onboarding_ask')

    await built.analytics.drained()
    const steps = built.db.raw.prepare("SELECT name, props FROM analytics_events WHERE user_id = (SELECT id FROM users WHERE username LIKE 'onboard-%')").all() as unknown as { name: string; props: string }[]
    expect(steps.some((row) => row.name === 'onboarding.completed')).toBe(true)
    expect(steps.filter((row) => row.name === 'onboarding.step').map((row) => JSON.parse(row.props).step)).toEqual(expect.arrayContaining(['named', 'need_saved', 'quiet_saved', 'platforms_skipped']))
  }, 40_000)

  it('answers a quiet card pressed during a running turn only once', async () => {
    const { built, cookie, model } = await harness()
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      built.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })
    const starter = await call('GET', '/api/mint/starter')
    const role = (starter.json() as { roles: { id: string; name: string }[] }).roles[0]!
    await call('POST', `/api/mint/starter/${role.id}`)
    const agent = ((await call('GET', '/api/agent')).json() as { agent: { mainChatId: string } }).agent
    const idle = async (): Promise<void> => {
      await until(() => (built.db.raw.prepare('SELECT status FROM tasks WHERE id = ?').get(agent.mainChatId) as { status: string }).status === 'done' && (built.db.raw.prepare("SELECT COUNT(*) AS n FROM rounds WHERE task_id = ? AND status = 'running'").get(agent.mainChatId) as { n: number }).n === 0, 15_000)
    }

    await call('POST', `/api/tasks/${agent.mainChatId}/messages`, { text: '阿泽，市场部' })
    await until(() => ((call('GET', '/api/onboarding').then((reply) => reply.json())) as Promise<{ items: { key: string; state: string }[] }>).then((body) => body.items.find((row) => row.key === 'name')?.state === 'done'))
    await call('POST', `/api/tasks/${agent.mainChatId}/messages`, { text: '整理今天的行业新闻' })
    await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND card LIKE '%platforms%'").get(agent.mainChatId) as { n: number }).n > 0)
    await idle()
    expect((await call('POST', '/api/onboarding/platforms/skip')).statusCode).toBe(200)
    await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE task_id = ? AND card LIKE '%quiet%'").get(agent.mainChatId) as { n: number }).n > 0)
    await idle()

    const bubbles: { roundId?: string; type?: string }[] = []
    const leave = built.log.subscribe(agent.mainChatId, (event) => {
      if (event.kind === 'message.bubble') bubbles.push(event.payload as { roundId?: string; type?: string })
    })
    const reopen = guideItems(built.db, (built.db.raw.prepare('SELECT user_id FROM tasks WHERE id = ?').get(agent.mainChatId) as { user_id: string }).user_id)
      .map((row) => (row.key === 'need' ? { ...row, done: false, skipped: false, asked: 1 } : row.key === 'platforms' ? { ...row, done: false, skipped: false, asked: 0 } : row))
    built.db.saveOnboardingChecklist((built.db.raw.prepare('SELECT user_id FROM tasks WHERE id = ?').get(agent.mainChatId) as { user_id: string }).user_id, JSON.stringify(reopen))
    await call('POST', `/api/tasks/${agent.mainChatId}/messages`, { text: '再问安静' })
    await idle()
    const beforeQuiet = new Set(built.db.rounds(agent.mainChatId).map((round) => round.id))
    expect((await call('POST', '/api/onboarding/quiet', { from: '23:00', to: '07:00' })).statusCode).toBe(200)
    await idle()

    const newRound = built.db.rounds(agent.mainChatId).find((round) => !beforeQuiet.has(round.id))!
    const row = built.db.raw.prepare("SELECT id, round_id, seq FROM messages WHERE round_id = ? AND role = 'user'").get(newRound.id) as { id: string; round_id: string; seq: number }
    expect(row.id).toBe(row.round_id)
    expect(built.db.agentReadSeq(agent.mainChatId)).toBeGreaterThanOrEqual(row.seq)
    const replies = built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE round_id = ? AND type = 'text'").get(row.round_id) as { n: number }
    expect(replies.n).toBe(1)
    expect(bubbles.filter((event) => event.roundId === row.round_id && event.type === 'text')).toHaveLength(1)
    const history = (await call('GET', `/api/tasks/${agent.mainChatId}/history`)).json() as { rounds: { round: { id: string }; user: { text: string } | null }[] }
    expect(history.rounds.find((item) => item.round.id === row.round_id)?.user?.text).toBeTruthy()
    const events = (await call('GET', `/api/tasks/${agent.mainChatId}/events/history`)).json().events as { kind: string; payload: { roundId?: string } }[]
    for (const kind of ['round.started', 'message.user', 'round.finished']) expect(events.find((event) => event.kind === kind && event.payload.roundId === row.round_id)).toBeTruthy()
    const asked = built.db.raw.prepare("SELECT question_id, card FROM bubbles WHERE round_id = ? AND type = 'ask'").get(row.round_id) as { question_id: string; card: string }
    expect(asked.question_id).toBeTruthy()
    expect(JSON.parse(asked.card)).toMatchObject({ kind: 'platforms' })
    expect((await call('POST', '/api/onboarding/skip', { key: 'need' })).statusCode).toBe(200)
    expect((await call('POST', '/api/onboarding/platforms/skip')).statusCode).toBe(200)
    await until(() => ((call('GET', '/api/onboarding').then((reply) => reply.json())) as Promise<{ needed: boolean }>).then((body) => !body.needed))
    leave()
  }, 40_000)

  it('writes platform and generic skips as one real user turn', async () => {
    const { built, cookie } = await harness()
    const call = (method: 'GET' | 'POST', url: string, payload?: object) => built.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })
    const starter = await call('GET', '/api/mint/starter')
    const role = (starter.json() as { roles: { id: string }[] }).roles[0]!
    await call('POST', `/api/mint/starter/${role.id}`)
    const main = ((await call('GET', '/api/agent')).json() as { agent: { mainChatId: string } }).agent.mainChatId
    const userId = (built.db.raw.prepare('SELECT user_id FROM tasks WHERE id = ?').get(main) as { user_id: string }).user_id
    saveGuide(built.db, userId, { name: '阿泽', occupation: '市场部', need: '整理资料' })
    const beforePlatform = new Set(built.db.rounds(main).map((round) => round.id))

    expect((await call('POST', '/api/onboarding/platforms/skip')).statusCode).toBe(200)
    const platformRound = built.db.rounds(main).find((round) => !beforePlatform.has(round.id))!
    const platform = built.db.raw.prepare("SELECT id, round_id, seq FROM messages WHERE round_id = ? AND role = 'user'").get(platformRound.id) as { id: string; round_id: string; seq: number }
    expect(platform.id).toBe(platform.round_id)
    expect(built.db.agentReadSeq(main)).toBeGreaterThanOrEqual(platform.seq)
    const quietAsk = built.db.raw.prepare("SELECT question_id FROM bubbles WHERE round_id = ? AND type = 'ask' ORDER BY created_at DESC LIMIT 1").get(platformRound.id) as { question_id: string }
    expect(quietAsk.question_id).toBeTruthy()

    const beforeSkip = new Set(built.db.rounds(main).map((round) => round.id))
    expect((await call('POST', '/api/onboarding/skip', { key: 'quiet' })).statusCode).toBe(200)
    const skipRound = built.db.rounds(main).find((round) => !beforeSkip.has(round.id))!
    const skipped = built.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE round_id = ? AND role = 'user'").get(skipRound.id) as { n: number }
    expect(skipped.n).toBe(1)
    const history = (await call('GET', `/api/tasks/${main}/history`)).json() as { rounds: { round: { id: string }; user: { text: string } | null }[] }
    expect(history.rounds.find((round) => round.round.id === skipRound.id)?.user).not.toBeNull()
  }, 30_000)

  it('keeps a real message when a card answer lands during a running tool', async () => {
    const { built, cookie, model } = await harness()
    const call = (method: 'GET' | 'POST', url: string, payload?: object) => built.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })
    const starter = await call('GET', '/api/mint/starter')
    const role = (starter.json() as { roles: { id: string }[] }).roles[0]!
    await call('POST', `/api/mint/starter/${role.id}`)
    const main = ((await call('GET', '/api/agent')).json() as { agent: { mainChatId: string } }).agent.mainChatId
    const userId = (built.db.raw.prepare('SELECT user_id FROM tasks WHERE id = ?').get(main) as { user_id: string }).user_id
    saveGuide(built.db, userId, { name: '阿泽', occupation: '市场部', need: '整理资料' })
    markGuide(built.db, userId, 'platforms', { skipped: true })

    model.block('onboarding_save')
    await call('POST', `/api/tasks/${main}/messages`, { text: '整理今天的行业新闻' })
    await until(() => model.blocked(), 15_000)
    const beforeThanks = new Set(built.db.rounds(main).map((round) => round.id))
    const thanksReply = await call('POST', `/api/tasks/${main}/messages`, { text: '谢谢' })
    const thanksId = (thanksReply.json() as { messageId: string }).messageId
    expect(built.tasks.fast.stateOf(main, thanksId)).toBeUndefined()
    const thanksRow = built.db.raw.prepare('SELECT round_id, seq FROM messages WHERE id = ?').get(thanksId) as { round_id: string; seq: number }
    expect(beforeThanks.has(thanksRow.round_id)).toBe(false)
    expect((await call('POST', '/api/onboarding/quiet', { from: '23:00', to: '07:00' })).statusCode).toBe(200)
    model.release()
    await until(() => (built.db.raw.prepare('SELECT status FROM tasks WHERE id = ?').get(main) as { status: string }).status === 'done', 15_000)
    await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM rounds WHERE task_id = ? AND status = 'running'").get(main) as { n: number }).n === 0, 15_000)

    const quietId = (built.db.raw.prepare("SELECT round_id FROM messages WHERE task_id = ? AND role = 'user' AND text = '23:00 到 07:00 就行' ORDER BY seq DESC LIMIT 1").get(main) as { round_id: string }).round_id
    const quiet = built.db.round(quietId)!
    expect(thanksRow.round_id).not.toBe(quiet.id)
    expect(model.userBlocks().some((text) => text.includes('谢谢'))).toBe(true)
    expect(built.db.message(thanksId)).toBeTruthy()
    expect(built.db.messages(main).find((row) => row.role === 'assistant' && row.seq > thanksRow.seq && row.round_id !== quiet.id)).toBeTruthy()
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM bubbles WHERE round_id = ? AND type = 'text'").get(quiet.id) as { n: number }).n).toBe(1)
  }, 30_000)

  it('keeps WeChat in three ranked platforms under tied and crowded requests', async () => {
    const { built, userId } = await harness()
    saveGuide(built.db, userId, { occupation: '销售', need: '把客户资料整理成文件' })
    const pulled = recommendedItems(built.db, userId).map((row) => row.id)
    expect(pulled).toHaveLength(3)
    expect(new Set(pulled).size).toBe(3)
    expect(pulled).toContain('wechat')
    expect(pulled).toContain('baidu-netdisk')
    const tie = recommend('', '走一遍审批')
    expect(tie.indexOf('wechat')).toBeLessThan(tie.indexOf('wecom'))
    expect(recommend('研发', '看看数据')).toContain('wechat')
    const crowded = recommend('研发', '发微信发邮件')
    expect(crowded).toHaveLength(3)
    expect(crowded).toContain('wechat')
  }, 30_000)

  it('stops asking after 以后再说 and drops the checklist', async () => {
    const { built, cookie, model } = await harness()
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      built.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })
    const starter = await call('GET', '/api/mint/starter')
    const role = (starter.json() as { roles: { id: string }[] }).roles[0]!
    await call('POST', `/api/mint/starter/${role.id}`)
    const agent = ((await call('GET', '/api/agent')).json() as { agent: { mainChatId: string } }).agent

    await call('POST', `/api/tasks/${agent.mainChatId}/messages`, { text: '以后再说' })
    await until(() => (built.db.raw.prepare('SELECT onboarded_at FROM users WHERE id = (SELECT user_id FROM tasks WHERE id = ?)').get(agent.mainChatId) as { onboarded_at: number | null }).onboarded_at != null)
    await call('POST', `/api/tasks/${agent.mainChatId}/messages`, { text: '谢谢' })
    await until(() => (built.db.raw.prepare("SELECT 1 FROM messages WHERE task_id = ? AND role = 'user' AND text = '谢谢' AND dynamic != ''").get(agent.mainChatId)) !== undefined)
    const last = built.db.raw.prepare("SELECT dynamic FROM messages WHERE task_id = ? AND role = 'user' AND text = '谢谢'").get(agent.mainChatId) as { dynamic: string }
    expect(last.dynamic).not.toContain('onboarding')
    expect((built.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'user' AND dynamic LIKE '%onboarding%'").get(agent.mainChatId) as { n: number }).n).toBe(1)
    expect((built.db.raw.prepare('SELECT quiet_hours FROM agents WHERE user_id = (SELECT user_id FROM tasks WHERE id = ?)').get(agent.mainChatId) as { quiet_hours: string }).quiet_hours).toBe('22:00-08:00')
  }, 30_000)

  it('refuses a broken quiet range and accepts the default', async () => {
    const { built, cookie } = await harness()
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      built.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })
    const starter = await call('GET', '/api/mint/starter')
    const role = (starter.json() as { roles: { id: string }[] }).roles[0]!
    await call('POST', `/api/mint/starter/${role.id}`)
    await call('POST', '/api/tasks/' + ((await call('GET', '/api/agent')).json() as { agent: { mainChatId: string } }).agent.mainChatId + '/messages', { text: '阿泽，市场部' })
    expect((await call('POST', '/api/onboarding/quiet', { from: '25:00', to: '08:00' })).statusCode).toBe(400)
    expect((await call('POST', '/api/onboarding/quiet', { from: '22:00', to: '22:00' })).statusCode).toBe(400)
    expect((await call('POST', '/api/onboarding/skip', { key: 'quiet' })).statusCode).toBe(200)
    expect(((await call('GET', '/api/onboarding')).json() as { items: { key: string; state: string }[] }).items.find((row) => row.key === 'quiet')?.state).toBe('skipped')
    expect((await call('POST', '/api/onboarding/skip', { key: 'quiet' })).statusCode).toBe(409)
  }, 30_000)


  it('guards auth, ops and a finished guide', async () => {
    const { built, cookie } = await harness()
    const call = (method: 'GET' | 'POST', url: string, payload?: object, headers: Record<string, string> = { cookie }) =>
      built.app.inject({ method, url, headers, ...(payload ? { payload } : {}) })
    expect((await call('GET', '/api/onboarding', undefined, {})).statusCode).toBe(401)
    expect((await call('GET', '/api/onboarding', undefined, { 'x-api-key': 'test-ops-key' })).statusCode).toBe(400)
    for (const key of ['name', 'occupation', 'need', 'platforms', 'quiet']) {
      expect((await call('POST', '/api/onboarding/skip', { key })).statusCode).toBe(200)
    }
    expect(((await call('GET', '/api/onboarding')).json() as { needed: boolean }).needed).toBe(false)
    expect((await call('POST', '/api/onboarding/quiet', { from: '22:00', to: '08:00' })).statusCode).toBe(409)
    expect((await call('POST', '/api/onboarding/skip', { key: 'quiet' })).statusCode).toBe(409)
  }, 30_000)

  it('answers a double tap with one 200 and one 409', async () => {
    const { built, cookie } = await harness()
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      built.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) })
    const starter = await call('GET', '/api/mint/starter')
    const role = (starter.json() as { roles: { id: string }[] }).roles[0]!
    await call('POST', `/api/mint/starter/${role.id}`)
    const codes = await Promise.all([
      call('POST', '/api/onboarding/platforms/skip').then((reply) => reply.statusCode),
      call('POST', '/api/onboarding/platforms/skip').then((reply) => reply.statusCode),
    ])
    expect(codes.sort()).toEqual([200, 409])
  }, 30_000)

  it('finishes when the last open item is resolved by a connection', async () => {
    const { built, userId } = await harness()
    const rows = guideItems(built.db, userId)
    for (const key of ['name', 'occupation', 'need', 'quiet'] as const) saveGuide(built.db, userId, key === 'name' ? { name: '阿泽' } : key === 'occupation' ? { occupation: '市场部' } : key === 'need' ? { need: '整理新闻' } : { quiet: '22:00-08:00' })
    askGuide(built.db, userId, 'platforms')
    const rows2 = guideItems(built.db, userId).map((row) => (row.key === 'platforms' ? { ...row, value: 'wechat' } : row))
    built.db.saveOnboardingChecklist(userId, JSON.stringify(rows2))
    expect(connected(built.db, userId, 'feishu')).toEqual({ resolved: false, finished: false })
    expect(connected(built.db, userId, 'wechat')).toEqual({ resolved: true, finished: true })
    expect(built.db.user(userId)?.onboarded_at).not.toBeNull()
    expect(rows.length).toBe(5)
  }, 30_000)


  it('stops blocking on an item that was asked twice without an answer', async () => {
    const { built, userId } = await harness()
    askGuide(built.db, userId, 'name')
    askGuide(built.db, userId, 'name')
    expect(openGuide(guideItems(built.db, userId)).length).toBe(5)
    for (const key of ['occupation', 'need', 'quiet'] as const) saveGuide(built.db, userId, key === 'occupation' ? { occupation: '市场部' } : key === 'need' ? { need: '整理新闻' } : { quiet: '22:00-08:00' })
    built.db.raw.prepare("UPDATE onboarding SET checklist = ? WHERE user_id = ?").run((() => {
      const rows = guideItems(built.db, userId).map((row) => (row.key === 'platforms' ? { ...row, skipped: true } : row))
      return JSON.stringify(rows)
    })(), userId)
    saveGuide(built.db, userId, { quiet: '22:00-08:00' })
    expect(built.db.user(userId)?.onboarded_at).not.toBeNull()
  }, 30_000)


  it('keeps the card usable when it is the second ask and closes on the next turn', async () => {
    const { built, cookie, userId } = await harness()
    const seed = (): void => {
      const rows = guideItems(built.db, userId).map((row) => (row.key === 'quiet' ? { ...row, asked: 1 } : { ...row, done: true, skipped: false }))
      built.db.saveOnboardingChecklist(userId, JSON.stringify(rows))
    }
    seed()
    askGuide(built.db, userId, 'quiet')
    expect(openGuide(guideItems(built.db, userId)).length).toBe(1)
    expect((await built.app.inject({ method: 'POST', url: '/api/onboarding/quiet', headers: { cookie }, payload: { from: '22:00', to: '08:00' } })).statusCode).toBe(200)
    expect(guideItems(built.db, userId).find((row) => row.key === 'quiet')?.done).toBe(true)
    expect(built.db.user(userId)?.onboarded_at).not.toBeNull()
    expect((await built.app.inject({ method: 'POST', url: '/api/onboarding/quiet', headers: { cookie }, payload: { from: '22:00', to: '08:00' } })).statusCode).toBe(409)
  }, 30_000)

  it('still accepts a card asked twice', async () => {
    const { built, cookie, userId } = await harness()
    const call = (url: string, payload?: object) => built.app.inject({ method: 'POST', url, headers: { cookie }, ...(payload ? { payload } : {}) })
    askGuide(built.db, userId, 'platforms')
    askGuide(built.db, userId, 'platforms')
    expect((await call('/api/onboarding/platforms/skip')).statusCode).toBe(200)
    seedQuietAskedTwice(built.db, userId)
    expect((await call('/api/onboarding/quiet', { from: '22:00', to: '08:00' })).statusCode).toBe(200)
    expect(built.db.user(userId)?.onboarded_at).not.toBeNull()
  }, 30_000)

  it('finishes through a connection after a second card ask', async () => {
    const { built, userId } = await harness()
    const rows = guideItems(built.db, userId).map((row) => (row.key === 'platforms' ? { ...row, done: false } : { ...row, done: true }))
    built.db.saveOnboardingChecklist(userId, JSON.stringify(rows))
    askGuide(built.db, userId, 'platforms')
    askGuide(built.db, userId, 'platforms')
    const value = guideItems(built.db, userId).map((row) => (row.key === 'platforms' ? { ...row, value: 'wechat' } : row))
    built.db.saveOnboardingChecklist(userId, JSON.stringify(value))
    expect(connected(built.db, userId, 'feishu')).toEqual({ resolved: false, finished: false })
    expect(connected(built.db, userId, 'wechat')).toEqual({ resolved: true, finished: true })
    expect(built.db.user(userId)?.onboarded_at).not.toBeNull()
  }, 30_000)


  it('skips an unanswered second ask only after that turn', async () => {
    const { built, userId } = await harness()
    seedQuietAskedTwice(built.db, userId)
    expect(settleExhausted(built.db, userId, new Set(['quiet'])).find((row) => row.key === 'quiet')?.skipped).toBe(false)
    expect(openGuide(guideItems(built.db, userId)).length).toBe(1)
    expect(settleExhausted(built.db, userId).find((row) => row.key === 'quiet')?.skipped).toBe(true)
    expect(openGuide(guideItems(built.db, userId)).length).toBe(0)
  }, 30_000)
  it('lets a second ask finish its own turn before skipping it', async () => {
    const { built, cookie, userId, model } = await harness()
    const rows = guideItems(built.db, userId).map((row) => (row.key === 'quiet' ? { ...row, asked: 1, done: false } : { ...row, done: true, skipped: false }))
    built.db.saveOnboardingChecklist(userId, JSON.stringify(rows))
    const starter = await built.app.inject({ method: 'GET', url: '/api/mint/starter', headers: { cookie } })
    const role = (starter.json() as { roles: { id: string }[] }).roles[0]!
    expect((await built.app.inject({ method: 'POST', url: `/api/mint/starter/${role.id}`, headers: { cookie } })).statusCode).toBe(201)
    const agent = ((await built.app.inject({ method: 'GET', url: '/api/agent', headers: { cookie } })).json() as { agent: { mainChatId: string } }).agent
    const idle = async (): Promise<void> => {
      await until(() => (built.db.raw.prepare("SELECT COUNT(*) AS n FROM rounds WHERE task_id = ? AND status = 'running'").get(agent.mainChatId) as { n: number }).n === 0, 15_000)
    }

    const sent = await built.app.inject({ method: 'POST', url: `/api/tasks/${agent.mainChatId}/messages`, headers: { cookie }, payload: { text: '再问安静' } })
    expect(sent.statusCode).toBe(202)
    await until(() => model.requests() > 0)
    await idle()
    const asked = guideItems(built.db, userId).find((row) => row.key === 'quiet')!
    expect(asked.asked).toBe(2)
    expect(asked.skipped).toBe(false)
    expect(built.db.user(userId)?.onboarded_at).toBeNull()

    await built.app.inject({ method: 'POST', url: `/api/tasks/${agent.mainChatId}/messages`, headers: { cookie }, payload: { text: '谢谢' } })
    await idle()
    expect(guideItems(built.db, userId).find((row) => row.key === 'quiet')?.skipped).toBe(true)
    expect(built.db.user(userId)?.onboarded_at).not.toBeNull()
  }, 30_000)


  it('sends the first WeChat message as soon as the bind confirms', async () => {
    const { built, cookie, fake } = await harness()
    const call = (method: 'GET' | 'POST', url: string) => built.app.inject({ method, url, headers: { cookie } })

    const started = await call('POST', '/api/wechat/link')
    expect(started.statusCode).toBe(201)
    fake.confirm()
    await until(async () => {
      const view = (await call('GET', '/api/wechat')).json() as { link: { status: string } | null }
      return view.link?.status === 'active'
    })
    await until(() => fake.sent.some((row) => row.text.includes('微信接上了')))
    const greeting = fake.sent.find((row) => row.text.includes('微信接上了'))!
    expect(greeting.context).toBeUndefined()

    const rows = ((await call('GET', '/api/onboarding')).json() as { platforms: { id: string; linked: boolean }[] }).platforms
    expect(rows.find((row) => row.id === 'wechat')?.linked).toBe(true)

    expect((await call('POST', '/api/wechat/rebind')).statusCode).toBe(201)
    fake.confirm()
    await until(async () => {
      const view = (await call('GET', '/api/wechat')).json() as { link: { status: string } | null }
      return view.link?.status === 'active'
    })
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(fake.sent.filter((row) => row.text.includes('微信接上了'))).toHaveLength(1)
  }, 30_000)

  it('shows a failed first WeChat message', async () => {
    const { built, cookie, fake } = await harness()
    fake.sendErrcode = -14
    const started = await built.app.inject({ method: 'POST', url: '/api/wechat/link', headers: { cookie } })
    const login = (started.json() as { login: { id: string } }).login
    expect(login.id).toBeTruthy()
    fake.confirm()
    await until(async () => {
      const view = (await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })).json() as { link: { error: { message: string } | null } | null }
      return view.link?.error?.message.includes('第一条消息没发出去') ?? false
    }, 15_000)
    const view = (await built.app.inject({ method: 'GET', url: '/api/wechat', headers: { cookie } })).json() as { link: { error: { message: string } | null } | null }
    expect(view.link?.error?.message).toContain('第一条消息没发出去')
  }, 30_000)
})
