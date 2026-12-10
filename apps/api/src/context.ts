import { randomUUID } from 'node:crypto'
import { asText, foldOutput, foldPointer, isFoldedValue, type FoldWrite } from './tool-output.js'

import { generateText, pruneMessages, type ModelMessage, type UserContent } from 'ai'

import type { ApiConfig } from './config.js'
import type { Db, MessageRow } from './db.js'
import type { EventLog } from './eventlog.js'
import { modelFor, type ChatTarget } from './magpie.js'
import { parseDynamic, transcriptDynamic, withDynamic } from './prompt.js'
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

export type Summarizer = (call: SummaryCall) => Promise<{ text: string; inputTokens: number; outputTokens: number; cachedInputTokens?: number; cacheWriteTokens?: number }>

const KEEP_ROUNDS = 6
const MAX_SUMMARY_CHARS = 12_000
const INPUT_RESULT_CHARS = 6_000
const KEEP_TOOL_MESSAGES = 8
const EXEMPT_TOOL_RESULTS = new Set(['file_read', 'skill_load', 'read_help'])
/** Compaction waits until this many new results take this many characters. */
const COMPACT_STEPS = Number(process.env.CONTEXT_COMPACT_STEPS ?? 12) || 12
const COMPACT_CHARS = Number(process.env.CONTEXT_COMPACT_CHARS ?? 40_000) || 40_000
const PROGRESS_STEPS = 40
const ARGUMENT_CHARS = 160
const PLACEHOLDER_CHARS = 200
const SECTION_MARKERS = ['1. 用户明确说过的约定和边界', '2. 话题和进展', '3. 文件、网页、临时会话的线索', '4. 称呼和说话方式', '5. 已推翻的旧结论', '6. 试过但失败的做法']

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return JSON.stringify(content)
  return content.map((part) => {
    if (typeof part !== 'object' || part === null) return '[图片]'
    if ('text' in part) return String((part as { text: unknown }).text)
    if ('output' in part) return asText((part as { output: unknown }).output)
    return '[图片]'
  }).join('\n')
}

function callTarget(input: unknown): string {
  if (typeof input !== 'object' || input === null) return ''
  const record = input as Record<string, unknown>
  for (const key of ['path', 'url', 'selector', 'name', 'command', 'code', 'text']) {
    const value = record[key]
    if (typeof value === 'string' && value !== '') return key === 'code' ? value.split('\n')[0]!.slice(0, 60) : value.slice(0, 80)
  }
  return ''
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
    return Math.min(Math.floor(limits.window * 0.6), Math.floor(this.hard(limits) * 0.8), 100_000)
  }

  target(limits: Limits): number {
    return Math.min(Math.floor(limits.window * 0.5), 60_000)
  }

  hard(limits: Limits): number {
    return Math.max(2_000, limits.window - limits.output - 1024)
  }

  /** One summary request; returns validated text or throws after one retry. */
  async compress(input: { task: { id: string; user_id: string }; rows: MessageRow[]; previous: string; pin?: string; model: ChatTarget | null; signal: AbortSignal; usage?: { userId: string; scope: UsageScope }; renderTranscript?: (row: MessageRow) => string; transcriptAgent?: string; escape?: (text: string) => string }): Promise<{ text: string; from: number; to: number; pin: string }> {
    if (input.rows.length === 0) throw new ContextOverflow('没有可整理的原文')
    const from = input.rows[0]!.seq
    const to = input.rows.at(-1)!.seq
    const events = await this.#log.history(input.task.id)
    const toolLines = events
      .filter((event) => (event.kind === 'tool.call' || event.kind === 'tool.result') && event.payload.roundId && input.rows.some((row) => row.round_id === event.payload.roundId))
      .map((event) => event.kind === 'tool.call' ? `调用 ${(event.payload as { name: string }).name}` : `结果：${(event.payload as { error?: string }).error ?? '成功'}`)
    const transcript = input.rows.map((row) => {
      if (input.renderTranscript) return input.renderTranscript(row)
      const when = row.role === 'user' ? transcriptDynamic(row.dynamic, input.transcriptAgent) : ''
      return `${row.role === 'user' ? '用户' : '噜噜'}：${when === '' ? '' : `（${when}）`}${(input.escape ?? ((text: string) => text))(row.text.slice(0, 4_000))}`
    }).join('\n')
    const prompt = [
      '把上一份摘要和下面这段旧对话合并成一份新摘要。只写事实，不写过程流水账，不推断情绪。',
      '固定用这六个 Markdown 小节，标题原样：',
      SECTION_MARKERS.join('\n'),
      input.pin ? `最初的目标（钉住，不要改写，也不要并进别的小节）：\n${input.pin}` : '',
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
        let usage = { input: 0, output: 0, cached: 0, write: 0 }
        const target = input.model ?? modelFor({ config: this.#config }, undefined, 'compact')
        if (this.#summarizer) {
          const result = await this.#summarizer({ prompt: callPrompt, model: target, signal: input.signal })
          text = result.text
          usage = { input: result.inputTokens, output: result.outputTokens, cached: result.cachedInputTokens ?? 0, write: result.cacheWriteTokens ?? 0 }
        } else {
          const result = await generateText({
            model: target.languageModel,
            prompt: callPrompt,
            abortSignal: AbortSignal.any([input.signal, AbortSignal.timeout(90_000)]),
            maxOutputTokens: Math.min(4_096, target.maxOutput),
            maxRetries: 1,
          })
          text = result.text
          usage = { input: result.totalUsage.inputTokens ?? 0, output: result.totalUsage.outputTokens ?? 0, cached: result.totalUsage.inputTokenDetails?.cacheReadTokens ?? 0, write: result.totalUsage.inputTokenDetails?.cacheWriteTokens ?? 0 }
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
          cacheWriteTokens: usage.write,
          model: target.model,
          usagePhase: 'turn',
          estimated: !reported,
          taskId: input.task.id,
        })
        text = text.trim()
        failure = ''
        if (text === '') failure = '摘要为空'
        else if (!SECTION_MARKERS.every((marker) => text.includes(marker))) failure = '六个分段不齐'
        else if (text.length > MAX_SUMMARY_CHARS) failure = '超过长度上限'
        else if (transcript.length > 4_000 && text.length >= previousLength + transcript.length) failure = '比原文长'
        if (failure === '') return { text, from, to, pin: input.pin ?? '' }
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
  async shrinkSteps(messages: ModelMessage[], model: ChatTarget | null, pending: ModelMessage[], limits: Limits, visitor = false, write?: FoldWrite): Promise<{ messages: ModelMessage[]; folded: boolean }> {
    let next = pruneMessages({ messages, reasoning: 'all' })
    let folded = false
    const cutoff = Math.max(0, next.length - KEEP_TOOL_MESSAGES)
    // The newest results are the ones the next step still reasons over.
    for (let index = cutoff; index < next.length; index += 1) {
      const message = next[index]!
      if (message.role !== 'tool' || !Array.isArray(message.content)) continue
      for (const part of message.content as { type: string; toolName?: string; output?: unknown }[]) {
        if (part.type !== 'tool-result') continue
        if (part.toolName && EXEMPT_TOOL_RESULTS.has(part.toolName)) continue
        const full = asText(part.output ?? '')
        if (full.length > INPUT_RESULT_CHARS * 2) {
          part.output = { type: 'text', value: `${full.slice(0, INPUT_RESULT_CHARS)}\n…[已截断]` }
          folded = true
        }
      }
    }
    /** Inline truncation keeps the turn usable when there is no file sink. */
    const inline = (part: { output?: unknown }): { value: string } => {
      const full = asText(part.output ?? '')
      return { value: `${full.slice(0, INPUT_RESULT_CHARS)}\n…[已截断，共 ${full.length} 字]` }
    }
    const fold = async (part: { output?: unknown; toolName?: string }, toolCallId: string): Promise<{ value: string }> => {
      if (!visitor && write) {
        try {
          const folded = await foldOutput(part.output, write, toolCallId, part.toolName ?? 'tool')
          return { value: `[旧工具结果已折叠，完整内容在 ${foldPointer(folded.value) ?? ''}]` }
        } catch (error) {
          console.warn('[context] fold failed', error)
        }
      }
      return inline(part)
    }
    /** Already on disk: shrink the in-message header, never the file. */
    const shrinkFolded = (part: { output?: unknown }): boolean => {
      const pointer = foldPointer(part.output)
      if (!pointer) return false
      const text = asText(part.output ?? '')
      if (!text.includes('\n')) return false
      part.output = { type: 'text', value: `[旧工具结果已折叠，完整内容在 ${pointer}]` }
      return true
    }
    let unfolded = 0
    let bulk = 0
    for (let index = 0; index < cutoff; index += 1) {
      const message = next[index]!
      if (!Array.isArray(message.content)) continue
      for (const part of message.content as { type: string; toolName?: string; input?: unknown; output?: unknown }[]) {
        if (message.role === 'assistant' && part.type === 'tool-call') {
          if (isNoted(part.input)) continue
          bulk += JSON.stringify(part.input ?? '').length
          continue
        }
        if (message.role !== 'tool' || part.type !== 'tool-result') continue
        if (isFoldedValue(part.output)) {
          const text = asText(part.output ?? '')
          if (foldPointer(part.output) && text.length > PLACEHOLDER_CHARS) {
            unfolded += 1
            bulk += text.length
          }
          continue
        }
        if (part.toolName && EXEMPT_TOOL_RESULTS.has(part.toolName)) continue
        unfolded += 1
        bulk += JSON.stringify(part.output ?? '').length
      }
    }
    const steps: string[] = []
    if (unfolded >= COMPACT_STEPS && bulk > COMPACT_CHARS) {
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
          if (message.role !== 'tool' || part.type !== 'tool-result') continue
          if (isFoldedValue(part.output)) {
            if (shrinkFolded(part)) folded = true
            continue
          }
          if (part.toolName && EXEMPT_TOOL_RESULTS.has(part.toolName)) continue
          const full = asText(part.output ?? '')
          if (full.length <= PLACEHOLDER_CHARS) continue
          const nextValue = await fold(part, part.toolCallId ?? randomUUID())
          part.output = { type: 'text', value: nextValue.value }
          folded = true
        }
      }
    }
    const hard = this.hard(limits)
    const progress: ModelMessage | null = steps.length === 0
      ? null
      : { role: 'user', content: `进度检查点：前面已完成 ${steps.join('；')}。旧工具结果的原样在 .work/context/，要细节就按文件名读。继续完成当前要求，不要重跑已成功的副作用。` }
    const pack = (): ModelMessage[] => [...next, ...(progress ? [progress] : []), ...pending]
    let estimate = this.estimateMessages(pack(), model)
    if (estimate > hard) {
      // Force-fold every tool result, including the newest batch, instead of dropping turns.
      let foldedOk = false
      for (let index = 0; index < next.length; index += 1) {
        const message = next[index]!
        if (message.role !== 'tool' || !Array.isArray(message.content)) continue
        for (const part of message.content as { type: string; toolCallId?: string; output?: unknown }[]) {
          if (part.type !== 'tool-result') continue
          if (isFoldedValue(part.output)) {
            if (shrinkFolded(part)) {
              foldedOk = true
              folded = true
            }
            continue
          }
          const full = asText(part.output ?? '')
          if (full.length <= PLACEHOLDER_CHARS) continue
          const nextValue = await fold(part, part.toolCallId ?? randomUUID())
          part.output = { type: 'text', value: nextValue.value }
          foldedOk = true
          folded = true
        }
      }
      if (foldedOk) estimate = this.estimateMessages(pack(), model)
    }
    if (estimate > hard) throw new ContextOverflow(`裁到只剩最近的对话仍装不下（约 ${estimate} token，上限 ${hard}）`)
    return { messages: pack(), folded }
  }

  /**
   * Assistant text history. Uncovered user turns carry their dynamic block and
   * their attachments; turns at or below the image marker fall back to stored
   * descriptions (or a placeholder).
   */
  async history(input: { task: { id: string; user_id: string }; rows: MessageRow[]; model: ChatTarget | null; imagesDegradedTo: number; render: (row: MessageRow) => Promise<UserContent> }): Promise<ModelMessage[]> {
    const summary = this.#db.activeSummary(input.task.id)
    const rows = (summary ? input.rows.filter((row) => row.seq > summary.covered_to) : input.rows)
      .filter((row) => row.role !== 'assistant' || row.text.trim() !== '')
    return Promise.all(
      rows.map(async (row) => {
        const block = parseDynamic(row.dynamic)
        if (row.role === 'assistant') return { role: 'assistant' as const, content: row.text }
        if (row.seq > input.imagesDegradedTo) return { role: 'user' as const, content: withDynamic(await input.render(row), block) }
        const extras: string[] = []
        for (const file of JSON.parse(row.attachments) as string[]) {
          if (!/\.(png|jpe?g|webp|gif|heic)$/i.test(file)) {
            extras.push(`[旧附件 ${file}]`)
            continue
          }
          const description = this.#db.imageDescription(row.id, file)
          extras.push(description ? `[旧图片 ${file}：${description}]` : `[旧图片 ${file}]`)
        }
        return { role: 'user' as const, content: withDynamic(extras.length ? `${row.text}\n${extras.join('\n')}` : row.text, block) }
      }),
    )
  }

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
        model: target.model,
        usagePhase: 'turn',
        estimated: !reported,
        taskId: input.taskId,
      })
    } catch {
      // The current turn still has the image; a later turn can retry the wording.
    }
  }

  /**
   * A contiguous prefix to summarize: everything up to the largest seq whose
   * suffix still holds KEEP_ROUNDS complete rounds (or the newest round when
   * there are fewer). Round ids may interleave (interjections, several lulus in
   * a group), so the cut is by seq, never by grouping the whole prefix.
   */
  roller(rows: MessageRow[], coveredTo: number): MessageRow[] {
    const open = rows.filter((row) => row.seq > coveredTo)
    if (open.length === 0) return []
    const firstAt = new Map<string, number>()
    open.forEach((row, index) => {
      const key = row.round_id ?? `seq:${row.seq}`
      if (!firstAt.has(key)) firstAt.set(key, index)
    })
    const total = firstAt.size
    if (total < 2) return []
    const keep = Math.min(KEEP_ROUNDS, total - 1)
    // completeFrom(cut) counts rounds whose first row sits after the cut.
    const firsts = [...firstAt.values()].sort((left, right) => left - right)
    let cut = -1
    for (let index = 0; index < open.length; index += 1) {
      const complete = firsts.filter((at) => at > index).length
      if (complete >= keep) cut = index
    }
    if (cut < 0) return []
    return open.slice(0, cut + 1)
  }

  summarySection(taskId: string): string | undefined {
    const summary = this.#db.activeSummary(taskId)
    if (!summary) return undefined
    const pin = summary.pinned_goal.trim()
    return `${pin === '' ? '' : `## 最初的目标（钉住）\n${pin}\n\n`}## 本对话之前的有效摘要（覆盖第 ${summary.covered_from}–${summary.covered_to} 条）\n${summary.text}`
  }
}
