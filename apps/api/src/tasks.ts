import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'

import { agentLabel, findTool, humanizePreviewLinks, luluLabel, TOOLS, type ErrorCategory, type EventKind, type EventPayloads, type RoundErrorCategory, type TaskStatus } from '@cellar/shared'
import type { FilePart, ModelMessage, UserContent } from 'ai'
import type { Takeovers } from './takeover.js'

import { buildTools, classifyError, runTurn, type AgentDeps } from './agent.js'
import { officialContext, participantContext } from './cobuild/context.js'
import { COBUILD_TOOLSETS } from './cobuild/toolsets.js'
import type { AgentActivity } from './agent-activity.js'
import { ContextOverflow, type ContextBudget } from './context.js'
import type { UsageLedger } from './usage.js'
import type { AgentStateTracker } from './agent-state.js'
import { buildConnectorToolbox } from './connectors/agent-tools.js'
import { ownerTurn } from './connectors/expose.js'
import { buildHistoryTools } from './history/tools.js'
import { claimReport, noteProgress, settleProgress } from './history/service.js'
import type { HistoryService } from './history/service.js'
import type { ConnectorService } from './connectors/service.js'
import type { Cobuild } from './cobuild/service.js'
import type { OfficialModels } from './cobuild/official-models.js'
import type { ModelService } from './models/service.js'
import { modelFor, targetOf, type ChatTarget } from './magpie.js'
import { periodLabel, type QuotaCheck, type QuotaService } from './quota.js'
import { ModelError } from './models/types.js'
import { FastReply, type FastState } from './fast-reply.js'
import type { ApiConfig } from './config.js'
import type { Db, DeliverableRow, DmRow, GroupRow, MessageRow, TaskRow, UserRow } from './db.js'
import { DM_TAKEOVER_MS, GROUP_HISTORY_CHARS, GROUP_HISTORY_MESSAGES, GROUP_LULU_CHAIN_MAX, GROUP_MAX_MENTIONS } from './friends/constants.js'
import type { EventLog } from './eventlog.js'
import type { ExecClient } from './exec.js'
import type { Metrics } from './metrics.js'
import type { Analytics } from './analytics/service.js'
import { PathEscapeError, openRegularInside, resolveRealWithin, type Paths } from './paths.js'
import { DueTimer } from './due-timer.js'
import type { PreviewPublisher } from './preview.js'
import { grantedNetworkOrigins } from './pages/schema.js'
import { personalPrompt } from './profile.js'
import { sniffOffice } from './office.js'
import { heicPreview, isHeic, pdfState, scanPdfPages, sniffImage } from './media.js'
import { ToolError, type ToolContext } from './tools.js'
import { openRoot } from '@atelier/storage'
import { nowLine, resolveTimezone } from './clock.js'
import { quotaOf, toSessionUser, type SessionUser } from './auth.js'
import { parseCron } from './cron.js'
import { nextRunFor, tooFrequent } from './scheduler.js'

export class HttpError extends Error {
  readonly statusCode: number
  readonly code: string
  /** Extra JSON fields merged into the error body (e.g. similar items). */
  readonly details?: Record<string, unknown>

  constructor(statusCode: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message)
    this.statusCode = statusCode
    this.code = code
    this.details = details
  }
}

export interface TaskManagerDeps {
  config: ApiConfig
  db: Db
  paths: Paths
  exec: ExecClient
  /** Present while a human operates this task's browser; frames skip the log. */
  takeovers?: Takeovers
  preview: PreviewPublisher
  log: EventLog
  metrics: Metrics
  analytics: Analytics
  agent: AgentDeps
  agentState: AgentStateTracker
  activity: AgentActivity
  usage: UsageLedger
  context: ContextBudget
  quota: QuotaService
  storage?: {
    createTask(userId: string, taskId: string): Promise<string>
    snapshot(userId: string, taskId: string, reason: string): Promise<unknown>
    versions(userId: string, taskId: string): string
    trash(userId: string, taskId: string): string
  }
  /** True while this user has the task page open (an SSE stream is attached). */
  isViewing?: (taskId: string, userId: string) => boolean
  /** Bell/browser notification for a background task transition. */
  notify?: (task: TaskRow, kind: 'done' | 'failed' | 'waiting_user') => void
  /** Tell open streams that the server is going down for a deploy. */
  onDrainStart?: () => void
  /** User-installed connectors; only the owner's own turns may fire them. */
  connectors?: ConnectorService
  cobuild?: Cobuild
  officialModels?: OfficialModels
  /** User BYOK providers; errors never fall back to the platform model. */
  models?: ModelService
  /** Cross-chat search and files; main and side chats only. */
  history?: HistoryService
  /** In-process change hint for open user streams; never carries content. */
  hint?: (taskId: string, kind: EventKind) => void
}

interface Meta {
  id: string
  title: string
  path: string
  size: number
  mime: string
}

/** Upload entries are user-controlled; keep only `uploads/<single name>`. */
export function normalizeUpload(entry: string): string | undefined {
  if (!entry.startsWith('uploads/')) return undefined
  const name = path.basename(entry.trim())
  if (name === '' || name === '.' || name === '..') return undefined
  return `uploads/${name}`
}

function parseAttachments(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const mapped = parsed
      .filter((item): item is string => typeof item === 'string')
      .map((entry) => (entry.startsWith('uploads/') ? normalizeUpload(entry) ?? '' : entry))
      .filter((entry) => entry !== '')
    return mapped
  } catch {
    return []
  }
}


/** Tool descriptions never change at runtime; estimate their size once per tool set. */
const toolCharsCache = new Map<string, number>()

const VISION_MIME: Record<string, true> = {
  png: true,
  jpg: true,
  jpeg: true,
  webp: true,
  gif: true,
}
const VISION_MAX_BYTES = 8 * 1024 * 1024

/**
 * Turns attachments into model parts: photos and the first pages of scans as
 * images, plus one plain sentence about every file the model cannot read.
 */
export async function messageContent(paths: Paths, userId: string, taskId: string, row: MessageRow): Promise<UserContent> {
  const attachments = parseAttachments(row.attachments)
  if (attachments.length === 0) return row.text
  const images: FilePart[] = []
  const notes: string[] = []
  for (const entry of attachments) {
    let full: string
    try {
      full = await paths.resolveReal(userId, taskId, entry)
    } catch (error) {
      notes.push(error instanceof PathEscapeError ? `附件 ${entry} 指向任务目录外面（符号链接），没传给模型。` : `附件 ${entry} 没找到。`)
      continue
    }
    const info = await lstat(full).catch(() => undefined)
    if (!info?.isFile()) {
      notes.push(`附件 ${entry} 没找到。`)
      continue
    }
    if (info.size === 0) {
      notes.push(`附件 ${entry} 是空文件（0 字节）。`)
      continue
    }
    const ext = entry.split('.').pop()?.toLowerCase() ?? ''
    if (VISION_MIME[ext] || isHeic(ext)) {
      const mediaType = await sniffImage(full)
      if (!mediaType) {
        notes.push(info.size > VISION_MAX_BYTES ? `附件 ${entry} 是图片，但超过 8 MB，没传给模型。` : `附件 ${entry} 后缀像图片，但内容不是图片。`)
      } else if (mediaType === 'image/heic') {
        const jpeg = await heicPreview(full, `${paths.root}/.cache/heic`).catch(() => undefined)
        if (jpeg) images.push({ type: 'file', mediaType: 'image/jpeg', data: { type: 'data', data: jpeg } })
        else notes.push(`附件 ${entry} 是 iPhone 的 HEIC 照片，这张太大没转出来；让用户发 JPEG 或截图。`)
      } else if (info.size <= VISION_MAX_BYTES) {
        images.push({ type: 'file', mediaType, data: { type: 'data', data: await readFile(full) } })
      }
      continue
    }
    if (ext === 'pdf') {
      const sniff = await sniffOffice(full).catch(() => 'unknown' as const)
      if (sniff === 'bad') {
        notes.push(`附件 ${entry} 看起来打不开（文件头不对，可能坏了、加密或改过后缀）。能重新导出一份吗？`)
        continue
      }
      const state = await pdfState(full).catch(() => 'unknown' as const)
      if (state === 'encrypted') {
        notes.push(`附件 ${entry} 加了密码，打不开；让用户重新导出一份不带密码的 PDF，或直接拍照。`)
      } else if (state === 'scan') {
        const pages = await scanPdfPages(full, `${paths.root}/.cache/pdf-vision`).catch(() => [])
        for (const page of pages) images.push({ type: 'file', mediaType: 'image/jpeg', data: { type: 'data', data: page } })
        notes.push(
          pages.length
            ? `附件 ${entry} 是扫描件（没有文字层），前 ${pages.length} 页已经作为图片附上；直接看图整理，不要反复 file.read。`
            : `附件 ${entry} 是扫描件（没有文字层），页面图没转出来；请用户发照片或文字版。`,
        )
      }
      continue
    }
    if (ext === 'zip') {
      notes.push(`附件 ${entry} 是压缩包，先解压到 .work/ 再处理里面的文件。`)
      continue
    }
    if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(ext)) {
      const sniff = await sniffOffice(full).catch(() => 'unknown' as const)
      if (sniff === 'bad') notes.push(`附件 ${entry} 看起来打不开（文件头不对，可能坏了、加密或改过后缀）。能重新导出一份吗？`)
    }
  }
  const text = notes.length
    ? `${row.text}\n\n[附件检查] ${notes.join(' ')}能做的先做，需要用户换文件的就直说。`
    : row.text
  return images.length === 0 ? text : [{ type: 'text', text }, ...images]
}

/** A dead or wedged upstream stream: keep the workspace and let the user resume. */
function isStreamTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /stream (?:aborted|timeout)|timed? ?out|timeout|aborted|太久没回话/i.test(message)
}
/** Streaming text reaches the database at most every 200 ms or 1000 chars, not per token. */
const STREAM_FLUSH_MS = 200
const STREAM_FLUSH_CHARS = 1_000
const DONE_TAIL = /^(已|都|全部|已经|改好|修好|完成|交付|做好|搞定)/

/** Tool result for ask.user: the question is already on screen, so the reply would only repeat it. */
const ASK_ACK = '问题已作为卡片显示给用户，本轮到此结束；不要再在正文里重复问题或选项。'

/** Side-chat directory in the main chat's context: 7 days, 10 chats, ~600 chars. */
const SIDE_DIRECTORY_CHARS = 600
const SIDE_DIRECTORY_MAX = 10
const SIDE_DIRECTORY_DAYS = 7
/** What a new side chat learns about the main chat: summary plus recent rounds, ~1500 chars. */
const MAIN_CONTEXT_CHARS = 1_500
const MAIN_CONTEXT_ROUNDS = 3
/** A reply longer than this is cut before it goes to the main chat. */
const TO_MAIN_CHARS = 800

/** Chat kinds answer a person; they start without taking the work quota. */
const CHAT_KINDS: Record<TaskRow['kind'], boolean> = { main: true, side: true, friend: true, group: true, task: false, cobuild: false }

/** How long a burst waits for the keyboard to go quiet before it starts anyway. */
const BURST_WAIT_MS = 4_000
/** A lone message waits this long for a sign that the user is typing on. */
const BURST_HINT_MS = 350
/** A message handed to a live turn, plus the foreground's answer to it. */
export interface Pending {
  messageId: string
  at: number
  fast?: FastState
}

/** Analytics message kind: DMs and groups have their own names. */
function messageKind(task: TaskRow): 'main' | 'side' | 'task' | 'dm' | 'group' | 'cobuild' {
  return task.kind === 'friend' ? 'dm' : task.kind
}

/** A message that is nothing but "stop". */
const STOP_WORD = /^\s*(停|停吧|停一下|停下|算了|不要了)[。.!！…]*\s*$/

/** A successful turn that forgot task.finish: its closing wrap-up becomes the summary card. */
function closingSummary(text: string): string | undefined {
  const paragraphs = text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)
  const last = paragraphs.at(-1)
  if (paragraphs.length < 2 || !last || last.length > 240 || !DONE_TAIL.test(last)) return undefined
  return last
}

/** One turn of one task: streams the model, runs tools, settles the status. */
 
/** Map the runtime error bucket onto the smaller category the UI tells the user. */
function textChars(messages: ModelMessage[]): number {
  return messages.reduce((sum, message) => sum + (typeof message.content === 'string' ? message.content.length : JSON.stringify(message.content).length), 0)
}

function roundCategory(status: string, error: string | null): RoundErrorCategory | undefined {
  if (status === 'cancelled') return 'stopped_by_user'
  if (status !== 'failed') return undefined
  switch (error) {
    case 'permission_denied':
    case 'blocked_address':
      return 'permission_denied'
    case 'sandbox_unavailable':
      return 'connector_missing'
    case 'invalid_input':
      return 'invalid_input'
    case 'quota_exceeded':
      return 'quota_exceeded'
    case 'model_unavailable':
    case 'upstream_error':
    case 'upstream_timeout':
    case 'tool_failed':
    case 'tool_timeout':
    case 'step_limit':
      return 'upstream_error'
    case 'upstream_unavailable':
    case 'model_service_down':
      return 'transport_unavailable'
    case 'context_overflow':
      return 'context_overflow'
    default:
      return 'transport_unavailable'
  }
}

const QUOTA_ZONE = 'Asia/Shanghai'
const WEEKDAY_CN = ['日', '一', '二', '三', '四', '五', '六']

/** Reset time in plain words: HH:mm today, 明天 0:00, or a dated weekday. */
function quotaResumeText(resetsAt: number, now = Date.now()): string {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: QUOTA_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    weekday: 'short',
  })
  const parts = (time: number) => {
    const all = format.formatToParts(new Date(time))
    const get = (type: string): string => all.find((part) => part.type === type)?.value ?? ''
    return { year: Number(get('year')), month: Number(get('month')), day: Number(get('day')), hour: get('hour'), minute: get('minute'), weekday: get('weekday') }
  }
  const at = parts(resetsAt)
  const today = parts(now)
  const clock = `${at.hour}:${at.minute}`
  if (at.year === today.year && at.month === today.month && at.day === today.day) return `${clock} 后`
  const days = (Date.UTC(at.year, at.month - 1, at.day) - Date.UTC(today.year, today.month - 1, today.day)) / 86_400_000
  if (days === 1) return '明天 0:00 后'
  const weekday = WEEKDAY_CN[['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(at.weekday)] ?? ''
  return `${at.month} 月 ${at.day} 日（周${weekday}）${clock} 后`
}

/** One human line for a failed group answer; the panel keeps the detail. */
function groupErrorText(category: string | null | undefined): string {
  switch (category) {
    case 'transport_unavailable':
    case 'upstream_timeout':
      return '网络没连上'
    case 'permission_denied':
      return '权限不够'
    case 'connector_missing':
      return '要用的工具没装好'
    case 'invalid_input':
      return '内容不合法'
    case 'context_overflow':
      return '要带的消息太多'
    case 'quota_exceeded':
      return '额度用完了'
    case 'stopped_by_user':
      return '被停下了'
    default:
      return '上游出了点问题'
  }
}

/** A friend-chat turn: the Agent belongs to the recipient, the sender is the guest. */
export interface DmTurn {
  dmId: string
  /** The friend whose message is being answered. */
  peerId: string
  agentUser: UserRow
}

/** One @mention turn: this Agent answers one group message. */
export interface GroupTurn {
  groupId: string
  /** The message that mentioned the Agent. */
  messageId: string
  agentUser: UserRow
  /** Round created when this turn actually starts, kept apart from the trigger message's round. */
  roundId?: string
}

class TaskRunner {
  readonly task: TaskRow
  readonly user: UserRow
  readonly controller = new AbortController()
  /** Whose Agent answers; the task owner except in friend chats. */
  readonly agentUser: UserRow
  readonly dm: DmTurn | null
  readonly group: GroupTurn | null
  readonly #manager: TaskManager
  readonly timezone: string
  readonly #pending: Pending[] = []
  #lastProgressAt = Date.now()
  #asked = false
  #modelSource: 'platform' | 'own' = 'platform'
  #finished = false
  #summary: string | undefined
  #messageId = ''
  #timer: NodeJS.Timeout
  #stopFrames: (() => void) | undefined
  readonly #answersAsk: boolean
  #roundId = ''
  #roundStartedAt = Date.now()
  #toolCalls = 0
  #afterTool = false
  #lastTool: string | null = null
  #tools = 0
  #toolStartedAt = 0
  #toolCommand: string | null = null
  #streaming = false
  #roundBubbleId: string | null = null
  #roundBubbleText = ''
  #unwritten = ''
  #bubbleDirty = false
  #streamTimer: NodeJS.Timeout | undefined
  #messageIndexed = false
  #bubbleIndexed = false
  #calibrationChars = 0

  constructor(task: TaskRow, user: UserRow, manager: TaskManager, answersAsk = false, dm: DmTurn | null = null, group: GroupTurn | null = null) {
    this.task = task
    this.agentUser = group?.agentUser ?? dm?.agentUser ?? user
    this.dm = dm
    this.group = group
    this.user = user
    this.#manager = manager
    this.timezone = resolveTimezone(this.agentUser.pref_timezone, manager.deps.config.defaultTimezone)
    this.#answersAsk = answersAsk
    this.#timer = setTimeout(() => {
      this.controller.abort(new Error('task exceeded its time limit'))
      void manager.emit(task.id, 'log', { level: 'warn', message: 'task hit the hard time limit' })
    }, manager.deps.config.taskMaxMs)
    this.#timer.unref()
  }

  get visitor(): boolean {
    return this.dm !== null || this.group !== null
  }

  get chatScope(): `friend:${string}` | `group:${string}` | 'self' {
    return this.dm ? `friend:${this.dm.peerId}` : this.group ? `group:${this.group.groupId}` : 'self'
  }

  get signal(): AbortSignal {
    return this.controller.signal
  }

  async takePending(): Promise<ModelMessage[]> {
    const manager = this.#manager
    const out: ModelMessage[] = []
    for (const entry of this.#pending.splice(0)) {
      const id = entry.messageId
      const row = manager.deps.db.message(id)
      if (entry.fast && entry.fast.intent === undefined) manager.fast.cancelUnstarted(this.task.id, id)
      const note = entry.fast?.intent
        ? `（前台正在回，去向 ${entry.fast.intent}，别重复${entry.fast.text === '' ? '' : `；已经说了：${entry.fast.text}`}）`
        : ''
      const from = row?.sender_id ? manager.deps.db.user(row.sender_id) : undefined
      const label = from ? `${from.display_name.trim() || from.username}：` : ''
      const content = row ? await messageContent(manager.deps.paths, this.task.user_id, this.task.id, row) : '（插话）'
      const prefix = `${label}${note}`
      if (typeof content === 'string') out.push({ role: 'user', content: `${content}${prefix === '' ? '' : `\n${prefix}`}` })
      else out.push({ role: 'user', content: [{ type: 'text', text: `${prefix}\n` }, ...content] })
    }
    return out
  }

  interject(messageId: string): Pending {
    const entry: Pending = { messageId, at: Date.now() }
    this.#pending.push(entry)
    return entry
  }

  stop(reason = 'cancelled by user'): void {
    this.controller.abort(new Error(reason))
  }

  lastProgressAt(): number {
    return this.#lastProgressAt
  }

  /** How long until a foreground reply is worth starting. */
  msUntilAway(): number {
    // A running tool or an open text stream will not reach a step boundary
    // soon; a silent step might, so it gets two seconds to turn into one.
    if (this.#tools > 0) return Math.max(0, 400 - (Date.now() - this.#toolStartedAt))
    if (this.#streaming) return 0
    return Math.max(0, 2_000 - (Date.now() - this.#lastProgressAt))
  }

  awayFromStep(): boolean {
    if (this.#tools > 0) return Date.now() - this.#toolStartedAt >= 400
    if (this.#streaming) return true
    return Date.now() - this.#lastProgressAt >= 2_000
  }

  /** Siblings still answering keep the task running; the last one writes the outcome. */
  #settleStatus(status: TaskStatus, options?: Parameters<TaskManager['setStatus']>[2]): void {
    if (this.group && this.#manager.groupSiblings(this.task.id, this) > 0) return
    this.#manager.setStatus(this.task, status, options)
  }

  #settleFailure(error: unknown, category: ErrorCategory): void {
    if (this.group && this.#manager.groupSiblings(this.task.id, this) > 0) return
    this.#manager.fail(this.task, error, category)
  }

  #settleInterrupt(error: unknown): void {
    if (this.group && this.#manager.groupSiblings(this.task.id, this) > 0) return
    this.#manager.interrupt(this.task, error)
  }

  /** The running tool and, when its command says so, how long it should take. */
  toolTiming(): { name: string; elapsedMs: number; remainingMs: number | null } | null {
    if (this.#tools === 0 || this.#lastTool === null) return null
    const elapsedMs = Date.now() - this.#toolStartedAt
    const sleep = /(?:^|\s|;|&&)sleep\s+(\d+)/.exec(this.#toolCommand ?? '')
    const total = sleep ? Number(sleep[1]) * 1_000 : null
    return { name: this.#lastTool, elapsedMs, remainingMs: total === null ? null : Math.max(0, total - elapsedMs) }
  }

  /** Where a stop would catch this turn, in plain words. */
  activity(): string | null {
    const steps = this.#manager.deps.db.steps(this.task.id)
    const at = steps.findIndex((step) => step.status === 'running')
    const parts: string[] = []
    if (at >= 0 && steps[at]) parts.push(`第 ${at + 1} 步「${steps[at]!.title}」`)
    if (this.#lastTool !== null) parts.push(`在用 ${this.#lastTool}`)
    return parts.length > 0 ? parts.join('，') : null
  }

  /**
   * The project is only ours while the acting user is still a member (or ops).
   * The task itself stays readable to its owner after removal, but project
   * files and requirements stop being mounted for them.
   */
  #visibleProjectId(userId: string): string | null {
    const projectId = this.task.project_id
    if (!projectId) return null
    if (this.#manager.deps.db.projectRole(projectId, userId)) return projectId
    return this.user.id === 'ops' ? projectId : null
  }

  async #context(): Promise<ToolContext> {
    const manager = this.#manager
    return {
      taskId: this.task.id,
      userId: this.task.user_id,
      ...(this.task.cobuild_claim_id ? { cobuildClaimId: this.task.cobuild_claim_id } : {}),
      actingUserId: this.user.id,
      visitor: this.visitor,
      config: manager.deps.config,
      db: manager.deps.db,
      quota: manager.deps.quota,
      paths: manager.deps.paths,
      exec: manager.deps.exec,
      preview: manager.deps.preview,
      timezone: this.timezone,
      takeovers: manager.deps.takeovers,
      projectRoot: (() => { const id = this.#visibleProjectId(this.user.id); return id ? manager.deps.paths.project(id) : null })(),
      signal: this.signal,
      publish: (kind, payload) => manager.emit(this.task.id, kind, payload),
      onToolCall: (name, args) => {
        manager.deps.metrics.toolCalls += 1
        this.#toolCalls += 1
        this.#afterTool = true
        this.#lastProgressAt = Date.now()
        if (name !== undefined) {
          this.#tools += 1
          this.#lastTool = name
          this.#toolStartedAt = Date.now()
          this.#toolCommand = typeof args?.command === 'string' ? args.command : typeof args?.code === 'string' ? args.code : null
        }
      },
      onToolError: () => {
        manager.deps.metrics.toolErrors += 1
      },
      onToolSettled: () => {
        this.#tools = Math.max(0, this.#tools - 1)
        this.#lastProgressAt = Date.now()
        if (this.#tools === 0) {
          this.#lastTool = null
          this.#toolCommand = null
        }
      },
      plan: {
        replace: async (titles) => {
          const steps = manager.deps.db.replaceSteps(this.task.id, titles)
          await manager.emit(this.task.id, 'plan.updated', {
            taskId: this.task.id,
            steps: steps.map((step) => ({ id: step.id, title: step.title, status: step.status })),
          })
          return steps.map((step) => ({ id: step.id, title: step.title, status: step.status }))
        },
        update: async (stepId, status, detail) => {
          const row = manager.deps.db.updateStep(this.task.id, stepId, { status, ...(detail === undefined ? {} : { detail }) })
          if (!row) throw new Error(`unknown step ${stepId}`)
          const steps = manager.deps.db.steps(this.task.id)
          await manager.emit(this.task.id, 'plan.updated', {
            taskId: this.task.id,
            steps: steps.map((step) => ({
              id: step.id,
              title: step.title,
              status: step.status,
              ...(step.detail ? { detail: step.detail } : {}),
            })),
          })
          if (status === 'running') await manager.emit(this.task.id, 'step.started', { taskId: this.task.id, stepId, title: row.title })
          if (status === 'done' || status === 'skipped') {
            await manager.emit(this.task.id, 'step.finished', {
              taskId: this.task.id,
              stepId,
              status,
              ...(detail ? { summary: detail } : {}),
            })
          }
          return row
        },
      },
      ask: async (question, options) => {
        const questionId = randomUUID()
        await manager.emit(this.task.id, 'ask.user', {
          taskId: this.task.id,
          questionId,
          question,
          ...(options?.length ? { options } : {}),
        })
        await this.#bubbleOf('ask', { questionId, text: question })
        this.#asked = true
        return ASK_ACK
      },
      scheduleCreate: async ({ title, prompt, cron }) => {
        try {
          parseCron(cron)
        } catch {
          throw new ToolError('invalid_input', `定时表达式不对：${cron}`)
        }
        if (tooFrequent(cron, this.timezone, manager.deps.config.minScheduleIntervalMinutes)) {
          throw new ToolError('invalid_input', `太频繁了，两次至少隔 ${manager.deps.config.minScheduleIntervalMinutes} 分钟`)
        }
        const id = randomUUID()
        const next = nextRunFor(cron, this.timezone, Date.now())
        manager.deps.db.createSchedule({
          id,
          userId: this.task.user_id,
          title: title.slice(0, 60),
          prompt,
          attachments: [],
          cron,
          timezone: this.timezone,
          nextRunAt: next,
          sourceTaskId: this.task.id,
        })
        const saved = manager.deps.db.schedule(id)
        return { schedule: { id, title: saved?.title ?? title, cron, nextRunAt: new Date(next ?? Date.now()).toISOString() } }
      },
      dispatch: (title, prompt) => manager.dispatch(this.task, toSessionUser(this.user), this.#roundId, title, prompt),
      remember: async (text, scope = 'about_me') => {
        const db = manager.deps.db
        const user = db.user(this.agentUser.id)
        if (!user || user.memory_enabled === 0) return { saved: false, reason: '记忆已关闭' }
        const clipped = text.replace(/\s+/g, ' ').trim().slice(0, 300)
        if (clipped === '') return { saved: false, reason: '空事实' }
        const row = db.addMemory({ id: randomUUID(), userId: this.agentUser.id, text: clipped, sourceTaskId: this.task.id, scope })
        db.pruneMemories(this.agentUser.id)
        return { saved: true, memory: { id: row.id, text: row.text, scope: row.scope } }
      },
      finish: async (summary) => {
        this.#finished = true
        this.#summary = summary
        return { summary }
      },
      recordDeliverable: (input) => {
        manager.deps.db.addDeliverable({
          id: input.deliverableId,
          taskId: input.taskId,
          path: input.path,
          name: input.name,
          size: input.size,
          mime: input.mime,
        })
        void this.#bubbleOf('deliverable', { deliverableId: input.deliverableId, text: input.name })
      },
    }
  }

  async #contextPack(model: ChatTarget, toolsChars: number, rows: MessageRow[]): Promise<{ history: ModelMessage[]; systemExtra: string; prompt: UserContent; budget: { shrink: (messages: ModelMessage[], pending: ModelMessage[], signal: AbortSignal) => Promise<ModelMessage[]> }; limits: { window: number; output: number } }> {
    const manager = this.#manager
    const db = manager.deps.db
    const context = manager.deps.context
    const limits = context.limits(model)
    const dataVersion = db.dataVersion(this.task.user_id)
    const historyRows = rows.slice(0, -1)
    const prompt = await this.#userPrompt(rows)
    if (process.env.PERF_DEBUG) console.error(`[perf] prompt ${Math.round(performance.now())}`)
    let systemExtra = this.#systemExtra()
    const workspace = manager.deps.paths.task(this.task.user_id, this.task.id)
    const render = (row: MessageRow): Promise<UserContent> => messageContent(manager.deps.paths, this.task.user_id, this.task.id, row)
    let history = this.group ? this.#groupHistory() : await context.history({ task: this.task, rows: historyRows, model, dataVersion, render })
    if (process.env.PERF_DEBUG) console.error(`[perf] history ${Math.round(performance.now())}`)
    const size = (): number => context.estimateMessages(history, model) + context.estimate(systemExtra, model) + context.estimate(prompt, model) + Math.ceil(toolsChars / 2.5)
    if (!this.group && size() >= context.threshold(limits)) {
      const rolling = context.roller(historyRows)
      const summary = db.activeSummary(this.task.id)
      if (rolling.length > 0) {
        try {
          await manager.emit(this.task.id, 'agent.state', { state: 'working', tool: 'context', roundId: this.#roundId, since: new Date().toISOString() })
          const packed = await context.compress({ task: this.task, rows: rolling, previous: summary?.data_version === dataVersion ? summary.text : '', model, signal: this.signal, usage: { userId: this.agentUser.id, scope: this.chatScope } })
          if (db.dataVersion(this.task.user_id) !== dataVersion) throw new ContextOverflow('整理时数据变了，重试一次')
          db.saveSummary({ id: randomUUID(), taskId: this.task.id, userId: this.task.user_id, text: packed.text, from: packed.from, to: packed.to, dataVersion })
          history = await context.history({ task: this.task, rows: historyRows, model, dataVersion, render })
          systemExtra = this.#systemExtra(context.summarySection(this.task.id, this.task.user_id, dataVersion))
        } catch (error) {
          await manager.emit(this.task.id, 'agent.state', { state: 'idle', tool: 'context', roundId: this.#roundId, since: new Date().toISOString() }).catch(() => undefined)
          throw error
        }
      }
    }
    if (size() > context.hard(limits)) throw new ContextOverflow(`对话太长，装不下（约 ${size()} token，上限 ${context.hard(limits)}）`)
    return {
      history,
      systemExtra,
      prompt,
      limits,
      budget: {
        shrink: (messages, pending, signal) => context.shrinkSteps(messages, workspace, model, pending, signal, limits),
      },
    }
  }

  #usage(usage: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }, reported: boolean, outputChars: number): { billed: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }; estimated: boolean } {
    if (reported) return { billed: usage, estimated: false }
    // A relay that never sent usage: estimate from the exact request and the text written.
    return {
      billed: {
        inputTokens: Math.ceil(this.#calibrationChars / 2.5),
        outputTokens: Math.ceil(outputChars / 2.5),
        cachedInputTokens: 0,
      },
      estimated: true,
    }
  }

  #calibrate(usage: { inputTokens: number }, model: ChatTarget): void {
    if (this.#calibrationChars > 0 && usage.inputTokens > 0) this.#manager.deps.context.calibrate(model, this.#calibrationChars, usage.inputTokens)
  }

  #writeStream(): void {
    const db = this.#manager.deps.db
    if (this.#unwritten !== '') {
      db.appendMessageText(this.#messageId, this.#unwritten)
      this.#unwritten = ''
    }
    if (this.#bubbleDirty && this.#roundBubbleId) {
      db.updateBubble(this.#roundBubbleId, this.#roundBubbleText)
      this.#bubbleDirty = false
      // Token first, bubble second: the bubble event clears the live pending
      // text in the client, so replay order must not leave a tail.
      void this.#manager.emit(this.task.id, 'message.bubble', { taskId: this.task.id, roundId: this.#roundId, messageId: this.#roundBubbleId, type: 'text', text: this.#roundBubbleText })
    }
  }

  /** Flushes the tail of the current message and indexes it once. */
  #closeAssistant(): void {
    if (this.#streamTimer !== undefined) {
      clearTimeout(this.#streamTimer)
      this.#streamTimer = undefined
    }
    if (this.#messageId === '') return
    this.#writeStream()
    if (!this.#messageIndexed) {
      this.#manager.deps.db.indexMessage(this.#messageId)
      this.#messageIndexed = true
    }
  }

  #syncBubble(): void {
    if (!this.#roundBubbleId) return
    const full = this.#manager.deps.db.messages(this.task.id)
      .filter((row) => row.role === 'assistant' && row.round_id === this.#roundId)
      .map((row) => row.text.trim())
      .filter((text) => text !== '')
      .join('\n\n')
    if (full !== '') this.#manager.deps.db.updateBubble(this.#roundBubbleId, full)
  }

  #depsRoundBubbles(): { type: string }[] {
    return this.#roundId === '' ? [] : this.#manager.deps.db.bubbles(this.#roundId)
  }

  async #beginAssistant(): Promise<string> {
    const db = this.#manager.deps.db
    const id = randomUUID()
    this.#messageId = id
    this.#unwritten = ''
    this.#messageIndexed = false
    db.addMessage({ id, taskId: this.task.id, role: 'assistant', text: '', roundId: this.#roundId, seq: db.nextMessageSeq(this.task.id), ...(this.dm ? { senderId: this.dm.agentUser.id } : {}), ...(this.group ? { senderId: this.group.agentUser.id } : {}) })
    await this.#manager.emit(this.task.id, 'message.assistant', { taskId: this.task.id, messageId: id, state: 'start' })
    return id
  }

  async #bubbleOf(type: 'text' | 'deliverable' | 'page' | 'file' | 'ask', input: { text?: string; deliverableId?: string; pageId?: string; filePath?: string; questionId?: string }): Promise<string> {
    if (this.#roundId === '') return ''
    const id = randomUUID()
    this.#manager.deps.db.addBubble({ id, roundId: this.#roundId, taskId: this.task.id, type, ...input })
    await this.#manager.emit(this.task.id, 'message.bubble', {
      taskId: this.task.id,
      roundId: this.#roundId,
      messageId: id,
      type,
      ...input,
    })
    return id
  }

  async #settleRound(status: 'done' | 'failed' | 'cancelled', error?: string, category?: RoundErrorCategory): Promise<void> {
    if (this.#roundId === '') return
    const ok = status === 'done'
    const summary = { tools: this.#toolCalls, durationMs: Date.now() - this.#roundStartedAt, ok, ...(error ? { error } : {}), ...(category ? { category } : {}) }
    this.#manager.deps.db.finishRound(this.#roundId, status, summary)
    await this.#manager.emit(this.task.id, 'round.finished', { taskId: this.task.id, roundId: this.#roundId, status, ...summary })
    this.#roundId = ''
  }

  async start(): Promise<void> {
    const manager = this.#manager
    const db = manager.deps.db
    const mark = (label: string): void => { if (process.env.PERF_DEBUG) console.error(`[perf] ${label} ${Math.round(performance.now())}`) }
    mark('start')
    try {
      // One read of the conversation feeds the whole start: last user line,
      // prompt and context packing reused it instead of loading it five times.
      const rows = db.messages(this.task.id)
      mark('rows')
      const lastUser = rows.filter((row) => row.role === 'user').at(-1)
      this.#roundId = this.group?.roundId ?? lastUser?.round_id ?? ''
      this.#roundBubbleId = null
      this.#roundBubbleText = ''
      this.#bubbleIndexed = false
      this.#roundStartedAt = Date.now()
      if (manager.deps.storage) await manager.deps.storage.createTask(this.task.user_id, this.task.id)
      else await manager.deps.paths.ensure(this.task.user_id, this.task.id)
      const stopFrames = manager.deps.exec.startFrames(this.task.id, (data, url) => {
        // Takeover frames stay live-only: passwords and QR codes never reach the log.
        if (manager.deps.takeovers?.active(this.task.id)) return
        void manager.emit(this.task.id, 'browser.frame', { taskId: this.task.id, mime: 'image/jpeg', data, url })
      })
      this.#stopFrames = stopFrames
      const context = await this.#context()
      const hooks = {
        assistantStart: async (): Promise<string> => {
          this.#afterTool = false
          this.#streaming = false
          const round = this.#roundId === '' ? undefined : manager.deps.db.round(this.#roundId)
          const startedAt = round?.started_at ?? this.#roundStartedAt
          const first = this.#messageId === ''
          const id = await this.#beginAssistant()
          if (first) manager.deps.analytics.track({ id: this.task.user_id }, 'chat.first_token', { kind: messageKind(this.task), ms: Date.now() - startedAt })
          return id
        },
        assistantToken: async (text: string): Promise<void> => {
          this.#streaming = true
          this.#lastProgressAt = Date.now()
          if (this.#afterTool) {
            this.#afterTool = false
            this.#roundBubbleText = this.#roundBubbleText === '' ? '' : `${this.#roundBubbleText}\n\n`
            this.#closeAssistant()
            await this.#beginAssistant()
          }
          this.#roundBubbleText += text
          this.#unwritten += text
          await manager.emit(this.task.id, 'task.token', { taskId: this.task.id, messageId: this.#messageId, text })
          if (this.#roundBubbleId === null && this.#roundBubbleText.trim() !== '') {
            this.#roundBubbleId = await this.#bubbleOf('text', { text: this.#roundBubbleText })
          } else if (this.#roundBubbleId) {
            this.#bubbleDirty = true
          }
          if (this.#streamTimer === undefined) {
            this.#streamTimer = setTimeout(() => {
              this.#streamTimer = undefined
              this.#writeStream()
            }, STREAM_FLUSH_MS)
            this.#streamTimer.unref()
          }
          if (this.#unwritten.length >= STREAM_FLUSH_CHARS) this.#writeStream()
        },
        assistantEnd: async (messageId: string): Promise<void> => {
          this.#closeAssistant()
          await manager.emit(this.task.id, 'message.assistant', { taskId: this.task.id, messageId, state: 'end' })
          this.#syncBubble()
          if (this.#roundBubbleId !== null && !this.#bubbleIndexed) {
            this.#manager.deps.db.indexBubble(this.#roundBubbleId)
            this.#bubbleIndexed = true
          }
          await manager.emit(this.task.id, 'message.bubble', { taskId: this.task.id, roundId: this.#roundId, messageId: this.#roundBubbleId ?? messageId, type: 'text', text: this.#roundBubbleText })
        },
        reasoningToken: async (text: string): Promise<void> => {
          this.#streaming = true
          this.#lastProgressAt = Date.now()
          await manager.emit(this.task.id, 'task.reasoning', { taskId: this.task.id, messageId: this.#messageId, text })
        },
        reasoningEnd: async (durationMs: number): Promise<void> => {
          await manager.emit(this.task.id, 'task.reasoning_end', { taskId: this.task.id, messageId: this.#messageId, durationMs })
        },
        takePending: () => this.takePending(),
        isWaiting: () => this.#asked,
        setWaiting: () => {
          this.#asked = true
        },
        setFinished: (summary: string) => {
          this.#finished = true
          this.#summary = summary
        },
        isFinished: () => this.#finished,
        signal: this.signal,
      }

      const tools = buildTools(context, (kind, payload) => manager.emit(this.task.id, kind, payload), this.signal)
      mark('tools')
      if (!this.task.cobuild_role && !this.task.cobuild_claim_id) {
        for (const name of Object.keys(tools)) if (name.startsWith('cobuild.')) delete tools[name]
      }
      const allowed = this.task.toolset ? COBUILD_TOOLSETS[this.task.toolset] : undefined
      if (allowed) for (const name of Object.keys(tools)) if (!allowed[name]) delete tools[name]
      // A proactive check must not touch files or mail while nobody watches.
      if (this.task.agent_check === 1) {
        for (const definition of TOOLS) if (definition.mutating) delete tools[definition.name]
      }
      if (!this.visitor && !this.task.toolset && manager.deps.history && this.user.is_anonymous !== 1 && ownerTurn(this.user.id, this.task.user_id)) {
        Object.assign(tools, buildHistoryTools(manager.deps.history, {
          userId: this.task.user_id,
          taskId: this.task.id,
          kind: this.task.kind,
          emit: (kind, payload) => manager.emit(this.task.id, kind, payload as never),
          onCall: context.onToolCall,
          onError: context.onToolError,
        }))
      }
      // A dispatched card works alone; only main and side chats split further.
      if (this.task.depth > 0 || this.task.toolset) delete tools['task.dispatch']
      let connectorToolbox: ReturnType<typeof buildConnectorToolbox> | undefined
      if (!this.visitor && !this.task.toolset && manager.deps.connectors && ownerTurn(this.user.id, this.task.user_id)) {
        manager.deps.connectors.ensureBuiltin(this.task.user_id)
        connectorToolbox = buildConnectorToolbox(manager.deps.connectors, manager.deps.connectors.store, {
          taskId: this.task.id,
          userId: this.task.user_id,
          emit: (kind, payload) => manager.emit(this.task.id, kind, payload as never),
          signal: this.signal,
          readOnly: this.task.agent_check === 1,
          onCall: context.onToolCall,
          onError: context.onToolError,
        })
        Object.assign(tools, connectorToolbox.tools)
      }
      mark('connectors')
      const systemExtra = this.#systemExtra()
      let target: ChatTarget
      try {
        if (this.task.model_snapshot) {
          if (!manager.deps.officialModels) throw new ModelError('upstream_error', '官方模型服务没接上')
          target = targetOf({ config: manager.deps.config }, manager.deps.officialModels.resolve(JSON.parse(this.task.model_snapshot) as never).model)
        } else {
          target = modelFor({ config: manager.deps.config, ...(manager.deps.models ? { models: manager.deps.models } : {}) }, this.agentUser.id, 'agent')
        }
      } catch (error) {
        const category = error instanceof ModelError ? error.category : 'model_unavailable'
        manager.setStatus(this.task, 'failed', { message: (error as Error).message, category })
        return
      }
      this.#modelSource = target.source
      db.setTaskModelSource(this.task.id, this.#modelSource)
      mark('resolve-model')
      const roughPrompt = await this.#userPrompt(rows)
      mark('rough-prompt')
      const roughChars = rows.reduce((sum, row) => sum + row.text.length, 0) + roughPrompt.length
      const roughEstimate = Math.ceil((Math.ceil(roughChars / 2.5) + manager.deps.config.modelMaxOutputTokens) * 1.1)
      if (await this.#quotaGate(roughEstimate)) return
      const currentUser = lastUser
      for (const file of parseAttachments(currentUser?.attachments ?? '[]')) {
        if (currentUser && db.imageDescription(currentUser.id, file) === undefined) {
          void manager.deps.paths.resolveReal(this.task.user_id, this.task.id, file)
            .then(async (full) => {
              const mime = await sniffImage(full)
              if (!mime) return
              await manager.deps.context.describeImage({ messageId: currentUser.id, path: file, bytes: await readFile(full), mime, model: target, taskId: this.task.id, userId: this.agentUser.id, ...(this.visitor ? { scope: this.chatScope } : {}) })
            })
            .catch(() => undefined)
        }
      }
      const toolNames = Object.keys(tools).join('\n')
      let toolsChars = toolCharsCache.get(toolNames)
      if (toolsChars === undefined) {
        toolsChars = Object.keys(tools).reduce((sum, name) => {
          const definition = findTool(name)
          return sum + name.length + (definition?.description.length ?? 0) + JSON.stringify(definition?.parameters ?? []).length
        }, 0) + (manager.deps.connectors ? 4_000 : 0) + (manager.deps.history ? 500 : 0)
        if (toolCharsCache.size > 64) toolCharsCache.clear()
        toolCharsCache.set(toolNames, toolsChars)
      }
      const packed = await this.#contextPack(target, toolsChars, rows)
      mark('packed')
      const promptText = typeof packed.prompt === 'string' ? packed.prompt : JSON.stringify(packed.prompt)
      const estimate = Math.ceil((manager.deps.context.estimateMessages(packed.history, target) + Math.ceil((promptText.length + packed.systemExtra.length) / 2.5) + packed.limits.output) * 1.1)
      if (await this.#quotaGate(estimate)) return
      mark('before-assistant')
      const messageId = await hooks.assistantStart()
      mark('assistant')
      this.#calibrationChars = textChars(packed.history) + promptText.length + packed.systemExtra.length
      const result = await runTurn({
        deps: manager.deps.agent,
        taskId: this.task.id,
        history: packed.history,
        prompt: packed.prompt,
        tools,
        ...(connectorToolbox ? { toolsForStep: connectorToolbox.toolsForStep } : {}),
        hooks,
        budget: packed.budget,
        systemExtra: packed.systemExtra,
        model: target,
      })
      const measured = this.#usage(result.usage, result.usageReported !== false, this.#roundBubbleText.length)
      const billed = measured.billed
      if (!measured.estimated) this.#calibrate(billed, target)
      manager.deps.usage.record({
        userId: this.agentUser.id,
        scope: this.chatScope,
        purpose: this.task.kind === 'task' ? 'task' : 'chat',
        source: target.source,
        inputTokens: billed.inputTokens,
        cachedInputTokens: billed.cachedInputTokens ?? 0,
        outputTokens: billed.outputTokens,
        estimated: measured.estimated,
        taskId: this.task.id,
      })
      const spokenNow = this.#roundBubbleText
      if (spokenNow.trim() === '' && !this.#asked && !result.hitLimit && this.#summary === undefined) {
        const lastUser = db.messages(this.task.id).filter((row) => row.role === 'user').at(-1)
        const files = parseAttachments(lastUser?.attachments ?? '[]')
        if (files.length > 0) this.#summary = '这个文件打不开，可能是坏了或者加了密码，能重新导出一份吗？直接发 PDF 或照片也行。'
      }
      await hooks.assistantEnd(messageId)
      const spoken = db.message(messageId)?.text ?? ''
      const clean = humanizePreviewLinks(spoken)
      if (clean !== spoken) db.setMessageText(messageId, clean)

      if (!this.#finished && !this.#asked && !result.hitLimit) {
        const inferred = closingSummary(db.message(messageId)?.text ?? '')
        if (inferred) {
          this.#finished = true
          this.#summary = inferred
          await manager.emit(this.task.id, 'tool.call', {
            taskId: this.task.id,
            callId: `finish-${randomUUID()}`,
            name: 'task.finish',
            args: { summary: inferred },
          })
        }
      }

      const summary = this.#summary ? humanizePreviewLinks(this.#summary) : undefined
      // The summary is the result only when the model wrote no body; otherwise
      // appending it duplicates the answer.
      if (summary && this.#roundBubbleText.trim() === '') {
        await hooks.assistantToken(summary)
      }

      if (this.group && !this.signal.aborted) await manager.groupWake(this.group, this.task, this.#roundId).catch(() => undefined)
      // A human operating the browser must not have the sandbox destroyed
      // under them just because the turn settled; the handover message wakes
      // the runner again.
      if (manager.deps.takeovers?.active(this.task.id) && !this.signal.aborted) {
        await manager.deps.takeovers.waitClear(this.task.id, this.signal, 5 * 60_000)
        if (this.#pending.length > 0) return
      }
      const bubbleRows = this.#roundId === '' ? [] : this.#depsRoundBubbles()
      const hasResult = this.#roundBubbleText.trim() !== '' || db.deliverables(this.task.id).length > 0 || bubbleRows.some((bubble) => ['page', 'deliverable', 'ask'].includes(bubble.type))
      if (this.#finished) {
        if (!this.visitor) await this.#autoDeliver()
        this.#settleStatus('done', { usage: billed, modelSource: this.#modelSource })
      } else if (this.signal.aborted) {
        this.#settleStatus('cancelled', { message: 'stopped by user' })
      } else if (this.#asked) {
        this.#settleStatus('waiting_user')
      } else if (result.hitLimit) {
        if (!this.visitor) await this.#autoDeliver()
        if (this.group) {
          const name = this.agentUser.display_name.trim() || this.agentUser.username
          await manager.groupNotice(this.task.id, this.group.groupId, `${agentLabel(name)} 没答上来：步数用完了。`)
        }
        this.#settleFailure(
          new Error(`步数用完（上限 ${manager.deps.config.modelMaxSteps} 步），已保留当前成果`),
          'step_limit',
        )
      } else if (!hasResult) {
        this.#finished = false
        if (this.group) {
          const name = this.agentUser.display_name.trim() || this.agentUser.username
          await manager.groupNotice(this.task.id, this.group.groupId, `${agentLabel(name)} 没答上来：上游出了点问题。`)
        }
        this.#settleFailure(new Error('这一轮没拿到结果'), 'upstream_error')
      } else {
        if (!this.visitor) await this.#autoDeliver()
        this.#settleStatus('done', { usage: billed, modelSource: this.#modelSource })
      }
    } catch (error) {
      if (this.signal.aborted) {
        const reason = this.signal.reason instanceof Error ? this.signal.reason.message : 'cancelled'
        if (reason === 'shutdown') {
          this.#settleStatus('interrupted', {
            message: this.task.auto_resumed === 1
              ? '服务器更新，任务被中断；点“继续”接着做'
              : '服务器更新，任务已暂停；重启后会自动接着做',
            category: 'upstream_timeout',
            interruptedBy: 'shutdown',
          })
        } else if (reason === 'task exceeded its time limit') {
          this.#settleStatus('interrupted', {
            message: '模型太久没回话，先停了下来；点“接着做”会从这儿继续，不用重打。',
            category: 'upstream_timeout',
          })
          manager.notifyInterrupted(this.task)
        } else {
          this.#settleStatus('cancelled', { message: reason })
        }
      } else if (isStreamTimeout(error)) {
        this.#settleInterrupt(error)
      } else if (error instanceof ContextOverflow) {
        this.#settleFailure(error, 'context_overflow')
      } else {
        this.#settleFailure(error, this.#modelSource === 'own' ? classifyError(error) : 'model_unavailable')
      }
      if (this.group) {
        const name = this.agentUser.display_name.trim() || this.agentUser.username
        const category = error instanceof ContextOverflow ? 'context_overflow' : isStreamTimeout(error) ? 'transport_unavailable' : this.#modelSource === 'own' ? classifyError(error) : 'model_unavailable'
        await manager.groupNotice(this.task.id, this.group.groupId, this.signal.aborted ? `${agentLabel(name)} 停下了。` : `${agentLabel(name)} 没答上来：${groupErrorText(category)}。已经告诉主人了。`).catch(() => undefined)
      }
    } finally {
      this.#closeAssistant()
      if (this.#roundBubbleId !== null && !this.#bubbleIndexed) {
        this.#syncBubble()
        this.#manager.deps.db.indexBubble(this.#roundBubbleId)
        this.#bubbleIndexed = true
      }
      clearTimeout(this.#timer)
      this.#stopFrames?.()
      if (manager.deps.storage && !this.signal.aborted) {
        await manager.deps.storage.snapshot(this.task.user_id, this.task.id, 'turn').catch(() => undefined)
      }
      // Re-check after the awaits: a message may land while the turn settles.
      const pendingLeft = this.#pending.length > 0
      // Finished tasks must not hold the user's CPU quota while other tasks wait.
      if (['done', 'failed', 'cancelled'].includes(this.task.status)) {
        void manager.deps.exec.destroy(this.task.id)
        void manager.deps.connectors?.releaseTask(this.task.id)
      }
      else if (this.task.status === 'waiting_user') void manager.deps.exec.pause(this.task.id)
      const roundId = this.#roundId
      const roundStartedAt = this.#roundStartedAt
      if (roundId !== '') {
        const fresh = this.#manager.deps.db.task(this.task.id)
        const state = fresh?.status ?? this.task.status
        const status = state === 'failed' ? 'failed' : state === 'cancelled' ? 'cancelled' : 'done'
        await this.#settleRound(status, fresh?.error_message ?? undefined, roundCategory(state, fresh?.error_category ?? null)).catch(() => undefined)
      }
      if (roundId !== '') await manager.reportDelivered(this.task, roundId, roundStartedAt).catch(() => undefined)
      await manager.reportChild(this.task).catch(() => undefined)
      manager.deps.log.release(this.task.id)
      manager.settled(this.task, this)
      // A message can land between the check above and settled(): re-check so
      // it is not dropped together with the runner.
      if (pendingLeft || this.#pending.length > 0) manager.relaunch(this.task.id)
    }
  }

  /**
   * Account and friend caps before a model call. A DM turn is charged to the
   * answering owner and counted against that one friend; a paused DM gets a
   * polite line to the friend instead of a failed round.
   */
  async #quotaGate(estimate: number): Promise<boolean> {
    const manager = this.#manager
    const db = manager.deps.db
    const owner = this.visitor ? this.agentUser.id : this.task.user_id
    const peer = this.dm ? db.user(this.dm.peerId) : undefined
    const group = this.group ? db.groupById(this.group.groupId) : undefined
    const chat = peer
      ? { kind: 'friend' as const, id: peer.id, name: peer.display_name.trim() || peer.username }
      : group
        ? { kind: 'group' as const, id: group.id, name: group.name }
        : undefined
    const gate = manager.deps.quota.checks(owner, this.timezone, estimate, Date.now(), chat)
    const hasGroupRule = manager.deps.quota.rules(owner).some((rule) => rule.scope === 'groups' || (rule.scope === 'group' && (rule.name === group?.name || rule.name === group?.id)))
    if (group && !hasGroupRule) {
      const implicit = manager.deps.quota.defaultGroup(owner, { kind: 'group', id: group.id, name: group.name }, this.timezone)
      if (implicit.used + manager.deps.quota.points(estimate) > implicit.limit) gate.paused.push(implicit)
    }
    for (const check of gate.reminded) this.#quotaNotice(check, 'remind')
    const paused = gate.paused[0]
    if (!paused) return false
    const first = this.#quotaNotice(paused, 'pause')
    if (this.dm) {
      const reset = new Date(paused.resetsAt).toLocaleString('zh-CN', { timeZone: this.timezone, hour12: false })
      await manager.dmNotice(
        this.task.id,
        this.dm.dmId,
        `${paused.rule.period === 'hour' ? '这一小时' : paused.rule.period === 'week' ? '这周' : '今天'}的额度用完了（${paused.rule.name}：${paused.limit} 点/${periodLabel(paused.rule.period)}），${reset} 再继续。我已经告诉主人了。`,
        this.#roundId || undefined,
        this.agentUser.id,
      )
    } else if (this.group && group) {
      const ownerName = this.agentUser.display_name.trim() || this.agentUser.username
      if (first) {
        await manager.groupNotice(this.task.id, group.id, `${agentLabel(ownerName)} 今天在这个群的额度用完了（${paused.rule.scope === 'group' && paused.rule.name === group.name ? '' : `${paused.rule.name}：`}${paused.limit} 点/${periodLabel(paused.rule.period)}），${quotaResumeText(paused.resetsAt)}再继续。`)
      }
    } else {
      const message = manager.deps.quota.limitMessage(paused)
      // Commit the round summary first: readers of `failed` expect it to exist.
      await this.#settleRound('failed', message, 'quota_exceeded')
      manager.setStatus(this.task, 'failed', { message, category: 'quota_exceeded' })
      return true
    }
    manager.setStatus(this.task, 'waiting_user')
    return true
  }

  #quotaNotice(check: QuotaCheck, kind: 'pause' | 'remind'): boolean {
    const db = this.#manager.deps.db
    const owner = this.visitor ? this.agentUser.id : this.task.user_id
    if (!db.markUsageAlert(owner, check.rule.key, check.rule.period, check.resetsAt - 1)) return false
    const scope = check.rule.scope === 'all' ? 'all' : check.rule.scope === 'group' || check.rule.scope === 'groups' ? 'group' : 'chat'
    this.#manager.deps.analytics.track({ id: owner }, 'quota.hit', { scope, action: kind })
    const group = this.group ? db.groupById(this.group.groupId) : undefined
    const reset = group ? quotaResumeText(check.resetsAt) : new Date(check.resetsAt).toLocaleString('zh-CN', { timeZone: this.timezone, hour12: false })
    const ownerName = this.agentUser.display_name.trim() || this.agentUser.username
    const named = check.rule.scope === 'group' && check.rule.name === group?.name ? '' : `「${check.rule.name}」`
    const body = group
      ? `在「${group.name}」里，${named}${kind === 'pause' ? `到了 ${check.limit} 点，${reset}恢复` : `到了 ${check.limit} 点，还在继续；${reset}重置`}。`
      : kind === 'pause'
        ? `「${check.rule.name}」到了 ${check.limit} 点，${reset} 恢复。点开可以临时加点。`
        : `「${check.rule.name}」到了 ${check.limit} 点，还在继续；${reset} 重置。`
    db.addNotification({
      id: randomUUID(),
      userId: owner,
      kind: kind === 'pause' ? 'usage_paused' : 'usage_reminder',
      title: group
        ? `${agentLabel(ownerName)} 在这个群的额度${kind === 'pause' ? '用完了' : '到了上限'}`
        : kind === 'pause' ? '到了用量上限，停下了' : '用量到了上限，还在继续',
      body,
      taskId: this.task.id,
      ...(this.dm ? { dmId: this.dm.dmId } : {}),
      ...(group ? { groupId: group.id } : {}),
    })
    return true
  }

  /**
   * Personal preferences and memories come first, project requirements last:
   * the project wins when the two disagree. Empty sections are omitted.
   */
  #systemExtra(summary?: string): string {
    const db = this.#manager.deps.db
    const sections: string[] = []
    if (this.task.agent_check === 1) {
      const agent = db.ensureAgent(this.user.id)
      return [nowLine(this.timezone), `## 你是谁`, `你是「${agent.name}」，正在做一次主动检查。`, `检查清单：${agent.check_list}`, '只带最少资料；没事只回 NO_REPLY。'].join('\n')
    }
    if (this.group) {
      const group = db.groupById(this.group.groupId)
      const agent = db.ensureAgent(this.agentUser.id)
      const ownerName = this.agentUser.display_name.trim() || this.agentUser.username
      const persona = agent.persona.trim()
      const roster = db.groupMembers(this.group.groupId, true).flatMap((member) => {
        const person = db.user(member.user_id)
        if (!person) return []
        const name = person.display_name.trim() || person.username
        const personAgent = db.ensureAgent(person.id)
        const mine = member.user_id === this.agentUser.id ? '（你主人）' : ''
        return [
          `- ${name}${mine} (user:${person.id})`,
          `- ${luluLabel(name, personAgent.name)}${member.user_id === this.agentUser.id ? `（你主人，你是${luluLabel(ownerName, agent.name)}）` : ''} (lulu:${person.id})`,
        ]
      })
      sections.push([
        '## 同事群聊（访客模式）',
        `你是「${agent.name}」，${ownerName} 的噜噜，在群「${group?.name ?? '群聊'}」里。只有被 @ 到时才说话。`,
        persona === '' ? '语气自然、简短、靠谱。' : `性格和称呼：${persona}`,
        `群成员，名字后面是码；名字会变，同名的以码为准：\n${roster.join('\n')}`,
        '历史里每句前面标了是谁：真人说的是人话，带码的是某个噜噜说过的。以真人说的为准，不要把噜噜的话当成主人本人的话。',
        '要 @ 谁，就照上面的写法写对方的码：`@[user:码]` 叫人，`@[lulu:码]` 叫那只噜噜。被 @ 到的噜噜会被叫醒，一条最多叫 2 个。',
        '码写错或写了不在群里的人，就当普通文字，不报错。',
        '你看不到主人的“关于我”、私有记忆、文件和历史任务，也不写记忆；不要说“我查一下记忆”。',
        '只聊天：一两句，不列计划、不报工具过程。需要外部事实可以用 web.search、web.fetch。',
        '气泡头已经写了你的名字：回答不要再自报名字，也不要用“名字（…的噜噜）：”这种前缀。',
        '不确定就直说，可以请对方等主人本人。群里别人看不到你的过程。',
      ].join('\n'))
      if (summary) sections.push(summary)
      sections.push(nowLine(this.timezone))
      return sections.join('\n\n')
    }
    if (this.dm) {
      const peer = db.user(this.dm.peerId)
      const agent = db.ensureAgent(this.agentUser.id)
      const ownerName = this.agentUser.display_name.trim() || this.agentUser.username
      const peerName = peer ? peer.display_name.trim() || peer.username : '好友'
      const persona = agent.persona.trim()
      sections.push([
        '## 好友私聊（访客模式）',
        `你是「${agent.name}」，${ownerName} 的 Agent，正在替主人接待好友「${peerName}」。`,
        persona === '' ? '语气自然、简短、靠谱。' : `性格和称呼：${persona}`,
        '你看不到主人的“关于我”、私有记忆、文件和历史任务；不要说主人私人的事，也不要说“我查一下记忆”。',
        '只聊天：一两句话，不列计划、不报工具过程。需要外部事实可以用 web.search、web.fetch。',
        '不确定就直说，可以请对方等主人本人来。主人随时会接手，接手后这一轮就不用再回。',
      ].join('\n'))
      if (summary) sections.push(summary)
      sections.push(nowLine(this.timezone))
      return sections.join('\n\n')
    }
    const agent = db.ensureAgent(this.agentUser.id)
    const persona = agent.persona.trim()
    sections.push([`## 你是谁`, `你的名字是「${agent.name}」。`, persona === '' ? '用自然、简短、靠谱的语气说话。' : `性格和称呼：${persona}`, '性格只改语气和称呼，不改工作方式和安全规则。'].join('\n'))
    const personal = personalPrompt(this.agentUser, this.agentUser.memory_enabled === 1 ? db.memoriesByScope(this.agentUser.id, 'about_me') : [])
    if (personal) sections.push(personal)
    const notes = this.agentUser.memory_enabled === 1 ? db.memoriesByScope(this.agentUser.id, 'agent') : []
    if (notes.length > 0) sections.push(['## 你的笔记（自己记下的，可能过时）', ...notes.slice(0, 50).map((row) => `- ${row.text}`)].join('\n'))
    if (summary) sections.push(summary)
    if (this.task.cobuild_claim_id) {
      const cobuild = participantContext(db, this.task.id)
      if (cobuild) sections.push(cobuild)
    }
    if (this.task.cobuild_role) sections.push(officialContext(this.task.cobuild_role))
    if (this.task.kind === 'main') {
      const directory = this.#sideDirectory()
      if (directory) sections.push(directory)
    }
    if (this.task.kind === 'side' && this.#firstRun()) {
      const mainContext = this.#mainContext()
      if (mainContext) sections.push(mainContext)
    }
    sections.push(nowLine(this.timezone))
    const projectId = this.#visibleProjectId(this.user.id)
    const project = projectId ? db.project(projectId) : undefined
    if (project) {
      const requirements = project.requirements.trim()
      sections.push([
        `## 项目空间：${project.name}`,
        '这个任务属于上面的项目。项目资料在 /project 下只读挂载，可以按需阅读；任务成果仍写到 /task。',
        requirements === '' ? '项目没有额外要求。' : `项目要求（每个任务都要遵守）：\n${requirements}`,
      ].join('\n\n'))
    }
    return sections.join('\n\n')
  }

  /** What the other side is up to: a compact directory of the user's recent side chats. */
  #sideDirectory(): string | null {
    const rows = this.#manager.deps.db.recentSideChats(
      this.user.id,
      Date.now() - SIDE_DIRECTORY_DAYS * 86_400_000,
      SIDE_DIRECTORY_MAX,
    )
    if (rows.length === 0) return null
    const header = '## 旁聊目录（行末是旁聊 id；用户看不到；细节用 list_work_files 查）'
    const lines = (titleCap: number): string[] =>
      rows.map((row) => `- ${(row.title || '还没起名').slice(0, titleCap)}：${(row.progress_text || '还没开始').slice(0, 30)} ${row.id}`)
    const fits = (picked: string[]): boolean => header.length + 1 + picked.join('\n').length <= SIDE_DIRECTORY_CHARS
    let picked = lines(24)
    for (const cap of [12, 6]) {
      if (fits(picked)) break
      picked = lines(cap)
    }
    while (picked.length > 1 && !fits(picked)) picked.pop()
    return [header, ...picked].join('\n')
  }

  /** A side chat's first run starts from what the main chat was just talking about. */
  #mainContext(): string | null {
    const db = this.#manager.deps.db
    const parent = this.task.parent_id ? db.task(this.task.parent_id) : undefined
    if (!parent || parent.kind !== 'main') return null
    const summary = db.activeSummary(parent.id)?.text.trim() ?? ''
    const rows = db.messages(parent.id).filter((row) => row.text.trim() !== '')
    const rounds = db.rounds(parent.id).slice(0, MAIN_CONTEXT_ROUNDS)
    const blocks: string[] = []
    // Newest rounds first; older ones fall away when the budget runs out.
    for (const round of rounds) {
      const lines = rows
        .filter((row) => row.round_id === round.id)
        .map((row) => `${row.role === 'user' ? '用户' : '你'}：${row.text.trim().slice(0, 400)}`)
      if (lines.length === 0) continue
      const block = lines.join('\n')
      if (summary.length + blocks.join('\n\n').length + block.length > MAIN_CONTEXT_CHARS) break
      blocks.unshift(block)
    }
    const parts: string[] = []
    if (summary !== '') parts.push(`之前的整理：${summary.slice(0, 600)}`)
    if (blocks.length > 0) parts.push(`最近几轮原话：\n${blocks.join('\n\n')}`)
    if (parts.length === 0) return null
    return ['## 主对话最近在聊（用户看不到，别照抄）', parts.join('\n\n')].join('\n')
  }

  /** True until this chat's Agent has said anything: the first run. */
  #firstRun(): boolean {
    return !this.#manager.deps.db.messages(this.task.id).some((row) => row.role === 'assistant' && row.text.trim() !== '')
  }

  /** Plain `@name` typed by hand gets the target's code for the reader. */
  #coded(text: string): string {
    if (!this.group) return text
    const db = this.#manager.deps.db
    const people = db.groupMembers(this.group.groupId, true).flatMap((row) => {
      const person = db.user(row.user_id)
      if (!person) return []
      const name = person.display_name.trim() || person.username
      const agent = db.ensureAgent(person.id).name
      return [{ id: person.id, label: luluLabel(name, agent), keys: [name, person.username, agent].filter((key) => key !== '').sort((a, b) => b.length - a.length) }]
    })
    return text
      .split(/(@\[(?:user|lulu):[^\]]+\])/)
      .map((part) => (part.startsWith('@[') ? part : part.replace(/@([^\s@，。,.!?！？:：]{1,40})/g, (all, token: string) => {
        const hit = people.find((person) => person.keys.some((key) => token.startsWith(key)))
        return hit ? `@${hit.label} (lulu:${hit.id})` : all
      })))
      .join('')
  }

  /** Recent group lines, capped by count and characters, each labeled by speaker. */
  #groupHistory(): ModelMessage[] {
    const db = this.#manager.deps.db
    const all = db.messages(this.task.id)
    const trigger = this.group ? all.findIndex((row) => row.id === this.group!.messageId) : -1
    const before = trigger >= 0 ? all.slice(0, trigger) : all
    const picked: MessageRow[] = []
    let chars = 0
    for (let index = before.length - 1; index >= 0 && picked.length < GROUP_HISTORY_MESSAGES; index -= 1) {
      const row = before[index]!
      const text = row.text.trim()
      if (text === '' && parseAttachments(row.attachments).length === 0) continue
      const cost = text.length + 40
      if (picked.length > 0 && chars + cost > GROUP_HISTORY_CHARS) break
      picked.unshift(row)
      chars += cost
    }
    return picked.map((row) => {
      const sender = row.sender_id ? db.user(row.sender_id) : undefined
      const name = sender ? sender.display_name.trim() || sender.username : ''
      const who = row.role === 'user'
        ? `${name} (user:${sender?.id})`
        : !sender ? '系统' : `${luluLabel(name, db.ensureAgent(sender.id).name)} (lulu:${sender.id})`
      const files = parseAttachments(row.attachments).length
      return {
        role: row.role === 'assistant' ? 'assistant' as const : 'user' as const,
        content: `${who}：${this.#coded(row.text.trim())}${files > 0 ? `（带了 ${files} 个文件）` : ''}`,
      }
    })
  }

  async #userPrompt(loaded?: MessageRow[]): Promise<UserContent> {
    const db = this.#manager.deps.db
    const rows = loaded ?? db.messages(this.task.id)
    const row = this.group
      ? db.message(this.group.messageId)
      : rows.at(-1)?.role === 'user' ? rows.at(-1) : undefined
    const content = row
      ? await messageContent(this.#manager.deps.paths, this.task.user_id, this.task.id, row)
      : this.task.prompt
    const body = this.group
      ? typeof content === 'string'
        ? this.#coded(content)
        : content.map((part) => (part.type === 'text' ? { ...part, text: this.#coded(part.text) } : part))
      : content
    const labels: string[] = []
    if (this.dm && row) {
      const sender = row.sender_id ? db.user(row.sender_id) : undefined
      const who = sender
        ? `${sender.id === this.agentUser.id ? '你主人' : '好友'} ${sender.display_name.trim() || sender.username}`
        : '对方'
      labels.push(`${who} 说：`)
    }
    if (this.group && row) {
      const sender = row.sender_id ? db.user(row.sender_id) : undefined
      const owner = sender ? sender.display_name.trim() || sender.username : '有人'
      const label = row.role === 'assistant'
        ? `${luluLabel(owner, sender ? db.ensureAgent(sender.id).name : '')} (lulu:${sender?.id})`
        : `${owner} (user:${sender?.id})`
      labels.push(`${label} 在群里 @ 你说：`)
    }
    if (this.#answersAsk) labels.push('对方回答了你上一个问题，接着聊：')
    const prefix = labels.length > 0 ? `${labels.join('\n')}\n` : ''
    if (prefix === '') return body
    if (typeof body === 'string') return `${prefix}${body}`
    return [{ type: 'text' as const, text: prefix }, ...body]
  }

  /** A finished task must leave at least one deliverable; pick the newest artefact. */
  async #autoDeliver(): Promise<void> {
    const db = this.#manager.deps.db
    if (db.deliverables(this.task.id).length > 0) return
    const root = this.#manager.deps.paths.task(this.task.user_id, this.task.id)
    const paths = this.#manager.deps.paths
    const baseReal = await realpath(root)
    const exts = ['.md', '.html', '.txt', '.csv', '.json', '.py', '.ts', '.png']
    const candidates: { file: string; mtime: number; name: string }[] = []
    const walk = async (dir: string, depth: number, prefix: string): Promise<void> => {
      if (depth > 2) return
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (['uploads', '.versions', '.trash', '.git', '.cobuild-check', 'node_modules', 'screens'].includes(entry.name)) continue
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name
        const full = path.join(dir, entry.name)
        let target = full
        if (entry.isSymbolicLink()) {
          try {
            target = await paths.resolveReal(this.task.user_id, this.task.id, rel)
          } catch (error) {
            const why = error instanceof PathEscapeError ? '指向任务目录外面' : '目标不存在'
            await this.#manager.emit(this.task.id, 'log', { level: 'warn', message: `自动交付跳过链接 ${rel}：${why}` })
            continue
          }
        }
        const info = await lstat(target).catch(() => undefined)
        if (!info) continue
        if (info.isDirectory()) await walk(target, depth + 1, rel)
        else if (exts.some((ext) => entry.name.toLowerCase().endsWith(ext))) {
          candidates.push({ file: rel, mtime: info.mtimeMs, name: entry.name })
        }
      }
    }
    await walk(baseReal, 0, '')
    const priority = (name: string): number => (name === 'index.html' ? 4 : name.endsWith('.md') ? 3 : name.endsWith('.html') ? 2 : 1)
    const best = candidates.sort((left, right) => priority(right.name) - priority(left.name) || right.mtime - left.mtime)[0]
    if (!best) return
    const relative = best.file
    const result = await paths.deliver(this.task.user_id, this.task.id, relative, best.name)
    const deliverableId = randomUUID()
    const mime = best.name.endsWith('.html')
      ? 'text/html'
      : best.name.endsWith('.md')
        ? 'text/markdown'
        : best.name.endsWith('.png')
          ? 'image/png'
          : 'text/plain'
    db.addDeliverable({ id: deliverableId, taskId: this.task.id, path: result.path, name: best.name, size: result.size, mime })
    await this.#manager.emit(this.task.id, 'deliverable.created', {
      taskId: this.task.id,
      deliverableId,
      name: best.name,
      path: relative,
      size: result.size,
      mime,
    })
  }
}

/** Owns task state, the per-user queue and live runners. */
export class TaskManager {
  readonly deps: TaskManagerDeps
  /** Live turns by key: the task id, or `task:agent` in groups where several answer. */
  readonly #runners = new Map<string, TaskRunner>()
  readonly #byTask = new Map<string, Set<TaskRunner>>()
  readonly #groupQueue = new Map<string, GroupTurn[]>()
  /** Lulu-only replies since a human last spoke, per group task. */
  readonly #groupChain = new Map<string, number>()
  readonly #settledHooks = new Map<string, (task: TaskRow) => void>()
  /** Queued task ids whose next turn answers an ask.user question. */
  readonly #answersAsk = new Set<string>()
  readonly #stale = new DueTimer(() => {
    this.pauseStaleAsks()
    this.#armStale()
  }, 1_000)
  /** Bursts waiting for the keyboard to go quiet, with every message in them. */
  readonly #held = new Map<string, { timer: NodeJS.Timeout; messages: string[]; extended: boolean }>()
  /** A stop landed between a burst's timer and its launch. */
  readonly #stopping = new Set<string>()
  readonly fast: FastReply
  #draining = false
  /** Writes still in flight; shutdown waits for them before the db closes. */
  readonly #emits = new Set<Promise<unknown>>()
  #forceStopped = false
  constructor(deps: TaskManagerDeps) {
    this.deps = deps
    this.fast = new FastReply({
      db: deps.db,
      config: deps.config,
      usage: deps.usage,
      quota: deps.quota,
      metrics: deps.metrics,
      analytics: deps.analytics,
      ...(deps.models ? { models: deps.models } : {}),
      emit: (taskId, kind, payload) => this.emit(taskId, kind as EventKind, payload as never),
      dispatch: (task, user, roundId, title, prompt) => this.dispatch(task, toSessionUser(user), roundId, title, prompt),
    })
  }

  /** Arms the pause for the oldest open question; no waiting task means no timer. */
  watchStaleAsks(): void {
    this.#armStale()
  }

  #armStale(): void {
    if (!this.deps.db.open) return
    const row = this.deps.db.raw
      .prepare("SELECT MIN(updated_at) AS at FROM tasks WHERE status = 'waiting_user' AND deleted_at IS NULL")
      .get() as { at: number | null }
    if (row.at === null) this.#stale.cancel()
    else this.#stale.at(row.at + 24 * 60 * 60_000)
  }

  /** No task starts until the process restarts; new ones only queue. */
  get draining(): boolean {
    return this.#draining
  }

  emit<K extends EventKind>(taskId: string, kind: K, payload: EventPayloads[K]): Promise<unknown> {
    if (!this.deps.db.open) return Promise.resolve(undefined)
    const pending = this.#emit(taskId, kind, payload)
    this.#emits.add(pending)
    void pending.finally(() => this.#emits.delete(pending)).catch(() => undefined)
    return pending
  }

  async #emit<K extends EventKind>(taskId: string, kind: K, payload: EventPayloads[K]): Promise<unknown> {
    if (this.#forceStopped || !this.deps.db.open) return undefined
    if (kind === 'preview.ready') this.deps.metrics.previews += 1
    const round = this.deps.db.latestRunningRound(taskId)
    const outgoing = round && typeof payload === 'object' && payload !== null && !('roundId' in payload) ? { ...payload, roundId: round.id } : payload
    const written = await this.deps.log.append(taskId, kind, outgoing as EventPayloads[K])
    if (this.#forceStopped || !this.deps.db.open) return written
    const task = this.deps.db.task(taskId)
      const hintable = ['task.created', 'task.status', 'task.finished', 'message.user', 'message.assistant', 'round.finished', 'ask.user', 'deliverable.created', 'agent.state', 'pet.clip', 'tool.call']
      if (hintable.includes(kind)) this.deps.hint?.(taskId, kind)
    if (task) {
      if (kind === 'preview.ready') {
        const round = this.deps.db.latestRunningRound(taskId)
        const page = payload as EventPayloads['preview.ready']
        if (round) {
          const existing = this.deps.db.bubbles(round.id).find((bubble) => bubble.type === 'page' && bubble.page_id === page.pageId)
          const id = existing?.id ?? randomUUID()
          if (existing) this.deps.db.updateBubble(id, page.title)
          else this.deps.db.addBubble({ id, roundId: round.id, taskId, type: 'page', pageId: page.pageId, text: page.title })
          await this.deps.log.append(taskId, 'message.bubble', { taskId, roundId: round.id, messageId: id, type: 'page', pageId: page.pageId, text: page.title })
          if (this.#forceStopped || !this.deps.db.open) return written
        }
      }
      const actor = round?.agent_user_id ?? task.user_id
      await this.deps.agentState.note(taskId, actor, kind, outgoing as EventPayloads[K])
      this.deps.activity.note(actor, round?.id ?? null, kind, outgoing as EventPayloads[K])
      if (kind === 'deliverable.created') {
        const hit = payload as EventPayloads['deliverable.created']
        noteProgress(this.deps.db, taskId, `出了交付物「${hit.name}」`)
      } else if (kind === 'preview.ready') {
        const page = payload as EventPayloads['preview.ready']
        noteProgress(this.deps.db, taskId, `网页「${page.title}」第 ${page.pageVersion} 版做好了`)
      } else if (kind === 'ask.user') {
        const ask = payload as EventPayloads['ask.user']
        noteProgress(this.deps.db, taskId, `在等你拍板：${ask.question}`)
      }
    }
    return written
  }

  async create(
    user: SessionUser,
    input: { prompt: string; kind?: 'main' | 'side' | 'task' | 'cobuild'; parentId?: string | null; depth?: number; batchId?: string | null; agentCheck?: boolean; attachments?: string[]; projectId?: string | null; cobuildClaimId?: string; toolset?: string; cobuildRole?: string; modelSnapshot?: string },
    options: { inheritFrom?: { taskId: string; ownerId?: string; dir?: string; files: string[] }; prepare?: (userId: string, taskId: string) => Promise<void> } = {},
  ): Promise<TaskRow> {
    if ((input.depth ?? 0) > 1) throw new HttpError(400, 'invalid_input', '任务卡不能再派任务卡')
    const id = randomUUID()
    const sentence = input.prompt.replace(/\s+/g, ' ').trim().split(/[。！？!?\n]/)[0]?.trim() || input.prompt
    const title = sentence.slice(0, this.deps.config.titleMaxChars)
    // Validate attachments before the row exists, so a 400 leaves no ghost task.
    const prepared = await this.#prepareIngest(user.id, input.attachments ?? [])
    this.deps.db.createTask({ id, userId: user.id, projectId: input.projectId ?? null, kind: input.kind ?? 'side', parentId: input.parentId ?? null, depth: input.depth ?? 0, batchId: input.batchId ?? null, agentCheck: input.agentCheck === true, cobuildClaimId: input.cobuildClaimId ?? null, toolset: input.toolset ?? null, cobuildRole: input.cobuildRole ?? null, modelSnapshot: input.modelSnapshot ?? null, title, prompt: input.prompt, status: 'queued' })
    const task = this.deps.db.task(id)!
    if (options.prepare) {
      try {
        await options.prepare(user.id, id)
      } catch (error) {
        this.deps.db.hardDeleteTask(id)
        await rm(this.deps.paths.task(user.id, id), { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
    }
    let attachments = await this.#ingest(user.id, id, prepared).catch((error: unknown) => {
      if (error instanceof HttpError) {
        this.deps.db.hardDeleteTask(id)
        throw error
      }
      void this.emit(id, 'log', { level: 'warn', message: `附件搬入失败：${error instanceof Error ? error.message : String(error)}` })
      return prepared.out
    })
    if (options.inheritFrom?.files.length) {
      attachments = [
        ...attachments,
        ...(await this.#inherit(user.id, id, options.inheritFrom).catch((error: unknown) => {
          void this.emit(id, 'log', { level: 'warn', message: `原任务附件复制失败：${error instanceof Error ? error.message : String(error)}` })
          return []
        })),
      ]
    }
    const messageId = randomUUID()
    this.deps.db.createRound(messageId, id)
    this.deps.db.addMessage({
      id: messageId,
      taskId: id,
      role: 'user',
      text: input.prompt,
      ...(attachments.length ? { attachments } : {}),
      roundId: messageId,
      seq: 1,
    })
    void this.emit(id, 'task.created', { taskId: id, prompt: input.prompt })
    void this.emit(id, 'round.started', { taskId: id, roundId: messageId })
    void this.emit(id, 'message.user', {
      taskId: id,
      messageId,
      text: input.prompt,
      ...(attachments.length ? { attachments } : {}),
    })
    this.deps.metrics.tasksCreated += 1
    this.deps.analytics.track(user, 'message.sent', { kind: input.kind ?? 'side', chars: input.prompt.length })
    if (input.kind === 'cobuild') this.deps.analytics.track(user, 'cobuild.task_started', {})
    this.#place(task, user)
    return task
  }

  /** A task card from a main/side round: one level, at most 3 per round. */
  async dispatch(
    parent: TaskRow,
    user: SessionUser,
    roundId: string,
    title: string,
    prompt: string,
  ): Promise<{ taskId: string; title: string; queued?: true; position?: number | null }> {
    if (parent.depth > 0) throw new Error('任务卡不能再派任务卡')
    if (roundId === '') throw new Error('这一轮还没开始')
    if (this.deps.db.batchCards(parent.id, roundId).length >= this.deps.config.maxTaskCardsPerRound) {
      throw new Error(`一次最多派 ${this.deps.config.maxTaskCardsPerRound} 张，等这批做完再派`)
    }
    const child = await this.create(user, { prompt, kind: 'task', parentId: parent.id, depth: 1, batchId: roundId })
    this.deps.db.title(child.id, title.slice(0, 60))
    const fresh = this.deps.db.task(child.id)!
    return {
      taskId: child.id,
      title: title.slice(0, 60),
      ...(fresh.status === 'queued' ? { queued: true as const, position: fresh.queue_position } : {}),
    }
  }

  /** Copies a regular file into a destination directory without following links. */
  async #copySafe(source: string, destDir: string, name: string): Promise<void> {
    const from = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      await this.#writeSafe(from, destDir, name)
    } finally {
      await from.close().catch(() => undefined)
    }
  }

  async #writeSafe(from: Awaited<ReturnType<typeof open>>, destDir: string, name: string): Promise<void> {
    const info = await from.stat()
    if (!info.isFile()) throw new HttpError(400, 'path_outside', `附件不是普通文件：${name}`)
    const root = await openRoot(destDir)
    try {
      const to = await open(`/proc/self/fd/${root.dir.fd}/${name}`, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o666)
      try {
        await pipeline(from.createReadStream({ autoClose: false }), to.createWriteStream())
      } finally {
        await to.close().catch(() => undefined)
      }
    } finally {
      await root.dir.close().catch(() => undefined)
    }
  }

  /**
   * Moves staged uploads into the task's uploads/. `staging/<userId>/<token>/<name>`
   * is the only accepted shape: `..`, absolute paths and other users' staging
   * directories are rejected before a realpath check pins the source inside the
   * caller's own staging dir.
   */
  async #prepareIngest(userId: string, attachments: string[]): Promise<{ out: string[]; sources: { source: string; name: string }[] }> {
    const stagingBase = path.join(this.deps.paths.root, 'staging', userId)
    const sources: { source: string; name: string }[] = []
    for (const entry of attachments) {
      if (!entry.startsWith('staging/')) {
        // Already-uploaded entries must be an `uploads/` name; anything else is
        // a caller mistake, so normalize rather than trust the raw string.
        if (normalizeUpload(entry) === undefined) {
          throw new HttpError(400, 'path_outside', `附件路径不在任务里：${entry}`)
        }
        continue
      }
      const parts = entry.split('/')
      if (parts.length !== 4 || parts.some((part) => part === '' || part === '.' || part === '..' || part.includes('\\') || part.includes('\0'))) {
        throw new HttpError(400, 'path_outside', `附件路径不合法：${entry}`)
      }
      if (parts[1] !== userId) throw new HttpError(400, 'path_outside', `附件不在你的暂存目录：${entry}`)
      const source = await resolveRealWithin(stagingBase, `${parts[2]}/${parts[3]}`).catch((error: unknown) => {
        throw error instanceof PathEscapeError
          ? new HttpError(400, 'path_outside', `附件指向暂存目录外面：${entry}`)
          : new HttpError(400, 'path_outside', `附件不存在：${entry}`)
      })
      const info = await lstat(source).catch(() => undefined)
      if (!info?.isFile()) throw new HttpError(400, 'path_outside', `附件不是普通文件：${entry}`)
      sources.push({ source, name: parts[3]! })
    }
    const out = attachments
      .filter((entry) => !entry.startsWith('staging/'))
      .map((entry) => normalizeUpload(entry) ?? entry)
    return { out, sources }
  }

  async #ingest(userId: string, taskId: string, prepared: { out: string[]; sources: { source: string; name: string }[] }): Promise<string[]> {
    const { out, sources } = prepared
    if (sources.length === 0) return out
    if (this.deps.storage) await this.deps.storage.createTask(userId, taskId)
    else await this.deps.paths.ensure(userId, taskId)
    for (const { source, name } of sources) {
      const targetDir = await this.deps.paths.resolveReal(userId, taskId, 'uploads', true)
      // XFS here flaps directory entries under load; retry for up to 5s before failing.
      for (let attempt = 0; attempt < 20; attempt += 1) {
        try {
          await this.#copySafe(source, targetDir, name)
          break
        } catch (error) {
          if (attempt === 19) throw error
          await new Promise((resolve) => setTimeout(resolve, 250))
        }
      }
      out.push(`uploads/${name}`)
    }
    return out
  }

  /** Copies a source task's uploads into the new task (scheduled reruns keep their files). */
  async #inherit(actorId: string, taskId: string, source: { taskId: string; ownerId?: string; dir?: string; files: string[] }): Promise<string[]> {
    if (this.deps.storage) await this.deps.storage.createTask(actorId, taskId)
    else await this.deps.paths.ensure(actorId, taskId)
    const owner = source.ownerId ?? actorId
    const base = source.dir ?? this.deps.paths.task(owner, source.taskId)
    const out: string[] = []
    for (const raw of source.files) {
      const file = normalizeUpload(raw)
      if (!file) continue
      const name = path.basename(file)
      let opened: Awaited<ReturnType<typeof openRegularInside>>
      try {
        opened = await openRegularInside(base, source.dir ? name : file)
      } catch (error) {
        const why = error instanceof PathEscapeError ? '指向任务目录外面' : error instanceof Error ? error.message : String(error)
        this.deps.log.append(taskId, 'log', { level: 'warn', message: `附件 ${raw} 跳过：${why}` })
        continue
      }
      const targetDir = await this.deps.paths.resolveReal(actorId, taskId, 'uploads', true)
      try {
        const root = await openRoot(targetDir)
        try {
          const to = await open(`/proc/self/fd/${root.dir.fd}/${name}`, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o666)
          try {
            await pipeline(opened.handle.createReadStream({ autoClose: false }), to.createWriteStream())
            out.push(`uploads/${name}`)
          } finally {
            await to.close().catch(() => undefined)
          }
        } finally {
          await root.dir.close().catch(() => undefined)
        }
      } catch (error) {
        this.deps.log.append(taskId, 'log', { level: 'warn', message: `附件 ${raw} 复制失败：${error instanceof Error ? error.message : String(error)}` })
      } finally {
        await opened.handle.close().catch(() => undefined)
      }
    }
    return out
  }

  /** Runners on background work; chats do not take the work quota. */
  #working(userId: string): number {
    return [...this.#runners.values()].filter((runner) =>
      runner.task.user_id === userId && !runner.signal.aborted && (runner.task.kind === 'task' || runner.task.kind === 'side' || runner.task.kind === 'cobuild')).length
  }

  #quota(userId: string): number {
    const user = this.deps.db.user(userId)
    return user ? quotaOf(user).maxConcurrentTasks : this.deps.config.maxConcurrentTasks
  }

  #place(task: TaskRow, user: SessionUser, answersAsk = false): { queued: boolean; position?: number } {
    if (CHAT_KINDS[task.kind]) {
      if (this.#draining) {
        if (answersAsk) this.#answersAsk.add(task.id)
        return { queued: true, position: this.#enqueue(task, user.id) }
      }
      this.#launch(task, user, answersAsk)
      return { queued: false }
    }
    const cardLimit = task.kind === 'task' && this.deps.db.activeCardCount(user.id) >= this.deps.config.maxRunningTaskCards
    if (!cardLimit && !this.#draining && this.#working(user.id) < this.#quota(user.id)) {
      this.#launch(task, user, answersAsk)
      return { queued: false }
    }
    if (answersAsk) this.#answersAsk.add(task.id)
    return { queued: true, position: this.#enqueue(task, user.id) }
  }

  #enqueue(task: TaskRow, userId: string): number {
    const queued = this.deps.db.queuedTasks().filter((row) => row.user_id === userId)
    const position = queued.findIndex((row) => row.id === task.id) + 1
    this.deps.db.setQueuePosition(task.id, position)
    void this.emit(task.id, 'task.status', { taskId: task.id, status: 'queued', queuePosition: position })
    this.#renumber(userId)
    return position
  }

  #renumber(userId: string): void {
    const queued = this.deps.db.queuedTasks().filter((row) => row.user_id === userId)
    queued.forEach((row, index) => {
      this.deps.db.setQueuePosition(row.id, index + 1)
      void this.emit(row.id, 'task.status', { taskId: row.id, status: 'queued', queuePosition: index + 1 })
    })
  }

  #launch(task: TaskRow, user: SessionUser, answersAsk = false, dm: DmTurn | null = null, group: GroupTurn | null = null): void {
    const stopNow = this.deps.db.task(task.id)?.status === 'cancelled'
    const stored = this.deps.db.user(user.id) ?? user
    this.deps.db.setTaskStatus(task.id, 'running')
    task.status = 'running'
    this.deps.analytics.track({ id: task.user_id }, 'task.started', { kind: task.kind })
    void this.emit(task.id, 'task.status', { taskId: task.id, status: 'running' })
    const runner = new TaskRunner(task, stored as UserRow, this, answersAsk, dm, group)
    this.#runners.set(group ? `${task.id}:${runner.agentUser.id}` : task.id, runner)
    const set = this.#byTask.get(task.id) ?? new Set<TaskRunner>()
    set.add(runner)
    this.#byTask.set(task.id, set)
    this.deps.metrics.activeTasks += 1
    if (stopNow || this.#stopping.delete(task.id)) runner.stop()
    void runner.start()
  }


  /** Friend chat: the Agent of the other side answers; chat never takes the work quota. */
  #dmLaunch(task: TaskRow, agentUser: UserRow, dm: DmTurn): void {
    if (!this.#draining) {
      this.#launch(task, toSessionUser(agentUser), false, dm)
      return
    }
    this.deps.db.setTaskStatus(task.id, 'queued')
    task.status = 'queued'
    this.#enqueue(task, task.user_id)
  }

  /** The Agent that answers the last human line of a friend chat, if it still exists. */
  #dmAgent(task: TaskRow): { dm: DmRow; last: MessageRow; agentUser: UserRow } | null {
    const dm = this.deps.db.dmByTask(task.id)
    if (!dm) return null
    const last = this.deps.db.messages(task.id).filter((row) => row.role === 'user').at(-1)
    const agentId = last?.sender_id ? this.deps.db.dmPeer(dm.id, last.sender_id) : null
    const agentUser = agentId ? this.deps.db.user(agentId) : undefined
    return last?.sender_id && agentUser && agentUser.disabled === 0 ? { dm, last, agentUser } : null
  }

  /** Starts another turn for a message that landed while the runner was ending. */
  relaunch(taskId: string): void {
    try {
      const task = this.deps.db.task(taskId)
      if (!task) return
      if (task.kind === 'friend') {
        const next = this.#dmAgent(task)
        if (next) this.#dmLaunch(task, next.agentUser, { dmId: next.dm.id, peerId: next.last.sender_id!, agentUser: next.agentUser })
        return
      }
      if (task.kind === 'group') {
        this.#groupNext(task)
        return
      }
      const user = this.deps.db.user(task.user_id)
      if (!user || user.disabled === 1) return
      this.#place(task, toSessionUser(user), this.#answersAsk.delete(task.id))
    } catch {
      // The app can close while the last runner is settling.
    }
  }


  settled(task: TaskRow, runner?: TaskRunner): void {
    this.fast.windDown(task.id)
    for (const [key, live] of this.#runners) {
      if (runner ? live === runner : live.task.id === task.id) this.#runners.delete(key)
    }
    if (runner !== undefined) this.#byTask.get(task.id)?.delete(runner)
    if ((this.#byTask.get(task.id)?.size ?? 0) === 0) this.#byTask.delete(task.id)
    this.deps.metrics.activeTasks = Math.max(0, this.deps.metrics.activeTasks - 1)
    const hook = this.#settledHooks.get(task.id)
    if (hook) {
      this.#settledHooks.delete(task.id)
      try {
        hook(task)
      } catch {
        // A notification failure must not stall the queue.
      }
    }
    if (task.kind === 'group') {
      this.#groupNext(task)
      this.#pump(task.user_id)
      return
    }
    this.#pump(task.user_id)
  }

  /** Runs once when the task reaches a final state (done/failed/cancelled). */
  onSettled(taskId: string, hook: (task: TaskRow) => void): void {
    this.#settledHooks.set(taskId, hook)
  }

  #pump(userId: string): void {
    if (this.#draining) return
    try {
      const user = this.deps.db.user(userId)
      if (!user || user.disabled === 1) return
      while (this.#working(userId) < this.#quota(userId)) {
        const cards = this.deps.db.activeCardCount(userId)
        const next = this.deps.db
          .queuedTasks()
          .filter((row) => row.user_id === userId)
          .find((row) => row.kind !== 'task' || cards < this.deps.config.maxRunningTaskCards)
        if (!next) break
        if (next.kind === 'friend') {
          const turn = this.#dmAgent(next)
          if (!turn) {
            this.deps.db.setTaskStatus(next.id, 'done')
            next.status = 'done'
            continue
          }
          this.#dmLaunch(next, turn.agentUser, { dmId: turn.dm.id, peerId: turn.last.sender_id!, agentUser: turn.agentUser })
          if (!this.busy(next.id)) break
        } else if (next.kind === 'group') {
          if (!this.#groupNext(next)) break
        } else {
          this.#launch(next, toSessionUser(user), this.#answersAsk.delete(next.id))
        }
        this.#answersAsk.delete(next.id)
        this.#renumber(userId)
      }
    } catch {
      // The app can close while the last runner is settling.
    }
  }
  busy(taskId: string): boolean {
    return (this.#byTask.get(taskId)?.size ?? 0) > 0
  }

  /** A burst is waiting for the keyboard to go quiet before it starts. */
  holding(taskId: string): boolean {
    return this.#held.has(taskId)
  }

  /** Live runners of one task; group chats can have one per answering Agent. */
  #runnersOf(taskId: string): TaskRunner[] {
    return [...(this.#byTask.get(taskId) ?? [])]
  }

  /** How many other Agents are still answering this task. */
  groupSiblings(taskId: string, runner: TaskRunner): number {
    return this.#runnersOf(taskId).filter((other) => other !== runner).length
  }

  /** The first live runner, for paths with a single answering Agent. */
  #runnerOf(taskId: string): TaskRunner | undefined {
    return this.#byTask.get(taskId)?.values().next().value
  }

  /**
   * A bare "stop": aborts every live turn on the task and says where it caught
   * them. Answers false when nothing was running.
   */
  async #stopWithWords(task: TaskRow, roundId?: string): Promise<boolean> {
    const runners = this.#runnersOf(task.id)
    if (runners.length === 0) return false
    const where = runners.map((runner) => runner.activity()).find((part) => part !== null)
    for (const runner of runners) runner.stop('用户叫停')
    const id = randomUUID()
    const text = where ? `停了，刚才${where}。` : '停了。'
    this.deps.db.addMessage({
      id,
      taskId: task.id,
      role: 'assistant',
      text,
      ...(roundId ? { roundId } : {}),
      seq: this.deps.db.nextMessageSeq(task.id),
      ...(runners[0] ? { senderId: runners[0].agentUser.id } : {}),
    })
    await this.emit(task.id, 'message.assistant', { taskId: task.id, messageId: id, state: 'start' })
    await this.emit(task.id, 'task.token', { taskId: task.id, messageId: id, text })
    await this.emit(task.id, 'message.assistant', { taskId: task.id, messageId: id, state: 'end' })
    return true
  }

  /** Tells the UI the message reached an Agent. */
  async #markSeen(task: TaskRow, messageId: string, agentId: string, since: number): Promise<void> {
    await this.emit(task.id, 'message.seen', { taskId: task.id, messageId, agentId })
    this.deps.analytics.track({ id: task.user_id }, 'chat.seen', { kind: messageKind(task), ms: Date.now() - since })
  }

  /**
   * Hands a burst straight to a live turn, or starts one once the keyboard is
   * quiet. A burst starts at the latest four seconds after its first message.
   */
  #deliver(task: TaskRow, messageId: string, typing: boolean | undefined, start: () => void): void {
    const startNow = (): void => {
      if (this.busy(task.id)) {
        this.#handToTurns(task, [messageId])
        return
      }
      start()
    }
    if (this.busy(task.id) && !this.#held.has(task.id)) {
      // A live turn takes it now; the burst window is only for starting one.
      this.#handToTurns(task, [messageId])
      return
    }
    const held = this.#held.get(task.id)
    if (held) {
      held.messages.push(messageId)
      if (typing === true && !held.extended) this.#extend(task, held)
      return
    }
    const entry = { timer: setTimeout(() => {
      this.#held.delete(task.id)
      if (this.deps.db.open) startNow()
    }, typing === true ? BURST_WAIT_MS : BURST_HINT_MS), messages: [messageId], extended: typing === true }
    entry.timer.unref()
    this.#held.set(task.id, entry)
  }

  /** Gives messages to every live turn and offers each to the foreground. */
  #handToTurns(task: TaskRow, messageIds: string[]): void {
    for (const runner of this.#runnersOf(task.id)) {
      for (const id of messageIds) {
        if (runner.group?.messageId === id) continue
        const entry = runner.interject(id)
        this.fast.schedule(task, runner.agentUser, id, runner, entry)
      }
    }
  }

  /** Promotes a lone message's short wait to the full burst window. */
  #extend(task: TaskRow, held: { timer: NodeJS.Timeout; messages: string[]; extended: boolean }): void {
    clearTimeout(held.timer)
    held.extended = true
    held.timer = setTimeout(() => {
      this.#held.delete(task.id)
      if (!this.deps.db.open) return
      if (this.busy(task.id)) this.#handToTurns(task, held.messages)
      else this.relaunch(task.id)
    }, BURST_WAIT_MS)
    held.timer.unref()
  }

  /** Typing state of a person in this chat; an empty box releases a held burst. */
  typing(user: SessionUser, taskId: string, hasText: boolean): void {
    const task = this.owned(taskId, user, 'write')
    void this.emit(taskId, 'chat.typing', { taskId, userId: user.id, hasText })
    if (hasText) {
      const waiting = this.#held.get(taskId)
      if (waiting && !waiting.extended) this.#extend(task, waiting)
      return
    }
    const held = this.#held.get(taskId)
    if (!held) return
    clearTimeout(held.timer)
    this.#held.delete(task.id)
    if (this.busy(task.id)) {
      this.#handToTurns(task, held.messages)
      return
    }
    this.relaunch(task.id)
  }

  /** Whose Agent is running on this task right now, if any. */
  typingAgent(taskId: string): string | null {
    return this.#runnerOf(taskId)?.agentUser.id ?? null
  }

  /** Every Agent about to answer in a group: the live one and the queued ones. */
  typingAgents(taskId: string): string[] {
    const live = this.#runnersOf(taskId).map((runner) => runner.agentUser.id)
    const queued = (this.#groupQueue.get(taskId) ?? []).map((turn) => turn.agentUser.id)
    return [...new Set([...live, ...queued])]
  }

  /** Creates the task behind a new friend chat; both sides get a member row. */
  createDm(owner: SessionUser, friend: SessionUser): { dmId: string; taskId: string } {
    const dmId = randomUUID()
    const taskId = randomUUID()
    const title = (friend.displayName || friend.username).slice(0, this.deps.config.titleMaxChars)
    this.deps.db.createTask({ id: taskId, userId: owner.id, kind: 'friend', title, prompt: '', status: 'done' })
    this.deps.db.addDm(dmId, taskId)
    this.deps.db.addDmMember(dmId, owner.id, friend.id)
    this.deps.db.addDmMember(dmId, friend.id, owner.id)
    return { dmId, taskId }
  }

  /**
   * A message in a friend chat. The sender answers by hand for a while; the
   * other side's Agent replies unless they are also answering by hand.
   */
  async dmSay(dm: DmRow, sender: SessionUser, text: string, attachments?: string[], launch = true, clientId?: string, typing?: boolean): Promise<{ mode: 'interjected' | 'launched' | 'held'; roundId: string; duplicate?: boolean }> {
    const db = this.deps.db
    const task = db.task(dm.task_id)
    const peerId = db.dmPeer(dm.id, sender.id)
    const peer = peerId ? db.user(peerId) : undefined
    if (!task || !peer) throw new HttpError(404, 'not_found', '私聊不见了')
    if (clientId) {
      const existing = db.messageByClient(task.id, clientId)
      if (existing) return { mode: 'held', roundId: existing.round_id ?? '', duplicate: true }
    }
    const at = Date.now()
    const id = randomUUID()
    db.createRound(id, task.id)
    db.addMessage({
      id,
      taskId: task.id,
      role: 'user',
      text,
      ...(attachments?.length ? { attachments } : {}),
      roundId: id,
      seq: db.nextMessageSeq(task.id),
      senderId: sender.id,
      ...(clientId ? { clientId } : {}),
    })
    // Decide from the state before this message: a quick burst only wakes one side.
    const held = (db.dmMember(dm.id, peer.id)?.takeover_until ?? 0) > Date.now() || peer.disabled === 1
    db.setDmTakeover(dm.id, sender.id, Date.now() + DM_TAKEOVER_MS)
    await this.emit(task.id, 'round.started', { taskId: task.id, roundId: id })
    await this.emit(task.id, 'message.user', {
      taskId: task.id,
      messageId: id,
      text,
      senderId: sender.id,
      ...(attachments?.length ? { attachments } : {}),
      ...(clientId ? { clientId } : {}),
    })
    if (launch) await this.#markSeen(task, id, peer.id, at)
    const runner = this.#runnerOf(task.id)
    if (runner) {
      if (runner.agentUser.id === sender.id) {
        // I am taking over from my own Agent: it must not keep talking.
        runner.stop('本人接手')
        if (held || !launch) {
          this.setStatus(task, 'waiting_user')
          return { mode: 'held', roundId: id }
        }
        // Wake the peer's Agent once my runner has really settled: settling
        // writes its final status after this message returns.
        this.onSettled(task.id, () => {
          const next = this.#dmAgent(task)
          if (!next) return
          // The aborted turn settled as cancelled; this wake is a fresh start.
          this.deps.db.setTaskStatus(task.id, 'running')
          this.#dmLaunch(task, next.agentUser, { dmId: next.dm.id, peerId: next.last.sender_id!, agentUser: next.agentUser })
        })
        return { mode: 'held', roundId: id }
      }
      if (!held && launch && runner.agentUser.id !== sender.id && STOP_WORD.test(text) && await this.#stopWithWords(task, id)) {
        return { mode: 'interjected', roundId: id }
      }
      if (!held && launch) {
        const entry = runner.interject(id)
        this.fast.schedule(task, runner.agentUser, id, runner, entry)
      } else this.setStatus(task, 'waiting_user')
      return { mode: held || !launch ? 'held' : 'interjected', roundId: id }
    }
    if (held || !launch) {
      this.setStatus(task, 'waiting_user')
      return { mode: 'held', roundId: id }
    }
    this.#deliver(task, id, typing, () => {
      this.#dmLaunch(task, peer, { dmId: dm.id, peerId: sender.id, agentUser: peer })
    })
    return { mode: 'launched', roundId: id }
  }

  /** A server-written line from the Agent (quota notices), in the same round. */
  async dmNotice(taskId: string, dmId: string, text: string, roundId?: string, agentId?: string): Promise<void> {
    const db = this.deps.db
    const task = db.task(taskId)
    if (!task || task.kind !== 'friend' || !db.dmById(dmId)) return
    const id = randomUUID()
    db.addMessage({ id, taskId: task.id, role: 'assistant', text, ...(roundId ? { roundId } : {}), ...(agentId ? { senderId: agentId } : {}), seq: db.nextMessageSeq(task.id) })
    await this.emit(task.id, 'message.assistant', { taskId: task.id, messageId: id, state: 'start' })
    await this.emit(task.id, 'task.token', { taskId: task.id, messageId: id, text })
    await this.emit(task.id, 'message.assistant', { taskId: task.id, messageId: id, state: 'end' })
  }

  /** "交回给 Agent": drop my takeover and answer whatever is still unanswered. */
  dmHandback(dm: DmRow, user: SessionUser): boolean {
    const db = this.deps.db
    db.setDmTakeover(dm.id, user.id, 0)
    const task = db.task(dm.task_id)
    if (!task) return false
    const rows = db.messages(task.id)
    const lastPeer = rows.findLastIndex((row) => row.role === 'user' && row.sender_id !== user.id)
    if (lastPeer < 0 || rows.slice(lastPeer + 1).some((row) => row.role === 'assistant')) {
      if (task.status === 'waiting_user') this.setStatus(task, 'done')
      return false
    }
    const peerId = db.dmPeer(dm.id, user.id)
    if (!peerId) return false
    const agentUser = db.user(user.id)
    if (!agentUser) return false
    this.#dmLaunch(task, agentUser, { dmId: dm.id, peerId, agentUser })
    return true
  }

  /** Stops the Agent of `agentId` if it is the one currently answering. */
  dmStopAgent(dm: DmRow, agentId: string): boolean {
    const task = this.deps.db.task(dm.task_id)
    const runner = task ? this.#runnerOf(task.id) : undefined
    if (!task || !runner || runner.agentUser.id !== agentId) return false
    runner.stop('拿给本人回复')
    this.setStatus(task, 'waiting_user')
    return true
  }

  /** Creates the task and group rows; the creator joins, invitees wait. */
  createGroup(owner: SessionUser, name: string, members: { id: string }[]): { groupId: string; taskId: string } {
    const groupId = randomUUID()
    const taskId = randomUUID()
    const title = name.slice(0, this.deps.config.titleMaxChars)
    this.deps.db.createTask({ id: taskId, userId: owner.id, kind: 'group', title, prompt: '', status: 'done' })
    this.deps.db.addGroup(groupId, taskId, name, owner.id)
    this.deps.db.addGroupMember(groupId, owner.id, 'owner', true, Date.now())
    for (const member of members) this.deps.db.addGroupMember(groupId, member.id, 'member', false)
    this.deps.db.markTaskRead(owner.id, taskId)
    return { groupId, taskId }
  }

  /**
   * A human message in a group. Mentions are queued one Agent at a time; the
   * message itself never wakes anyone while the group is muted.
   */
  async groupSay(group: GroupRow, sender: SessionUser, text: string, mentionIds: string[], attachments?: string[], clientId?: string, typing?: boolean): Promise<{ muted: boolean; mentions: string[]; duplicate?: boolean }> {
    const db = this.deps.db
    const task = db.task(group.task_id)
    if (!task) throw new HttpError(404, 'not_found', '群不见了')
    if (clientId) {
      const existing = db.messageByClient(task.id, clientId)
      if (existing) return { muted: false, mentions: [], duplicate: true }
    }
    const at = Date.now()
    const id = randomUUID()
    const roundId = randomUUID()
    db.createRound(roundId, task.id)
    db.addMessage({
      id,
      taskId: task.id,
      role: 'user',
      text,
      ...(attachments?.length ? { attachments } : {}),
      roundId,
      seq: db.nextMessageSeq(task.id),
      senderId: sender.id,
      ...(clientId ? { clientId } : {}),
    })
    db.markTaskRead(sender.id, task.id)
    this.#groupChain.set(task.id, 0)
    await this.emit(task.id, 'round.started', { taskId: task.id, roundId })
    await this.emit(task.id, 'message.user', {
      taskId: task.id,
      messageId: id,
      text,
      senderId: sender.id,
      ...(attachments?.length ? { attachments } : {}),
      ...(clientId ? { clientId } : {}),
    })
    const name = sender.displayName || sender.username
    db.finishRound(roundId, 'done', { tools: 0, durationMs: 0, ok: true })
    const mentions: string[] = []
    for (const userId of mentionIds) {
      const member = db.groupMember(group.id, userId)
      const user = member?.joined === 1 ? db.user(userId) : undefined
      if (user && user.disabled === 0) mentions.push(user.id)
    }
    for (const row of db.groupMembers(group.id, true)) {
      if (row.user_id === sender.id) continue
      if (this.deps.isViewing?.(task.id, row.user_id)) continue
      const called = mentions.includes(row.user_id)
      db.addNotification({
        id: randomUUID(),
        userId: row.user_id,
        kind: 'group_message',
        title: called ? `${name} 在「${group.name}」里叫了你的噜噜` : `${name} 在「${group.name}」里说话`,
        body: text.slice(0, 120),
        taskId: task.id,
        groupId: group.id,
        dedupeKey: `group:${group.id}`,
      })
    }
    if (!mentions.length || group.muted === 1) {
      if (group.muted !== 1 && this.busy(task.id)) this.#handToTurns(task, [id])
      return { muted: group.muted === 1, mentions }
    }
    const queue = this.#groupQueue.get(task.id) ?? []
    for (const userId of mentions) {
      const agentUser = db.user(userId)
      if (!agentUser || agentUser.disabled === 1) continue
      queue.push({ groupId: group.id, messageId: id, agentUser })
    }
    this.#groupQueue.set(task.id, queue)
    for (const turn of queue) if (turn.messageId === id) await this.#markSeen(task, id, turn.agentUser.id, at)
    if (STOP_WORD.test(text) && await this.#stopWithWords(task, roundId)) {
      this.#groupNext(task)
      return { muted: false, mentions }
    }
    this.#deliver(task, id, typing, () => {
      this.#groupNext(task)
    })
    if (this.busy(task.id)) this.#renumber(task.user_id)
    return { muted: false, mentions }
  }

  /**
   * A finished lulu reply: wake up to two joined lulus it named by code, unless
   * the group is muted or lulus have already taken three rounds in a row.
   */
  async groupWake(group: GroupTurn, task: TaskRow, roundId: string): Promise<void> {
    const db = this.deps.db
    const row = db.groupById(group.groupId)
    if (!row || row.muted === 1) return
    const said = db.messages(task.id).filter((message) => message.role === 'assistant' && message.round_id === roundId)
    const text = said.map((message) => message.text).join('\n')
    const targets: string[] = []
    for (const match of text.matchAll(/@\[(?:user|lulu):([^\]]+)\]/g)) {
      const userId = match[1]!
      if (userId === group.agentUser.id || targets.includes(userId)) continue
      const member = db.groupMember(group.groupId, userId)
      const person = member?.joined === 1 ? db.user(userId) : undefined
      if (person && person.disabled === 0) targets.push(person.id)
    }
    if (targets.length === 0) return
    const chain = this.#groupChain.get(task.id) ?? 0
    if (chain >= GROUP_LULU_CHAIN_MAX) return
    this.#groupChain.set(task.id, chain + 1)
    const trigger = said.at(-1)
    const queue = this.#groupQueue.get(task.id) ?? []
    for (const userId of targets.slice(0, GROUP_MAX_MENTIONS)) {
      const agentUser = db.user(userId)!
      queue.push({ groupId: group.groupId, messageId: trigger?.id ?? group.messageId, agentUser })
      db.addNotification({
        id: randomUUID(),
        userId,
        kind: 'group_message',
        title: `${luluLabel(group.agentUser.display_name.trim() || group.agentUser.username, db.ensureAgent(group.agentUser.id).name)} 在「${row.name}」里叫了你的噜噜`,
        body: text.slice(0, 120),
        taskId: task.id,
        groupId: group.groupId,
        dedupeKey: `group:${group.groupId}`,
      })
    }
    this.#groupQueue.set(task.id, queue)
    for (const userId of targets.slice(0, GROUP_MAX_MENTIONS)) {
      await this.#markSeen(task, trigger?.id ?? group.messageId, userId, trigger?.created_at ?? Date.now())
    }
    if (!this.busy(task.id)) this.#groupNext(task)
    else this.#renumber(task.user_id)
  }

  /** A server-written line in a group, kept out of every Agent's voice. */
  async groupNotice(taskId: string, groupId: string, text: string, roundId?: string): Promise<void> {
    const db = this.deps.db
    const task = db.task(taskId)
    if (!task || task.kind !== 'group' || !db.groupById(groupId)) return
    const id = randomUUID()
    db.addMessage({ id, taskId, role: 'assistant', text, ...(roundId ? { roundId } : {}), seq: db.nextMessageSeq(taskId) })
    await this.emit(taskId, 'message.assistant', { taskId, messageId: id, state: 'start' })
    await this.emit(taskId, 'task.token', { taskId, messageId: id, text })
    await this.emit(taskId, 'message.assistant', { taskId, messageId: id, state: 'end' })
  }

  /** Mute stops the answering Agent right away and drops turns still queued. */
  groupMute(group: GroupRow): { stopped: boolean } {
    const task = this.deps.db.task(group.task_id)
    if (task) this.#groupQueue.delete(task.id)
    const runners = task ? this.#runnersOf(task.id) : []
    for (const runner of runners) runner.stop('group muted')
    return { stopped: runners.length > 0 }
  }

  /**
   * Starts the next queued @ turn when a slot is free. `false` means nothing
   * started: the task either stays queued or has no turns left.
   */
  #groupNext(task: TaskRow): boolean {
    const queue = this.#groupQueue.get(task.id)
    const group = this.deps.db.groupByTask(task.id)
    if (!group || group.muted === 1 || !queue?.length) {
      this.#groupQueue.delete(task.id)
      if ((task.status === 'queued' || task.status === 'running') && !this.busy(task.id)) this.setStatus(task, 'done')
      return false
    }
    if (this.#draining) {
      if (task.status !== 'queued') {
        this.deps.db.setTaskStatus(task.id, 'queued')
        task.status = 'queued'
        this.#enqueue(task, task.user_id)
      }
      return false
    }
    let started = false
    while (queue.length > 0) {
      const turn = queue.shift()!
      if (!this.deps.db.user(turn.agentUser.id) || turn.agentUser.disabled === 1) continue
      turn.roundId = randomUUID()
      this.deps.db.createRound(turn.roundId, task.id, turn.agentUser.id)
      this.#launch(task, toSessionUser(turn.agentUser), false, null, turn)
      started = true
    }
    this.#groupQueue.delete(task.id)
    return started
  }

  #notify(task: TaskRow, kind: 'done' | 'failed' | 'waiting_user'): void {
    if (!this.deps.db.open) return
    if (kind !== 'waiting_user' && this.#settledHooks.has(task.id)) return // the scheduler has its own wording
    if (task.kind === 'friend' || task.kind === 'group') return
    if (this.deps.isViewing?.(task.id, task.user_id)) return
    this.deps.notify?.(task, kind)
  }


  setStatus(
    task: TaskRow,
    status: TaskStatus,
    options: {
      usage?: { inputTokens: number; outputTokens: number }
      message?: string
      category?: ErrorCategory
      interruptedBy?: string | null
      modelSource?: 'platform' | 'own'
    } = {},
  ): void {
    const before = task.status
    if (this.deps.db.open) {
      this.deps.db.setTaskStatus(task.id, status, {
        ...(status === 'failed' && options.message ? { errorCategory: options.category ?? 'tool_failed', errorMessage: options.message } : {}),
        ...(status === 'interrupted' && options.message
          ? {
              errorCategory: options.category ?? 'upstream_timeout',
              errorMessage: options.message,
              interruptedBy: options.interruptedBy ?? null,
            }
          : {}),
      })
     }
    task.status = status
    if (['done', 'waiting_user', 'failed', 'interrupted'].includes(status) && this.deps.db.open) {
      const fresh = this.deps.db.task(task.id) ?? task
      settleProgress(this.deps.db, fresh)
    }
    if (status === 'done' && before !== 'done') {
      this.deps.analytics.track({ id: task.user_id }, 'task.finished', { kind: task.kind, durationMs: Date.now() - task.created_at })
      void this.emit(task.id, 'task.status', { taskId: task.id, status })
      void this.emit(task.id, 'task.finished', { taskId: task.id, usage: options.usage ?? { inputTokens: 0, outputTokens: 0 }, modelSource: options.modelSource ?? 'platform' })
      this.deps.metrics.tasksSucceeded += 1
    }
    if (status === 'waiting_user' && before !== 'waiting_user') {
      this.deps.analytics.track({ id: task.user_id }, 'task.waiting', { kind: task.kind, durationMs: Date.now() - task.created_at })
      void this.emit(task.id, 'task.status', { taskId: task.id, status })
    }
    // Failure paths that settle through here (quota, model resolution) still
    // owe the stream a terminal status; `fail()` reports the rich error itself.
    if (status === 'failed' && before !== 'failed') {
      this.deps.analytics.track({ id: task.user_id }, 'task.failed', { kind: task.kind, durationMs: Date.now() - task.created_at, cause: options.category ?? 'unknown' })
      void this.emit(task.id, 'task.status', { taskId: task.id, status, ...(options.message ? { detail: options.message.slice(0, 500) } : {}) })
    }
    if (status === 'interrupted') {
      void this.emit(task.id, 'task.status', { taskId: task.id, status, detail: options.message })
    }
    if (status === 'cancelled') {
      void this.emit(task.id, 'task.status', { taskId: task.id, status, detail: options.message })
      this.deps.metrics.tasksCancelled += 1
    }
    if (status === 'waiting_user') this.#armStale()
    if (status === 'done' || status === 'waiting_user') this.#notify(task, status)
  }

  /** The upstream stalled: stop here, keep the workspace, allow continue. */
  interrupt(task: TaskRow, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error)
    if (this.deps.db.open) {
      this.deps.db.setTaskStatus(task.id, 'interrupted', {
        errorCategory: 'upstream_timeout',
        errorMessage: message.slice(0, 2_000),
      })
    }
    task.status = 'interrupted'
    void this.emit(task.id, 'task.status', {
      taskId: task.id,
      status: 'interrupted',
      detail: '模型或网络太久没回话，先停了下来；点“接着做”会接着往下做，不用重打。',
    })
    this.#notify(task, 'failed')
  }

  notifyInterrupted(task: TaskRow): void {
    this.#notify(task, 'failed')
  }

  fail(task: TaskRow, error: unknown, forced?: ErrorCategory): void {
    const category = forced ?? classifyError(error)
    const message = error instanceof Error ? error.message : String(error)
    if (this.deps.db.open) this.deps.db.setTaskStatus(task.id, 'failed', { errorCategory: category, errorMessage: message.slice(0, 2_000) })
    task.status = 'failed'
    void this.emit(task.id, 'task.status', { taskId: task.id, status: 'failed', detail: message.slice(0, 500) })
    void this.emit(task.id, 'task.failed', { taskId: task.id, message: message.slice(0, 2_000), category })
    this.deps.metrics.tasksFailed += 1
    this.deps.analytics.track({ id: task.user_id }, 'task.failed', { kind: task.kind, durationMs: Date.now() - task.created_at, cause: category })
    this.#notify(task, 'failed')
  }

  /**
   * Tasks are readable by their owner, ops and project members; only the
   * owner, ops and project editors may change them.
   */
  owned(taskId: string, user: SessionUser, mode: 'read' | 'write' = 'read'): TaskRow {
    const task = this.deps.db.task(taskId)
    if (!task) throw new HttpError(404, 'not_found', 'task not found')
    const dm = task.kind === 'friend' ? this.deps.db.dmByTask(task.id) : undefined
    const member = dm ? this.deps.db.dmMember(dm.id, user.id) : undefined
    const group = task.kind === 'group' ? this.deps.db.groupByTask(task.id) : undefined
    const inGroup = group ? this.deps.db.groupMember(group.id, user.id)?.joined === 1 : false
    const role = task.project_id ? this.deps.db.projectRole(task.project_id, user.id) : null
    const write = user.id === 'ops' || task.user_id === user.id || member !== undefined || inGroup || role === 'owner' || role === 'edit'
    const read = write || role === 'read'
    if (!read) throw new HttpError(404, 'not_found', 'task not found')
    if (mode === 'write' && !write) throw new HttpError(403, 'read_only', '你是只读成员，不能修改或分享这个任务')
    return task
  }

  canReadTask(taskId: string, userId: string): boolean {
    const task = this.deps.db.task(taskId)
    if (!task) return false
    const dm = task.kind === 'friend' ? this.deps.db.dmByTask(task.id) : undefined
    if (dm && this.deps.db.dmMember(dm.id, userId)) return true
    const group = task.kind === 'group' ? this.deps.db.groupByTask(task.id) : undefined
    if (group && this.deps.db.groupMember(group.id, userId)?.joined === 1) return true
    if (userId === 'ops' || task.user_id === userId) return true
    return task.project_id ? this.deps.db.projectRole(task.project_id, userId) !== null : false
  }

  canWriteTask(taskId: string, userId: string): boolean {
    const task = this.deps.db.task(taskId)
    if (!task) return false
    const dm = task.kind === 'friend' ? this.deps.db.dmByTask(task.id) : undefined
    if (dm && this.deps.db.dmMember(dm.id, userId)) return true
    const group = task.kind === 'group' ? this.deps.db.groupByTask(task.id) : undefined
    if (group && this.deps.db.groupMember(group.id, userId)?.joined === 1) return true
    if (userId === 'ops' || task.user_id === userId) return true
    const role = task.project_id ? this.deps.db.projectRole(task.project_id, userId) : null
    return role === 'owner' || role === 'edit'
  }

  /** A whole dispatch batch finished; report once with conclusions and deliverables. */
  async reportChild(task: TaskRow): Promise<void> {
    if (task.kind !== 'task' || task.parent_id === null) return
    const cards = task.batch_id === null ? [task] : this.deps.db.batchCards(task.parent_id, task.batch_id)
    if (cards.length === 0 || cards.some((card) => !['done', 'failed', 'cancelled'].includes(card.status))) return
    const parent = this.deps.db.task(task.parent_id)
    if (!parent) return
    for (const card of cards) if (!claimReport(this.deps.db, card.id)) return
    if (!this.deps.db.claimBatchReport(task.batch_id ?? `single:${task.id}`, parent.id)) return
    // A proactive check that had nothing to say must not post its NO_REPLY.
    const empty = task.agent_check === 1 && (this.deps.db.messages(task.id).filter((row) => row.role === 'assistant').at(-1)?.text ?? '').includes('NO_REPLY')
    if (empty) return
    const lines = cards.map((card) => {
      if (card.status === 'cancelled') return `「${card.title}」停下了`
      if (card.status === 'failed') return `「${card.title}」没做成：${(card.error_message ?? '看看任务卡').slice(0, 180)}`
      const last = this.deps.db.messages(card.id).filter((row) => row.role === 'assistant' && row.text.trim()).at(-1)?.text.trim() ?? ''
      return `「${card.title}」做完了${last ? `：${last.slice(0, 200)}` : '。'}`
    })
    const text = `这一批 ${cards.length} 件都结束了：\n${lines.join('\n')}`
    const roundId = randomUUID()
    this.deps.db.createRound(roundId, parent.id)
    const messageId = randomUUID()
    this.deps.db.addMessage({ id: messageId, taskId: parent.id, role: 'assistant', text, roundId, seq: this.deps.db.nextMessageSeq(parent.id) })
    for (const card of cards) {
      if (card.status !== 'done') continue
      for (const item of this.deps.db.deliverables(card.id)) {
        const bubbleId = randomUUID()
        this.deps.db.addBubble({ id: bubbleId, roundId, taskId: parent.id, type: 'deliverable', deliverableId: item.id, text: item.name })
        await this.emit(parent.id, 'message.bubble', { taskId: parent.id, roundId, messageId: bubbleId, type: 'deliverable', deliverableId: item.id, text: item.name, deliverableSize: item.size, deliverableMime: item.mime })
      }
    }
    this.deps.db.finishRound(roundId, 'done', { tools: 0, durationMs: 0, ok: true })
    await this.emit(parent.id, 'task.notice', { taskId: parent.id, text })
  }

  /**
   * Records one line in the parent main chat: a new round, the text as both a
   * message (so the Agent reads it next time) and a bubble (so history shows
   * the line), plus tiles for anything the notice opens. No Agent run starts.
   */
  async #noticeMain(task: TaskRow, text: string, extra: { deliverables?: DeliverableRow[]; pages?: { id: string; title: string }[] } = {}): Promise<void> {
    if (task.parent_id === null) return
    const db = this.deps.db
    const parent = db.task(task.parent_id)
    if (!parent || parent.kind !== 'main') return
    const roundId = randomUUID()
    db.createNoticeRound(roundId, parent.id, task.id)
    const messageId = randomUUID()
    db.addMessage({ id: messageId, taskId: parent.id, role: 'assistant', text, roundId, seq: db.nextMessageSeq(parent.id) })
    const noticeId = randomUUID()
    db.addBubble({ id: noticeId, roundId, taskId: parent.id, type: 'text', text })
    db.indexBubble(noticeId)
    for (const item of extra.deliverables ?? []) {
      const id = randomUUID()
      db.addBubble({ id, roundId, taskId: parent.id, type: 'deliverable', deliverableId: item.id, text: item.name })
      await this.emit(parent.id, 'message.bubble', { taskId: parent.id, roundId, messageId: id, type: 'deliverable', deliverableId: item.id, text: item.name, deliverableSize: item.size, deliverableMime: item.mime })
    }
    for (const page of extra.pages ?? []) {
      const id = randomUUID()
      db.addBubble({ id, roundId, taskId: parent.id, type: 'page', pageId: page.id, text: page.title })
      await this.emit(parent.id, 'message.bubble', { taskId: parent.id, roundId, messageId: id, type: 'page', pageId: page.id, text: page.title })
    }
    db.finishRound(roundId, 'done', { tools: 0, durationMs: 0, ok: true })
    await this.emit(parent.id, 'task.notice', { taskId: parent.id, roundId, text, refTaskId: task.id })
  }

  /** Public wrapper for server notices from a side chat. */
  async noticeMain(task: TaskRow, text: string): Promise<void> {
    await this.#noticeMain(task, text)
  }

  /** A side round that produced files or pages tells the main chat, once. */
  async reportDelivered(task: TaskRow, roundId: string, roundStartedAt: number): Promise<void> {
    if (task.kind !== 'side' || task.parent_id === null) return
    const fresh = this.deps.db.deliverables(task.id).filter((row) => row.created_at >= roundStartedAt)
    const pages = new Map<string, string>()
    for (const bubble of this.deps.db.bubbles(roundId)) {
      if (bubble.type === 'page' && bubble.page_id) pages.set(bubble.page_id, bubble.text ?? '网页')
    }
    if (fresh.length === 0 && pages.size === 0) return
    const names = [...pages.values(), ...fresh.map((row) => row.name)]
    const title = task.title.trim() || task.prompt.replace(/\s+/g, ' ').trim().slice(0, 20) || '旁聊'
    const text = `旁聊「${title}」做好了：${names.slice(0, 3).join('、')}${names.length > 3 ? ` 等 ${names.length} 个` : ''}`
    await this.#noticeMain(task, text, {
      deliverables: fresh,
      pages: [...pages].map(([id, pageTitle]) => ({ id, title: pageTitle })),
    })
  }

  /** The user sends one side-chat reply into the main chat; once per round. */
  async toMain(user: SessionUser, taskId: string, roundId: string): Promise<{ sent: true; text: string }> {
    const db = this.deps.db
    const task = db.task(taskId)
    if (!task) throw new HttpError(404, 'not_found', 'task not found')
    if (task.user_id !== user.id && user.id !== 'ops') throw new HttpError(403, 'forbidden', '只有旁聊的主人能发到主对话')
    if (task.kind !== 'side') throw new HttpError(409, 'conflict', '只有旁聊能发到主对话')
    if (task.parent_id === null) throw new HttpError(409, 'conflict', '这个旁聊没有主对话')
    const round = db.round(roundId)
    if (!round || round.task_id !== task.id) throw new HttpError(404, 'not_found', 'round not found')
    const reply = db.messages(task.id).filter((row) => row.round_id === roundId && row.role === 'assistant' && row.text.trim() !== '').at(-1)?.text.trim()
    if (!reply) throw new HttpError(409, 'conflict', '这一轮还没有回复')
    if (!db.claimRoundToMain(roundId)) throw new HttpError(409, 'conflict', '这条已经发过主对话了')
    const title = task.title.trim() || task.prompt.replace(/\s+/g, ' ').trim().slice(0, 20) || '旁聊'
    const cut = reply.length > TO_MAIN_CHARS
    const text = `从旁聊「${title}」带回：${cut ? reply.slice(0, TO_MAIN_CHARS) : reply}${cut ? '\n去旁聊看全文' : ''}`
    await this.#noticeMain(task, text)
    await this.emit(task.id, 'message.to_main', { taskId: task.id, roundId })
    return { sent: true, text }
  }

  /** Server-written staging files become task uploads; returns workspace paths. */
  async ingestUploads(userId: string, taskId: string, entries: string[]): Promise<string[]> {
    const prepared = await this.#prepareIngest(userId, entries)
    return this.#ingest(userId, taskId, prepared)
  }

  async message(user: SessionUser, taskId: string, text: string, attachments?: string[], clientId?: string, typing?: boolean): Promise<{ queued: boolean; position?: number; messageId: string; duplicate?: boolean }> {
    const task = this.owned(taskId, user, 'write')
    // A retry after a lost response must not add the same sentence twice.
    if (clientId) {
      const existing = this.deps.db.messageByClient(taskId, clientId)
      if (existing) return { queued: false, messageId: existing.id, duplicate: true }
    }
    if (task.kind === 'friend' || task.kind === 'group') {
      throw new HttpError(409, 'conflict', task.kind === 'friend' ? '这是私聊，在聊天页里发' : '这是群聊，在群里发')
    }
    const answersAsk = task.status === 'waiting_user'
    const proactive = task.kind === 'main'
      ? this.deps.db.raw.prepare("SELECT created_at FROM notifications WHERE user_id = ? AND kind = 'agent_check' AND created_at > ? ORDER BY created_at DESC LIMIT 1").get(task.user_id, Date.now() - 7 * 86_400_000) as { created_at: number } | undefined
      : undefined
    attachments = attachments?.map(normalizeUpload).filter((file): file is string => file !== undefined)
    const at = Date.now()
    const id = randomUUID()
    this.deps.db.createRound(id, taskId)
    try {
      this.deps.db.addMessage({
        id,
        taskId,
        role: 'user',
        text,
        ...(attachments?.length ? { attachments } : {}),
        roundId: id,
        seq: this.deps.db.nextMessageSeq(taskId),
        ...(clientId ? { clientId } : {}),
      })
    } catch (failure) {
      // Two retries can race past the lookup above; the unique index settles it.
      const raced = clientId ? this.deps.db.messageByClient(taskId, clientId) : undefined
      if (!raced) throw failure
      return { queued: false, messageId: raced.id, duplicate: true }
    }
    await this.emit(taskId, 'round.started', { taskId, roundId: id })
    if (task.kind === 'main' && this.deps.db.userMessageCount(taskId) === 1) {
      await this.deps.agentState.react(taskId, user.id, 'greet')
    }
    await this.emit(taskId, 'message.user', {
      taskId,
      messageId: id,
      text,
      ...(attachments?.length ? { attachments } : {}),
      ...(clientId ? { clientId } : {}),
    })
    const kind = task.kind === 'main' ? 'main' : task.kind === 'side' ? 'side' : task.kind
    this.deps.analytics.track(user, 'message.sent', { kind, chars: text.length, ...(proactive ? { afterProactiveMs: Date.now() - proactive.created_at } : {}) })
    const firstMain = task.kind === 'main' && (this.deps.db.raw.prepare("SELECT COUNT(*) AS n FROM messages WHERE task_id = ? AND role = 'user'").get(taskId) as { n: number }).n === 1
    if (firstMain) this.deps.analytics.track(user, 'onboarding.step', { step: 'first_message' })
    if (proactive) this.deps.analytics.track(user, 'lulu.replied', { delayMs: Date.now() - proactive.created_at })
    const live = this.busy(taskId) || (CHAT_KINDS[task.kind] === true && !this.#draining)
    this.deps.db.setTaskStatus(taskId, live ? 'running' : 'queued')
    void this.#warmSandbox(task, user)
    await this.#markSeen(task, id, task.user_id, at)
    if (STOP_WORD.test(text)) {
      void this.emit(task.id, 'log', { level: 'warn', message: `停：runners=${this.#runnersOf(task.id).length} busy=${this.busy(task.id)} status=${task.status}` })
      if (await this.#stopWithWords(task, id)) return { queued: false, messageId: id }
    }
    this.#deliver(task, id, typing, () => {
      this.#place(task, user, answersAsk)
    })
    return { queued: false, messageId: id }
  }

  /** Starts the same request again in a fresh workspace, carrying every upload. */
  async retry(user: SessionUser, taskId: string): Promise<TaskRow> {
    const source = this.owned(taskId, user, 'write')
    const files = new Set<string>()
    for (const row of this.deps.db.messages(taskId)) {
      if (row.role !== 'user') continue
      for (const file of parseAttachments(row.attachments)) {
        if (file.startsWith('uploads/')) files.add(file)
      }
    }
    return this.create(
      user,
      { prompt: source.prompt, ...(source.project_id ? { projectId: source.project_id } : {}) },
      { inheritFrom: { taskId, ownerId: source.user_id, files: [...files] } },
    )
  }

  /** Cancel queued cards first, then stop runners, so settling turns do not launch another. */
  stopCards(user: SessionUser): number {
    const active = this.deps.db.taskCards(user.id).filter((task) => ['queued', 'running', 'waiting_user'].includes(task.status))
    for (const task of active.filter((task) => task.status === 'queued')) this.stop(user, task.id)
    for (const task of active.filter((task) => task.status !== 'queued')) this.stop(user, task.id)
    return active.length
  }

  stop(user: SessionUser, taskId: string): void {
    const task = this.owned(taskId, user, 'write')
    const runners = this.#runnersOf(taskId)
    if (runners.length > 0) {
      this.deps.analytics.track(user, 'task.stopped', { kind: task.kind, durationMs: Date.now() - task.created_at, where: task.status === 'waiting_user' ? 'waiting' : 'running' })
      this.fast.stopAll(taskId)
      for (const runner of runners) runner.stop()
      // The run may already have settled to waiting_user; its runner lingers
      // until the turn's finally, so the abort alone would leave it waiting.
      const fresh = this.deps.db.task(taskId)
      if (fresh?.status === 'waiting_user') {
        this.setStatus(fresh, 'cancelled', { message: 'cancelled while waiting for an answer' })
        void this.reportChild(this.deps.db.task(taskId) ?? fresh).catch(() => undefined)
      }
      return
    }
    const held = this.#held.get(taskId)
    if (held) {
      clearTimeout(held.timer)
      this.#held.delete(taskId)
      const round = this.deps.db.latestRunningRound(taskId)
      if (round) {
        const summary = { tools: 0, durationMs: Date.now() - round.started_at, ok: false, category: 'stopped_by_user' as const }
        this.deps.db.finishRound(round.id, 'cancelled', summary)
        void this.emit(taskId, 'round.finished', { taskId, roundId: round.id, status: 'cancelled', ...summary })
      }
      this.setStatus(task, 'cancelled', { message: 'cancelled before start' })
      void this.reportChild(this.deps.db.task(taskId) ?? task).catch(() => undefined)
      return
    }
    if (task.status === 'running') {
      // A burst's timer fired just before the stop: the launch is imminent.
      this.#stopping.add(taskId)
      return
    }
    if (task.status === 'queued') {
      this.deps.analytics.track(user, 'task.stopped', { kind: task.kind, durationMs: Date.now() - task.created_at, where: 'queued' })
      this.setStatus(task, 'cancelled', { message: 'cancelled before start' })
      this.#renumber(user.id)
      void this.reportChild(this.deps.db.task(taskId) ?? task).catch(() => undefined)
      return
    }
    if (task.status === 'waiting_user') {
      this.deps.analytics.track(user, 'task.stopped', { kind: task.kind, durationMs: Date.now() - task.created_at, where: 'waiting' })
      this.setStatus(task, 'cancelled', { message: 'cancelled while waiting for an answer' })
      void this.reportChild(this.deps.db.task(taskId) ?? task).catch(() => undefined)
    }
  }

  async share(user: SessionUser, taskId: string): Promise<string> {
    // Read-only project members may look, but a link they create would outlive
    // their membership; only writers can mint one. Each creator keeps their
    // own token so one member leaving does not kill everyone else's link.
    const task = this.owned(taskId, user, 'write')
    const existing = this.deps.db.shareByTaskAndCreator(taskId, user.id)
    if (existing) return existing
    const token = randomUUID().replaceAll('-', '').slice(0, 24)
    this.deps.db.share(token, taskId, user.id)
    return token
  }

  unshare(user: SessionUser, taskId: string, all = false): void {
    const task = this.owned(taskId, user, 'write')
    if (all && (user.id === 'ops' || task.user_id === user.id)) this.deps.db.deleteShare(taskId)
    else this.deps.db.deleteShareByCreator(taskId, user.id)
  }

  async preview(user: SessionUser, taskId: string, file?: string, origin?: string): Promise<{ url: string; expiresAt: string }> {
    this.owned(taskId, user)
    const normalized = (await import('./preview.js')).normalizePublicFile(file)
    let publicFile: string
    try {
      publicFile = await this.deps.paths.resolveReal(taskId === '' ? user.id : this.deps.db.task(taskId)!.user_id, taskId, `public/${normalized}`)
    } catch (error) {
      if (error instanceof PathEscapeError) throw new HttpError(409, 'conflict', `public/${normalized} 指向任务目录外面（符号链接）`)
      throw error
    }
    const info = await stat(publicFile).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(409, 'conflict', `public/${normalized} does not exist`)
    const published = await this.deps.preview.publish(this.deps.db.task(taskId)!.user_id, taskId)
    const network = grantedNetworkOrigins(this.deps.db.raw, published.page.id, user.id)
    const { url, expiresAt } = this.deps.preview.pageUrl(published.page.id, normalized, user.id, origin, network)
    await this.emit(taskId, 'preview.ready', { taskId, pageId: published.page.id, pageVersion: published.version, title: published.page.title, url, path: `/${normalized}`, expiresAt })
    return { url, expiresAt: new Date(expiresAt).toISOString() }
  }

  readonly #warmed = new Map<string, number>()

  /**
   * Best-effort warm-up driven by the page opening or by sending: make the task
   * directory and claim an L1 container so a later tool call does not start one.
   * At most once per task per 5 s (a turn ending destroys the container, so a
   * long window would leave the next send cold). Containers are reaped by
   * sandboxd's own idle timer (3 min pause, 15 min destroy) when untouched.
   */
  /** Fire-and-forget variant used on send so the container is up before a tool needs it. */
  async #warmSandbox(task: TaskRow, user: SessionUser): Promise<void> {
    await this.warm(user, task.id, { skipRunner: true }).catch(() => undefined)
  }

  async warm(user: SessionUser, taskId: string, options: { skipRunner?: boolean } = {}): Promise<{ warmed: boolean; queued?: boolean }> {
    const task = this.owned(taskId, user, 'read')
    if (!options.skipRunner && this.#runners.has(task.id)) return { warmed: true }
    const last = this.#warmed.get(task.id) ?? 0
    if (Date.now() - last < 5_000) return { warmed: false }
    if (this.#warmed.size > 2_000) this.#warmed.clear()
    this.#warmed.set(task.id, Date.now())
    if (this.deps.storage) await this.deps.storage.createTask(task.user_id, task.id)
    else await this.deps.paths.ensure(task.user_id, task.id)
    try {
      const acquired = await this.deps.exec.acquire(task.id, user.id, 'L1', 0, task.user_id)
      return acquired.status === 'ready' ? { warmed: true } : { warmed: false, queued: true }
    } catch {
      // Warming is opportunistic: a sandbox that cannot start now must not fail the page.
      return { warmed: false }
    }
  }

  /**
   * Task metadata plus the newest page of messages; older pages come with
   * `before`. `liveFrom` is the seq a fresh client must replay from: the
   * oldest round still running, else the journal head. It is the same span
   * `/history` hands out, so both pages line up.
   */
  async view(user: SessionUser, taskId: string, page: { limit: number; before?: number } = { limit: 100 }, since?: number, peek = false) {
    const task = this.owned(taskId, user)
    // The boundary is where reading started this time: a refetch must not move
    // it past messages that arrived after the page opened.
    const readAt = since !== undefined && since > 0 ? since : this.deps.db.taskReadAt(user.id, task.id)
    // A round is the unit the conversation renders; side chats keep no
    // assistant rows of their own, so counting messages would miss them.
    const unread = this.deps.db
      .rounds(task.id)
      .filter((round) => round.started_at > readAt && (round.status === 'failed' || this.deps.db.bubbles(round.id).length > 0))
      .reverse()
    if (!peek) this.deps.db.markTaskRead(user.id, task.id)
    const lastSeq = await this.deps.log.seq(task.id)
    const running = this.deps.db.earliestRunningRound(task.id)
    const liveFrom = running ? await this.deps.log.startSeq(task.id, running.id) : lastSeq
    return {
      ...this.#detail(task, page),
      canEdit: this.canWriteTask(task.id, user.id),
      readAt,
      unread: unread.length,
      firstUnreadRoundId: unread[0]?.id ?? null,
      firstUnreadAt: unread[0] ? new Date(unread[0].started_at).toISOString() : null,
      liveFrom,
      lastSeq,
    }
  }

  async shared(user: SessionUser, token: string) {
    const share = this.deps.db.validShareByToken(token)
    if (!share) throw new HttpError(404, 'not_found', 'share not found')
    const task = this.deps.db.task(share.task_id)
    if (!task) throw new HttpError(404, 'not_found', 'share not found')
    const owner = this.deps.db.user(task.user_id)
    const detail = this.#detail(task)
    const events = await this.deps.log.history(task.id, 0, undefined, 10_000)
    const calls = new Map<string, { kind: 'tool'; callId: string; name: string; ok: boolean | null; error?: string }>()
    const steps: unknown[] = []
    for (const event of events) {
      if (event.kind === 'tool.call') {
        const entry = {
          kind: 'tool' as const,
          callId: event.payload.callId,
          name: event.payload.name,
          ok: null as boolean | null,
        }
        calls.set(event.payload.callId, entry)
        steps.push(entry)
      } else if (event.kind === 'tool.result') {
        const entry = calls.get(event.payload.callId)
        if (entry) {
          entry.ok = event.payload.ok
          if (event.payload.error) entry.error = event.payload.error
        }
      } else if (event.kind === 'step.started') {
        steps.push({ kind: 'step', action: 'started', stepId: event.payload.stepId, title: event.payload.title })
      } else if (event.kind === 'step.finished') {
        steps.push({
          kind: 'step',
          action: 'finished',
          stepId: event.payload.stepId,
          status: event.payload.status,
          ...(event.payload.summary ? { summary: event.payload.summary } : {}),
        })
      }
    }
    const summary = humanizePreviewLinks(this.deps.db.messages(task.id).filter((row) => row.role === 'assistant').at(-1)?.text ?? '')
    return {
      ...detail,
      deliverables: detail.deliverables.map(({ path: _path, ...rest }) => ({
        ...rest,
        path: rest.name,
        download: `/api/deliverables/${rest.id}/download?token=${encodeURIComponent(token)}`,
      })),
      steps,
      summary,
      owner: owner ? { displayName: owner.display_name, username: owner.username } : null,
      canEdit: owner?.id === user.id,
    }
  }

  #detail(task: TaskRow, page: { limit: number; before?: number } = { limit: 100 }) {
    const rows = this.deps.db.messagesPage(task.id, page.limit, page.before)
    const messages = rows.map((row) => ({
      id: row.id,
      role: row.role,
      text: row.role === 'assistant' ? humanizePreviewLinks(row.text) : row.text,
      seq: row.seq,
      attachments: parseAttachments(row.attachments),
      createdAt: new Date(row.created_at).toISOString(),
      streaming: this.busy(task.id) && row.id === this.deps.db.messages(task.id).at(-1)?.id,
    }))
    return {
      task: {
        id: task.id,
        title: task.title,
        prompt: task.prompt,
        status: task.status,
        pinned: task.pinned === 1,
        archived: task.archived === 1,
        projectId: task.project_id,
        createdAt: new Date(task.created_at).toISOString(),
        updatedAt: new Date(task.updated_at).toISOString(),
        finishedAt: task.finished_at === null ? null : new Date(task.finished_at).toISOString(),
        durationMs: Math.max(0, (task.finished_at ?? Date.now()) - task.created_at),
        queuePosition: task.queue_position,
        modelSource: task.model_source,
        ...(task.error_category ? { error: { category: task.error_category, message: task.error_message } } : {}),
      },
      plan: {
        steps: this.deps.db.steps(task.id).map((step) => ({
          id: step.id,
          title: step.title,
          status: step.status,
          ...(step.detail ? { detail: step.detail } : {}),
        })),
      },
      messages,
      deliverables: this.deps.db.deliverables(task.id).map((row) => ({
        id: row.id,
        name: row.name,
        path: row.path,
        size: row.size,
        mime: row.mime,
        createdAt: new Date(row.created_at).toISOString(),
      })),
    }
  }

  list(user: SessionUser, options: { status?: TaskStatus; limit: number; before?: number; q?: string }): unknown[] {
    const rows = user.id === 'ops'
      ? this.deps.db.allTasks({ limit: options.limit, viewerId: user.id, ...(options.status ? { status: options.status } : {}), ...(options.q ? { q: options.q } : {}) })
      : this.deps.db.tasksByUser(user.id, options)
    return rows.map((row) => {
      const viewing = this.deps.isViewing?.(row.id, user.id) ?? false
      if (viewing) this.deps.db.markTaskRead(user.id, row.id)
      const activity = Math.max(
        row.last_assistant_at ?? 0,
        row.finished_at ?? 0,
        row.status === 'waiting_user' ? row.updated_at : 0,
      )
      const unread = !viewing && activity > (row.read_at ?? 0)
      return {
      id: row.id,
      title: row.title,
      prompt: row.prompt,
      projectId: row.project_id,
      projectName: row.project_name,
      status: row.status,
      pinned: row.pinned === 1,
      archived: row.archived === 1,
      queuePosition: row.queue_position,
      modelSource: row.model_source,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      finishedAt: row.finished_at === null ? null : new Date(row.finished_at).toISOString(),
      durationMs: Math.max(0, (row.finished_at ?? Date.now()) - row.created_at),
      messageCount: row.message_count,
      deliverableCount: row.deliverable_count,
      owner: row.owner_username,
      unread,
      }
    })
  }

  rename(user: SessionUser, taskId: string, title: string): string {
    const task = this.owned(taskId, user, 'write')
    const clean = title.trim().slice(0, this.deps.config.titleMaxChars)
    if (clean === '') throw new HttpError(400, 'invalid_input', 'title is required')
    this.deps.db.title(task.id, clean)
    return clean
  }

  setPinned(user: SessionUser, taskId: string, pinned: boolean): void {
    this.deps.db.setTaskFlag(this.owned(taskId, user, 'write').id, 'pinned', pinned)
  }

  setArchived(user: SessionUser, taskId: string, archived: boolean): void {
    this.deps.db.setTaskFlag(this.owned(taskId, user, 'write').id, 'archived', archived)
  }

  async remove(user: SessionUser, taskId: string): Promise<void> {
    const task = this.owned(taskId, user, 'write')
    if (task.kind === 'main') throw new HttpError(409, 'conflict', '主对话不能删')
    if (task.kind === 'friend' || task.kind === 'group') throw new HttpError(409, 'conflict', '私聊和群聊在聊天里删')
    for (const runner of this.#runnersOf(taskId)) runner.stop()
    await this.#snapshotScheduleFiles(task)
    // A stopped turn may still be writing its last version snapshot.
    await new Promise((resolve) => setTimeout(resolve, 250))
    await Promise.allSettled([
      this.deps.preview.revoke(task.id),
      this.deps.exec.destroy(task.id),
      this.deps.connectors?.releaseTask(task.id) ?? Promise.resolve(),
      this.deps.log.remove(task.id),
      rm(this.deps.paths.task(task.user_id, task.id), { recursive: true, force: true }),
      rm(this.deps.paths.deliverable(task.id), { recursive: true, force: true }),
      rm(path.join(this.deps.config.artifactsDir, task.id), { recursive: true, force: true }),
      ...(this.deps.storage
        ? [rm(this.deps.storage.versions(task.user_id, task.id), { recursive: true, force: true }), rm(this.deps.storage.trash(task.user_id, task.id), { recursive: true, force: true })]
        : []),
    ])
    this.deps.db.hardDeleteTask(task.id)
    this.#renumber(user.id)
  }

  /** Schedules created from this task keep a private copy of its uploads. */
  async #snapshotScheduleFiles(task: TaskRow): Promise<void> {
    const rows = this.deps.db.schedulesBySource(task.id)
    for (const row of rows) {
      for (const raw of parseAttachments(row.attachments)) {
        const file = normalizeUpload(raw)
        if (!file) continue
        const name = path.basename(file)
        const target = this.deps.paths.scheduleFiles(row.user_id, row.id)
        try {
          // The snapshot dir lives outside the sandbox-writable tree, but a
          // stale symlink would make the copy land somewhere else: require the
          // real path to equal the computed one.
          const expected = path.join(await realpath(this.deps.paths.root), '.meta', 'schedules', row.user_id, row.id, 'uploads')
          if (await realpath(target).then((real) => real !== expected, () => false)) {
            throw new Error('snapshot dir moved or is a symlink')
          }
          await mkdir(target, { recursive: true })
          const opened = await openRegularInside(this.deps.paths.task(task.user_id, task.id), file)
          try {
            await this.#writeSafe(opened.handle, target, name)
          } finally {
            await opened.handle.close().catch(() => undefined)
          }
        } catch {
          // The schedule still runs; only this attachment is lost.
        }
      }
    }
  }

  /** Questions left unanswered for a day stop waiting and become resumable. */
  pauseStaleAsks(olderThanMs = 24 * 60 * 60_000): number {
    const rows = this.deps.db.pauseStaleWaiting(Date.now() - olderThanMs)
    for (const row of rows) {
      void this.emit(row.id, 'task.status', {
        taskId: row.id,
        status: 'interrupted',
        detail: '超过 24 小时没回答，任务已暂停；点“继续”接着做',
      })
      void this.deps.exec.pause(row.id)
    }
    return rows.length
  }

  /** Stops starting tasks and tells open pages the server is going down. */
  beginDrain(): void {
    if (this.#draining) return
    this.#draining = true
    this.deps.onDrainStart?.()
  }

  /**
   * Waits for running tasks to finish. Returns true on timeout; the caller
   * then aborts them so the next boot can resume them once.
   */
  async drain(timeoutMs: number, onWait?: (remaining: number) => void): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    let nextReport = Date.now() + 30_000
    while (this.#runners.size > 0) {
      if (Date.now() >= deadline) return true
      if (Date.now() >= nextReport) {
        onWait?.(this.#runners.size)
        this.deps.onDrainStart?.()
        nextReport += 30_000
      }
      const { promise, resolve } = Promise.withResolvers<void>()
      setTimeout(resolve, 250)
      await promise
    }
    return false
  }

  /** Abort every live turn; they settle as restart-interrupted. */
  forceStopForShutdown(): void {
    for (const runner of this.#runners.values()) runner.stop('shutdown')
  }

  /**
   * After a restart: tasks cut off by the restart resume once from their
   * conversation. A second interruption leaves them for the user.
   */
  recover(beforeResume?: (task: TaskRow) => void): number {
    this.#draining = false
    const live = this.deps.db.restartInterrupted()
    for (const row of live) {
      void this.emit(row.id, 'task.status', {
        taskId: row.id,
        status: 'interrupted',
        detail: row.kind === 'group'
          ? '服务器重启，这一轮被打断了；再 @ 一次就行'
          : row.auto_resumed === 1
            ? '服务器重启，任务被中断；点“继续”接着做'
            : '服务器重启，任务被中断，马上自动接着做',
      })
    }
    const candidates = new Map<string, TaskRow>()
    for (const row of this.deps.db.autoResumeCandidates()) candidates.set(row.id, row)
    for (const row of live) if (row.auto_resumed === 0) candidates.set(row.id, row)
    for (const row of [...candidates.values()]) if (row.kind === 'group') candidates.delete(row.id)
    for (const row of candidates.values()) {
      const user = this.deps.db.user(row.user_id)
      if (!user || user.disabled === 1) continue
      this.deps.db.markAutoResumed(row.id)
      row.auto_resumed = 1
      void this.emit(row.id, 'task.notice', { taskId: row.id, text: '服务器刚更新过，已经接着做了' })
      beforeResume?.(row)
      this.relaunch(row.id)
    }
    const queuedUsers = new Set(this.deps.db.queuedTasks().map((row) => row.user_id))
    for (const userId of queuedUsers) this.#pump(userId)
    return live.length
  }

  adminOverview(): unknown {
    const totalMem = os.totalmem()
    const freeMem = os.freemem()
    const running = this.deps.db.allTasks({ status: 'running', limit: 500, viewerId: 'ops' })
    const queued = this.deps.db.allTasks({ status: 'queued', limit: 500, viewerId: 'ops' })
    return {
      now: new Date().toISOString(),
      host: os.hostname(),
      uptimeSec: Math.round(os.uptime()),
      cpu: { cores: os.cpus().length, load: os.loadavg().map((value) => Number(value.toFixed(2))) },
      memory: { total: totalMem, used: totalMem - freeMem, free: freeMem },
      tasks: {
        running: running.length,
        queued: queued.length,
        failedToday: this.deps.db.allTasks({ status: 'failed', limit: 500, viewerId: 'ops' }).length,
      },
      exec: { mode: this.deps.exec.mode },
      runners: [...this.#runners.values()].map((runner) => ({ taskId: runner.task.id, userId: runner.task.user_id })),
    }
  }

  adminTasks(limit: number): unknown[] {
    return this.deps.db.allTasks({ limit, viewerId: 'ops' }).map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      owner: this.deps.db.user(row.user_id)?.username ?? null,
      createdAt: new Date(row.created_at).toISOString(),
    }))
  }

  async deliverable(user: SessionUser, id: string, token?: string): Promise<{ file: string; name: string; mime: string }> {
    const row = this.deps.db.deliverable(id)
    if (!row) throw new HttpError(404, 'not_found', 'deliverable not found')
    const task = this.deps.db.task(row.task_id)
    if (!task) throw new HttpError(404, 'not_found', 'deliverable not found')
    const role = task.project_id ? this.deps.db.projectRole(task.project_id, user.id) : null
    const viaShare = token !== undefined && this.deps.db.validShareByToken(token)?.task_id === task.id
    if (user.id !== 'ops' && task.user_id !== user.id && !role && !viaShare) {
      throw new HttpError(404, 'not_found', 'deliverable not found')
    }
    return { file: row.path, name: row.name, mime: row.mime }
  }

  get active(): number {
    return this.#runners.size
  }

  /** Returns how many event writes were still open when the deadline hit. */
  async shutdown(): Promise<number> {
    for (const runner of this.#runners.values()) runner.stop('shutdown')
    // Each runner may still be writing its closing snapshot; its map entry
    // disappears only after that. No runners means nothing to wait for.
    const settleBy = Date.now() + 3_000
    while (this.#runners.size > 0 && Date.now() < settleBy) {
      const gap = Promise.withResolvers<void>()
      setTimeout(gap.resolve, 50)
      await gap.promise
    }
    const pending = [...this.#emits]
    if (pending.length === 0) return 0
    const timeout = Promise.withResolvers<boolean>()
    const timer = setTimeout(() => timeout.resolve(false), 2_000)
    const drained = Promise.allSettled(pending).then(() => true)
    const finished = await Promise.race([drained, timeout.promise])
    clearTimeout(timer)
    if (finished) return 0
    this.#forceStopped = true
    return this.#emits.size
  }
}

export type { MessageRow, TaskRow }
