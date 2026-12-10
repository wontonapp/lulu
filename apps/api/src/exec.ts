import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { chromium, type Browser, type Page } from 'playwright'

import type { ApiConfig } from './config.js'
import type { Paths } from './paths.js'

export type ExecMode = 'sandboxd' | 'local' | 'down'

export interface RunOptions {
  taskId: string
  userId: string
  projectUser?: string
  command: string
  cwd?: string
  env?: Record<string, string>
  timeoutMs: number
  signal?: AbortSignal
  onChunk?: (stream: 'stdout' | 'stderr', chunk: string) => void
  user?: number
}

export interface RunResult {
  exitCode: number
  stdout: string
  stderr: string
  mode: ExecMode
  timedOut: boolean
  tier?: string
}

export type ExecCategory = 'sandbox_unavailable' | 'quota_exceeded' | 'tool_timeout' | 'preview_not_published' | 'target_unreachable' | 'invalid_input'

export class ExecUnavailable extends Error {
  readonly category: ExecCategory

  constructor(message: string, category: ExecCategory = 'sandbox_unavailable') {
    super(message)
    this.category = category
  }
}

const NETWORK_FAIL = /ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_TUNNEL_CONNECTION_FAILED|ERR_ADDRESS_UNREACHABLE|ERR_INTERNET_DISCONNECTED|ECONNREFUSED|ENOTFOUND/i

export function browserOpenFailure(text: string, url: string, previewOrigin: string): { category: ExecCategory; message: string } | null {
  const preview = url.startsWith(previewOrigin)
  if (/ERR_FILE_NOT_FOUND/i.test(text)) return { category: 'invalid_input', message: `文件不存在：${url}；先写好文件再打开` }
  if (!NETWORK_FAIL.test(text)) return null
  return preview
    ? { category: 'preview_not_published', message: `预览打不开：${url} 连不上，可能还没发布或已经过期；先 preview_update 或 preview_new，再打开返回的地址` }
    : { category: 'target_unreachable', message: `地址连不上：${url}；确认服务在跑，或者它是沙箱里能访问的地址` }
}

const TERM_GRACE_MS = 3_000
const BROWSER_IDLE_MS = 180_000

interface HeldPage {
  browser: Browser
  page: Page
  usedAt: number
}

function bounded<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout()
      reject(new ExecUnavailable('浏览器没有响应，已重连', 'tool_timeout'))
    }, ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

export class ExecClient {
  readonly #config: ApiConfig
  readonly #paths: Paths
  readonly #pages = new Map<string, HeldPage>()
  readonly #key: string
  readonly #projectOf: ((taskId: string, userId: string) => string | null) | undefined
  #mode: ExecMode = 'down'
  #probedAt = 0
  #probeFailures = 0
  #statsCache: { at: number; value: unknown } | undefined

  constructor(config: ApiConfig, paths: Paths, projectOf?: (taskId: string, userId: string) => string | null) {
    this.#config = config
    this.#paths = paths
    this.#projectOf = projectOf
    this.#key = config.execToken || readKeyFile()
  }

  #project(taskId: string, userId: string): Record<string, string> {
    const projectId = this.#projectOf?.(taskId, userId)
    return projectId ? { projectId } : {}
  }

  get mode(): ExecMode {
    return this.#mode
  }

  #headers(): Record<string, string> {
    return this.#key ? { 'x-sandbox-key': this.#key } : {}
  }

  async #json<T>(path: string, body: unknown, timeoutMs = 20_000): Promise<T> {
    const response = await fetch(`${this.#config.execUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.#headers() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      const text = (await response.text()).slice(0, 500)
      if (response.status === 429) throw new ExecUnavailable(text || 'sandbox capacity full', 'quota_exceeded')
      throw new ExecUnavailable(text || `sandboxd ${response.status}`)
    }
    return (await response.json()) as T
  }

  sandboxHeaders(): Record<string, string> {
    return this.#headers()
  }

  /** Page URL for the address bar and the handover note; never wakes a browser. */
  async browserState(taskId: string): Promise<{ url: string }> {
    const response = await fetch(`${this.#config.execUrl}/browser/${encodeURIComponent(taskId)}/state`, {
      headers: this.#headers(),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new ExecUnavailable(`browser state ${response.status}`)
    return (await response.json()) as { url: string }
  }

  async probe(): Promise<ExecMode> {
    if (Date.now() - this.#probedAt < 15_000) return this.#mode
    this.#probedAt = Date.now()
    try {
      const response = await fetch(`${this.#config.execUrl}/healthz`, {
        signal: AbortSignal.timeout(this.#config.execProbeMs),
      })
      if (response.ok) {
        this.#mode = 'sandboxd'
        this.#probeFailures = 0
        return this.#mode
      }
      this.#failed()
    } catch {
      // A health check can time out while every core is busy; keep a working
      // sandboxd until two checks in a row actually fail.
      this.#failed()
    }
    return this.#mode
  }

  #failed(): void {
    if (this.#config.execLocalFallback) {
      this.#mode = 'local'
      return
    }
    this.#probeFailures += 1
    if (this.#probeFailures >= 2) this.#mode = 'down'
  }

  async acquire(taskId: string, userId: string, tier: 'auto' | 'L1' | 'L2', waitMs: number, projectUser = userId): Promise<{ status: string; queuePosition?: number; tier?: string; cdpUrl?: string }> {
    const response = await fetch(`${this.#config.execUrl}/acquire`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.#headers() },
      body: JSON.stringify({ taskId, userId, tier, waitMs, ...this.#project(taskId, projectUser) }),
      signal: AbortSignal.timeout(waitMs + 10_000),
    })
    const body = (await response.json().catch(() => ({}))) as {
      status?: string
      queue?: { queuePosition?: number }
      sandbox?: { tier?: string; cdpUrl?: string }
    }
    if (response.ok || response.status === 202) {
      return {
        status: body.status ?? (response.status === 202 ? 'queued' : 'ready'),
        ...(body.queue?.queuePosition === undefined ? {} : { queuePosition: body.queue.queuePosition }),
        ...(body.sandbox?.tier === undefined ? {} : { tier: body.sandbox.tier }),
        ...(body.sandbox?.cdpUrl === undefined ? {} : { cdpUrl: body.sandbox.cdpUrl }),
      }
    }
    if (response.status === 429) throw new ExecUnavailable('sandbox capacity full', 'quota_exceeded')
    throw new ExecUnavailable(`sandboxd acquire ${response.status}`)
  }

  async #viaSandboxd(options: RunOptions, callId: string): Promise<RunResult> {
    const waitMs = Math.min(20_000, options.timeoutMs)
    const acquired = await this.acquire(options.taskId, options.userId, 'auto', waitMs, options.projectUser)
    if (acquired.status !== 'ready') {
      throw new ExecUnavailable(
        `sandbox queued at position ${acquired.queuePosition ?? '?'}; try again shortly`,
        'quota_exceeded',
      )
    }

    const cancel = (): void => {
      void fetch(`${this.#config.execUrl}/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.#headers() },
        body: JSON.stringify({ taskId: options.taskId, callId }),
      }).catch(() => undefined)
    }
    options.signal?.addEventListener('abort', cancel, { once: true })

    let response: Response
    try {
      response = await fetch(`${this.#config.execUrl}/exec`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.#headers() },
        body: JSON.stringify({
          taskId: options.taskId,
          userId: options.userId,
          callId,
          command: options.command,
          cwd: options.cwd === undefined ? '/task' : `/task/${options.cwd}`,
          env: options.env,
          ...(options.user === undefined ? {} : { user: options.user }),
          timeoutMs: options.timeoutMs,
          tier: 'auto',
          stream: true,
          ...this.#project(options.taskId, options.projectUser ?? options.userId),
        }),
        signal: AbortSignal.any([AbortSignal.timeout(options.timeoutMs + 20_000), ...(options.signal ? [options.signal] : [])]),
      })
    } catch (error) {
      options.signal?.removeEventListener('abort', cancel)
      if (options.signal?.aborted) throw new ExecUnavailable('cancelled')
      throw new ExecUnavailable((error as Error).message)
    }
    if (!response.ok || !response.body) {
      options.signal?.removeEventListener('abort', cancel)
      throw new ExecUnavailable((await response.text()).slice(0, 500) || `sandboxd exec ${response.status}`)
    }

    let stdout = ''
    let stderr = ''
    let exitCode = -1
    let ended = false
    let timedOut = false
    let tier: string | undefined
    let buffer = ''
    const decoder = new TextDecoder()
    const handle = (frame: string): void => {
      let name = ''
      let raw = ''
      for (const line of frame.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim()
        else if (line.startsWith('data:')) raw += line.slice(5).trim()
      }
      if (raw === '') return
      if (name === 'error') {
        const error = JSON.parse(raw) as { code?: string; message?: string }
        const message = error.message || 'sandboxd exec failed'
        if (error.code === 'capacity') throw new ExecUnavailable(message, 'quota_exceeded')
        throw new ExecUnavailable(message, error.code === 'timeout' ? 'tool_timeout' : 'sandbox_unavailable')
      }
      const event = JSON.parse(raw) as
        | { type: 'start'; tier: string }
        | { type: 'chunk'; stream: 'stdout' | 'stderr'; chunk: string }
        | { type: 'end'; exitCode: number; timedOut?: boolean }
      if (event.type === 'start') tier = event.tier
      else if (event.type === 'chunk') {
        if (event.stream === 'stdout') stdout += event.chunk
        else stderr += event.chunk
        options.onChunk?.(event.stream, event.chunk)
      } else if (event.type === 'end') {
        exitCode = event.exitCode
        timedOut = event.timedOut === true
        ended = true
      }
    }
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk as Uint8Array, { stream: true })
      let end
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        handle(frame)
      }
    }
    options.signal?.removeEventListener('abort', cancel)
    if (!ended) throw new ExecUnavailable('sandboxd stream ended without an exit code')
    return { exitCode, stdout, stderr, mode: 'sandboxd', timedOut, ...(tier ? { tier } : {}) }
  }

  #local(options: RunOptions): Promise<RunResult> {
    const { promise, resolve } = Promise.withResolvers<RunResult>()
    const cwd = options.cwd === undefined
      ? this.#paths.task(options.userId, options.taskId)
      : this.#paths.resolve(options.userId, options.taskId, options.cwd)
    const child = spawn('/bin/bash', ['-lc', options.command], {
      cwd,
      detached: true,
      env: {
        ...process.env,
        ...options.env,
        HOME: this.#paths.home(options.userId),
        TASK_DIR: this.#paths.task(options.userId, options.taskId),
        SHARED_DIR: this.#paths.shared(),
        USER_ID: options.userId,
        TASK_ID: options.taskId,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    const cap = this.#config.shellMaxOutputBytes
    const keep = (current: string, chunk: string): string =>
      current.length >= cap ? current : current + chunk.slice(0, cap - current.length)

    child.stdout.on('data', (data: Buffer) => {
      const text = data.toString()
      stdout = keep(stdout, text)
      options.onChunk?.('stdout', text)
    })
    child.stderr.on('data', (data: Buffer) => {
      const text = data.toString()
      stderr = keep(stderr, text)
      options.onChunk?.('stderr', text)
    })

    const signalGroup = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) return
      try {
        process.kill(-child.pid, signal)
      } catch {
        child.kill(signal)
      }
    }
    let killTimer: NodeJS.Timeout | undefined
    const kill = (): void => {
      if (child.exitCode !== null) return
      signalGroup('SIGTERM')
      killTimer = setTimeout(() => signalGroup('SIGKILL'), TERM_GRACE_MS)
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, options.timeoutMs)
    options.signal?.addEventListener('abort', kill, { once: true })

    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ exitCode: 127, stdout, stderr: `${stderr}${error.message}`, mode: 'local', timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      clearTimeout(killTimer)
      options.signal?.removeEventListener('abort', kill)
      resolve({ exitCode: code ?? -1, stdout, stderr, mode: 'local', timedOut })
    })
    return promise
  }

  async run(options: RunOptions, mode: 'any' | 'sandbox' = 'any'): Promise<RunResult> {
    if (options.signal?.aborted) throw new ExecUnavailable('cancelled')
    if (await this.probe() === 'sandboxd') {
      try {
        return await this.#viaSandboxd(options, crypto.randomUUID())
      } catch (error) {
        if (options.signal?.aborted) throw new ExecUnavailable('cancelled')
        // Queueing is normal under load; only a connectivity-shaped failure may
        // move this process to the host fallback. Without a fallback the call
        // fails on its own and the next probe decides for everyone else.
        if (!(error instanceof ExecUnavailable) || error.category === 'quota_exceeded' || error.category === 'tool_timeout') throw error
        if (!this.#config.execLocalFallback || mode === 'sandbox') {
          throw mode === 'sandbox' ? new ExecUnavailable(`沙盒连接断开（${error.message}）`) : error
        }
        this.#mode = 'local'
      }
    }
    if (!this.#config.execLocalFallback || mode === 'sandbox') {
      throw new ExecUnavailable(mode === 'sandbox' ? 'sandboxd 没就绪' : 'sandboxd unavailable and local fallback is off')
    }
    await this.#paths.ensure(options.userId, options.taskId)
    return this.#local(options)
  }

  async #readyBrowser(taskId: string, userId: string, projectUser?: string): Promise<{ cdpUrl?: string }> {
    const deadline = Date.now() + 45_000
    for (;;) {
      const acquired = await this.acquire(taskId, userId, 'L2', 20_000, projectUser)
      if (acquired.status === 'ready') return acquired
      if (Date.now() >= deadline) {
        throw new ExecUnavailable(
          `浏览器环境排队中（第 ${acquired.queuePosition ?? '?'} 位），稍后再试`,
          'quota_exceeded',
        )
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500))
    }
  }

  async #page(taskId: string, userId: string, projectUser?: string): Promise<Page> {
    const held = this.#pages.get(taskId)
    if (held && !held.page.isClosed()) {
      held.usedAt = Date.now()
      return held.page
    }
    if (held) {
      this.#pages.delete(taskId)
      void held.browser.close().catch(() => undefined)
    }
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const acquired = await this.#readyBrowser(taskId, userId, projectUser)
        const cdpUrl = acquired.cdpUrl ?? (await this.#sandbox(taskId)).cdpUrl
        if (!cdpUrl) throw new ExecUnavailable('browser sandbox has no CDP endpoint')
        const browser = await chromium.connectOverCDP(cdpUrl, { timeout: 20_000, headers: this.#headers() })
        const context = browser.contexts()[0] ?? (await browser.newContext({ viewport: { width: 1280, height: 800 } }))
        const page = context.pages()[0] ?? (await context.newPage())
        page.on('close', () => {
          const current = this.#pages.get(taskId)
          if (current?.page === page) this.#pages.delete(taskId)
        })
        this.#pages.set(taskId, { browser, page, usedAt: Date.now() })
        this.#reap()
        return page
      } catch (error) {
        lastError = error
        if (error instanceof ExecUnavailable && error.category === 'quota_exceeded') throw error
        await new Promise((resolve) => setTimeout(resolve, 800))
      }
    }
    throw lastError instanceof Error ? lastError : new ExecUnavailable('browser connection failed')
  }

  async #sandbox(taskId: string): Promise<{ cdpUrl?: string }> {
    const response = await fetch(`${this.#config.execUrl}/sandbox/${encodeURIComponent(taskId)}`, {
      headers: this.#headers(),
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) throw new ExecUnavailable(`sandbox ${response.status}`)
    return (await response.json()) as { cdpUrl?: string }
  }

  #reap(): void {
    const now = Date.now()
    for (const [taskId, held] of this.#pages) {
      if (now - held.usedAt < BROWSER_IDLE_MS) continue
      this.#pages.delete(taskId)
      void held.browser.close().catch(() => undefined)
    }
  }

  #dropPage(taskId: string): void {
    const held = this.#pages.get(taskId)
    if (!held) return
    this.#pages.delete(taskId)
    void held.browser.close().catch(() => undefined)
  }

  async #perform<T>(
    page: Page,
    taskId: string,
    action: 'open' | 'text' | 'click' | 'type' | 'screenshot' | 'query' | 'viewport' | 'metrics',
    args: Record<string, unknown>,
  ): Promise<T> {
    switch (action) {
      case 'open': {
        const url = String(args.url)
        let response
        try {
          response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 })
        } catch (error) {
          const text = error instanceof Error ? error.message : String(error)
          const failure = browserOpenFailure(text, url, this.#config.previewAgentOrigin)
          if (failure) throw new ExecUnavailable(failure.message, failure.category)
          if (/timeout/i.test(text)) throw new ExecUnavailable('浏览器没有响应，已重连', 'tool_timeout')
          throw error
        }
        const status = response?.status() ?? 0
        if (status >= 400 && url.startsWith(this.#config.previewAgentOrigin)) {
          throw new ExecUnavailable(`预览打不开（HTTP ${status}）：${url}；可能还没发布或已经过期，先 preview_new / preview_update 再开返回的地址`, 'preview_not_published')
        }
        // A page can finish `load` before its data paints; give the network a moment.
        const quiet = await page.waitForLoadState('networkidle', { timeout: 8_000 }).then(() => true).catch(() => false)
        const waitFor = typeof args.waitFor === 'string' && args.waitFor.trim() !== '' ? args.waitFor.trim() : ''
        if (waitFor !== '') {
          const timeout = Math.min(Math.max(Number(args.timeoutMs) || 15_000, 1_000), 60_000)
          try {
            await page.locator(waitFor).first().waitFor({ state: 'visible', timeout })
          } catch (error) {
            const text = error instanceof Error ? error.message : String(error)
            if (/timeout/i.test(text)) throw new ExecUnavailable(`等了 ${Math.round(timeout / 1000)} 秒，${waitFor} 还是没出现：${url}`, 'tool_timeout')
            throw new ExecUnavailable(`选择器 ${waitFor} 不合法：${text}`, 'invalid_input')
          }
        }
        return { status, title: await page.title(), url: page.url(), quiet, waited: waitFor } as T
      }
      case 'text': {
        const selector = typeof args.selector === 'string' && args.selector !== '' ? args.selector : 'body'
        return { url: page.url(), text: (await page.locator(selector).first().innerText({ timeout: 10_000 })).slice(0, 100_000) } as T
      }
      case 'click': {
        const context = page.context()
        const before = new Set(context.pages())
        const current = page.url()
        // Search results open in a new tab a moment after the click dispatches.
        const popup = context.waitForEvent('page', { timeout: 5_000 }).catch(() => null)
        const target = page.locator(String(args.selector)).first()
        try {
          await target.click({ timeout: 8_000 })
        } catch {
          // Full-screen masks and animated overlays defeat hit-testing; the
          // selector is explicit, so a forced click is better than hanging.
          await target.click({ timeout: 8_000, force: true })
        }
        const opened = context.pages().filter((candidate) => !before.has(candidate))
        const next = (await popup) ?? opened[opened.length - 1]
        if (next) {
          const held = this.#pages.get(taskId)
          if (held) held.page = next
          // Redirect wrappers load once, then navigate again; wait for the URL to settle.
          let settled = ''
          for (let round = 0; round < 20 && next.url() !== settled; round += 1) {
            settled = next.url()
            await next.waitForLoadState('load', { timeout: 3_000 }).catch(() => undefined)
            await new Promise((resolve) => setTimeout(resolve, 300))
          }
          void page.close({ runBeforeUnload: false }).catch(() => undefined)
          return { url: next.url(), tab: 'new' } as T
        }
        if (page.url() === current) {
          // Some sites swallow the click and only rewrite the URL; follow the
          // element's own link so a click still lands somewhere.
          const href = await target.getAttribute('href').catch(() => null)
          if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
            const url = new URL(href, current)
            if (/^https?:$/.test(url.protocol) && url.href !== current) {
              await page.goto(url.href, { waitUntil: 'load', timeout: 30_000 }).catch(() => undefined)
            }
          }
        }
        await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => undefined)
        return { url: page.url() } as T
      }
      case 'type':
        await page.locator(String(args.selector)).first().fill(String(args.text))
        if (args.submit === true) await page.keyboard.press('Enter')
        return { url: page.url() } as T
      case 'metrics':
        return {
          title: await page.title(),
          text: (await page.locator('body').innerText().catch(() => '')).slice(0, 1_024),
          scrollWidth: await page.evaluate(() => document.documentElement.scrollWidth),
        } as T
      case 'screenshot': {
        const png = await page.screenshot({ fullPage: args.fullPage === true, type: 'png' })
        return { png: png.toString('base64'), url: page.url() } as T
      }
      case 'query': {
        const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 60)
        const result = await page.evaluate(
          ({ selector, limit: max }) => {
            const clip = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, 300)
            const nodes = Array.from(document.querySelectorAll(selector))
            return {
              url: location.href,
              title: document.title,
              viewport: { width: innerWidth, height: innerHeight },
              document: {
                scrollWidth: document.documentElement.scrollWidth,
                scrollHeight: document.documentElement.scrollHeight,
                horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
              },
              count: nodes.length,
              items: nodes.slice(0, max).map((node) => {
                const element = node as HTMLElement
                const rect = element.getBoundingClientRect()
                const style = getComputedStyle(element)
                return {
                  tag: element.tagName.toLowerCase(),
                  id: element.id || undefined,
                  class: typeof element.className === 'string' && element.className ? clip(element.className) : undefined,
                  text: clip(element.innerText || element.textContent || ''),
                  href: element.getAttribute('href') ?? undefined,
                  src: element.getAttribute('src') ?? undefined,
                  alt: element.getAttribute('alt') ?? undefined,
                  placeholder: element.getAttribute('placeholder') ?? undefined,
                  value:
                    element instanceof HTMLInputElement ||
                    element instanceof HTMLTextAreaElement ||
                    element instanceof HTMLSelectElement
                      ? clip(element.value)
                      : undefined,
                  visible: style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0,
                }
              }),
            }
          },
          { selector: String(args.selector), limit },
        )
        return result as T
      }
      case 'viewport': {
        const width = Math.min(Math.max(Number(args.width) || 1280, 200), 1920)
        const height = Math.min(Math.max(Number(args.height) || 800, 200), 2000)
        await page.setViewportSize({ width, height })
        return {
          viewport: { width, height },
          scrollWidth: await page.evaluate(() => document.documentElement.scrollWidth),
        } as T
      }
    }
  }

  async browserAction<T = unknown>(
    taskId: string,
    userId: string,
    action: 'open' | 'text' | 'click' | 'type' | 'screenshot' | 'query' | 'viewport' | 'metrics',
    args: Record<string, unknown>,
    signal?: AbortSignal,
    projectUser?: string,
  ): Promise<T> {
    if (await this.probe() !== 'sandboxd') throw new ExecUnavailable('浏览器沙箱没起来（sandboxd 3022 不可用）；稍后再试，文件自检可以先用 file_read')
    const waitMs = action === 'open' ? Math.min(Math.max(Number(args.timeoutMs) || 15_000, 1_000), 60_000) : 0
    const limit = action === 'open' ? 45_000 + waitMs : 30_000
    let lastError: unknown
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (signal?.aborted) throw new ExecUnavailable('cancelled')
      try {
        return await bounded(
          (async () => {
            // A paused browser sandbox is woken by acquire, and the idle timer resets.
            await this.#readyBrowser(taskId, userId, projectUser)
            const page = await this.#page(taskId, userId, projectUser)
            return await this.#perform<T>(page, taskId, action, args)
          })(),
          limit,
          () => this.#dropPage(taskId),
        )
      } catch (error) {
        lastError = error
        if (error instanceof ExecUnavailable && error.category === 'tool_timeout') throw error
        const message = error instanceof Error ? error.message : String(error)
        if (attempt === 1 || !/closed|hang up|ECONNRESET|Target page|socket|Execution context|navigat/i.test(message)) throw error
        this.#dropPage(taskId)
      }
    }

    throw lastError instanceof Error ? lastError : new ExecUnavailable('browser action failed')
  }

  async resize(taskId: string, userId: string, cpu?: number, memoryMb?: number, projectUser?: string): Promise<unknown> {
    if (await this.probe() !== 'sandboxd') throw new ExecUnavailable('sandboxd is down')
    const result = await this.#json<{ applied: boolean; reason?: string }>('/resize', { taskId, userId, cpu, memoryMb })
    if (!result.applied) {
      await this.#json('/release', { taskId }).catch(() => undefined)
      await this.acquire(taskId, userId, 'L1', 20_000, projectUser)
    }
    return result
  }

  /**
   * Screenshots the task page on a timer while the task runs. Only starts once
   * the browser sandbox exists; a missing browser is not an error.
   */
  startFrames(taskId: string, onFrame: (jpegB64: string, url: string) => void): () => void {
    let stopped = false
    let timer: NodeJS.Timeout | undefined
    const tick = async (): Promise<void> => {
      if (stopped) return
      const held = this.#pages.get(taskId)
      if (held) {
        try {
          const jpeg = await held.page.screenshot({ type: 'jpeg', quality: 55, timeout: 5_000 })
          if (!stopped) onFrame(jpeg.toString('base64'), held.page.url())
        } catch {
          // A page mid-navigation can miss a frame.
        }
      }
      if (!stopped) timer = setTimeout(() => void tick(), 2_500)
    }
    timer = setTimeout(() => void tick(), 2_000)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }
  async stats<T>(): Promise<T> {
    if (this.#statsCache && Date.now() - this.#statsCache.at < 3_000) return this.#statsCache.value as T
    const response = await fetch(`${this.#config.execUrl}/stats`, {
      headers: this.#headers(),
      signal: AbortSignal.timeout(30_000),
    })
    if (!response.ok) throw new ExecUnavailable(`stats ${response.status}`)
    const value = (await response.json()) as T
    this.#statsCache = { at: Date.now(), value }
    return value
  }

  async destroy(taskId: string): Promise<void> {
    const held = this.#pages.get(taskId)
    if (held) {
      this.#pages.delete(taskId)
      void held.browser.close().catch(() => undefined)
    }
    if (this.#mode !== 'sandboxd') return
    await fetch(`${this.#config.execUrl}/destroy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.#headers() },
      body: JSON.stringify({ taskId }),
    }).catch(() => undefined)
  }

  async release(taskId: string): Promise<void> {
    if (this.#mode !== 'sandboxd') return
    await fetch(`${this.#config.execUrl}/release`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.#headers() },
      body: JSON.stringify({ taskId }),
    }).catch(() => undefined)
    const held = this.#pages.get(taskId)
    if (held) {
      this.#pages.delete(taskId)
      void held.browser.close().catch(() => undefined)
    }
  }

  async pause(taskId: string): Promise<void> {
    const held = this.#pages.get(taskId)
    if (held) {
      this.#pages.delete(taskId)
      await held.browser.close().catch(() => undefined)
    }
    if (this.#mode !== 'sandboxd') return
    await fetch(`${this.#config.execUrl}/pause`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...this.#headers() },
      body: JSON.stringify({ taskId }),
    }).catch(() => undefined)
  }
}

export function readKeyFile(): string {
  const root = path.resolve(import.meta.dirname, '../../..')
  for (const file of ['secrets/exec.key', 'secrets/sandboxd.key', 'data/sandboxd.key', '.data/sandboxd.key']) {
    try {
      const value = readFileSync(path.join(root, file), 'utf8').trim()
      if (value) return value
    } catch {
    }
  }
  return ''
}
