// Shared e2e helpers: real API login, task creation, SSE following, screenshots.
import { mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'

export const root = path.resolve(import.meta.dirname, '..')
export const base = process.env.E2E_BASE ?? 'http://127.0.0.1:3020'
export const shots = path.join(root, 'e2e', 'shots')

export async function accounts() {
  const rows = (await readFile(path.join(root, 'secrets', 'accounts.txt'), 'utf8'))
    .split('\n').filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split('\t'))
  const pick = (username) => {
    const row = rows.find((parts) => parts[0] === username)
    if (!row) throw new Error(`account ${username} missing`)
    return { username: row[0], displayName: row[1], password: row[2], role: row[3] }
  }
  return { admin: pick('admin'), li: pick('demo-li'), wang: pick('demo-wang'), zhang: pick('demo-zhang'), pick }
}

export async function login(account) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: account.username, password: account.password }),
  })
  const body = await response.json()
  if (!response.ok) throw new Error(`login ${account.username}: ${JSON.stringify(body)}`)
  const setCookie = response.headers.getSetCookie()[0]
  return { user: body.user, cookie: setCookie.split(';')[0] }
}

export async function api(session, route, options = {}) {
  const response = await fetch(`${base}${route}`, {
    ...options,
    headers: {
      cookie: session.cookie,
      ...(options.body instanceof FormData ? {} : options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  })
  const text = await response.text()
  let body
  try { body = text ? JSON.parse(text) : null } catch { body = text }
  if (!response.ok && options.allowFail !== true) {
    throw new Error(`${options.method ?? 'GET'} ${route} -> ${response.status} ${text.slice(0, 400)}`)
  }
  return { status: response.status, body }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Follows the task SSE until it settles; returns every event seen. */
export async function follow(session, taskId, { timeoutMs = 8 * 60_000, onEvent } = {}) {
  const events = []
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const response = await fetch(`${base}/api/tasks/${taskId}/events`, {
    headers: { cookie: session.cookie, accept: 'text/event-stream' },
    signal: controller.signal,
  })
  if (!response.ok) throw new Error(`events ${response.status}`)
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true })
      let end
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const data = frame.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('')
        if (!data) continue
        let event
        try { event = JSON.parse(data) } catch { continue }
        events.push(event)
        await onEvent?.(event)
        const status = event.kind === 'task.status' ? event.payload?.status : null
        if (['done', 'failed', 'cancelled'].includes(status)) return events
        if (['task.finished', 'task.failed'].includes(event.kind)) return events
      }
    }
  } catch (error) {
    if (error.name !== 'AbortError') throw error
  } finally {
    clearTimeout(timer)
    controller.abort()
  }
  return events
}

export async function createTask(session, prompt, attachments) {
  const { body } = await api(session, '/api/tasks', {
    method: 'POST',
    body: JSON.stringify({ prompt, ...(attachments ? { attachments } : {}) }),
  })
  return body.task
}

/** Uploads a fixture into the task's uploads dir, then tells the agent it is there. */
export async function attach(session, taskId, file) {
  const data = new FormData()
  data.append('file', new Blob([await readFile(file)]), path.basename(file))
  await api(session, `/api/tasks/${taskId}/files/upload?path=uploads`, { method: 'POST', body: data })
  return `uploads/${path.basename(file)}`
}

export async function browserAndShot(session, name) {
  const { chromium } = await import('playwright')
  await mkdir(shots, { recursive: true })
  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  const [cookieName, cookieValue] = session.cookie.split('=')
  await context.addCookies([{ name: cookieName, value: cookieValue, url: base }])
  const page = await context.newPage()
  await page.goto(base, { waitUntil: 'networkidle' }).catch(() => undefined)
  await sleep(1_000)
  await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: false })
  return { browser, page, context }
}

export function summarize(events) {
  return {
    kinds: events.reduce((all, event) => ({ ...all, [event.kind]: (all[event.kind ?? event.kind] ?? 0) + 1 }), {}),
    last: events.at(-1)?.kind,
    tools: events.filter((event) => event.kind === 'tool.call').map((event) => event.payload?.name),
    deliverables: events.filter((event) => event.kind === 'deliverable.created').map((event) => event.payload?.name),
    preview: events.find((event) => event.kind === 'preview.ready')?.payload?.url,
    framework: events.find((event) => event.kind === 'task.failed')?.payload?.category,
    error: events.find((event) => event.kind === 'task.failed')?.payload?.message,
  }
}
