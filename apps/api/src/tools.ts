import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

import { findTool, type ErrorCategory, type EventKind, type EventPayloads, type RecommendCard, type StepStatus } from '@cellar/shared'
import { relativeInside } from '@atelier/storage'
import { Agent } from 'undici'

import type { ApiConfig } from './config.js'
import { HELP_SKILL, readHelp } from './connectors/builtin.js'
import type { CardService } from './site-actions/cards.js'
import { ACTION_TAG } from './site-actions/openapi.js'
import { actionCost } from './site-actions/pricing.js'
import type { Db, TaskRow } from './db.js'
import { deepseekFetchPage, ownFirst, deepseekFirst, deepseekReason, DeepSeekCallError } from './deepseek.js'
import { ConnectorError } from './connectors/types.js'
import type { DiscoverPick } from './connectors/discover.js'
import type { ConnectorService } from './connectors/service.js'
import { ExecUnavailable, type ExecCategory, type ExecClient } from './exec.js'
import { fetchErrorCategory, resolveFetchTarget, type FetchTarget } from './fetch-target.js'
import { officeExt, officeText, sniffOffice } from './office.js'
import sharp from 'sharp'

import { isHeic, pdfState, sniffImage } from './media.js'
import { PathEscapeError, resolveRealWithin, type Paths } from './paths.js'
import { grantedNetworkOrigins } from './pages/schema.js'
import { normalizePublicFile, type PreviewPublisher } from './preview.js'
import { extractReadable } from './readable.js'
import { searchWeb } from './search.js'
import { resolveWebhook, WebhookError } from './webhook.js'
import type { QuotaService } from './quota.js'
import type { Takeovers } from './takeover.js'
import type { Cobuild } from './cobuild/service.js'
import type { ImageGenService } from './imagegen/service.js'
import type { ReadMemo } from './read-memo.js'
import type { ToolImage } from './tool-images.js'

import type { ItemKey } from './onboarding/checklist.js'

export interface OnboardingTools {
  ask(key: ItemKey, quick: string[]): Promise<unknown>
  save(input: { name?: string; occupation?: string; need?: string; quiet?: string }): Promise<unknown>
  skip(key?: ItemKey): Promise<unknown>
}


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
  /** The owner's main chat: light tools only, heavy work goes to a dispatched card. */
  light?: boolean
  /** IANA zone for prompt times and every sandbox command. */
  timezone: string
  config: ApiConfig
  db?: Db
  quota?: QuotaService
  cards?: CardService
  siteActions?: () => { paths: Record<string, unknown> }
  siteCall?: (input: { method: 'GET'; url: string }) => Promise<{ statusCode: number; body: unknown }>
  paths: Paths
  exec: ExecClient
  preview: PreviewPublisher
  /** Set while a human operates the browser; browser tools wait for the handover. */
  takeovers?: Takeovers
  /** Set on the owner's turn: the market search and install behind catalog.*. */
  connectors?: ConnectorService
  /** Resolves skill allowed-tools into this round; reports names it could not resolve. */
  onSkillLoaded?: (allowed: readonly string[]) => { loaded: string[]; missing: string[] }
  /** Same-round skill_load results by id/offset/limit. */
  skillPages?: Map<string, unknown>
  /** Rebuilds the connector tools after an install so the new ones work now. */
  refreshConnectorTools?: (connectorId?: string) => void
  signal: AbortSignal
  publish<K extends EventKind>(kind: K, payload: EventPayloads[K]): Promise<unknown>
  /** Host path of the task's read-only project files, when it belongs to one. */
  projectRoot?: string | null
  /** Image generation; endpoints live in the module, not here. */
  imageGen?: ImageGenService
  roundId?: string
  /** Entry files published this round; `deliver` folds public/ cards into the page. */
  publishedFiles?: Set<string>
  /** Deliverable ids by source path, so a later publish can remove its now-redundant card. */
  deliverablesByFile?: Map<string, string[]>
  onToolCall?(name?: string, args?: Record<string, unknown>): void
  /** Owner tool succeeded; may start a configured display rule off-context. */
  displayHook?(name: string, args: Record<string, unknown>): void
  onToolError?(): void
  /** Runs after the tool settled, success or failure. */
  onToolSettled?(): void
  /** Current tool-call number in this turn. */
  stepNumber?: number
  /** Per-turn whole-file read memo. */
  reads?: ReadMemo
  /** True / false / unavailable: can the chosen model take images? */
  seeImage?(): Promise<boolean | 'unavailable'>
  /** Active outbound send to a connected app; absent for visitors and unlinked owners. */
  sendChannel?: (input: { channel?: string; kind: 'text' | 'image' | 'file'; text?: string; deliverableId?: string; path?: string; name?: string }) => Promise<({ status: 'sent' } | { status: 'failed'; category: string; message: string } | { status: 'retrying'; category: string; message: string } | { status: 'sending' }) & { deliveryId: string; channel: string }>
  /** Hands one image to runTurn for the next step. */
  onImage?(image: ToolImage): void
  /** A page preview was just published, so later browser steps count against the self-check cap. */
  onPublished?(): void
  /** Returns a stop hint; the tool is skipped when set. */
  guard?(name: string): string | null
  plan: {
    replace(titles: string[]): Promise<unknown>
    update(stepId: string, status: StepStatus, detail?: string): Promise<unknown>
  }
  ask(question: string, options?: string[], recommend?: RecommendCard): Promise<unknown>
  remember(text: string, scope?: 'about_me' | 'agent', temporary?: boolean): Promise<unknown>
  onboarding?: OnboardingTools
  askOwner?(question: string, draft?: string): Promise<unknown>
  searchMemory?(query: string): Promise<unknown>
  dispatch?(title: string, prompt: string): Promise<unknown>
  stopTask?(taskId: string): { stopped: number; reason?: string }
  scheduleCreate?(input: { title: string; prompt: string; cron: string; once?: boolean }): Promise<{ schedule: { id: string; title: string; cron: string; nextRunAt: string } }>
  finish(summary: string): Promise<unknown>
  recordDeliverable(input: {
    deliverableId: string
    taskId: string
    path: string
    size: number
    name: string
    mime: string
    /** False when the file already shows inside a published page card. */
    bubble?: boolean
  }): void
}

const MAX_READ_LINES = 2_000
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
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

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(Math.trunc(number), min), max)
}

const PAGE_CHARS = 32_768

/** Line paging bounded by both the line limit and 32k characters. */
function pageLines(lines: string[], offset: number, limit: number): { content: string; count: number; next: number | null; total: number } {
  const parts: string[] = []
  for (const line of lines) {
    if (line.length <= PAGE_CHARS - 40) parts.push(line)
    else for (let start = 0; start < line.length; start += PAGE_CHARS - 40) parts.push(line.slice(start, start + PAGE_CHARS - 40))
  }
  const out: string[] = []
  let used = 0
  for (let index = offset; index < parts.length && out.length < limit; index += 1) {
    const line = parts[index] ?? ''
    if (used > 0 && used + line.length + 1 > PAGE_CHARS - 40) break
    out.push(line)
    used += line.length + 1
  }
  const next = offset + out.length < parts.length ? offset + out.length : null
  const content = out.join('\n') + (next === null ? '' : `\n\n下一页 offset=${next}`)
  return { content, count: out.length, next, total: parts.length }
}

/** Skills belong to the owner's own turns; groups, friends and official toolsets stay out. */
function skillTurn(ctx: ToolContext): TaskRow {
  const task = ctx.db?.task(ctx.taskId)
  if (!task) throw new ToolError('tool_failed', '找不到这张卡')
  if (ctx.visitor || task.toolset !== null || ctx.actingUserId !== task.user_id) throw new ToolError('tool_failed', '技能只在主人的对话里能用')
  return task
}

const ONBOARDING_KEYS = ['name', 'occupation', 'need', 'platforms', 'quiet'] as const
function onboardingKey(value: unknown): ItemKey {
  if (typeof value !== 'string' || !(ONBOARDING_KEYS as readonly string[]).includes(value)) throw new ToolError('invalid_input', 'key 是 name、occupation、need、platforms 或 quiet')
  return value as ItemKey
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.trim() === '') throw new ToolError('invalid_input', `"${key}" must be a non-empty string`)
  return value
}

/** Connector categories are a subset of ErrorCategory; keep them for the UI. */
async function connectorCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ConnectorError) throw new ToolError(error.category, error.message)
    throw error
  }
}

function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  return typeof value === 'number' ? value : undefined
}

const SANDBOX_AUTH = '站内 /api/auth/ 在沙箱里连不上（Agent 不登录）：自检用 preview_new / preview_update 返回的地址或 /task/public/…'
const SANDBOX_APP = '这是主站地址，沙箱连不上：用 preview_new / preview_update 返回的地址，或者改打开 /task/public/…'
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
  if (value.startsWith('/')) throw new ToolError('invalid_input', `"${value}" 是站内页面，沙箱连不上主站：用 preview_new / preview_update 返回的地址，或者改打开 /task/public/…`)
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

export function mimeOf(file: string): string {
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
        if (!target || relativeInside(projectRoot, target) === null) {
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
      throw new ToolError('invalid_input', `${target} 指向文件夹外面（符号链接），没有读；让用户重新上传一份，或把文件复制进文件夹。`)
    }
    throw error
  }
  const info = await lstat(file).catch(() => undefined)
  if (!info?.isFile()) throw new ToolError('invalid_input', `${target} 没找到`)

  if (info.size === 0) throw new ToolError('invalid_input', `${target} 是空文件（0 字节），让用户换一份或重新导出。`)
  const whole = args.offset === undefined && args.limit === undefined
  const seen = whole ? ctx.reads?.hit(file, info) : null
  if (seen) return { path: target, unchanged: true, step: seen.step, text: `和第 ${seen.step} 步读到的一样，没有变化（共 ${seen.lines} 行）。`, totalLines: seen.lines, truncated: false }
  const ext = target.split('.').pop()?.toLowerCase() ?? ''
  if (isHeic(ext)) {
    return { path: target, text: '这是 iPhone 的 HEIC 照片，页面里已经当作图片附上了；直接看图，不要按文本读。', totalLines: 1, truncated: false }
  }
  const mime = await sniffImage(file)
  if (mime !== undefined && IMAGE_MIMES.has(mime)) {
    if (info.size > MAX_IMAGE_BYTES) throw new ToolError('invalid_input', `${target} 图片太大（${Math.round(info.size / 1024 / 1024)} MB）；先用 python 或 sharp 缩一下再读。`)
    const vision = (await ctx.seeImage?.()) ?? false
    if (vision !== true) {
      const text = vision === 'unavailable' ? `这张 ${mime} 图已经找到，但视觉探测暂时失败；先用 browser_text / browser_query 自检，稍后再读。` : `这是图片（${mime}），当前模型看不了图；用 browser_text / browser_query 自检，或让用户看。`
      return { path: target, text, totalLines: 1, truncated: false, category: vision === 'unavailable' ? 'upstream_unavailable' : 'vision_unavailable' }
    }
    let jpeg: Buffer
    try {
      jpeg = await sharp(await readFile(file)).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 72 }).toBuffer()
    } catch (error) {
      throw new ToolError('invalid_input', `${target} 图片打不开，可能已损坏：${error instanceof Error ? error.message : String(error)}`)
    }
    return {
      path: target,
      text: '图片在下面这条消息里，直接看。',
      totalLines: 1,
      truncated: false,
      image: { label: target, mime: 'image/jpeg', data: new Uint8Array(jpeg) },
    }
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
  let text: string
  if (converted) text = await officeText(file, ctx.config.officeUrl)
  else {
    const buffer = await readFile(file)
    const head = buffer.subarray(0, 8_192)
    const replacement = head.toString('utf8').split('\uFFFD').length - 1
    if (head.includes(0) || replacement > head.length / 20) {
      throw new ToolError('invalid_input', `${target} 是二进制文件（${mime ?? '未知类型'}），不能按文本读；图片用看图，压缩包先解压。`)
    }
    text = buffer.toString('utf8')
  }
  const lines = text.split('\n')
  if (whole) ctx.reads?.put(file, info, ctx.stepNumber ?? 0, lines.length)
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
  const real = await ctx.paths.resolveReal(ctx.userId, ctx.taskId, path).catch(() => path)
  ctx.reads?.invalidate(real)
  await ctx.publish('file.changed', { taskId: ctx.taskId, path, action: 'created' })
  return { path, bytes }
}

async function fileEdit(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const path = requireString(args, 'path')
  const oldText = requireString(args, 'oldText')
  const newText = typeof args.newText === 'string' ? args.newText : ''
  const bytes = await ctx.paths.edit(ctx.userId, ctx.taskId, path, oldText, newText)
  const real = await ctx.paths.resolveReal(ctx.userId, ctx.taskId, path).catch(() => path)
  ctx.reads?.invalidate(real)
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
      void ctx.publish('terminal.output', { taskId: ctx.taskId, roundId: ctx.roundId, callId, stream, chunk })
    },
  })
  // Commands can write files behind the tool layer's back.
  ctx.reads?.clear()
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
      void ctx.publish('terminal.output', { taskId: ctx.taskId, roundId: ctx.roundId, callId, stream, chunk })
    },
  })
  ctx.reads?.clear()
  if (result.exitCode !== 0) {
    throw new ToolError('tool_failed', `python exited ${result.exitCode}: ${result.stderr.slice(-4_000) || result.stdout.slice(-4_000)}`)
  }
  return { stdout: result.stdout.slice(-64 * 1024), stderr: result.stderr.slice(-8 * 1024) }
}

async function webSearch(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const query = requireString(args, 'query')
  const count = Math.min(Math.max(Math.floor(optionalNumber(args, 'count') ?? 6), 1), 10)
  try {
    return await searchWeb({
      config: ctx.config,
      userId: ctx.userId,
      db: ctx.db,
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ctx.signal]),
    }, query, count)
  } catch (error) {
    throw new ToolError('upstream_unavailable', `搜索服务不可用：${(error as Error).message}`)
  }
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

export const DAILY_DEEPSEEK_FETCHES = 100

export function deepseekFetchAllowed(configured: boolean, used: number): boolean {
  return configured && used < DAILY_DEEPSEEK_FETCHES
}

function todayStart(): number {
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  return start.getTime()
}

function recordFetch(ctx: ToolContext): void {
  ctx.db?.addUsage({
    id: crypto.randomUUID(),
    userId: ctx.userId,
    scope: 'self',
    purpose: 'deepseek_fetch',
    source: 'platform',
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
  })
}

async function ownFetch(ctx: ToolContext, initial: URL): Promise<{ url: string; title?: string; text: string; contentType?: string }> {
  let current = initial
  for (let hop = 0; ; hop += 1) {
    let target: FetchTarget
    try {
      target = await resolveFetchTarget(current, ctx.config.fetchAllowedNets)
    } catch (error) {
      throw new ToolError(fetchErrorCategory(error), (error as Error).message)
    }
    const agent = pinnedAgent(target)
    try {
      const response = await fetch(current, {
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
      const text = new TextDecoder().decode(raw)
      if (type.includes('html')) return { url: current.href, ...(await extractReadable(text)) }
      return { url: current.href, contentType: type, text: text.slice(0, 100_000) }
    } finally {
      await agent.close().catch(() => undefined)
    }
  }
}

async function deepseekPage(ctx: ToolContext, url: string): Promise<{ url: string; title: string; text: string }> {
  try {
    const page = await deepseekFetchPage(ctx.config, url, ctx.signal, ctx.config.fetchTimeoutMs)
    return { url, title: page.title, text: page.text.slice(0, 200_000) }
  } catch (error) {
    // 404 is "it cannot read this page", not "the page is gone".
    if (error instanceof DeepSeekCallError && error.status === 404) {
      throw new ToolError('upstream_unavailable', `DeepSeek 读不了这页（404）：${url}`)
    }
    throw new ToolError('upstream_unavailable', `DeepSeek 取页失败（${deepseekReason(error)}）`)
  } finally {
    recordFetch(ctx)
  }
}

export async function webFetch(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const url = new URL(httpUrl(requireString(args, 'url')))
  const configured = (ctx.config.deepseekApiKey ?? '').trim() !== ''
  const used = ctx.db?.usageCount(ctx.userId, 'deepseek_fetch', todayStart()) ?? 0
  const deepseekAvailable = deepseekFetchAllowed(configured, used)
  if (deepseekFirst(url)) {
    if (deepseekAvailable) return deepseekPage(ctx, url.href)
    return ownFetch(ctx, url)
  }
  if (ownFirst(url)) return ownFetch(ctx, url)
  try {
    const page = await ownFetch(ctx, url)
    if (page.text.trim().length >= 200 || !deepseekAvailable) return page
  } catch (error) {
    if (!deepseekAvailable) throw error
  }
  return deepseekPage(ctx, url.href)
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
  let jpeg: Buffer
  try {
    jpeg = await sharp(Buffer.from(result.png, 'base64')).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 68 }).toBuffer()
  } catch (error) {
    throw new ToolError('tool_failed', `截图存不下来：${error instanceof Error ? error.message : String(error)}`)
  }
  const relative = `public/screens/${name}.jpg`
  await ctx.paths.writeBuffer(ctx.userId, ctx.taskId, relative, jpeg)
  await ctx.publish('file.changed', { taskId: ctx.taskId, path: `screens/${name}.jpg`, action: 'created' })
  const vision = (await ctx.seeImage?.()) ?? false
  if (vision !== true) {
    const text = vision === 'unavailable'
      ? '截图存好了，但视觉探测暂时失败；先用 browser_text / browser_query 自检，或稍后再截。'
      : '图已经存成文件，但当前模型看不了图；用 browser_text / browser_query 自检，或让用户看截图。'
    return { path: relative, url: result.url, category: vision === 'unavailable' ? 'upstream_unavailable' : 'vision_unavailable', text }
  }
  return { path: relative, url: result.url, text: '视口截图在下面的消息里，直接看。', image: { label: relative, mime: 'image/jpeg', data: new Uint8Array(jpeg) } }
}

async function previewNew(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  return publishPreview(ctx, args, false)
}

async function previewUpdate(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const pageId = requireString(args, 'page_id')
  const page = ctx.db?.page(pageId)
  const current = page ? ctx.db?.pageVersion(pageId, page.current_version) : undefined
  const sameDraft = ctx.roundId !== undefined && current?.round_id === ctx.roundId && current.status === 'draft'
  if (args.confirmed !== true && !sameDraft) {
    throw new ToolError('invalid_input', '改别的轮做的网页前先确认：问主人“新做一个，还是改现在这个？”，主人明确说改这个后带 confirmed=true 再发。')
  }
  return publishPreview(ctx, { ...args, page_id: pageId }, true)
}

async function publishPreview(ctx: ToolContext, args: Record<string, unknown>, update: boolean): Promise<unknown> {
  const pageId = update ? requireString(args, 'page_id') : undefined
  const file = 'index.html'
  const target = await ctx.paths.resolveReal(ctx.userId, ctx.taskId, `public/${file}`).catch((error: unknown) => {
    if (error instanceof PathEscapeError) throw new ToolError('tool_failed', `public/${file} 指向文件夹外面（符号链接），先复制进文件夹再发布。`)
    throw error
  })
  const info = await stat(target).catch(() => undefined)
  if (!info?.isFile()) throw new ToolError('tool_failed', 'public/index.html does not exist; write it first (the entry is always public/index.html)')
  let published
  try {
    published = update
      ? await ctx.preview.publish(ctx.userId, ctx.taskId, pageId, ctx.roundId)
      : await ctx.preview.publishNew(ctx.userId, ctx.taskId, ctx.roundId)
  } catch (error) {
    if ((error as { code?: string }).code === 'publish_limit') throw new ToolError('limited', (error as Error).message)
    if ((error as { code?: string }).code === 'not_found') throw new ToolError('invalid_input', `没有这个网页成品：${pageId}`)
    throw error
  }
  const network = ctx.db ? grantedNetworkOrigins(ctx.db.raw, published.page.id, ctx.userId) : []
  const { url, expiresAt } = ctx.preview.pageUrl(published.page.id, file, ctx.userId, ctx.config.previewAgentOrigin, network)
  ctx.publishedFiles?.add(file)
  if (!published.deduped) {
    for (const deliverable of ctx.deliverablesByFile?.get(`public/${file}`) ?? []) {
      if (!ctx.db || !ctx.roundId) continue
      const bubbles = ctx.db.raw.prepare('SELECT id FROM bubbles WHERE round_id = ? AND deliverable_id = ?').all(ctx.roundId, deliverable) as { id: string }[]
      for (const bubble of bubbles) {
        ctx.db.raw.prepare('DELETE FROM bubbles WHERE id = ?').run(bubble.id)
        await ctx.publish('message.bubble.removed', { taskId: ctx.taskId, roundId: ctx.roundId, messageId: bubble.id })
      }
    }
    ctx.onPublished?.()
    await ctx.publish('preview.ready', { taskId: ctx.taskId, pageId: published.page.id, pageVersion: published.version, title: published.page.title, url, path: `/${file}`, expiresAt })
  }
  return { url, path: `/${file}`, pageId: published.page.id, version: published.version, expiresAt: new Date(expiresAt).toISOString() }
}

async function deliver(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  const path = requireString(args, 'path')
  const sourceName = path.split('/').pop() ?? path
  const sourceExt = sourceName.includes('.') ? `.${sourceName.split('.').pop()}` : ''
  const requested = typeof args.name === 'string' && args.name.trim() !== '' ? args.name.trim() : sourceName
  const name = /\.[a-z0-9]{1,8}$/i.test(requested) || sourceExt === '' ? requested : `${requested}${sourceExt}`
  const result = await ctx.paths.deliver(ctx.userId, ctx.taskId, path, name).catch((error: unknown) => {
    if (error instanceof PathEscapeError) throw new ToolError('invalid_input', `${path} 指向文件夹外面（符号链接），交付不了；让用户重新上传一份，或先把文件复制进文件夹。`)
    throw error
  })
  const clean = path.replace(/^\.?\//, '')
  const merges = (ctx.publishedFiles?.size ?? 0) > 0 && (ctx.publishedFiles!.has(clean.replace(/^public\//, '')) || clean.startsWith('public/'))
  const deliverableId = crypto.randomUUID()
  const mime = mimeOf(path.includes('.') ? path : name)
  await ctx.recordDeliverable({ deliverableId, taskId: ctx.taskId, path: result.path, name, size: result.size, mime, bubble: !merges })
  ctx.deliverablesByFile?.set(clean, [...(ctx.deliverablesByFile.get(clean) ?? []), deliverableId])
  if (!merges) {
    await ctx.publish('deliverable.created', {
      taskId: ctx.taskId,
      deliverableId,
      name,
      path,
      size: result.size,
      mime,
    })
  }
  return { deliverableId, name, size: result.size, mime, ...(merges ? { inPage: true } : {}) }
}


async function siteCatalog(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  if (!ctx.siteActions) throw new ToolError('tool_failed', '这里不能查站内动作')
  const paths = ctx.siteActions().paths as Record<string, Record<string, { summary?: string; 'x-cost-credits'?: number; 'x-role'?: string; parameters?: unknown; requestBody?: unknown }>>
  const wanted = typeof args.path === 'string' ? args.path : null
  const rows = Object.entries(paths).filter(([path]) => wanted === null || path === wanted).flatMap(([path, item]) => Object.entries(item).map(([method, operation]) => ({
    path, method: method.toUpperCase(), summary: operation.summary ?? '', costCredits: operation['x-cost-credits'] ?? 0,
    ...(operation['x-role'] ? { role: operation['x-role'] } : {}),
    costNote: operation.summary ?? '',
    parameters: operation.parameters, requestBody: operation.requestBody,
  }))).sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
  if (wanted && rows.length === 0) throw new ToolError('invalid_input', `清单里没有 ${wanted}`)
  return { actions: rows }
}

async function sitePropose(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown> {
  if (!ctx.siteActions) throw new ToolError('tool_failed', '这里不能发站内动作')
  if (typeof args.path !== 'string' || args.path === '') return siteCatalog(ctx, args)
  const path = args.path
  const query = args.query && typeof args.query === 'object' ? args.query as Record<string, unknown> : {}
  const body = args.body ?? query.body
  const item = ctx.siteActions().paths[path] as Record<string, Record<string, unknown>> | undefined
  if (!item) throw new ToolError('invalid_input', `清单里没有 ${path}`)
  const tagged = Object.entries(item).filter(([, operation]) => (operation.tags as string[] | undefined)?.includes(ACTION_TAG))
  if (args.query === undefined && !tagged.some(([name]) => name === 'get')) return siteCatalog(ctx, args)
  const requested = typeof query.method === 'string' ? query.method.toUpperCase() : null
  const method = requested ?? (body === undefined && tagged.some(([name]) => name === 'get') ? 'GET' : 'POST')
  const operation = item[method.toLowerCase()]
  if (!operation || !tagged.some(([name]) => name === method.toLowerCase())) throw new ToolError('invalid_input', `清单里没有 ${method} ${path}`)
  const params = query.params && typeof query.params === 'object' ? query.params as Record<string, unknown> : {}
  const url = path.replace(/\{([^}]+)\}/g, (_whole, key: string) => {
    const value = params[key]
    if (typeof value !== 'string' && typeof value !== 'number') throw new ToolError('invalid_input', `缺少路径参数 ${key}`)
    return encodeURIComponent(String(value))
  })
  if (method === 'GET') {
    if (!ctx.siteCall) throw new ToolError('tool_failed', '这里不能执行站内动作')
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(query.query && typeof query.query === 'object' ? query.query as Record<string, unknown> : {})) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') search.set(key, String(value))
    }
    const suffix = search.size === 0 ? '' : `?${search}`
    const result = await ctx.siteCall({ method: 'GET', url: `${url}${suffix}` })
    if (result.statusCode >= 400) {
      const message = (result.body as { error?: { message?: string } } | null)?.error?.message
      throw new ToolError('tool_failed', message ?? `执行失败（${result.statusCode}）`)
    }
    return { method, path: `${url}${suffix}`, status: result.statusCode, data: result.body }
  }
  if (!ctx.cards || !ctx.db) throw new ToolError('tool_failed', '这里不能发站内动作')
  const base = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {}
  const cost = actionCost(ctx.db, url, body)
  const frozenBody = path.endsWith('/buy') ? { ...base, expectedPrice: cost } : body
  const card = ctx.cards.propose(ctx.userId, {
    taskId: ctx.taskId,
    ...(ctx.roundId ? { roundId: ctx.roundId } : {}),
    title: String(operation.summary ?? path),
    text: String(operation.summary ?? path),
    method: method as 'POST' | 'PATCH' | 'DELETE',
    template: path,
    path: url,
    params: Object.fromEntries(Object.entries(params).map(([key, value]) => [key, String(value)])),
    body: frozenBody,
    costCredits: cost,
  })
  return { cardId: card.id, title: card.title, costCredits: card.action.costCredits, path: url, method }
}

const EXECUTORS: Record<string, (ctx: ToolContext, args: Record<string, unknown>) => Promise<unknown>> = {
  'plan_update': planUpdate,
  'file_list': fileList,
  'file_read': fileRead,
  'file_write': fileWrite,
  'file_edit': fileEdit,
  'image_generate': (ctx, args) => {
    if (!ctx.imageGen) throw new ToolError('tool_failed', '生图还没有接上')
    return ctx.imageGen.submit({ taskId: ctx.taskId, userId: ctx.userId, roundId: ctx.roundId, timezone: ctx.timezone }, args)
  },
  'shell_run': shellRun,
  'python_run': pythonRun,
  'web_search': webSearch,
  'web_fetch': webFetch,
  'browser_open': (ctx, args) => browserAction(ctx, 'open', {
    url: browserUrl(ctx.config, requireString(args, 'url')),
    ...(typeof args.waitFor === 'string' && args.waitFor.trim() !== '' ? { waitFor: args.waitFor.trim() } : {}),
    ...(typeof args.timeoutMs === 'number' ? { timeoutMs: args.timeoutMs } : {}),
  }),
  'browser_text': (ctx, args) =>
    browserAction(ctx, 'text', { selector: typeof args.selector === 'string' ? args.selector : undefined }),
  'browser_query': (ctx, args) =>
    browserAction(ctx, 'query', {
      selector: requireString(args, 'selector'),
      limit: optionalNumber(args, 'limit'),
    }),
  'browser_viewport': (ctx, args) => {
    const width = optionalNumber(args, 'width')
    const height = optionalNumber(args, 'height')
    if (width === undefined || height === undefined) throw new ToolError('invalid_input', 'give width and height')
    return browserAction(ctx, 'viewport', { width, height })
  },
  'browser_click': (ctx, args) => browserAction(ctx, 'click', { selector: requireString(args, 'selector') }),
  'browser_type': (ctx, args) =>
    browserAction(ctx, 'type', {
      selector: requireString(args, 'selector'),
      text: typeof args.text === 'string' ? args.text : '',
      submit: args.submit === true,
    }),
  'browser_screenshot': browserScreenshot,
  'preview_new': previewNew,
  'preview_update': previewUpdate,
  deliver,
  'channel_send': (ctx, args) => {
    if (!ctx.sendChannel) throw new ToolError('tool_failed', '这里还不能发到外面')
    const kind = args.kind === 'image' || args.kind === 'file' ? args.kind : 'text'
    return ctx.sendChannel({
      kind,
      ...(typeof args.text === 'string' ? { text: args.text } : {}),
      ...(typeof args.deliverable_id === 'string' ? { deliverableId: args.deliverable_id } : {}),
      ...(typeof args.path === 'string' ? { path: args.path } : {}),
      ...(typeof args.name === 'string' ? { name: args.name } : {}),
      ...(typeof args.channel === 'string' ? { channel: args.channel } : {}),
    })
  },
  'ask_user': (ctx, args) => {
    const options = Array.isArray(args.options)
      ? args.options
          .filter((option): option is string => typeof option === 'string' && option.trim() !== '')
          .map((option) => option.trim())
          .slice(0, 4)
      : []
    if (options.length === 1) throw new ToolError('invalid_input', 'options needs 2-4 entries or none')
    return ctx.ask(requireString(args, 'question'), options.length >= 2 ? options : undefined)
  },
  'site_propose': sitePropose,
  remember: (ctx, args) => ctx.remember(requireString(args, 'text'), args.scope === 'agent' ? 'agent' : 'about_me', args.temporary === true),
  ask_owner: (ctx, args) => (ctx.askOwner ? ctx.askOwner(requireString(args, 'question'), typeof args.draft === 'string' ? args.draft.trim() : undefined) : Promise.reject(new ToolError('tool_failed', '这里不能问主人'))),
  search_memory: (ctx, args) => {
    if (!ctx.searchMemory) throw new ToolError('tool_failed', '这里不能用记忆')
    return ctx.searchMemory(requireString(args, 'query'))
  },
  'onboarding_ask': (ctx, args) => {
    if (!ctx.onboarding) throw new ToolError('tool_failed', '这里不是新手引导')
    const key = onboardingKey(args.key)
    const quick = Array.isArray(args.quick)
      ? args.quick.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim().slice(0, 6)).slice(0, 3)
      : []
    return ctx.onboarding.ask(key, quick)
  },
  'onboarding_save': (ctx, args) => {
    if (!ctx.onboarding) throw new ToolError('tool_failed', '这里不是新手引导')
    const input: { name?: string; occupation?: string; need?: string; quiet?: string } = {}
    for (const key of ['name', 'occupation', 'need', 'quiet'] as const) {
      if (typeof args[key] === 'string' && args[key].trim() !== '') input[key] = args[key].trim()
    }
    if (Object.keys(input).length === 0) throw new ToolError('invalid_input', '至少给 name、occupation、need、quiet 里的一项')
    return ctx.onboarding.save(input)
  },
  'onboarding_skip': (ctx, args) => {
    if (!ctx.onboarding) throw new ToolError('tool_failed', '这里不是新手引导')
    return ctx.onboarding.skip(args.key === undefined ? undefined : onboardingKey(args.key))
  },
  read_help: async (_ctx, args) => readHelp(requireString(args, 'path')),
  'skill_list': async (ctx, args) => {
    if (!ctx.connectors) throw new ToolError('tool_failed', '连接器服务不可用')
    const task = skillTurn(ctx)
    const offset = clampInt(args.offset, 0, 0, 10_000)
    const entries = ctx.connectors!.catalog.entries(task.user_id)
    const page = entries.slice(offset, offset + 100)
    return { skills: page.map(({ id, line }) => ({ id, line })), offset, total: entries.length, next: offset + page.length < entries.length ? offset + page.length : null }
  },
  'skill_load': async (ctx, args) => {
    const task = skillTurn(ctx)
    if (!ctx.connectors) throw new ToolError('tool_failed', '连接器服务不可用')
    const id = requireString(args, 'id')
    const offset = clampInt(args.offset, 0, 0, 100_000)
    const limit = clampInt(args.limit, 400, 1, 400)
    const service = ctx.connectors!
    const cacheKey = `${id}\0${offset}\0${limit}`
    const cached = ctx.skillPages?.get(cacheKey)
    if (cached) return cached
    if (id === 'zings-help') {
      const row = service.store.raw(task.user_id, `builtin-zings-help:${task.user_id}`)
      if (row && row.enabled === 0) throw new ToolError('tool_failed', '内置帮助被关掉了')
      const lines = HELP_SKILL.split('\n')
      const page = pageLines(lines, offset, limit)
      const result = { id, path: '/help', page: { offset, limit: page.count, total: page.total, next: page.next }, content: page.content }
      ctx.skillPages?.set(cacheKey, result)
      return result
    }
    const entry = service.catalog.byId(task.user_id, id)
    if (!entry) throw new ToolError('tool_failed', `没有技能 ${id}`)
    const row = service.store.raw(task.user_id, entry.connectorId)
    const tool = (JSON.parse(String(row?.tools_json ?? '[]')) as { name: string; dir?: string }[]).find((item) => item.name === entry.toolName)
    if (!tool?.dir) throw new ToolError('tool_failed', `技能目录丢了：${id}`)
    const home = ctx.paths.home(task.user_id)
    const full = await resolveRealWithin(path.join(home, '.skills'), `${tool.dir.replace(/^\/home\/\.skills\//, '')}/SKILL.md`).catch((error: unknown) => {
      if (error instanceof PathEscapeError) throw new ToolError('tool_failed', `技能目录越界：${id}`)
      throw new ToolError('not_installed', `技能正文不见了：${id}`)
    })
    const info = await stat(full).catch(() => undefined)
    if (!info?.isFile()) throw new ToolError('tool_failed', `技能正文不见了：${id}`)
    if (info.size > 1024 * 1024) throw new ToolError('tool_failed', `技能正文太大：${id}`)
    const lines = (await readFile(full, 'utf8').catch(() => null))?.split('\n')
    if (!lines) throw new ToolError('not_installed', `技能正文不见了：${id}`)
    const page = pageLines(lines, offset, limit)
    const allowed = (tool as { allowedTools?: string[] }).allowedTools ?? []
    const resolved = allowed.length > 0 ? ctx.onSkillLoaded?.(allowed) : undefined
    const result = {
      id,
      path: tool.dir,
      page: { offset, limit: page.count, total: page.total, next: page.next },
      content: page.content,
      ...(resolved && resolved.missing.length > 0 ? { missingTools: resolved.missing } : {}),
    }
    ctx.skillPages?.set(cacheKey, result)
    return result
  },
  'catalog_search': async (ctx, args) => {
    if (!ctx.connectors) throw new ToolError('tool_failed', '连接器服务不可用')
    const kind = args.kind === 'skill' || args.kind === 'mcp' || args.kind === 'plugin' ? args.kind : undefined
    return connectorCall(() =>
      ctx.connectors!.discover.search(ctx.userId, {
        query: requireString(args, 'query'),
        ...(typeof args.en === 'string' && args.en.trim() !== '' ? { en: args.en } : {}),
        ...(kind ? { kind } : {}),
      }),
    )
  },
  'catalog_recommend': async (ctx, args) => {
    if (!ctx.connectors) throw new ToolError('tool_failed', '连接器服务不可用')
    const picks: DiscoverPick[] = []
    if (!Array.isArray(args.items)) throw new ToolError('invalid_input', 'items 要是数组')
    for (const raw of args.items) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as Record<string, unknown>
      if (typeof item.source !== 'string' || typeof item.ref !== 'string' || typeof item.why !== 'string') continue
      picks.push({ source: item.source, ref: item.ref, why: item.why })
    }
    if (picks.length === 0) throw new ToolError('invalid_input', 'items 里至少要有一项 {source, ref, why}')
    const card = await connectorCall(() => ctx.connectors!.discover.propose(ctx.userId, ctx.taskId, picks))
    await ctx.ask(requireString(args, 'question'), undefined, card)
    return { proposalId: card.proposalId, items: card.items.length, expiresAt: card.expiresAt }
  },
  'catalog_install': async (ctx, args) => {
    if (!ctx.connectors) throw new ToolError('tool_failed', '连接器服务不可用')
    const result = await connectorCall(() => ctx.connectors!.discover.install(ctx.userId, ctx.taskId, { source: requireString(args, 'source'), ref: requireString(args, 'ref') }))
    if (result.installed && result.error === undefined) for (const id of result.connectorIds ?? [result.id]) ctx.refreshConnectorTools?.(id)
    return result
  },
  'schedule_create': (ctx, args) => ctx.scheduleCreate!({
    title: requireString(args, 'title'),
    prompt: requireString(args, 'prompt'),
    cron: requireString(args, 'cron'),
    ...(args.once === true ? { once: true } : {}),
  }),
  'quota_remaining': async (ctx) => {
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
  'task_dispatch': (ctx, args) => ctx.dispatch!(requireString(args, 'title'), requireString(args, 'prompt')),
  'task_stop': async (ctx, args) => ctx.stopTask!(requireString(args, 'task_id')),
  'task_finish': (ctx, args) => ctx.finish(requireString(args, 'summary')),
  'cobuild_submit': (ctx, args) => {
    if (!ctx.cobuild || !ctx.cobuildClaimId) throw new ToolError('tool_failed', '没有在做的共建卡')
    return ctx.cobuild.submit({ id: ctx.userId }, ctx.taskId, { description: args.description, test: args.test })
  },
  'cobuild_sync': async (ctx) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    await ctx.cobuild.sync(ctx.taskId)
    return { synced: true }
  },
  'cobuild_status': async (ctx) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return ctx.cobuild.status(ctx.taskId)
  },
  'cobuild_diff': async (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    const text = await ctx.cobuild.submissionDiff(requireString(args, 'submissionId'))
    const lines = text.split('\n')
    const offset = Math.max(1, Math.floor(optionalNumber(args, 'offset') ?? 1))
    return { lines: lines.slice(offset - 1, offset - 1 + 4_000).join('\n'), total: lines.length }
  },
  'cobuild_preview': async (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    const info = ctx.cobuild.previewInfo(requireString(args, 'submissionId'))
    const url = ctx.preview.candidateUrl(info.key, 'index.html', info.userId, ctx.config.previewAgentOrigin)
    await ctx.exec.browserAction(ctx.taskId, ctx.userId, 'open', { url })
    return ctx.exec.browserAction(ctx.taskId, ctx.userId, 'metrics', {})
  },
  'cobuild_merge': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.merge(requireString(args, 'submissionId'), ctx.taskId, typeof args.note === 'string' ? args.note : undefined))
  },
  'cobuild_reject': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.reject(requireString(args, 'submissionId'), ctx.taskId, requireString(args, 'reason'), args.flag === true))
  },
  'cobuild_to_vote': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.toVote(requireString(args, 'submissionId'), ctx.taskId))
  },
  'cobuild_open_check': (ctx) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return ctx.cobuild.openCheck(ctx.taskId)
  },
  'cobuild_board': async (ctx) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return { board: ctx.cobuild.board(ctx.cobuild.leadBuildForTask(ctx.taskId).id) }
  },
  'cobuild_card_accept': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.decide(ctx.cobuild.leadBuildForTask(ctx.taskId).id, requireString(args, 'cardId'), 'accept', {})
    return Promise.resolve({ accepted: true })
  },
  'cobuild_card_reject': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.decide(ctx.cobuild.leadBuildForTask(ctx.taskId).id, requireString(args, 'cardId'), 'reject', { reason: requireString(args, 'reason') })
    return Promise.resolve({ rejected: true })
  },
  'cobuild_card_merge': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.decide(ctx.cobuild.leadBuildForTask(ctx.taskId).id, requireString(args, 'cardId'), 'merge', { reason: '并进已有卡', intoCardId: requireString(args, 'intoCardId') })
    return Promise.resolve({ merged: true })
  },
  'cobuild_card_update': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.cardUpdate(ctx.cobuild.leadBuildForTask(ctx.taskId).id, requireString(args, 'md'), ctx.userId)
    return Promise.resolve({ updated: true })
  },
  'cobuild_hall': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    ctx.cobuild.hall(ctx.cobuild.leadBuildForTask(ctx.taskId).id, requireString(args, 'summary'))
    return Promise.resolve({ updated: true })
  },
  'cobuild_vote_open': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.openVote(ctx.cobuild.leadBuildForTask(ctx.taskId).id, { kind: args.kind, options: args.options }))
  },
  'cobuild_vote_close': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    const build = ctx.cobuild.leadBuildForTask(ctx.taskId)
    return ctx.cobuild.closeVote(requireString(args, 'voteId'), args.reason, undefined, build.id)
  },
  'cobuild_next': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return Promise.resolve(ctx.cobuild.nextStep(ctx.cobuild.leadBuildForTask(ctx.taskId).id, ctx.taskId, requireString(args, 'next')))
  },
  'cobuild_report': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    const build = ctx.cobuild.leadBuildForTask(ctx.taskId)
    const kind = args.kind === 'stage' ? 'stage' : 'battle'
    return ctx.cobuild.writeReport(build.id, kind, requireString(args, 'body'))
  },
  'cobuild_rollback': (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    return ctx.cobuild.rollback(requireString(args, 'mergeId'), requireString(args, 'reason'), ctx.cobuild.leadBuildForTask(ctx.taskId).id)
  },
  'cobuild_close': async (ctx, args) => {
    if (!ctx.cobuild) throw new ToolError('tool_failed', '共建服务不可用')
    await ctx.cobuild.close(ctx.cobuild.leadBuildForTask(ctx.taskId).id, requireString(args, 'reason'))
    return { closed: true }
  },
  'env_request_resources': async (ctx, args) => {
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

export function executorNames(): string[] {
  return Object.keys(EXECUTORS)
}

/** Tools allowed while an Agent answers a friend (visitor mode). */
export const VISITOR_TOOLS: Record<string, true> = {
  'web_search': true,
  'web_fetch': true,
  'task_finish': true,
  'ask_owner': true,
  'remember': true,
  'search_memory': true,
}

/** Heavy tools the owner's main chat hands to a dispatched card. */
export const CARD_ONLY_TOOLS: Record<string, true> = {
  'plan_update': true,
  'file_write': true,
  'file_edit': true,
  'shell_run': true,
  'python_run': true,
  'env_request_resources': true,
  'browser_open': true,
  'browser_text': true,
  'browser_click': true,
  'browser_type': true,
  'browser_screenshot': true,
  'browser_query': true,
  'browser_viewport': true,
  'preview_new': true,
  'preview_update': true,
  'deliver': true,
}

export function hasToolExecutor(name: string): boolean {
  return name in EXECUTORS
}

export async function executeTool(name: string, rawArgs: Record<string, unknown>, ctx: ToolContext): Promise<unknown> {
  const tool = findTool(name)
  if (!tool) throw new ToolError('invalid_input', `unknown tool "${name}"`)
  if (ctx.visitor && VISITOR_TOOLS[name] !== true) {
    throw new ToolError('tool_failed', name === 'remember' ? '只有主人自己能让我记东西' : `好友私聊里不能用 ${name}`)
  }
  if (ctx.light && CARD_ONLY_TOOLS[name] === true) {
    throw new ToolError('invalid_input', `${name} 要在后台卡里做：用 task_dispatch 把这件事派出去，做完结果会回到这里`)
  }
  const { __callId, ...args } = rawArgs
  const executor = EXECUTORS[name]
  if (!executor) throw new ToolError('tool_failed', `tool "${name}" has no executor`)
  return executor(ctx, { ...args, __callId: String(__callId ?? crypto.randomUUID()) })

}
