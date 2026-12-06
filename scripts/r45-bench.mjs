#!/usr/bin/env node
// R45 latency bench: how long the chat takes to react, answer, and stop.
// Runs against a throwaway instance (scripts/instance.sh); plain Node, no deps.
//
//   ATELIER_API=http://127.0.0.1:3343 R45_ADMIN_PASSWORD_FILE=... \
//     node scripts/r45-bench.mjs --scenario idle --reps 3
//
// Scenarios:
//   idle      send while the Agent is idle
//   tool      send while a 30 s shell.run is running
//   stream    send while the model is writing a long answer
//   group     @ two Agents in one group message
//   burst     three sends back to back
//   stop      say stop while a 30 s shell.run is running
//   queue     fill the work lane, then send in the main chat
//   tokens    count quick-reply usage against a full turn
//
// Each run writes one JSON line to the output file; --scenario all runs every
// scenario. Times are ms from the send request.
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

const base = (process.env.ATELIER_API ?? 'http://127.0.0.1:3343').replace(/\/$/, '')
const adminPassword = fs.readFileSync(process.env.R45_ADMIN_PASSWORD_FILE ?? '', 'utf8').trim()
const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback
}
const scenario = arg('scenario', 'idle')
const reps = Number(arg('reps', '3'))
const outFile = arg('out', path.join(process.env.R45_OUT_DIR ?? '/tmp', 'r45-bench.jsonl'))
const cleanup = arg('cleanup', '1') !== '0'

const PROMPTS = {
  hello: '你好，一句话回我就行。',
  long: '用 shell.run 跑这个命令：sleep 30。跑完再回我一句。别用别的工具。',
  story: '写一段大约 1500 字的小故事，每段都要有对话和心理描写，分十几段，不要用任何工具。',
  during: '你叫什么名字？',
  burst: ['第一句：今天有点热。', '第二句：晚上吃什么好？', '第三句：随便回我一句就行。'],
}

// --- tiny cookie client ----------------------------------------------------

class Client {
  constructor(label) {
    this.label = label
    this.cookies = new Map()
    this.user = null
  }

  async request(pathname, options = {}) {
    const headers = { ...(options.headers ?? {}) }
    if (this.cookies.size > 0) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    if ((options.method ?? 'GET') !== 'GET') headers.origin = base
    const response = await fetch(base + pathname, {
      method: options.method ?? 'GET',
      headers,
      ...(options.json === undefined ? {} : { body: JSON.stringify(options.json), headers: { ...headers, 'content-type': 'application/json' } }),
      signal: options.signal ?? AbortSignal.timeout(options.timeoutMs ?? 30_000),
    })
    for (const line of response.headers.getSetCookie?.() ?? []) {
      const pair = line.split(';')[0] ?? ''
      const eq = pair.indexOf('=')
      if (eq <= 0) continue
      const name = pair.slice(0, eq).trim()
      const value = pair.slice(eq + 1).trim()
      if (value === '' || /max-age=0/i.test(line)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    const text = await response.text()
    let json = null
    try {
      json = text === '' ? null : JSON.parse(text)
    } catch {
      // keep text
    }
    return { status: response.status, ok: response.ok, text, json }
  }

  async login(username, password) {
    const response = await this.request('/api/auth/login', { method: 'POST', json: { username, password } })
    if (!response.ok) throw new Error(`login ${username}: ${response.status} ${response.text.slice(0, 160)}`)
    const me = await this.request('/api/auth/me')
    this.user = me.json?.user ?? null
    return this.user
  }

  async register(username, displayName) {
    const password = randomBytes(12).toString('base64url')
    const response = await this.request('/api/auth/register', { method: 'POST', json: { username, password, displayName } })
    if (!response.ok) throw new Error(`register ${username}: ${response.status} ${response.text.slice(0, 160)}`)
    return { password }
  }
}

// --- event stream ----------------------------------------------------------

async function lastSeq(client, taskId) {
  const response = await client.request(`/api/tasks/${taskId}/events/history?after=0&limit=1`)
  return response.json?.lastSeq ?? 0
}

function stream(client, taskId, after = 0) {
  const events = []
  const waiters = []
  const controller = new AbortController()
  const notify = () => {
    for (const waiter of waiters.splice(0)) waiter()
  }
  const run = (async () => {
    const response = await fetch(`${base}/api/tasks/${taskId}/events?after=${after}`, {
      headers: { cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
      signal: controller.signal,
    })
    if (!response.ok || !response.body) throw new Error(`events ${response.status}`)
    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true })
      let at
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data: ')) continue
          try {
            events.push(JSON.parse(line.slice(6)))
          } catch {
            // ignore
          }
        }
        notify()
      }
    }
  })().catch((error) => {
    if (error.name !== 'AbortError') events.push({ kind: '__error', payload: { message: error.message } })
  })
  return {
    events,
    close: () => {
      controller.abort()
      return run
    },
    /** Resolves with the first event matching `match` that arrives after `from`. */
    async next(match, { from = events.length, timeoutMs = 90_000 } = {}) {
      const deadline = Date.now() + timeoutMs
      for (;;) {
        for (let i = from; i < events.length; i += 1) {
          if (match(events[i])) return events[i]
        }
        if (Date.now() > deadline) return null
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 250)
          waiters.push(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
    },
  }
}

const isToken = (event) => event.kind === 'task.token' && typeof event.payload?.text === 'string' && event.payload.text !== ''
const isReaction = (event) =>
  event.kind === 'message.seen' ||
  event.kind === 'task.token' ||
  event.kind === 'message.assistant' ||
  event.kind === 'tool.call' ||
  (event.kind === 'task.status' && event.payload?.status === 'running') ||
  (event.kind === 'agent.state' && event.payload?.state !== 'idle')

const since = (at) => (event) => Math.max(0, Date.parse(event.ts) - at)

// --- fixtures --------------------------------------------------------------

async function adminClient() {
  const client = new Client('admin')
  await client.login('admin', adminPassword)
  return client
}

async function ensureUser(admin, name) {
  const existing = await admin.request(`/api/admin/users?q=${name}`)
  const found = (existing.json?.users ?? []).find((row) => row.username === name)
  if (found) {
    const client = new Client(name)
    const password = randomBytes(12).toString('base64url')
    await admin.request(`/api/admin/users/${found.id}/password`, { method: 'POST', json: { password } })
    await client.login(name, password)
    return client
  }
  const client = new Client(name)
  const { password } = await client.register(name, `压测 ${name}`)
  await client.login(name, password)
  return client
}

async function mainChatId(client) {
  const agent = await client.request('/api/agent')
  if (!agent.ok) throw new Error(`agent: ${agent.status}`)
  return agent.json.agent.mainChatId ?? agent.json.mainChatId
}

async function friends(a, b) {
  await a.request('/api/contacts/requests', { method: 'POST', json: { userId: b.user.id } })
  await b.request(`/api/contacts/requests/${a.user.id}/accept`, { method: 'POST', json: {} })
}

async function groupFor(admin, a, b, tag) {
  const name = `r45-${tag}-${randomBytes(3).toString('hex')}`
  const created = await admin.request('/api/groups', { method: 'POST', json: { name, memberIds: [a.user.id, b.user.id] } })
  if (!created.ok) throw new Error(`group: ${created.status} ${created.text.slice(0, 160)}`)
  for (const client of [a, b]) {
    const joined = await client.request(`/api/groups/${created.json.groupId}/join`, { method: 'POST', json: {} })
    if (!joined.ok) throw new Error(`join: ${joined.status} ${joined.text.slice(0, 160)}`)
  }
  return { id: created.json.groupId, taskId: created.json.taskId }
}

// A quick-reply token count per message; usage rows carry the task and purpose.
async function usageOf(client, taskId) {
  const detail = await client.request(`/api/tasks/${taskId}`)
  return detail.json
}

// --- scenarios -------------------------------------------------------------

async function settle(client, taskId) {
  const deadline = Date.now() + 90_000
  for (;;) {
    const detail = (await client.request(`/api/tasks/${taskId}`)).json
    const status = detail?.task?.status
    if (status === 'done' || status === 'cancelled' || status === 'failed' || Date.now() > deadline) break
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
  await new Promise((resolve) => setTimeout(resolve, 800))
}

async function sendDuring(client, taskId, streamer, prompt, label, extra = {}) {
  const from = streamer.events.length
  const at = Date.now()
  // Message ids already open before the send: their tokens are the old text,
  // not an answer to this message.
  const open = new Set(
    streamer.events
      .filter((event) => event.kind === 'message.assistant' && event.payload?.state === 'start')
      .map((event) => event.payload.messageId),
  )
  const sent = await client.request(`/api/tasks/${taskId}/messages`, { method: 'POST', json: { text: prompt } })
  const mark = streamer.events.length
  const fresh = (event) => typeof event.payload?.messageId === 'string' && !open.has(event.payload.messageId)
  const seen = await streamer.next((event) => event.kind === 'message.seen', { from: mark, timeoutMs: 20_000 })
  const step = await streamer.next(
    (event) => event.kind === 'message.assistant' && event.payload?.state === 'start' && fresh(event),
    { from: mark, timeoutMs: 120_000 },
  )
  const token = await streamer.next((event) => isToken(event) && fresh(event), { from: mark, timeoutMs: 120_000 })
  const reaction = await streamer.next((event) => isReaction(event), { from: mark, timeoutMs: 5_000 })
  return {
    label,
    ...extra,
    sendStatus: sent.status,
    queued: sent.json?.queued ?? null,
    seenMs: seen ? since(at)(seen) : null,
    stepMs: step ? since(at)(step) : null,
    firstTokenMs: token ? since(at)(token) : null,
    reactionMs: reaction ? since(at)(reaction) : null,
    reactionKind: reaction?.kind ?? null,
  }
}

async function runIdle() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: '先醒醒，回一句好。' } })
  const streamer = stream(admin, chat, await lastSeq(admin, chat))
  await settle(admin, chat)
  const result = await sendDuring(admin, chat, streamer, PROMPTS.hello, 'idle')
  result.usage = await quickUsage(admin, chat)
  streamer.close()
  return result
}

async function runTool() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  await settle(admin, chat)
  const streamer = stream(admin, chat, await lastSeq(admin, chat))
  const from = streamer.events.length
  await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: PROMPTS.long } })
  const call = await streamer.next((event) => event.kind === 'tool.call' && event.payload?.name === 'shell.run', { from, timeoutMs: 90_000 })
  if (!call) throw new Error('no shell.run call (model did not cooperate)')
  const result = await sendDuring(admin, chat, streamer, PROMPTS.during, 'during-tool')
  result.usage = await quickUsage(admin, chat)
  streamer.close()
  await settle(admin, chat)
  return result
}

async function runStream() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  await settle(admin, chat)
  const streamer = stream(admin, chat, await lastSeq(admin, chat))
  const from = streamer.events.length
  await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: PROMPTS.story } })
  const token = await streamer.next(isToken, { from, timeoutMs: 90_000 })
  if (!token) throw new Error('no token while writing')
  // Land in the middle of the paragraph, not on its last sentence.
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  const result = await sendDuring(admin, chat, streamer, '顺便把主角改成小林。', 'during-stream')
  result.usage = await quickUsage(admin, chat)
  streamer.close()
  await settle(admin, chat)
  return result
}

async function runGroup() {
  const admin = await adminClient()
  const a = await ensureUser(admin, 'r45-a')
  const b = await ensureUser(admin, 'r45-b')
  await friends(admin, a)
  await friends(admin, b)
  const group = await groupFor(admin, a, b, 'g')
  const streamer = stream(admin, group.taskId, await lastSeq(admin, group.taskId))
  const at = Date.now()
  const text = `@[lulu:${admin.user.id}] @[lulu:${b.user.id}] 你们俩各自说五句话，聊聊今晚吃什么，一人五句，别互相等`
  const sent = await a.request(`/api/groups/${group.id}/messages`, { method: 'POST', json: { text } })
  // The group view carries each message's sender: two distinct Agents is the
  // point of the scenario, not two assistant messages.
  const firstSeen = new Map()
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline && firstSeen.size < 2) {
    const view = (await admin.request(`/api/groups/${group.id}`)).json
    for (const row of view?.group?.messages ?? view?.messages ?? []) {
      if (row.role !== 'assistant' || !row.sender?.userId) continue
      const when = Date.parse(row.createdAt) - at
      if (!firstSeen.has(row.sender.userId)) firstSeen.set(row.sender.userId, when)
    }
    if (firstSeen.size < 2) await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const first = await streamer.next(isToken, { timeoutMs: 5_000 })
  streamer.close()
  return {
    label: 'group-two',
    sendStatus: sent.status,
    firstTokenMs: first ? since(at)(first) : null,
    agents: firstSeen.size,
    perAgentMs: [...firstSeen.values()],
  }
}

async function runBurst() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  const streamer = stream(admin, chat, await lastSeq(admin, chat))
  const from = streamer.events.length
  const at = Date.now()
  const typing = (hasText) => admin.request(`/api/tasks/${chat}/typing`, { method: 'POST', json: { hasText } })
  const last = PROMPTS.burst.length - 1
  for (const [index, text] of PROMPTS.burst.entries()) {
    await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text } })
    await new Promise((resolve) => setTimeout(resolve, 120))
    // Keep typing between the lines, exactly like a person tapping on.
    await typing(index !== last)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  await new Promise((resolve) => setTimeout(resolve, 60_000))
  streamer.close()
  const detail = (await admin.request(`/api/tasks/${chat}`)).json
  const after = detail.messages.filter((row) => Date.parse(row.createdAt) >= at)
  const turns = streamer.events.filter((event) => event.kind === 'round.started' && Date.parse(event.ts) >= at - 1_000).length
  return {
    label: 'burst',
    turns,
    userMessages: after.filter((row) => row.role === 'user').length,
    assistantMessages: after.filter((row) => row.role === 'assistant' && row.text.trim() !== '').length,
  }
}

async function runStop() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  const mode = arg('mode', 'message')
  await settle(admin, chat)
  const streamer = stream(admin, chat, await lastSeq(admin, chat))
  const mark = streamer.events.length
  await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: PROMPTS.long } })
  const call = await streamer.next((event) => event.kind === 'tool.call' && event.payload?.name === 'shell.run', { from: mark, timeoutMs: 90_000 })
  if (!call) throw new Error('no shell.run call')
  const at = Date.now()
  if (mode === 'button') await admin.request(`/api/tasks/${chat}/stop`, { method: 'POST', json: {} })
  else await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: '停' } })
  const from = streamer.events.length
  let status = 'unknown'
  let statusMs = null
  const deadline = Date.now() + 40_000
  while (Date.now() < deadline) {
    status = (await admin.request(`/api/tasks/${chat}`)).json?.task?.status ?? 'unknown'
    if (status !== 'running') {
      statusMs = Date.now() - at
      break
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const stopped = await streamer.next((event) => event.kind === 'tool.result', { from, timeoutMs: 5_000 })
  streamer.close()
  return {
    label: `stop-${mode}`,
    stopMs: stopped ? since(at)(stopped) : null,
    statusMs,
    status,
  }
}

async function runQueue() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  const created = []
  for (let i = 0; i < 10; i += 1) {
    const response = await admin.request('/api/tasks', { method: 'POST', json: { text: '', prompt: `${PROMPTS.long} 这是第 ${i + 1} 件。` } })
    created.push(response.json?.task?.id)
  }
  await new Promise((resolve) => setTimeout(resolve, 8_000))
  const detail = (await admin.request(`/api/tasks/${chat}`)).json
  const running = created.filter(async () => true).length
  const sent = await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: PROMPTS.hello } })
  const after = (await admin.request(`/api/tasks/${chat}`)).json
  if (cleanup) {
    await admin.request('/api/agent/tasks/stop', { method: 'POST', json: {} }).catch(() => undefined)
    for (const id of created) await admin.request(`/api/tasks/${id}/stop`, { method: 'POST', json: {} }).catch(() => undefined)
  }
  return {
    label: 'queue',
    created: running,
    sendStatus: sent.status,
    queued: sent.json?.queued ?? null,
    chatStatusBefore: detail.task.status,
    chatStatusAfter: after.task.status,
  }
}

let quickBase = null
async function quickUsage(client, taskId) {
  // Snapshot is taken by the caller's first run; deltas are reported by the
  // driver, not here.
  return usageOf(client, taskId).then((detail) => ({ messages: detail.messages.length }))
}

async function runTokens() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  const start = await admin.request('/api/usage').catch(() => ({ ok: false }))
  const streamer = stream(admin, chat, await lastSeq(admin, chat))
  const from = streamer.events.length
  await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: PROMPTS.hello } })
  const token = await streamer.next(isToken, { from, timeoutMs: 90_000 })
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  streamer.close()
  const end = await admin.request('/api/usage').catch(() => ({ ok: false }))
  return { label: 'tokens', firstToken: Boolean(token), before: start.json ?? null, after: end.json ?? null }
}

async function chatTokens(client) {
  const response = await client.request('/api/usage?purpose=chat')
  const usage = response.json?.usage
  return (usage?.input ?? 0) + (usage?.output ?? 0)
}

// Twelve interjections against one long tool: how often the user sees a
// reaction, when the first reply starts, and what the quick replies cost.
async function runFast() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  const streamer = stream(admin, chat, await lastSeq(admin, chat))
  const from = streamer.events.length
  await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: PROMPTS.long } })
  await streamer.next((event) => event.kind === 'tool.call' && event.payload?.name === 'shell.run', { from, timeoutMs: 90_000 })
  const before = await chatTokens(admin)
  const lines = ['顺便报个时间', '还有多久', '标题改成小林', '别忘了导出 PDF', '天气不错', '刚才说到哪了', '慢慢来不急', '第一页先做完', '表格用蓝色', '快到点了吗', '辛苦了', '快点了']
  let seen = 0
  let firstQuick = null
  const at = Date.now()
  for (const text of lines) {
    const mark = streamer.events.length
    await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text } })
    const s = await streamer.next((event) => event.kind === 'message.seen', { from: mark, timeoutMs: 3_000 })
    if (s) seen += 1
    const t = await streamer.next((event) => isToken(event), { from: mark, timeoutMs: 3_000 })
    if (t && firstQuick === null) firstQuick = Date.now() - at
    await new Promise((resolve) => setTimeout(resolve, 350))
  }
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  const after = await chatTokens(admin)
  streamer.close()
  await admin.request(`/api/tasks/${chat}/stop`, { method: 'POST', json: {} }).catch(() => undefined)
  const tokens = after - before
  return { label: 'fast', messages: lines.length, seen, firstQuickMs: firstQuick, tokens, per100: Math.round((tokens / lines.length) * 100) }
}

// Chat latency while three background cards dig at the sandbox.
async function runPressure() {
  const admin = await adminClient()
  const chat = await mainChatId(admin)
  await admin.request(`/api/tasks/${chat}/messages`, { method: 'POST', json: { text: '用 task.dispatch 派 3 张卡，每张都跑 shell.run sleep 120，派完回我一句。' } })
  await new Promise((resolve) => setTimeout(resolve, 12_000))
  const api = new URL(base)
  const health = await fetch(`${api.protocol}//${api.hostname}:${Number(api.port) - 1}/healthz`).then((r) => r.json()).catch(() => null)
  const background = Math.max(0, (health?.running ?? 0) - 1)
  const streamer = stream(admin, chat, await lastSeq(admin, chat))
  await new Promise((resolve) => setTimeout(resolve, 300))
  const result = await sendDuring(admin, chat, streamer, PROMPTS.hello, 'pressure-idle', { background })
  streamer.close()
  await admin.request('/api/agent/tasks/stop', { method: 'POST', json: {} }).catch(() => undefined)
  return result
}

const RUNNERS = { idle: runIdle, tool: runTool, stream: runStream, group: runGroup, burst: runBurst, stop: runStop, queue: runQueue, tokens: runTokens, fast: runFast, pressure: runPressure }

const list = scenario === 'all' ? Object.keys(RUNNERS) : scenario.split(',')
fs.appendFileSync(outFile, `${JSON.stringify({ at: new Date().toISOString(), loadavg: fs.readFileSync('/proc/loadavg', 'utf8').trim(), scenario: list, reps })}\n`)
for (const name of list) {
  const run = RUNNERS[name]
  if (!run) throw new Error(`unknown scenario ${name}`)
  for (let i = 0; i < reps; i += 1) {
    try {
      const result = await run()
      fs.appendFileSync(outFile, `${JSON.stringify({ ...result, at: new Date().toISOString(), loadavg: fs.readFileSync('/proc/loadavg', 'utf8').trim() })}\n`)
      console.log(name, i + 1, JSON.stringify(result))
    } catch (error) {
      fs.appendFileSync(outFile, `${JSON.stringify({ label: name, error: error.message, at: new Date().toISOString() })}\n`)
      console.log(name, i + 1, 'ERROR', error.message)
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000))
  }
}
