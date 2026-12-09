import { streamText, type LanguageModelUsage } from 'ai'

import type { ApiConfig } from '../config.js'
import type { ChatTarget } from '../magpie.js'

const PAGE_SYSTEM = '你在一个网页里回答访客的问题。只输出答案本身，不要客套和 Markdown 标题。'
const JSON_SYSTEM = '只输出一个 JSON 值（对象或数组），不要代码块围栏和解释。'

export interface SampleTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface PageModelRequest {
  config: ApiConfig
  input: string | SampleTurn[]
  system?: string
  format?: 'json'
  /** The viewer's model, or the platform one. */
  target: ChatTarget
  signal?: AbortSignal
}

export interface PageModelAnswer {
  text: string
  truncated: boolean
  usage: LanguageModelUsage
}

/**
 * Runs one page sample call. `onText` sees the whole answer so far after each
 * delta, as the contract's `SampleTextUpdate`.
 */
export async function samplePageModel(request: PageModelRequest, onText: (text: string, delta: string) => void): Promise<PageModelAnswer> {
  const { config } = request
  const system = [PAGE_SYSTEM, request.format === 'json' ? JSON_SYSTEM : '', request.system ?? ''].filter(Boolean).join('\n\n')
  const signal = request.signal ? AbortSignal.any([request.signal, AbortSignal.timeout(Math.min(config.modelTimeoutMs, 120_000))]) : AbortSignal.timeout(Math.min(config.modelTimeoutMs, 120_000))
  const result = streamText({
    model: request.target.languageModel,
    system,
    ...(typeof request.input === 'string' ? { prompt: request.input } : { messages: request.input.map((turn) => ({ role: turn.role, content: turn.content })) }),
    maxOutputTokens: 2_000,
    maxRetries: 1,
    abortSignal: signal,
  })
  let text = ''
  for await (const delta of result.textStream) {
    if (delta === '') continue
    text += delta
    onText(text, delta)
  }
  const [usage, finishReason] = await Promise.all([result.usage, result.finishReason])
  return { text, truncated: finishReason === 'length', usage }
}

export const pageUsage = (answer: PageModelAnswer): { inputTokens: number; outputTokens: number; cachedInputTokens: number; reported: boolean } => ({
  inputTokens: answer.usage.inputTokens ?? 0,
  outputTokens: answer.usage.outputTokens ?? 0,
  cachedInputTokens: answer.usage.inputTokenDetails?.cacheReadTokens ?? 0,
  reported: (answer.usage.inputTokens ?? 0) + (answer.usage.outputTokens ?? 0) > 0,
})

/** Sliding hour window per (page, viewer); memory only, so a restart forgives. */
export class PageModelLimiter {
  readonly #max: number
  readonly #calls = new Map<string, number[]>()

  constructor(max: number) {
    this.#max = max
  }

  /** Remaining calls after this one, or null when the window is full. */
  take(pageId: string, userId: string): number | null {
    const key = `${pageId}\n${userId}`
    const now = Date.now()
    const kept = (this.#calls.get(key) ?? []).filter((at) => at > now - 3_600_000)
    if (kept.length >= this.#max) {
      this.#calls.set(key, kept)
      return null
    }
    kept.push(now)
    this.#calls.set(key, kept)
    return this.#max - kept.length
  }

  left(pageId: string, userId: string): number {
    const kept = (this.#calls.get(`${pageId}\n${userId}`) ?? []).filter((at) => at > Date.now() - 3_600_000)
    return Math.max(0, this.#max - kept.length)
  }

  get max(): number {
    return this.#max
  }
}
