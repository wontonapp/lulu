import { generateText } from 'ai'

import type { ApiConfig } from '../config.js'
import type { ChatTarget } from '../magpie.js'

const PAGE_SYSTEM = '你在一个网页里回答访客的问题。只输出答案本身，不要客套和 Markdown 标题。'

export interface PageModelRequest {
  config: ApiConfig
  input: string
  system?: string
  /** The viewer's model, or the platform one. */
  target: ChatTarget
}

export interface PageModelResult {
  text: string
  usage: { inputTokens: number; outputTokens: number; cachedInputTokens: number }
  reported: boolean
}

export async function askPageModel(request: PageModelRequest): Promise<PageModelResult> {
  const { config } = request
  const result = await generateText({
    model: request.target.languageModel,
    system: request.system ? `${PAGE_SYSTEM}\n\n${request.system}` : PAGE_SYSTEM,
    prompt: request.input,
    maxOutputTokens: 2_000,
    maxRetries: 1,
    abortSignal: AbortSignal.timeout(Math.min(config.modelTimeoutMs, 120_000)),
  })
  return {
    text: result.text,
    usage: { inputTokens: result.usage.inputTokens ?? 0, outputTokens: result.usage.outputTokens ?? 0, cachedInputTokens: result.usage.inputTokenDetails?.cacheReadTokens ?? 0 },
    reported: (result.usage.inputTokens ?? 0) + (result.usage.outputTokens ?? 0) > 0,
  }
}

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
}
