import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

import { findTool, validateToolArgs, type ErrorCategory, type EventKind, type EventPayloads, type StepStatus } from '@cellar/shared'
import { Agent } from 'undici'

import type { ApiConfig } from './config.js'
import { readHelp } from './connectors/builtin.js'
import type { Db } from './db.js'
import { ExecUnavailable, type ExecCategory, type ExecClient } from './exec.js'
import { fetchErrorCategory, resolveFetchTarget, type FetchTarget } from './fetch-target.js'
import { officeExt, officeText, sniffOffice } from './office.js'
import { isHeic, pdfState } from './media.js'
import { PathEscapeError, resolveRealWithin, type Paths } from './paths.js'
import { grantedNetworkOrigins } from './pages/schema.js'
import { normalizePublicFile, type PreviewPublisher } from './preview.js'
import { extractReadable } from './readable.js'
import { searxngSearch, type SearchHit } from './search.js'
import { resolveWebhook, WebhookError } from './webhook.js'
import type { QuotaService } from './quota.js'
import type { Takeovers } from './takeover.js'
import { pendingCobuildTool } from './cobuild/stubs.js'
import type { Cobuild } from './cobuild/service.js'

export interface ToolContext {
  taskId: string
  userId: string
  /** Active cobuild claim on this side chat, when it has one. */
  cobuildClaimId?: string | null
  cobuild?: Cobuild
  /** Who is running this turn; project mounts follow this, not the task owner. */
  actingUserId?: string
  /** Friend chat: the Agent may only chat and look things up. */
  visitor?: boolean
  /** IANA zone for prompt times and every sandbox command. */
  timezone: string
  config: ApiConfig
  db?: Db
  quota?: QuotaService
  paths: Paths
  exec: ExecClient
  preview: PreviewPublisher
  /** Set while a human operates the browser; browser tools wait for the handover. */
  takeovers?: Takeovers
  signal: AbortSignal
  publish<K extends EventKind>(kind: K, payload: EventPayloads[K]): Promise<unknown>
  /** Host path of the task's read-only project files, when it belongs to one. */
  projectRoot?: string | null
  onToolCall?(name?: string, args?: Record<string, unknown>): void
  onToolError?(): void
  /** Runs after the tool settled, success or failure. */
  onToolSettled?(): void
  plan: {
    replace(titles: string[]): Promise<unknown>
    update(stepId: string, status: StepStatus, detail?: string): Promise<unknown>
  }
  ask(question: string, options?: string[]): Promise<unknown>
  remember(text: string, scope?: 'about_me' | 'agent'): Promise<unknown>
  dispatch?(title: string, prompt: string): Promise<unknown>
  scheduleCreate?(input: { title: string; prompt: string; cron: string }): Promise<{ schedule: { id: string; title: string; cron: string; nextRunAt: string } }>
  finish(summary: string): Promise<unknown>
  recordDeliverable(input: {
    deliverableId: string
    taskId: string
    path: string
    size: number
    name: string
    mime: string
  }): void
}

const MAX_READ_LINES = 2_000
const MAX_TOOL_TIMEOUT = 300_000

export class ToolError extends Error {
  readonly category: ErrorCategory

  constructor(category: ErrorCategory, message: string) {
    super(message)
    this.category = category
  }
}

async function projectPath(ctx: ToolContext, target: string): Promise<string | null> {
  if (!ctx.projectRoot) return null
  if (target !== '/project' && !target.startsWith('/project/')) return null
  const rel = target.slice('/project'.length).replace(/^\/+/, '')
  try {
    return await resolveRealWithin(ctx.projectRoot, rel)
  } catch (error) {
    if (error instanceof PathEscapeError) throw new ToolError('invalid_input', `${target} 指向项目目录外面（符号链接），没有读。`)
    throw error
  }
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') throw new ToolError('invalid_input', `"${key}" must be a non-empty string`)
  return value
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  return typeof value === 'number' ? value : undefined
}

const SANDBOX_AUTH = '站内 /api/auth/ 在沙箱里连不上（Agent 不登录）：自检用 preview.publish 返回的地址或 /task/public/…'
const SANDBOX_APP = '这是主站地址，沙箱连不上：用 preview.publish 返回的地址，或者改打开 /task/public/…'
/** Browser targets may be task files, a preview URL, or a remote URL. */
function browserUrl(config: ApiConfig, raw: string): string {
  const value = raw.trim()
  if (value === '') throw new ToolError('invalid_input', '地址是空的')
  if (value.startsWith('/p/') || value.startsWith('/s/')) return `${config.previewAgentOrigin}${value}`
  if (value.startsWith('/task/')) return `file://${value}`
  if (value.startsWith('/api/auth/')) throw new ToolError('invalid_input', SANDBOX_AUTH)
  if (value.startsWith('file://')) {
    const url = new URL(value)
    if (!url.pathname.startsWith('/task/')) throw new ToolError('invalid_input', `${value} 不在任务目录里；任务文件写成 /task/public/…`)
    return url.toString()
  }
  if (/^https?:\/\//.test(value)) {
    const url = new URL(value)
    if (url.pathname.startsWith('/api/auth/')) throw new ToolError('invalid_input', SANDBOX_AUTH)
    // A preview link from an older origin still names the same grant; the
    // sandbox reaches it only through the host gateway.
    if (url.pathname.startsWith('/p/') || url.pathname.startsWith('/s/')) return `${config.previewAgentOrigin}${url.pathname}${url.search}${url.hash}`
    if (config?.previewAgentOrigin && url.origin === new URL(config.previewAgentOrigin).origin) throw new ToolError('invalid_input', SANDBOX_APP)
    if (config?.appOrigins?.includes(url.origin)) throw new ToolError('invalid_input', SANDBOX_APP)
    return url.toString()
  }
  if (value.startsWith('/')) throw new ToolError('invalid_input', `"${value}" 是站内页面，沙箱连不上主站：用 preview.publish 返回的地址，或者改打开 /task/public/…`)
  if (/^(?:\.\/)?(?:public|\.work|uploads)\//.test(value) || /\.[a-z0-9]{1,8}$/i.test(value)) {
    return `file:///task/${value.replace(/^\.\//, '')}`
  }
  throw new ToolError('invalid_input', `"${value}" 不是地址：写 http(s)://…、/p/… 预览、/task/public/… 或 public/…`)
}

function httpUrl(raw: string, protocols: string[] = ['http:', 'https:']): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ToolError('invalid_input', `"${raw}" is not a URL`)
  }
  if (!protocols.includes(url.protocol)) throw new ToolError('invalid_input', `only ${protocols.join(' ')} URLs are allowed`)
  return url.toString()
}

const MIME_BY_EXT: Record<string, string> = {
  md: 'text/markdown',
  txt: 'text/plain',
  json: 'application/json',
  csv: 'text/csv',
  html: 'text/html',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  svg: 'image/svg+xml',
  zip: 'application/zip',
  py: 'text/x-python',
  ts: 'text/typescript',
}

function mimeOf(file: string): string {
  const ext = file.split('.').pop()?.toLowerCase() ?? ''
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

async function planUpdate(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const steps = args.steps
  if (Array.isArray(steps) && typeof args.stepId !== 'string') {
    const titles = steps
      .map((step) => (typeof step === 'string' ? step.trim() : ''))
      .filter((title) => title !== '')
      .slice(0, 8)
    if (titles.length < 2) throw new ToolError('invalid_input', 'steps must contain at least two titles')
    const result = await ctx.plan.replace(titles)
    return { steps: result }
  }
  const stepId = requireString(args, 'stepId')
  const status = args.status
  if (!['running', 'done', 'skipped'].includes(String(status))) {
    throw new ToolError('invalid_input', 'status must be running, done or skipped when updating a step')
  }
  const detail = typeof args.detail === 'string' ? args.detail : undefined
  return ctx.plan.update(stepId, status as StepStatus, detail)
}

async function fileList(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const dir = typeof args.path === 'string' ? args.path : ''
  const projectDir = await projectPath(ctx, dir || '/project')
  if (projectDir) {
    const projectRoot = await realpath(ctx.projectRoot as string)
    const entries = await readdir(projectDir, { withFileTypes: true })
    const listed = []
    for (const entry of entries) {
      const full = path.join(projectDir, entry.name)
      let target = full
      if (entry.isSymbolicLink()) {
        target = await realpath(full).catch(() => '')
        const rel = path.relative(projectRoot, target)
        if (!target || rel.startsWith('..') || path.isAbsolute(rel)) {
          console.warn(`[tools] skip project symlink ${full}: points outside`)
          continue
        }
      }
      const info = await stat(target).catch(() => undefined)
      if (!info) continue
      listed.push({
        name: entry.name,
        path: path.relative(projectRoot, target).split(path.sep).join('/'),
        type: info.isDirectory() ? 'dir' : 'file',
        size: info.size,
        mtime: info.mtime.toISOString(),
      })
    }
    return { path: dir, entries: listed }
  }
  const entries = await ctx.paths.list(ctx.userId, ctx.taskId, dir)
  return { path: dir, entries }
}

async function fileRead(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const target = requireString(args, 'path')
  const offset = Math.max(1, Math.floor(optionalNumber(args, 'offset') ?? 1))
  const limit = Math.min(optionalNumber(args, 'limit') ?? MAX_READ_LINES, MAX_READ_LINES)
  let file: string
  try {
    file = (await projectPath(ctx, target)) ?? (await ctx.paths.resolveReal(ctx.userId, ctx.taskId, target))
  } catch (error) {
    if (error instanceof PathEscapeError) {
      throw new ToolError('invalid_input', `${target} 指向任务目录外面（符号链接），没有读；让用户重新上传一份，或把文件复制进任务。`)
    }
    throw error
  }
  const info = await lstat(file).catch(() => undefined)
  if (!info?.isFile()) throw new ToolError('invalid_input', `${target} 没找到`)

  if (info.size === 0) throw new ToolError('invalid_input', `${target} 是空文件（0 字节），让用户换一份或重新导出。`)
  const ext = target.split('.').pop()?.toLowerCase() ?? ''
  if (isHeic(ext)) {
    return { path: target, text: '这是 iPhone 的 HEIC 照片，页面里已经当作图片附上了；直接看图，不要按文本读。', totalLines: 1, truncated: false }
  }
  if (ext === 'zip') {
    return { path: target, text: '这是压缩包；先解压到 .work/ 再读里面的文件（可以用 python3 的 zipfile）。', totalLines: 1, truncated: false }
  }
  const converted = officeExt(target)
  if (converted) {
    const sniff = await sniffOffice(file).catch(() => 'unknown' as const)
    if (sniff === 'bad') {
      throw new ToolError(
        'invalid_input',
        `${target} 打不开：文件头不像这个格式，可能已经坏了或者加了密码。最多再检查一两次，就告诉用户“这个文件打不开，可能是坏了或者加了密码，能重新导出一份吗？”`,
      )
    }
  }
  if (ext === 'pdf') {
    const state = await pdfState(file).catch(() => 'unknown' as const)
    if (state === 'encrypted') {
      throw new ToolError(
        'invalid_input',
        `${target} 加了密码，打不开。用一句话告诉用户：“这个 PDF 有密码，能重新导出一份不带密码的，或者直接拍照发我吗？”`,
      )
    }
    if (state === 'scan') {
      return { path: target, text: '这是扫描件，没有文字层；页面图已经附在消息里，直接看图整理。', totalLines: 1, truncated: false }
    }
  }
  const text = converted ? await officeText(file, ctx.config.execUrl, ctx.config.execToken) : await readFile(file, 'utf8')
  const lines = text.split('\n')
  const slice = lines.slice(offset - 1, offset - 1 + limit)
  return {
    path: target,
    text: slice.join('\n'),
    totalLines: lines.length,
    truncated: offset - 1 + limit < lines.length,
    ...(converted ? { converted: true } : {}),
  }
}

async function fileWrite(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const path = requireString(args, 'path')
  const content = typeof args.content === 'string' ? args.content : ''
  const bytes = await ctx.paths.write(ctx.userId, ctx.taskId, path, content)
  await ctx.publish('file.changed', { taskId: ctx.taskId, path, action: 'created' })
  return { path, bytes }
}

async function fileEdit(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const path = requireString(args, 'path')
  const oldText = requireString(args, 'oldText')
  const newText = typeof args.newText === 'string' ? args.newText : ''
  const bytes = await ctx.paths.edit(ctx.userId, ctx.taskId, path, oldText, newText)
  await ctx.publish('file.changed', { taskId: ctx.taskId, path, action: 'written' })
  return { path, bytes }
}

async function shellRun(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const command = requireString(args, 'command')
  if (command.includes('/api/auth/')) throw new ToolError('invalid_input', SANDBOX_AUTH)
  const timeout = Math.min(Math.max(optionalNumber(args, 'timeoutMs') ?? 60_000, 1_000), MAX_TOOL_TIMEOUT)
  const cwd = typeof args.cwd === 'string' && args.cwd.trim() !== '' ? ctx.paths.resolve(ctx.userId, ctx.taskId, args.cwd) : undefined
  const callId = String(args.__callId ?? crypto.randomUUID())
  const result = await ctx.exec.run({
    taskId: ctx.taskId,
    userId: ctx.userId,
    projectUser: ctx.actingUserId,
    command,
    env: { TZ: ctx.timezone },
    ...(cwd === undefined ? {} : { cwd }),
    timeoutMs: timeout,
    signal: ctx.signal,
    onChunk: (stream, chunk) => {
      void ctx.publish('terminal.output', { taskId: ctx.taskId, callId, stream, chunk })
    },
  })
  return {
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    stdout: result.stdout.slice(-64 * 1024),
    stderr: result.stderr.slice(-32 * 1024),
    executor: result.mode,
  }
}

async function pythonRun(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const code = requireString(args, 'code')
  const timeout = Math.min(Math.max(optionalNumber(args, 'timeoutMs') ?? 60_000, 1_000), MAX_TOOL_TIMEOUT)
  const callId = String(args.__callId ?? crypto.randomUUID())
  // stdin keeps quoting out of the command line.
  const script = `cat > /tmp/_py_${callId}.py <<'ATELIER_PY'\n${code}\nATELIER_PY\n${ctx.config.pythonPath} /tmp/_py_${callId}.py`
  const result = await ctx.exec.run({
    taskId: ctx.taskId,
    userId: ctx.userId,
    projectUser: ctx.actingUserId,
    command: script,
    env: { TZ: ctx.timezone },
    timeoutMs: timeout,
    signal: ctx.signal,
    onChunk: (stream, chunk) => {
      void ctx.publish('terminal.output', { taskId: ctx.taskId, callId, stream, chunk })
    },
  })
  if (result.exitCode !== 0) {
    throw new ToolError('tool_failed', `python exited ${result.exitCode}: ${result.stderr.slice(-4_000) || result.stdout.slice(-4_000)}`)
  }
  return { stdout: result.stdout.slice(-64 * 1024), stderr: result.stderr.slice(-8 * 1024) }
}

async function webSearch(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const query = requireString(args, 'query')
  const count = Math.min(Math.max(Math.floor(optionalNumber(args, 'count') ?? 6), 1), 10)
  let results: SearchHit[]
  try {
    results = await searxngSearch(ctx.config, query, {
      limit: count,
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ctx.signal]),
    })
  } catch (error) {
    throw new ToolError('upstream_unavailable', `SearXNG unreachable at ${ctx.config.searxngUrl}: ${(error as Error).message}`)
  }
  return { query, results }
}

function pinnedAgent(target: FetchTarget): Agent {
  const first = target.addresses[0]!
  return new Agent({
    connect: {
      lookup: (_host, options, callback) => {
        // Hand undici every validated answer so it can fall back between
        // IPv6 and IPv4 exactly as the default resolver would.
        if (options.all) callback(null, target.addresses)
        else callback(null, first.address, first.family)
      },
    },
  })
}

export async function webFetch(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  let current = new URL(httpUrl(requireString(args, 'url')))
  let target: FetchTarget
  let response: Response
  let text: string
  try {
    for (let hop = 0; ; hop += 1) {
      try {
        target = await resolveFetchTarget(current, ctx.config.fetchAllowedNets)
      } catch (error) {
        throw new ToolError(fetchErrorCategory(error), (error as Error).message)
      }
      const agent = pinnedAgent(target)
      try {
        response = await fetch(current, {
          redirect: 'manual',
          headers: { 'user-agent': 'Mozilla/5.0 (compatible; Lulu/1.0)' },
          signal: AbortSignal.any([AbortSignal.timeout(ctx.config.fetchTimeoutMs), ctx.signal]),
          dispatcher: agent,
        } as RequestInit & { dispatcher: Agent })
        const location = response.headers.get('location')
        if (response.status >= 300 && response.status < 400 && location) {
          if (hop >= 5) throw new ToolError('upstream_unavailable', '页面跳转次数太多，停下了')
          current = new URL(location, current)
          await response.body?.cancel()
          continue
        }
        if (!response.ok) throw new ToolError('upstream_unavailable', `page answered ${response.status}`)
        const type = response.headers.get('content-type') ?? ''
        const raw = (await response.arrayBuffer()).slice(0, ctx.config.fetchMaxBytes)
        text = new TextDecoder().decode(raw)
        if (type.includes('html')) return { url: current.href, ...(await extractReadable(text)) }
        return { url: current.href, contentType: type, text: text.slice(0, 100_000) }
      } finally {
        await agent.close().catch(() => undefined)
      }
    }
  } catch (error) {
    if (error instanceof ToolError) throw error
    throw new ToolError('upstream_unavailable', `fetch failed: ${(error as Error).message}`)
  }
}

type BrowserAction = 'open' | 'text' | 'click' | 'type' | 'screenshot' | 'query' | 'viewport'

async function browserAction(ctx: ToolContext, action: BrowserAction, args: Record<string, unknown>): Promise<unknown> {
  if (ctx.takeovers?.active(ctx.taskId)) {
    const clear = await ctx.takeovers.waitClear(ctx.taskId, ctx.signal, 100_000)
    if (!clear) throw new ToolError('tool_failed', '用户在操作浏览器，浏览器工具先等一等，交还后马上就能继续')
  }
  try {
    return await ctx.exec.browserAction(ctx.taskId, ctx.userId, action, args, ctx.signal, ctx.actingUserId)
  } catch (error) {
    if (error instanceof ExecUnavailable) {
      const known: ExecCategory[] = ['quota_exceeded', 'tool_timeout', 'preview_not_published', 'target_unreachable', 'invalid_input']
      throw new ToolError(known.includes(error.category) ? error.category : 'sandbox_unavailable', error.message)
    }
    throw new ToolError('tool_failed', (error as Error).message)
  }
}

async function browserScreenshot(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const requested = typeof args.name === 'string' ? args.name.trim() : ''
  const name = (requested || `shot-${Date.now()}`).replace(/\.(png|jpe?g)$/i, '').replace(/[^\w.-]+/g, '-')
  const result = (await browserAction(ctx, 'screenshot', {})) as { png: string; url: string }
  const relative = `public/screens/${name}.png`
  await ctx.paths.writeBuffer(ctx.userId, ctx.taskId, relative, Buffer.from(result.png, 'base64'))
  await ctx.publish('file.changed', { taskId: ctx.taskId, path: `screens/${name}.png`, action: 'created' })
  return { path: relative, url: result.url }
}

async function previewPublish(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const file = normalizePublicFile(typeof args.file === 'string' ? args.file : undefined)
  const target = await ctx.paths.resolveReal(ctx.userId, ctx.taskId, `public/${file}`).catch((error: unknown) => {
    if (error instanceof PathEscapeError) throw new ToolError('tool_failed', `public/${file} 指向任务目录外面（符号链接），先复制进任务再发布。`)
    throw error
  })
  const info = await stat(target).catch(() => undefined)
  if (!info?.isFile()) throw new ToolError('tool_failed', `public/${file} does not exist; write it first`)
  const published = await ctx.preview.publish(ctx.userId, ctx.taskId)
  const network = ctx.db ? grantedNetworkOrigins(ctx.db.raw, published.page.id, ctx.userId) : []
  const { url, expiresAt } = ctx.preview.pageUrl(published.page.id, file, ctx.userId, ctx.config.previewAgentOrigin, network)
  await ctx.publish('preview.ready', { taskId: ctx.taskId, pageId: published.page.id, pageVersion: published.version, title: published.page.title, url, path: `/${file}`, expiresAt })
  return { url, path: `/${file}`, expiresAt: new Date(expiresAt).toISOString() }
}

async function deliver(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const path = requireString(args, 'path')
  const sourceName = path.split('/').pop() ?? path
  const sourceExt = sourceName.includes('.') ? `.${sourceName.split('.').pop()}` : ''
  const requested = typeof args.name === 'string' && args.name.trim() !== '' ? args.name.trim() : sourceName
  const name = /\.[a-z0-9]{1,8}$/i.test(requested) || sourceExt === '' ? requested : `${requested}${sourceExt}`
  const result = await ctx.paths.deliver(ctx.userId, ctx.taskId, path, name).catch((error: unknown) => {
    if (error instanceof PathEscapeError) throw new ToolError('invalid_input', `${path} 指向任务目录外面（符号链接），交付不了；让用户重新上传一份，或先把文件复制进任务。`)
    throw error
  })
  const deliverableId = crypto.randomUUID()
  const mime = mimeOf(path.includes('.') ? path : name)
  ctx.recordDeliverable({ deliverableId, taskId: ctx.taskId, path: result.path, name, size: result.size, mime })
  await ctx.publish('deliverable.created', {
    taskId: ctx.taskId,
    deliverableId,
    name,
    path,
    size: result.size,
    mime,
  })
  return { deliverableId, name, size: result.size, mime }
}

const EXECUTORS: Record<string, (ctx: ToolContext, args: Record<string, unknown>) => Promise<unknown>> = {
  'plan.update': planUpdate,
  'file.list': fileList,
  'file.read': fileRead,
  'file.write': fileWrite,
  'file.edit': fileEdit,
  'shell.run': shellRun,
  'python.run': pythonRun,
  'web.search': webSearch,
  'web.fetch': webFetch,
  'browser.open': (ctx, args) => browserAction(ctx, 'open', { url: browserUrl(ctx.config, requireString(args, 'url')) }),
  'browser.text': (ctx, args) =>
    browserAction(ctx, 'text', { selector: typeof args.selector === 'string' ? args.selector : undefined }),
  'browser.query': (ctx, args) =>
    browserAction(ctx, 'query', {
      selector: requireString(args, 'selector'),
      limit: optionalNumber(args, 'limit'),
    }),
  'browser.viewport': (ctx, args) => {
    const width = optionalNumber(args, 'width')
    const height = optionalNumber(args, 'height')
    if (width === undefined || height === undefined) throw new ToolError('invalid_input', 'give width and height')
    return browserAction(ctx, 'viewport', { width, height })
  },
  'browser.click': (ctx, args) => browserAction(ctx, 'click', { selector: requireString(args, 'selector') }),
  'browser.type': (ctx, args) =>
    browserAction(ctx, 'type', {
      selector: requireString(args, 'selector'),
      text: typeof args.text === 'string' ? args.text : '',
      submit: args.submit === true,
    }),
  'browser.screenshot': browserScreenshot,
  'preview.publish': previewPublish,
  deliver,
  'ask.user': (ctx, args) => {
    const options = Array.isArray(args.options)
      ? args.options
          .filter((option): option is string => typeof option === 'string' && option.trim() !== '')
          .map((option) => option.trim())
          .slice(0, 4)
      : []
    if (options.length === 1) throw new ToolError('invalid_input', 'options needs 2-4 entries or none')
    return ctx.ask(requireString(args, 'question'), options.length >= 2 ? options : undefined)
  },
  remember: (ctx, args) => ctx.remember(requireString(args, 'text'), args.scope === 'agent' ? 'agent' : 'about_me'),
  read_help: async (_ctx, args) => readHelp(requireString(args, 'path')),
  'schedule.create': (ctx, args) => ctx.scheduleCreate!({
    title: requireString(args, 'title'),
    prompt: requireString(args, 'prompt'),
    cron: requireString(args, 'cron'),
  }),
  'quota.remaining': async (ctx) => {
    if (!ctx.quota) return { limits: [] }
    return {
      tokensPerPoint: ctx.quota.tokensPerPoint,
      limits: ctx.quota.snapshot(ctx.userId, ctx.timezone).checks.map((check) => ({
        scope: check.rule.name,
        points: check.rule.points,
        period: check.rule.period,
        used: check.used,
        grant: check.grant,
        left: Math.max(0, check.limit - check.used),
        action: check.rule.action,
        resetsAt: new Date(check.resetsAt).toISOString(),
      })),
    }
  },
  'task.dispatch': (ctx, args) => ctx.dispatch!(requireString(args, 'title'), requireString(args, 'prompt')),
  'task.finish': (ctx, args) => ctx.finish(requireString(args, 'summary')),
  'cobuild.submit': (ctx, args) => {
    if (!ctx.cobuild || !ctx.cobuildClaimId) throw new ToolError('tool_failed', '没有在做的共建卡')
    return ctx.cobuild.submit({ id: ctx.userId }, ctx.taskId, { description: args.description, test: args.test })
  },
  'cobuild.sync': async (ctx) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    await ctx.cobuild.sync(ctx.taskId)
    return { synced: true }
  },
  'cobuild.status': async (ctx) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return ctx.cobuild.status(ctx.taskId)
  },
  'cobuild.diff': async (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    const text = await ctx.cobuild.submissionDiff(requireString(args, 'submissionId'))
    const lines = text.split('\n')
    const offset = Math.max(1, Math.floor(optionalNumber(args, 'offset') ?? 1))
    return { lines: lines.slice(offset - 1, offset - 1 + 4_000).join('\n'), total: lines.length }
  },
  'cobuild.preview': async (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    const info = ctx.cobuild.previewInfo(requireString(args, 'submissionId'))
    const url = ctx.preview.candidateUrl(info.key, 'index.html', info.userId, ctx.config.previewAgentOrigin)
    await ctx.exec.browserAction(ctx.taskId, ctx.userId, 'open', { url })
    return ctx.exec.browserAction(ctx.taskId, ctx.userId, 'metrics', {})
  },
  'cobuild.merge': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.merge(requireString(args, 'submissionId'), ctx.taskId, typeof args.note === 'string' ? args.note : undefined))
  },
  'cobuild.reject': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.reject(requireString(args, 'submissionId'), ctx.taskId, requireString(args, 'reason'), args.flag === true))
  },
  'cobuild.to_vote': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.toVote(requireString(args, 'submissionId'), ctx.taskId))
  },
  'cobuild.open_check': (ctx) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return ctx.cobuild.openCheck(ctx.taskId)
  },
  'cobuild.board': async (ctx) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return { board: ctx.cobuild.board(ctx.cobuild.buildForTask(ctx.taskId).id) }
  },
  'cobuild.card_accept': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.decide(ctx.cobuild.buildForTask(ctx.taskId).id, requireString(args, 'cardId'), 'accept', {})
    return Promise.resolve({ accepted: true })
  },
  'cobuild.card_reject': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.decide(ctx.cobuild.buildForTask(ctx.taskId).id, requireString(args, 'cardId'), 'reject', { reason: requireString(args, 'reason') })
    return Promise.resolve({ rejected: true })
  },
  'cobuild.card_merge': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.decide(ctx.cobuild.buildForTask(ctx.taskId).id, requireString(args, 'cardId'), 'merge', { reason: '并进已有卡', intoCardId: requireString(args, 'intoCardId') })
    return Promise.resolve({ merged: true })
  },
  'cobuild.card_update': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.cardUpdate(ctx.cobuild.buildForTask(ctx.taskId).id, requireString(args, 'md'), ctx.userId)
    return Promise.resolve({ updated: true })
  },
  'cobuild.hall': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.hall(ctx.cobuild.buildForTask(ctx.taskId).id, requireString(args, 'summary'))
    return Promise.resolve({ updated: true })
  },
  'cobuild.vote_open': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.openVote(ctx.cobuild.buildForTask(ctx.taskId).id, { kind: args.kind, options: args.options }))
  },
  'cobuild.vote_close': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return ctx.cobuild.closeVote(requireString(args, 'voteId'), args.reason)
  },
  'cobuild.report': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    const build = ctx.cobuild.buildForTask(ctx.taskId)
    const kind = args.kind === 'stage' ? 'stage' : 'battle'
    return ctx.cobuild.writeReport(build.id, kind, requireString(args, 'body'))
  },
  'cobuild.rollback': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return ctx.cobuild.rollback(requireString(args, 'mergeId'), requireString(args, 'reason'))
  },
  'cobuild.close': async (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    await ctx.cobuild.close(ctx.cobuild.buildForTask(ctx.taskId).id, requireString(args, 'reason'))
    return { closed: true }
  },
  'env.request_resources': async (ctx, args) => {
    const cpu = optionalNumber(args, 'cpu')
    const memoryMb = optionalNumber(args, 'memoryMb')
    if (cpu === undefined && memoryMb === undefined) throw new ToolError('invalid_input', 'give cpu and/or memoryMb')
    try {
      return await ctx.exec.resize(ctx.taskId, ctx.userId, cpu, memoryMb, ctx.actingUserId)
    } catch (error) {
      if (error instanceof ExecUnavailable) throw new ToolError('sandbox_unavailable', error.message)
      throw new ToolError('tool_failed', (error as Error).message)
    }
  },
}

/** Tools allowed while an Agent answers a friend (visitor mode). */
export const VISITOR_TOOLS: Record<string, true> = {
  'plan.update': true,
  'web.search': true,
  'web.fetch': true,
  'ask.user': true,
  'task.finish': true,
}

export function hasToolExecutor(name: string): boolean {
  return name in EXECUTORS
}

export async function executeTool(name: string, rawArgs: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  const tool = findTool(name)
  if (!tool) throw new ToolError('invalid_input', `unknown tool "${name}"`)
  if (ctx.visitor && VISITOR_TOOLS[name] !== true) throw new ToolError('tool_failed', `好友私聊里不能用 ${name}`)
  const { __callId, ...args } = rawArgs
  const validation = validateToolArgs(tool, args)
  if (!validation.ok) throw new ToolError('invalid_input', validation.errors.join('; '))
  const executor = EXECUTORS[name]
  if (!executor) throw new ToolError('tool_failed', `tool "${name}" has no executor`)
  return executor(ctx, { ...args, __callId: String(__callId ?? crypto.randomUUID()) })

}
