// Shared plumbing for the A18 load test: accounts, cookies, task submission,
// SSE event capture, host sampling and result files. Plain Node 22, no deps.
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { localConfig, repoRoot } from './local-env.mjs'
export { repoRoot } from './local-env.mjs'

const local = localConfig()
export const baseUrl = (process.env.ATELIER_API ?? `http://${local.ATELIER_HOST_IP}:3020`).replace(/\/$/, '')
export const execKey = readSecretFile('secrets/exec.key')
export const apiKey = readSecretFile('secrets/api.key')
export const accountState = path.join(repoRoot, 'secrets/loadtest-accounts.json')
export const stopLines = {
  memAvailableBytes: 30 * 1024 ** 3,
  load1: 48,
  diskFreeBytes: 150 * 1024 ** 3,
}

export function readSecretFile(relative) {
  try {
    return fs.readFileSync(path.join(repoRoot, relative), 'utf8').trim()
  } catch {
    return ''
  }
}

export function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

export function outputDir(tag) {
  const dir = path.join(repoRoot, 'data/loadtest', `${timestamp()}-${tag}`)
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function percentile(values, p) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

export function median(values) {
  return percentile(values, 50)
}

export function round(value, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

export function adminPassword() {
  const file = path.join(repoRoot, 'secrets/accounts.txt')
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('#')) continue
    const parts = line.split('\t')
    if (parts[0] === 'admin' && parts[2]) return parts[2]
  }
  throw new Error('admin password not found in secrets/accounts.txt')
}

export function accountPassword(username) {
  const file = path.join(repoRoot, 'secrets/accounts.txt')
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('#')) continue
    const parts = line.split('\t')
    if (parts[0] === username && parts[2]) return parts[2]
  }
  throw new Error(`password for ${username} not found in secrets/accounts.txt`)
}

/** Cookie-carrying JSON client. One instance per account; never shared. */
export class Client {
  constructor(label) {
    this.label = label
    this.cookies = new Map()
    this.user = null
  }

  get cookie() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  async request(pathname, options = {}) {
    const headers = { ...(options.headers ?? {}) }
    if (this.cookies.size > 0) headers.cookie = this.cookie
    if ((options.method ?? 'GET') !== 'GET') headers.origin = baseUrl
    let body
    if (options.json !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(options.json)
    } else if (options.body !== undefined) {
      body = options.body
    }
    const response = await fetch(baseUrl + pathname, {
      method: options.method ?? 'GET',
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    })
    for (const line of response.headers.getSetCookie?.() ?? []) {
      const pair = line.split(';')[0] ?? ''
      const equals = pair.indexOf('=')
      if (equals <= 0) continue
      const name = pair.slice(0, equals).trim()
      const value = pair.slice(equals + 1).trim()
      if (value === '' || /max-age=0/i.test(line)) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
    const text = await response.text()
    let json = null
    try {
      json = text === '' ? null : JSON.parse(text)
    } catch {
      // Non-JSON bodies stay in `text`.
    }
    return { status: response.status, ok: response.ok, headers: response.headers, text, json }
  }

  async login(username, password) {
    const response = await this.request('/api/auth/login', { method: 'POST', json: { username, password } })
    if (!response.ok) throw new Error(`login ${username}: ${response.status} ${response.text.slice(0, 200)}`)
    const me = await this.request('/api/auth/me')
    if (!me.ok) throw new Error(`login ${username}: session not usable (${me.status})`)
    this.user = me.json?.user ?? null
    return this.user
  }

  async register(username, password, displayName) {
    const attempts = [
      ['/api/auth/register', { username, password, displayName }],
      ['/api/auth/sign-up', { username, password, name: displayName }],
      ['/api/auth/sign-up/email', { username, password, name: displayName, email: `${username}@atelier.local` }],
    ]
    let last = null
    for (const [pathname, json] of attempts) {
      const response = await this.request(pathname, { method: 'POST', json })
      if (response.ok) {
        const me = await this.request('/api/auth/me')
        if (me.ok) {
          this.user = me.json?.user ?? null
          return this.user
        }
      }
      last = `${pathname}: ${response.status} ${response.text.slice(0, 120)}`
    }
    throw new Error(`register ${username} failed (${last})`)
  }
}

export function loadAccounts() {
  try {
    return JSON.parse(fs.readFileSync(accountState, 'utf8'))
  } catch {
    return []
  }
}

export function saveAccounts(accounts) {
  fs.writeFileSync(accountState, `${JSON.stringify(accounts, null, 2)}\n`, { mode: 0o600 })
}

async function adminClient() {
  const client = new Client('admin')
  await client.login('admin', adminPassword())
  return client
}

/**
 * Creates (or reuses) load-01..load-NN. Tries self-registration first so the
 * script works both before and after the accounts rework, then admin create.
 */
export async function ensureAccounts(count) {
  const accounts = loadAccounts()
  let admin = null
  for (let index = 1; index <= count; index += 1) {
    const username = `load-${String(index).padStart(2, '0')}`
    const known = accounts.find((entry) => entry.username === username)
    const client = new Client(username)
    await client.request('/').catch(() => undefined)
    if (known) {
      try {
        await client.login(username, known.password)
        known.id = client.user?.id ?? known.id
        saveAccounts(accounts)
        continue
      } catch {
        // Fall through and recreate.
      }
    }
    const password = randomBytes(18).toString('base64url')
    let user = null
    try {
      user = await client.register(username, password, `压测 ${String(index).padStart(2, '0')}`)
    } catch {
      admin ??= await adminClient()
      const response = await admin.request('/api/admin/users', {
        method: 'POST',
        json: { username, password, displayName: `压测 ${String(index).padStart(2, '0')}`, role: 'member' },
      })
      if (!response.ok) throw new Error(`create ${username}: ${response.status} ${response.text.slice(0, 200)}`)
      await client.login(username, password)
      user = client.user
    }
    const entry = { username, password, id: user?.id ?? null }
    const at = accounts.findIndex((item) => item.username === username)
    if (at >= 0) accounts[at] = entry
    else accounts.push(entry)
    saveAccounts(accounts)
  }
  return accounts.filter((entry) => entry.username.startsWith('load-'))
}

export async function loginAccount(entry) {
  const client = new Client(entry.username)
  const user = await client.login(entry.username, entry.password)
  return { client, user }
}

export const PROMPTS = {
  chat: '你好，用一句话介绍你自己。',
  python: '用 python_run 生成 1 万行模拟订单 CSV（列：id,名称,数量,金额），再用 matplotlib 画按金额排序前 20 的柱状图保存成 PNG，然后 deliver 这两个文件。如果沙箱排队或暂时不可用，等几秒重试同一个工具，不要问我。',
  browser: `打开 ${baseUrl}/ 截图，然后用三句话总结页面内容。如果沙箱排队或暂时不可用，等几秒重试同一个工具，不要问我。`,
}

/** Submits one task. Returns the API status; the caller owns the id. */
export async function submitTask(client, prompt) {
  const response = await client.request('/api/tasks', { method: 'POST', json: { prompt } })
  if (!response.ok) throw new Error(`submit ${response.status}: ${response.text.slice(0, 300)}`)
  return { id: response.json?.task?.id, status: response.json?.task?.status, code: response.status }
}

const FINAL_STATUS = new Set(['done', 'failed', 'cancelled', 'waiting_user', 'interrupted'])

/** Rebuilds counters from the journal when SSE missed the whole run. */
async function backfillHistory(client, taskId, sink) {
  try {
    const response = await client.request(`/api/tasks/${taskId}/events/history?after=0&limit=2000`)
    const events = response.json?.events ?? []
    sink.events = 0
    sink.tokens = 0
    sink.chars = 0
    sink.toolCalls = 0
    sink.toolErrors = 0
    sink.errorCategories = {}
    for (const event of events) {
      const payload = event.payload ?? {}
      if (event.kind === 'task.token' && typeof payload.text === 'string' && payload.text !== '') {
        if (sink.tFirstTokenMs === undefined) sink.tFirstTokenMs = Math.max(0, Date.parse(event.ts) - sink.tSubmitMs)
        sink.tokens += 1
        sink.chars += payload.text.length
      } else if (event.kind === 'tool.call') {
        sink.toolCalls += 1
      } else if (event.kind === 'tool.result' && payload.ok === false) {
        sink.toolErrors += 1
        sink.errorCategories[payload.category ?? 'unknown'] = (sink.errorCategories[payload.category ?? 'unknown'] ?? 0) + 1
      } else if (event.kind === 'task.failed') {
        sink.errorCategories[payload.category ?? 'unknown'] = (sink.errorCategories[payload.category ?? 'unknown'] ?? 0) + 1
        if (payload.message) sink.detail = payload.message
      } else if (event.kind === 'task.finished') {
        sink.usage = payload.usage ?? null
      }
    }
  } catch {
    // Counters stay as they were.
  }
}

/**
 * Watches a task over SSE. Resolves with timing/failure facts. `sink` is
 * filled in place so callers can read partial data after a timeout.
 */
export async function watchTask(client, taskId, sink, timeoutMs, abort) {
  sink.taskId = taskId
  sink.events = 0
  sink.tokens = 0
  sink.chars = 0
  sink.toolCalls = 0
  sink.toolErrors = 0
  sink.errorCategories = {}
  sink.modelErrors = 0
  sink.status = null
  sink.detail = null
  sink.usage = null
  sink.sseError = null
  sink.timedOut = false

  const controller = new AbortController()
  const timer = setTimeout(() => {
    sink.timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = () => controller.abort()
  abort?.addEventListener('abort', onAbort, { once: true })

  // SSE misses a task that fails before the first frame lands. Poll the task
  // view alongside the stream so a final status always ends the watch.
  let pollStop = false
  const poller = (async () => {
    while (!pollStop && !controller.signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      if (pollStop || controller.signal.aborted) return
      try {
        const response = await client.request(`/api/tasks/${taskId}`)
        const task = response.json?.task
        if (!task?.status) continue
        sink.status = task.status
        if (task.error?.message) sink.detail = task.error.message
        if (FINAL_STATUS.has(task.status)) {
          await backfillHistory(client, taskId, sink)
          controller.abort()
          return
        }
      } catch {
        // The next tick retries.
      }
    }
  })()

  const handle = (event) => {
    sink.events += 1
    const kind = event.kind
    const payload = event.payload ?? {}
    if (kind === 'task.token') {
      if (sink.tFirstTokenMs === undefined && typeof payload.text === 'string' && payload.text !== '') {
        sink.tFirstTokenMs = Date.now() - sink.tSubmitMs
      }
      sink.tokens += 1
      sink.chars += typeof payload.text === 'string' ? payload.text.length : 0
    } else if (kind === 'tool.call') {
      sink.toolCalls += 1
    } else if (kind === 'tool.result') {
      if (payload.ok === false) {
        sink.toolErrors += 1
        const category = payload.category ?? 'unknown'
        sink.errorCategories[category] = (sink.errorCategories[category] ?? 0) + 1
        if (category === 'model_unavailable' || category === 'upstream_timeout') sink.modelErrors += 1
      }
    } else if (kind === 'task.failed') {
      sink.errorCategories[payload.category ?? 'unknown'] = (sink.errorCategories[payload.category ?? 'unknown'] ?? 0) + 1
      if (payload.category === 'model_unavailable' || payload.category === 'upstream_timeout') sink.modelErrors += 1
      sink.detail = payload.message ?? sink.detail
    } else if (kind === 'task.finished') {
      sink.usage = payload.usage ?? null
    } else if (kind === 'task.status') {
      sink.status = payload.status ?? sink.status
      if (payload.detail) sink.detail = payload.detail
      if (sink.tFirstStatusMs === undefined) sink.tFirstStatusMs = Date.now() - sink.tSubmitMs
    }
  }

  try {
    const response = await fetch(`${baseUrl}/api/tasks/${taskId}/events`, {
      headers: { cookie: client.cookie, accept: 'text/event-stream' },
      signal: controller.signal,
    })
    if (!response.ok || !response.body) throw new Error(`SSE ${response.status}`)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let cut
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, cut)
        buffer = buffer.slice(cut + 2)
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        let event
        try {
          event = JSON.parse(data)
        } catch {
          continue
        }
        handle(event)
        if (sink.status && FINAL_STATUS.has(sink.status)) {
          controller.abort()
          break
        }
      }
      if (sink.status && FINAL_STATUS.has(sink.status)) break
    }
  } catch (error) {
    if (!controller.signal.aborted && !(sink.status && FINAL_STATUS.has(sink.status))) {
      sink.sseError = error instanceof Error ? error.message : String(error)
    }
  } finally {
    clearTimeout(timer)
    pollStop = true
    abort?.removeEventListener('abort', onAbort)
    await poller.catch(() => undefined)
  }

  if (sink.status && FINAL_STATUS.has(sink.status)) return sink

  if (abort?.aborted) {
    sink.status ??= 'stopped_by_test'
    return sink
  }

  // SSE dropped before a final status (proxy restart): poll the task.
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    if (abort?.aborted) {
      sink.status ??= 'stopped_by_test'
      return sink
    }
    try {
      const response = await client.request(`/api/tasks/${taskId}`)
      if (response.ok && response.json?.task) {
        sink.status = response.json.task.status ?? sink.status
        if (sink.status && FINAL_STATUS.has(sink.status)) {
          await backfillHistory(client, taskId, sink)
          return sink
        }
      }
    } catch {
      // Keep polling until the attempts run out.
    }
  }
  return sink
}

/** Runs one task end to end: submit, watch, stop on timeout. */
export async function runTask(client, prompt, options = {}) {
  const sink = { kind: options.kind ?? 'unknown', prompt, tSubmitMs: Date.now(), tDoneMs: null }
  const start = Date.now()
  const { id } = await submitTask(client, prompt)
  sink.taskId = id
  const abort = new AbortController()
  const result = await watchTask(client, id, sink, options.timeoutMs ?? 8 * 60_000, abort)
  sink.tDoneMs = Date.now()
  sink.totalMs = sink.tDoneMs - start
  return result
}

export function readProcMeminfo() {
  const info = fs.readFileSync('/proc/meminfo', 'utf8')
  const grab = (name) => {
    const match = info.match(new RegExp(`^${name}:\\s+(\\d+) kB`, 'm'))
    return match ? Number(match[1]) * 1024 : 0
  }
  return { total: grab('MemTotal'), available: grab('MemAvailable') }
}

export function readLoad() {
  const [one, five, fifteen] = fs.readFileSync('/proc/loadavg', 'utf8').trim().split(/\s+/)
  return { one: Number(one), five: Number(five), fifteen: Number(fifteen) }
}

export async function diskFree() {
  const stats = await fsp.statfs(repoRoot)
  return stats.bavail * stats.bsize
}

export function cpuTimes() {
  const line = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0] ?? ''
  const parts = line.trim().split(/\s+/).slice(1).map(Number)
  const idle = (parts[3] ?? 0) + (parts[4] ?? 0)
  const total = parts.reduce((sum, value) => sum + value, 0)
  return { idle, total }
}

export async function sandboxStats() {
  try {
    const response = await fetch('http://127.0.0.1:3022/stats', {
      headers: { 'x-sandbox-key': execKey },
      signal: AbortSignal.timeout(8_000),
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

export async function apiHealth() {
  try {
    const response = await fetch(`${baseUrl}/healthz`, { signal: AbortSignal.timeout(5_000) })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

export async function apiMetrics() {
  try {
    const response = await fetch('http://127.0.0.1:3026/metrics', {
      headers: { 'x-api-key': apiKey },
      signal: AbortSignal.timeout(5_000),
    })
    return response.ok ? await response.json() : null
  } catch {
    return null
  }
}

export function stopLineReasons(sample) {
  const reasons = []
  if (sample.memAvailableBytes < stopLines.memAvailableBytes) reasons.push(`available memory < 30 GiB (${Math.round(sample.memAvailableBytes / 2 ** 30)} GiB)`)
  if (sample.load1 > stopLines.load1) reasons.push(`load1 > 48 (${sample.load1})`)
  if (sample.diskFreeBytes < stopLines.diskFreeBytes) reasons.push(`root free < 150 GiB (${Math.round(sample.diskFreeBytes / 2 ** 30)} GiB)`)
  if (sample.health && sample.health.exec?.mode === 'down') reasons.push('sandboxd unreachable')
  return reasons
}

export async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function nowIso() {
  return new Date().toISOString()
}

export function uuid() {
  return randomUUID()
}

export function hostTag() {
  return os.hostname()
}
