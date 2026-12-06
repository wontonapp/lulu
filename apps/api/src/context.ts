import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { generateText, pruneMessages, type ModelMessage, type UserContent } from 'ai'

import type { ApiConfig } from './config.js'
import type { Db, MessageRow } from './db.js'
import type { EventLog } from './eventlog.js'
import { modelFor, type ChatTarget } from './magpie.js'
import type { UsageLedger } from './usage.js'
import type { UsageScope } from '@cellar/shared'

export class ContextOverflow extends Error {
  readonly category = 'context_overflow'
}

interface Limits {
  window: number
  output: number
}

interface Calibration {
  chars: number
  actual: number
}

export interface SummaryCall {
  prompt: string
  model: ChatTarget
  signal: AbortSignal
}

export type Summarizer = (call: SummaryCall) => Promise<{ text: string; inputTokens: number; outputTokens: number; cachedInputTokens?: number }>

const KEEP_ROUNDS = 6
const MIN_KEEP_ROUNDS = 1
const MAX_SUMMARY_CHARS = 12_000
const INPUT_RESULT_CHARS = 6_000
/** Messages at the tail whose tool calls and results stay verbatim. */
const KEEP_TOOL_MESSAGES = 8
/** Compaction waits until this many new results take this many characters. */
const COMPACT_STEPS = Number(process.env.CONTEXT_COMPACT_STEPS ?? 12) || 12
const COMPACT_CHARS = Number(process.env.CONTEXT_COMPACT_CHARS ?? 40_000) || 40_000
const PROGRESS_STEPS = 40
const ARGUMENT_CHARS = 160
const PLACEHOLDER_CHARS = 200
const SECTION_MARKERS = ['1. 用户明确说过的约定和边界', '2. 话题和进展', '3. 文件、网页、旁聊的线索', '4. 称呼和说话方式', '5. 已推翻的旧结论', '6. 试过但失败的做法']

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return JSON.stringify(content)
  return content.map((part) => (typeof part === 'object' && part !== null && 'text' in part ? String((part as { text: unknown }).text) : '[图片]')).join('\n')
}

/** The one argument that says what an old call touched, for the progress note. */
function callTarget(input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  const record = input as Record<string, unknown>
  for (const key of ['path', 'url', 'selector', 'name', 'command', 'code', 'text']) {
    const value = record[key]
    if (typeof value === 'string' && value !== '') return key === 'code' ? value.split('\n')[0]!.slice(0, 60) : value.slice(0, 80)
  }
  return ''
}

function isFolded(output: unknown): boolean {
  return typeof output === 'object' && output !== null && 'value' in output && String(output.value).startsWith('[旧工具结果已折叠')
}

function isNoted(input: unknown): boolean {
  return typeof input === 'object' && input !== null && 'note' in input
}

export interface BudgetContext {
  taskId: string
  userId: string
  modelSource: 'platform' | 'own'
  model: ChatTarget
  system: string
  toolsChars: number
}

/** Estimates, compresses and hard-stops requests against one model's limits. */
export class ContextBudget {
  readonly #db: Db
  readonly #log: EventLog
  readonly #usage: UsageLedger
  readonly #config: ApiConfig
  readonly #calibration = new Map<string, Calibration>()
  readonly #summarizer?: Summarizer

  constructor(deps: { db: Db; log: EventLog; usage: UsageLedger; config: ApiConfig; summarizer?: Summarizer }) {
    this.#summarizer = deps.summarizer
    this.#db = deps.db
    this.#log = deps.log
    this.#usage = deps.usage
    this.#config = deps.config
  }

  limits(model: ChatTarget | null): Limits {
    return { window: model?.contextWindow ?? this.#config.modelContextWindow, output: model?.maxOutput ?? this.#config.modelMaxOutputTokens }
  }

  #key(model: ChatTarget | null): string {
    return model === null ? `platform:${this.#config.modelName}` : `${model.source}:${model.model}`
  }

  estimate(content: unknown, model: ChatTarget | null): number {
    const chars = textOf(content).length
    const ratio = this.#calibration.get(this.#key(model))
    const factor = ratio !== undefined && ratio.chars > 0 ? Math.min(3, Math.max(0.2, ratio.actual / Math.max(1, ratio.chars / 2.5))) : 1
    return Math.ceil((chars / 2.5) * factor)
  }

  estimateMessages(messages: { content: unknown }[], model: ChatTarget | null): number {
    return messages.reduce((sum, message) => sum + 4 + this.estimate(message.content, model), 0)
  }

  calibrate(model: ChatTarget | null, chars: number, actual: number): void {
    if (chars > 0 && actual > 0) this.#calibration.set(this.#key(model), { chars, actual })
  }

  threshold(limits: Limits): number {
    return Math.min(Math.floor(limits.window * 0.7), 100_000)
  }

  target(limits: Limits): number {
    return Math.min(Math.floor(limits.window * 0.5), 60_000)
  }

  hard(limits: Limits): number {
    return Math.max(2_000, limits.window - limits.output - 1024)
  }

  /** One summary request; returns validated text or throws after one retry. */
  async compress(input: { task: { id: string; user_id: string }; rows: MessageRow[]; previous: string; model: ChatTarget | null; signal: AbortSignal; usage?: { userId: string; scope: UsageScope } }): Promise<{ text: string; from: number; to: number }> {
    if (input.rows.length === 0) throw new ContextOverflow('没有可整理的原文')
    const from = input.rows[0]!.seq
    const to = input.rows.at(-1)!.seq
    const events = await this.#log.history(input.task.id)
    const toolLines = events
      .filter((event) => (event.kind === 'tool.call' || event.kind === 'tool.result') && event.payload.roundId && input.rows.some((row) => row.round_id === event.payload.roundId))
      .map((event) => event.kind === 'tool.call' ? `调用 ${(event.payload as { name: string }).name}` : `结果：${(event.payload as { error?: string }).error ?? '成功'}`)
    const transcript = input.rows.map((row) => `${row.role === 'user' ? '用户' : '噜噜'}：${row.text.slice(0, 4_000)}`).join('\n')
    const prompt = [
      '把上一份摘要和下面这段旧对话合并成一份新摘要。只写事实，不写过程流水账，不推断情绪。',
      '固定用这六个 Markdown 小节，标题原样：',
      SECTION_MARKERS.join('\n'),
      '上一份摘要：',
      input.previous || '（没有）',
      '新滚出的原文：',
      transcript,
      toolLines.length ? `工具线索：\n${toolLines.slice(-80).join('\n')}` : '',
    ].join('\n')
    const previousLength = input.previous.length
    let failure = ''
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const callPrompt = attempt === 0 ? prompt : `${prompt}\n\n上一次没通过校验：${failure}。重写完整六节。`
        let text = ''
        let usage = { input: 0, output: 0, cached: 0 }
        const target = input.model ?? modelFor({ config: this.#config }, undefined, 'compact')
        if (this.#summarizer) {
          const result = await this.#summarizer({ prompt: callPrompt, model: target, signal: input.signal })
          text = result.text
          usage = { input: result.inputTokens, output: result.outputTokens, cached: result.cachedInputTokens ?? 0 }
        } else {
          const result = await generateText({
            model: target.languageModel,
            prompt: callPrompt,
            abortSignal: AbortSignal.any([input.signal, AbortSignal.timeout(90_000)]),
            maxOutputTokens: Math.min(4_096, target.maxOutput),
            maxRetries: 1,
          })
          text = result.text
          usage = { input: result.totalUsage.inputTokens ?? 0, output: result.totalUsage.outputTokens ?? 0, cached: result.totalUsage.inputTokenDetails?.cacheReadTokens ?? 0 }
        }
        const reported = usage.input + usage.cached + usage.output > 0
        this.#usage.record({
          userId: input.usage?.userId ?? input.task.user_id,
          scope: input.usage?.scope,
          purpose: 'compact',
          source: target.source,
          inputTokens: reported ? usage.input : Math.ceil(callPrompt.length / 2.5),
          cachedInputTokens: usage.cached,
          outputTokens: reported ? usage.output : Math.ceil(text.length / 2.5),
          estimated: !reported,
          taskId: input.task.id,
        })
        text = text.trim()
        failure = ''
        if (text === '') failure = '摘要为空'
        else if (!SECTION_MARKERS.every((marker) => text.includes(marker))) failure = '六个分段不齐'
        else if (text.length > MAX_SUMMARY_CHARS) failure = '超过长度上限'
        else if (text.length >= previousLength + transcript.length) failure = '比原文长'
        if (failure === '') return { text, from, to }
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error)
      }
    }
    throw new ContextOverflow(`整理之前的对话没成功：${failure}`)
  }

  /**
   * Old steps keep their shape but lose their bulk: historical tool results are
   * replaced by a pointer to .work/context, and old call arguments shrink to a
   * short note. Compaction runs in batches, not every step: each batch changes
   * the prefix the upstream prompt cache matched, so doing it on every step
   * would throw away almost all cache hits. Only the last few steps stay
   * verbatim.
   */
  async shrinkSteps(messages: ModelMessage[], workspace: string, model: ChatTarget | null, pending: ModelMessage[], signal: AbortSignal, limits: Limits): Promise<ModelMessage[]> {
    let next = pruneMessages({ messages, reasoning: 'all' })
    const cutoff = Math.max(0, next.length - KEEP_TOOL_MESSAGES)
    // The newest results are the ones the next step still reasons over.
    for (let index = cutoff; index < next.length; index += 1) {
      const message = next[index]!
      if (message.role !== 'tool' || !Array.isArray(message.content)) continue
      for (const part of message.content as { type: string; output?: unknown }[]) {
        if (part.type !== 'tool-result') continue
        const full = JSON.stringify(part.output ?? '')
        if (full.length > INPUT_RESULT_CHARS * 2) part.output = { type: 'text', value: `${full.slice(0, INPUT_RESULT_CHARS)}\n…[已截断]` }
      }
    }
    let unfolded = 0
    let bulk = 0
    for (let index = 0; index < cutoff; index += 1) {
      const message = next[index]!
      if (!Array.isArray(message.content)) continue
      for (const part of message.content as { type: string; input?: unknown; output?: unknown }[]) {
        if (message.role === 'assistant' && part.type === 'tool-call') {
          if (isNoted(part.input)) continue
          bulk += JSON.stringify(part.input ?? '').length
          continue
        }
        if (message.role !== 'tool' || part.type !== 'tool-result' || isFolded(part.output)) continue
        unfolded += 1
        bulk += JSON.stringify(part.output ?? '').length
      }
    }
    const steps: string[] = []
    if (unfolded >= COMPACT_STEPS && bulk > COMPACT_CHARS) {
      let dir = ''
      for (let index = 0; index < cutoff; index += 1) {
        const message = next[index]!
        if (!Array.isArray(message.content)) continue
        for (const part of message.content as { type: string; toolName?: string; toolCallId?: string; input?: unknown; output?: unknown }[]) {
          if (message.role === 'assistant' && part.type === 'tool-call') {
            if (isNoted(part.input)) continue
            const target = callTarget(part.input)
            if (steps.length < PROGRESS_STEPS) steps.push(`${part.toolName ?? '调用'}${target === '' ? '' : ` ${target}`}`)
            part.input = { note: `${JSON.stringify(part.input ?? {}).slice(0, ARGUMENT_CHARS)}…` }
            continue
          }
          if (message.role !== 'tool' || part.type !== 'tool-result' || isFolded(part.output)) continue
          const full = JSON.stringify(part.output ?? '')
          if (full.length <= PLACEHOLDER_CHARS) continue
          if (dir === '') {
            dir = path.join(workspace, '.work', 'context')
            await mkdir(dir, { recursive: true })
          }
          const file = path.join(dir, `tool-${part.toolCallId ?? randomUUID()}.json`)
          await writeFile(file, full, 'utf8')
          part.output = { type: 'text', value: `[旧工具结果已折叠，完整内容在 .work/context/${path.basename(file)}]` }
        }
      }
    }
    const hard = this.hard(limits)
    let checkpoint: ModelMessage | null = null
    const progress: ModelMessage | null = steps.length === 0
      ? null
      : { role: 'user', content: `进度检查点：前面已完成 ${steps.join('；')}。旧工具结果的原样在 .work/context/，要细节就按文件名读。继续完成当前要求，不要重跑已成功的副作用。` }
    const pack = (): ModelMessage[] => [...next, ...(checkpoint ? [checkpoint] : []), ...(progress ? [progress] : []), ...pending]
    // The live prompt is already the last message; only interjections follow it.
    let estimate = this.estimateMessages(pack(), model)
    while (estimate > hard) {
      // Drop whole older turns, never half a tool pair: cut at a user boundary.
      const cut = next.findIndex((message, index) => index > 2 && index < next.length - 1 && message.role === 'user')
      if (cut <= 0) break
      next = next.slice(cut)
      checkpoint = { role: 'user' as const, content: `进度检查点：做到这里了，${next.length} 条历史保留；完整旧结果在 .work/context/。继续完成当前要求，不要重跑已成功的副作用。` }
      estimate = this.estimateMessages(pack(), model)
    }
    if (estimate > hard) throw new ContextOverflow(`裁到只剩最近的对话仍装不下（约 ${estimate} token，上限 ${hard}）`)
    return pack()
  }

  /** Fails before sending when even recent originals cannot fit. */
  guard(messages: { content: unknown }[], model: ChatTarget | null, limits: Limits, systemChars: number, promptChars: number): void {
    const total = this.estimateMessages(messages, model) + Math.ceil(systemChars / 2.5) + promptChars
    if (total > this.hard(limits)) throw new ContextOverflow(`对话太长，装不下（约 ${total} 字，上限 ${this.hard(limits)}）`)
  }

  /**
   * Assistant text history. The newest two user turns keep their attachments
   * as real files (the model must see them); older image turns fall back to
   * their stored descriptions.
   */
  async history(input: { task: { id: string; user_id: string }; rows: MessageRow[]; model: ChatTarget | null; dataVersion: number; render: (row: MessageRow) => Promise<UserContent> }): Promise<ModelMessage[]> {
    const summary = this.#db.activeSummary(input.task.id)
    const valid = summary !== undefined && summary.data_version === input.dataVersion
    const rows = valid && summary ? input.rows.filter((row) => row.seq > summary.covered_to) : input.rows
    const userIndexes = rows.flatMap((row, index) => (row.role === 'user' ? [index] : []))
    const withFiles = new Set(userIndexes.slice(-2))
    return Promise.all(
      rows.map(async (row, index) => {
        if (row.role === 'assistant') return { role: 'assistant' as const, content: row.text }
        if (withFiles.has(index)) return { role: 'user' as const, content: await input.render(row) }
        const extras: string[] = []
        for (const file of JSON.parse(row.attachments) as string[]) {
          const description = this.#db.imageDescription(row.id, file)
          if (description) extras.push(`[旧图片 ${file}：${description}]`)
        }
        return { role: 'user' as const, content: extras.length ? `${row.text}\n${extras.join('\n')}` : row.text }
      }),
    )
  }

  /** Async fallback for images that later leave the two-image window. */
  async describeImage(input: { messageId: string; path: string; bytes: Buffer; mime: string; model: ChatTarget | null; taskId: string; userId: string; scope?: UsageScope }): Promise<void> {
    const target = input.model ?? modelFor({ config: this.#config }, undefined, 'page')
    try {
      const result = await generateText({
        model: target.languageModel,
        messages: [{ role: 'user', content: [{ type: 'text', text: '用一句中文（不超过 40 字）描述这张图里和对话有关的内容，只写事实。' }, { type: 'file', mediaType: input.mime, data: input.bytes }] }],
        maxOutputTokens: 120,
        maxRetries: 1,
        abortSignal: AbortSignal.timeout(45_000),
      })
      const text = result.text.replace(/\s+/g, ' ').trim().slice(0, 40)
      if (text !== '') this.#db.setImageDescription(input.messageId, input.path, text)
      const reported = (result.totalUsage.inputTokens ?? 0) + (result.totalUsage.outputTokens ?? 0) > 0
      this.#usage.record({
        userId: input.userId,
        ...(input.scope ? { scope: input.scope } : {}),
        purpose: 'chat',
        source: target.source,
        inputTokens: reported ? result.totalUsage.inputTokens ?? 0 : Math.ceil((40 + input.bytes.length / 4) / 2.5),
        cachedInputTokens: result.totalUsage.inputTokenDetails?.cacheReadTokens ?? 0,
        outputTokens: reported ? result.totalUsage.outputTokens ?? 0 : Math.ceil(text.length / 2.5),
        estimated: !reported,
        taskId: input.taskId,
      })
    } catch {
      // The current turn still has the image; a later turn can retry the wording.
    }
  }

  /** Complete rounds are everything except the newest six and the live prompt. */
  roller(rows: MessageRow[]): MessageRow[] {
    const groups = new Map<string, MessageRow[]>()
    for (const row of rows) {
      const key = row.round_id ?? `seq:${row.seq}`
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    const list = [...groups.values()]
    return list.slice(0, Math.max(MIN_KEEP_ROUNDS, list.length - KEEP_ROUNDS)).flat()
  }

  summarySection(taskId: string, userId: string, dataVersion: number): string | undefined {
    const summary = this.#db.activeSummary(taskId)
    if (!summary || summary.data_version !== dataVersion) return undefined
    return `## 本对话之前的有效摘要（覆盖第 ${summary.covered_from}–${summary.covered_to} 条）\n${summary.text}`
  }
}
